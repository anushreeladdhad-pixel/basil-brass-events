import { NextResponse } from "next/server";
import { runInBackground } from "@/lib/background";
import { jsonError, methodNotAllowed, wrapRoute } from "@/lib/http";
import { getDeps } from "@/lib/engine/deps";
import { handleUpload } from "@/lib/engine/upload";
import { tickRun } from "@/lib/engine/tick";
import { issueStrings, validateWorkbook, MAX_FILE_BYTES } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bad = (message: string, code: string) =>
  jsonError(400, [message], { error_details: [{ code, message }], warnings: [] });

/** POST /api/events  (PRD s7A): validate -> (guarded replace) -> persist -> background first tick. */
export const POST = wrapRoute("events.POST", async (req) => {
  const url = new URL(req.url);
  // Be liberal in what we accept: multipart with ANY field name (preferably "file"), or the raw workbook bytes as the body.
  let bytes: Buffer | null = null;
  let replaceRaw: string | null = url.searchParams.get("replace");
  const ctype = (req.headers.get("content-type") ?? "").toLowerCase();
  if (ctype.includes("multipart/form-data") || ctype.includes("application/x-www-form-urlencoded")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return bad("Could not read the upload. Send multipart/form-data with the .xlsx workbook in a 'file' field.", "NO_FILE");
    }
    const named = form.get("file");
    const picked = named instanceof File ? named : [...form.values()].find((v): v is File => v instanceof File && v.size > 0);
    if (picked && picked.size > MAX_FILE_BYTES) return bad(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, "NOT_XLSX");
    if (picked && picked.size > 0) bytes = Buffer.from(await picked.arrayBuffer());
    const r = form.get("replace");
    if (typeof r === "string") replaceRaw = r;
  } else {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length > MAX_FILE_BYTES) return bad(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, "NOT_XLSX");
    if (buf.length > 0) bytes = buf;
  }
  if (!bytes) return bad("No file uploaded. Send the .xlsx workbook as multipart/form-data (field 'file') or as the raw request body.", "NO_FILE");
  const replace = String(replaceRaw ?? "").toLowerCase() === "true";

  const result = await validateWorkbook(bytes);

  const d = getDeps();
  if ("missing" in d) {
    // Invalid files can still be reported without a backend; valid ones cannot be stored.
    if (!result.ok) return jsonError(400, issueStrings(result.errors), { error_details: result.errors, warnings: result.warnings });
    return jsonError(503, [`The server is not fully configured (missing: ${d.missing.join(", ")}).`], { warnings: result.warnings });
  }
  const deps = { ...d.deps, config: { ...d.deps.config, appBaseUrl: d.deps.config.appBaseUrl || url.origin } };

  const out = await handleUpload(deps, result, { replace });
  if (out.status === 200) {
    const run_id = out.body.run_id;
    runInBackground(async () => {
      try {
        await tickRun(deps, run_id); // invites go out right after the response
      } catch (e) {
        await deps.store.log("error", "events.after", `first tick failed: ${e instanceof Error ? e.message : e}`, undefined, run_id);
      }
    });
  }
  return NextResponse.json(out.body, { status: out.status });
});

export const GET = async () => methodNotAllowed();
export const PUT = GET;
export const DELETE = GET;
export const PATCH = GET;
