import { NextResponse } from "next/server";
import { jsonError, methodNotAllowed, wrapRoute } from "@/lib/http";
import { issueStrings, validateWorkbook, MAX_FILE_BYTES } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/events  (PRD §7A)
 * M2 status: validates the workbook and returns the contract-shaped response.
 * Persistence, the host "Upload error" email, guarded replace, and the first
 * tick are wired in M4 (they need Supabase + AgentMail).
 */
export const POST = wrapRoute("events.POST", async (req) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError(400, ["Request must be multipart/form-data with a 'file' field containing an .xlsx workbook."], {
      error_details: [{ code: "NO_FILE", message: "Request must be multipart/form-data with a 'file' field." }],
      warnings: [],
    });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return jsonError(400, ["No file uploaded. Send the .xlsx workbook in the 'file' form field."], {
      error_details: [{ code: "NO_FILE", message: "No file uploaded." }],
      warnings: [],
    });
  }
  if (file.size > MAX_FILE_BYTES) {
    return jsonError(400, [`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`], {
      error_details: [{ code: "NOT_XLSX", message: "File too large." }],
      warnings: [],
    });
  }

  const result = await validateWorkbook(Buffer.from(await file.arrayBuffer()));
  if (!result.ok || !result.event) {
    // TODO(M4): email [EV-ID] Upload error to result.hostEmailForNotice if present.
    return jsonError(400, issueStrings(result.errors), {
      error_details: result.errors,
      warnings: result.warnings,
    });
  }

  // TODO(M4): persist event + guests, guarded replace, kick off first tick.
  const base = process.env.APP_BASE_URL ?? new URL(req.url).origin;
  return NextResponse.json({
    ok: true,
    event_id: result.event.event_id,
    dashboard_url: `${base}/events/${result.event.event_id}`,
    replaced: false,
    persisted: false, // M2 only: validation passes, nothing is stored or sent yet
    warnings: result.warnings,
  });
});

export const GET = async () => methodNotAllowed();
export const PUT = GET;
export const DELETE = GET;
export const PATCH = GET;
