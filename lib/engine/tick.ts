import { randomUUID } from "node:crypto";
import type { EventRow, GuestRow } from "@/lib/db/store";
import * as T from "@/lib/email/templates";
import { reminderDue } from "@/lib/rules/reminders";
import { formatIst } from "@/lib/time";
import type { Deps } from "./deps";
import { closeRun } from "./close";
import { drainPending } from "./inbound";
import { patchGuest } from "./patch";
import { retryDue, sendMail, type SendOutcome } from "./send";

export { patchGuest };

export const TICK_LEASE_MS = 90_000;
export const TICK_BUDGET_MS = 45_000;
const POOL = 5;

export interface TickActions {
  closed: number;
  invites: number;
  reminders: number;
  retries: number;
  deferred: number;
}
export type TickResult = { skipped: "locked" | "not_active" } | { actions: TickActions };

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>, stop: () => boolean) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length && !stop()) await fn(items[i++]);
    }),
  );
}

/** One scheduler pass for one run (PRD s10.2 steps 1,4,5,7). Inbound drain and close arrive in M5/M6. */
export async function tickRun(deps: Deps, run_id: string): Promise<TickResult> {
  const owner = randomUUID();
  const start = deps.now();
  if (!(await deps.store.tryLock(run_id, owner, TICK_LEASE_MS, start))) return { skipped: "locked" };
  const actions: TickActions = { closed: 0, invites: 0, reminders: 0, retries: 0, deferred: 0 };
  try {
    let run = await deps.store.getRun(run_id);
    if (!run || (run.status !== "active" && run.status !== "closing")) return { skipped: "not_active" };
    const stop = () => deps.now() - start > TICK_BUDGET_MS;
    const tally = (o: SendOutcome) => {
      if (o === "deferred") actions.deferred++;
    };

    // Window over (or a close already in progress): close, never invite or remind.
    if (run.status === "closing" || (run.closes_at !== null && deps.now() >= run.closes_at)) {
      if ((await closeRun(deps, run)) === "closed") actions.closed++;
      await deps.store.touchTick(run_id, deps.now());
      return { actions };
    }

    let guests = await deps.store.listGuests(run_id);
    const toInvite = guests.filter((g) => g.state === "NOT_INVITED");
    if (toInvite.length) {
      if (run.t0 === null) run = await deps.store.setT0(run_id, deps.now()); // FR-11
      const r = run as EventRow & { closes_at: number };
      const closeTime = formatIst(r.closes_at);
      await pool(
        toInvite,
        POOL,
        async (g) => {
          const mail = T.invite({
            event_id: r.event_id,
            event_name: r.event_name,
            name: g.name,
            close_time: closeTime,
            replaces: !!r.replaces,
          });
          const out = await sendMail(deps, { run: r, to: { type: "guest", guest: g }, kind: "invite", seq: 1, mail, priority: "invite" });
          tally(out);
          if (out === "sent" || out === "duplicate") {
            const ok = await patchGuest(deps, g, (c) => (c.state === "NOT_INVITED" ? { state: "INVITED", invited_at: deps.now() } : null));
            if (ok && out === "sent") actions.invites++;
          }
        },
        stop,
      );
      guests = await deps.store.listGuests(run_id);
    }

    if (run.t0 !== null && run.closes_at !== null) {
      const r = run as EventRow & { t0: number; closes_at: number };
      const timing = { t0: r.t0, reminder_gap_minutes: r.reminder_gap_minutes, rsvp_window_minutes: r.rsvp_window_minutes };
      const now = deps.now();
      const due = guests.map((g) => ({ g, k: reminderDue(g, timing, now) })).filter((x): x is { g: GuestRow; k: 1 | 2 } => x.k !== null);
      const closeTime = formatIst(r.closes_at);
      await pool(
        due,
        POOL,
        async ({ g, k }) => {
          const mail = T.reminder({ event_id: r.event_id, event_name: r.event_name, name: g.name, close_time: closeTime, n: k });
          const out = await sendMail(deps, { run: r, to: { type: "guest", guest: g }, kind: "reminder", seq: k, mail, priority: "reminder" });
          tally(out);
          if (out === "sent" || out === "duplicate") {
            const ok = await patchGuest(deps, g, (c) => (c.reminder_count < k ? { reminder_count: k } : null));
            if (ok && out === "sent") actions.reminders++;
          }
        },
        stop,
      );
    }
    await deps.store.touchTick(run_id, deps.now());
    return { actions };
  } finally {
    await deps.store.unlock(run_id, owner);
  }
}

/** Runs every open event, then retries due emails. Never throws (errors are logged). */
export async function tickAll(deps: Deps) {
  const summary = { closed: 0, inbound: 0, events: 0, skipped_locked: 0, invites: 0, reminders: 0, retries: 0, deferred: 0, errors: 0 };
  try {
    summary.inbound = await drainPending(deps);
  } catch (e) {
    summary.errors++;
    await deps.store.log("error", "tick", `drainPending failed: ${e instanceof Error ? e.message : e}`);
  }
  let runs: EventRow[] = [];
  try {
    runs = await deps.store.listOpenRuns();
  } catch (e) {
    summary.errors++;
    await deps.store.log("error", "tick", `listOpenRuns failed: ${e instanceof Error ? e.message : e}`);
    return summary;
  }
  for (const r of runs) {
    try {
      const res = await tickRun(deps, r.run_id);
      if ("skipped" in res) {
        if (res.skipped === "locked") summary.skipped_locked++;
        continue;
      }
      summary.events++;
      summary.closed += res.actions.closed;
      summary.invites += res.actions.invites;
      summary.reminders += res.actions.reminders;
      summary.deferred += res.actions.deferred;
    } catch (e) {
      summary.errors++;
      await deps.store.log("error", "tick", `tickRun failed: ${e instanceof Error ? e.message : e}`, undefined, r.run_id);
    }
  }
  try {
    summary.retries = await retryDue(deps);
  } catch (e) {
    summary.errors++;
    await deps.store.log("error", "tick", `retryDue failed: ${e instanceof Error ? e.message : e}`);
  }
  return summary;
}
