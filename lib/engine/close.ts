import { MAX_ATTEMPTS, type EventRow, type GuestRow } from "@/lib/db/store";
import * as T from "@/lib/email/templates";
import { computeFinal, formatReport, type FinalRow } from "@/lib/rules/report";
import { formatIst } from "@/lib/time";
import type { Deps } from "./deps";
import { drainPending } from "./inbound";
import { patchGuest } from "./patch";
import { sendMail } from "./send";

/** After this long past close we send the Final headcount even if an escalation could not be delivered. */
export const ESCALATION_GRACE_MS = 60 * 60_000;

export type CloseStage = "waiting_escalations" | "closed" | "final_pending";

/**
 * Closing a window (PRD FR-35). Order: drain inbound -> seat + persist -> escalations ->
 * waitlist notices -> Final headcount. Every step is idempotent (email idem keys, deterministic
 * seating from frozen guest states), so a crashed or repeated close resumes without duplicates.
 * The caller holds the event lock.
 */
export async function closeRun(deps: Deps, run0: EventRow): Promise<CloseStage> {
  let run = run0;

  if (run.status === "active") {
    // Replies stamped before closes_at but not yet processed still count (FR-20). Drain, THEN freeze.
    await drainPending(deps);
    await deps.store.setRunStatus(run.run_id, "closing");
    run = { ...run, status: "closing" };
  }
  const closesAt = run.closes_at ?? deps.now();
  const closeTime = formatIst(closesAt);

  // (b) seat and PERSIST before any mail goes out.
  const guests = await deps.store.listGuests(run.run_id);
  const rows = computeFinal(guests, run.venue_capacity);
  const byId = new Map(rows.map((r) => [r.guest_id, r]));
  for (const g of guests) {
    const r = byId.get(g.guest_id)!;
    if (g.final_status !== r.status || g.final_seats !== r.seats) {
      await patchGuest(deps, g, () => ({ final_status: r.status, final_seats: r.seats }));
    }
  }
  const row = (g: GuestRow) => byId.get(g.guest_id) as FinalRow;

  // (c) one escalation per silent VIP, sheet order, before the Final headcount.
  let settled = true;
  for (const g of guests) {
    if (!row(g).silentVip) continue;
    const mail = T.escalation({
      event_id: run.event_id,
      event_name: run.event_name,
      guest_id: g.guest_id,
      guest_name: g.name,
      guest_email: g.email,
      invited_at: g.invited_at ? formatIst(g.invited_at) : "not sent (no invite went out)",
      reminder_count: g.reminder_count,
      close_time: closeTime,
      bounced: g.email_bounced,
    });
    await sendMail(deps, {
      run,
      to: { type: "host", email: run.host_email },
      kind: "escalation",
      seq: 1,
      mail,
      priority: "critical",
      idemKey: `${run.run_id}:${g.row_id}:escalation:1`,
    });
  }
  const escalations = (await deps.store.listEmails(run.run_id)).filter((e) => e.kind === "escalation");
  for (const e of escalations) {
    const done = e.status === "sent" || e.status === "suppressed" || (e.status === "failed" && e.attempts >= MAX_ATTEMPTS);
    if (!done) settled = false;
  }
  if (!settled && deps.now() < closesAt + ESCALATION_GRACE_MS) return "waiting_escalations";

  // (d) waitlist notices (best effort: failures are retried by the sweeper and never hold back the report).
  for (const g of guests) {
    if (row(g).status !== "WAITLISTED") continue;
    await sendMail(deps, {
      run,
      to: { type: "guest", guest: g },
      kind: "waitlist",
      seq: 1,
      mail: T.waitlist({ event_id: run.event_id, event_name: run.event_name, name: g.name, capacity: run.venue_capacity, n: g.party_size ?? 1 }),
      priority: "response",
    });
  }

  // (e) the one Final headcount, to the host only.
  const out = await sendMail(deps, {
    run,
    to: { type: "host", email: run.host_email },
    kind: "final_headcount",
    seq: 1,
    mail: T.finalHeadcount({ event_id: run.event_id, report: formatReport(rows) }),
    priority: "critical",
  });
  if (out === "sent" || out === "duplicate") {
    await deps.store.setRunStatus(run.run_id, "closed", deps.now());
    return "closed";
  }
  return "final_pending";
}
