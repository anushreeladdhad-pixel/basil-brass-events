import type { EventRow } from "@/lib/db/store";
import { computeFinal } from "@/lib/rules/report";
import type { DietaryItem } from "@/lib/rules/types";
import type { Deps } from "./deps";
import { tickRun } from "./tick";
import { runInBackground } from "@/lib/background";

export interface GuestView {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  state: string;
  /** Final status once the window has closed, otherwise the projected status if it closed now. */
  status: string;
  seats: number;
  is_final: boolean;
  party_size: number | null;
  dietary: DietaryItem[];
  reminder_count: number;
  reason: string;
  email_bounced: boolean;
}
export interface EmailView {
  ts: string;
  direction: "out";
  kind: string;
  to: string;
  guest_id: string | null;
  subject: string;
  body: string;
  status: string;
  attempts: number;
  error: string | null;
}
export interface InboundView {
  ts: string;
  direction: "in";
  from: string;
  guest_id: string | null;
  subject: string;
  text: string;
  status: string;
  ignore_reason: string | null;
  parse_source: string | null;
  parse_result: unknown;
}
export interface EventView {
  ok: true;
  event: {
    run_id: string;
    event_id: string;
    event_name: string;
    status: string;
    venue_capacity: number;
    host_email: string;
    reminder_gap_minutes: number;
    rsvp_window_minutes: number;
    uploaded_at: string;
    t0: string | null;
    closes_at: string | null;
    closed_at: string | null;
    seconds_to_close: number | null;
    warnings: string[];
    replaces: string | null;
    replaced_by: string | null;
  };
  totals: { attending_seats: number; waitlisted: number; declined: number; no_reply: number; pending: number };
  guests: GuestView[];
  emails: EmailView[];
  inbound: InboundView[];
  quota: { sent_today: number; limit: number; warning: boolean };
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export async function buildEventView(deps: Deps, run: EventRow): Promise<EventView> {
  const [guests, emails, inbound, used] = await Promise.all([
    deps.store.listGuests(run.run_id),
    deps.store.listEmails(run.run_id),
    deps.store.listInbound(run.run_id),
    deps.store.sentToday(deps.now()),
  ]);
  const projected = new Map(computeFinal(guests, run.venue_capacity).map((r) => [r.guest_id, r]));
  const isFinal = run.status === "closed" || run.status === "closing";
  const idOf = new Map(guests.map((g) => [g.row_id, g.guest_id]));

  const gv: GuestView[] = guests.map((g) => {
    const p = projected.get(g.guest_id)!;
    const status = isFinal && g.final_status ? g.final_status : p.status;
    const seats = isFinal && g.final_seats !== null ? g.final_seats : p.seats;
    return {
      guest_id: g.guest_id, name: g.name, email: g.email, vip: g.vip, state: g.state,
      status, seats, is_final: isFinal, party_size: g.party_size, dietary: g.dietary,
      reminder_count: g.reminder_count, reason: g.reason, email_bounced: g.email_bounced,
    };
  });

  const count = (s: string) => gv.filter((g) => g.status === s).length;
  const totals = {
    attending_seats: gv.reduce((n, g) => n + (g.status === "ATTENDING" ? g.seats : 0), 0),
    waitlisted: count("WAITLISTED"),
    declined: count("DECLINED"),
    no_reply: count("NO_REPLY"),
    pending: gv.filter((g) => g.state === "NOT_INVITED" || g.state === "INVITED" || g.state === "CLARIFYING").length,
  };

  const now = deps.now();
  return {
    ok: true,
    event: {
      run_id: run.run_id, event_id: run.event_id, event_name: run.event_name, status: run.status,
      venue_capacity: run.venue_capacity, host_email: run.host_email,
      reminder_gap_minutes: run.reminder_gap_minutes, rsvp_window_minutes: run.rsvp_window_minutes,
      uploaded_at: new Date(run.uploaded_at).toISOString(), t0: iso(run.t0), closes_at: iso(run.closes_at), closed_at: iso(run.closed_at),
      seconds_to_close: run.closes_at === null ? null : Math.max(0, Math.round((run.closes_at - now) / 1000)),
      warnings: run.warnings, replaces: run.replaces, replaced_by: run.replaced_by,
    },
    totals,
    guests: gv,
    emails: emails.slice(-500).map((e) => ({
      ts: new Date(e.sent_at ?? e.created_at).toISOString(), direction: "out", kind: e.kind, to: e.recipient,
      guest_id: e.guest_row_id ? idOf.get(e.guest_row_id) ?? null : null,
      subject: e.subject, body: e.body, status: e.status, attempts: e.attempts, error: e.error,
    })),
    inbound: inbound.slice(-500).map((m) => ({
      ts: new Date(m.received_at).toISOString(), direction: "in", from: m.from_email,
      guest_id: m.guest_row_id ? idOf.get(m.guest_row_id) ?? null : null,
      subject: m.subject, text: (m.clean_text ?? m.raw_text).slice(0, 600), status: m.status,
      ignore_reason: m.ignore_reason, parse_source: m.parse_source, parse_result: m.parse_result,
    })),
    quota: { sent_today: used, limit: deps.config.dailyLimit, warning: used >= deps.config.dailyLimit * 0.8 },
  };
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
