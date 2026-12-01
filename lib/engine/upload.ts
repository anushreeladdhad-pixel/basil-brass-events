import { StoreError } from "@/lib/db/store";
import * as T from "@/lib/email/templates";
import type { Issue, ValidationResult } from "@/lib/validate";
import type { Deps } from "./deps";
import { sendMail } from "./send";

export const REPLACE_LIMIT = 5;
export const REPLACE_WINDOW_MS = 60 * 60_000;

export type UploadResult =
  | { status: 200; body: { ok: true; event_id: string; run_id: string; dashboard_url: string; replaced: boolean; warnings: string[] } }
  | { status: 400; body: { ok: false; errors: string[]; error_details: Issue[]; warnings: string[] } };

/** Best-effort host notice for a rejected upload. Never throws. At most one per host per minute. */
async function emailUploadError(deps: Deps, host: string | undefined, eventId: string | undefined, eventName: string | undefined, errors: string[]) {
  if (!host) return;
  try {
    const mail = T.uploadError({ event_id: eventId, event_name: eventName, errors });
    const idemKey = `upload_error:${host}:${Math.floor(deps.now() / 60_000)}`;
    await sendMail(deps, {
      run: { run_id: null, event_id: eventId || "NO-EVENT-ID", host_email: host },
      to: { type: "host", email: host },
      kind: "upload_error",
      seq: 1,
      mail,
      priority: "critical",
      idemKey,
    });
  } catch (e) {
    await deps.store.log("warn", "upload", `upload error email failed: ${e instanceof Error ? e.message : e}`);
  }
}

/** FR-6, FR-8, FR-9, FR-9a: persist a validated upload, or reject with every reason. */
export async function handleUpload(deps: Deps, v: ValidationResult, opts: { replace: boolean }): Promise<UploadResult> {
  const reject = async (issues: Issue[]): Promise<UploadResult> => {
    const errors = issues.map((i) => i.message);
    await emailUploadError(deps, v.hostEmailForNotice, v.eventIdForNotice, v.eventNameForNotice, errors);
    return { status: 400, body: { ok: false, errors, error_details: issues, warnings: v.warnings } };
  };

  if (!v.ok || !v.event || !v.guests) return reject(v.errors);
  const ev = v.event;
  const warnings = [...v.warnings];

  let replaceOf: string | undefined;
  const open = await deps.store.findOpenByEventId(ev.event_id);
  if (open && !opts.replace) {
    return reject([
      {
        code: "EVENT_ACTIVE",
        sheet: "Event",
        field: "event_id",
        message: `Event '${ev.event_id}' is already active. To replace it, re-upload with replace=true (the host_email must match).`,
      },
    ]);
  }
  if (open && opts.replace) {
    const fail = (code: string, message: string) => reject([{ code, sheet: "Event", message: `Cannot replace '${ev.event_id}': ${message}` }]);
    if (open.host_email.toLowerCase() !== ev.host_email.toLowerCase())
      return fail("REPLACE_HOST_MISMATCH", "host_email does not match the active event.");
    if (open.status !== "active" || (open.closes_at !== null && deps.now() >= open.closes_at))
      return fail("REPLACE_NOT_ALLOWED", "the active event is closing or its RSVP window has closed.");
    const n = await deps.store.countReplaces(ev.event_id, deps.now() - REPLACE_WINDOW_MS);
    if (n >= REPLACE_LIMIT) return fail("REPLACE_LIMIT", `already replaced ${REPLACE_LIMIT} times in the last hour.`);
    replaceOf = open.run_id;
    const invited = (await deps.store.listGuests(open.run_id)).filter((g) => g.state !== "NOT_INVITED").length;
    if (invited) warnings.push(`${invited} guest(s) were already invited by the earlier run; those on the new list will get a fresh invitation and must reply again.`);
  }

  let run_id: string;
  try {
    run_id = await deps.store.createEvent({ ...ev, warnings }, v.guests, replaceOf);
  } catch (e) {
    if (e instanceof StoreError && e.code === "event_active")
      return reject([{ code: "EVENT_ACTIVE", sheet: "Event", field: "event_id", message: `Event '${ev.event_id}' is already active.` }]);
    if (e instanceof StoreError && e.code === "replace_target_not_active")
      return reject([{ code: "REPLACE_NOT_ALLOWED", sheet: "Event", message: `Cannot replace '${ev.event_id}': the active event changed state.` }]);
    throw e;
  }

  if (replaceOf) {
    try {
      await sendMail(deps, {
        run: { run_id, event_id: ev.event_id, host_email: ev.host_email },
        to: { type: "host", email: ev.host_email },
        kind: "replace_notice",
        seq: 1,
        mail: T.eventReplaced({
          event_id: ev.event_id,
          old_event_name: open!.event_name,
          close_time: `${ev.rsvp_window_minutes} minutes after the first new invite is sent`,
          dashboard_url: `${deps.config.appBaseUrl}/events/${ev.event_id}`,
        }),
        priority: "critical",
      });
    } catch (e) {
      await deps.store.log("warn", "upload", `replace notice failed: ${e instanceof Error ? e.message : e}`, undefined, run_id);
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      event_id: ev.event_id,
      run_id,
      dashboard_url: `${deps.config.appBaseUrl}/events/${ev.event_id}`,
      replaced: !!replaceOf,
      warnings,
    },
  };
}
