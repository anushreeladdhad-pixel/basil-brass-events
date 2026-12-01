import { closesAtMs, type EventTiming, type GuestRec } from "./types";

/**
 * FR-12. Returns the reminder number (1 or 2) due for this guest at `now`,
 * or null. At most one per call; never more than 2 in total.
 */
export function reminderDue(guest: GuestRec, ev: EventTiming, nowMs: number): 1 | 2 | null {
  if (guest.state !== "INVITED") return null;
  const k = guest.reminder_count + 1;
  if (k > 2) return null;
  const due = ev.t0 + k * ev.reminder_gap_minutes * 60_000;
  if (nowMs >= due && due < closesAtMs(ev)) return k as 1 | 2;
  return null;
}
