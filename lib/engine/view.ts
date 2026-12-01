import type { EventRow } from "@/lib/db/store";
import { composeEventView, type EventView } from "./compose";
import type { Deps } from "./deps";
import { tickRun } from "./tick";
import { runInBackground } from "@/lib/background";

export type { EventView, GuestView, EmailView, InboundView } from "./compose";

export async function buildEventView(deps: Deps, run: EventRow): Promise<EventView> {
  const [guests, emails, inbound, used] = await Promise.all([
    deps.store.listGuests(run.run_id),
    deps.store.listEmails(run.run_id),
    deps.store.listInbound(run.run_id),
    deps.store.sentToday(deps.now()),
  ]);
  return composeEventView({ run, guests, emails, inbound, sentToday: used, dailyLimit: deps.config.dailyLimit, nowMs: deps.now() });
}

/** Resolve the run for a sheet event_id (newest) or an explicit run uuid; null if not found. */
export async function resolveRun(deps: Deps, eventId: string, runId?: string | null): Promise<EventRow | null> {
  if (runId) {
    const r = await deps.store.getRun(runId).catch(() => null);
    return r && r.event_id === eventId ? r : null;
  }
  return deps.store.findEvent(eventId);
}

const lastLazy = new Map<string, number>();
export const LAZY_TICK_MIN_MS = 20_000;

/** FR-43: throttled background tick on page/API loads. Never throws and never delays the response. */
export function maybeLazyTick(deps: Deps, run: EventRow): boolean {
  if (run.status !== "active" && run.status !== "closing") return false;
  const now = deps.now();
  const last = lastLazy.get(run.run_id) ?? 0;
  if (now - last < LAZY_TICK_MIN_MS) return false;
  lastLazy.set(run.run_id, now);
  runInBackground(() => tickRun(deps, run.run_id));
  return true;
}
