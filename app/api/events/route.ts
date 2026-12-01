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
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return bad("Request must be multipart/form-data with a 'file' field containing an .xlsx workbook.", "NO_FILE");
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return bad("No file uploaded. Send the .xlsx workbook in the 'file' form field.", "NO_FILE");
  if (file.size > MAX_FILE_BYTES) return bad(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, "NOT_XLSX");

  const url = new URL(req.url);
  const replace = String(form.get("replace") ?? url.searchParams.get("replace") ?? "").toLowerCase() === "true";

  const result = await validateWorkbook(Buffer.from(await file.arrayBuffer()));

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
