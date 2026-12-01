import type { EmailRow, EventRow, GuestRow, InboundRow } from "@/lib/db/store";
import { computeFinal } from "@/lib/rules/report";
import type { DietaryItem } from "@/lib/rules/types";

/** Pure view composition, shared by the live dashboard (server) and the in-browser demo. */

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

export function composeEventView(a: {
  run: EventRow;
  guests: GuestRow[];
  emails: EmailRow[];
  inbound: InboundRow[];
  sentToday: number;
  dailyLimit: number;
  nowMs: number;
}): EventView {
  const { run, guests, emails, inbound } = a;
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

  return {
    ok: true,
    event: {
      run_id: run.run_id, event_id: run.event_id, event_name: run.event_name, status: run.status,
      venue_capacity: run.venue_capacity, host_email: run.host_email,
      reminder_gap_minutes: run.reminder_gap_minutes, rsvp_window_minutes: run.rsvp_window_minutes,
      uploaded_at: new Date(run.uploaded_at).toISOString(), t0: iso(run.t0), closes_at: iso(run.closes_at), closed_at: iso(run.closed_at),
      seconds_to_close: run.closes_at === null ? null : Math.max(0, Math.round((run.closes_at - a.nowMs) / 1000)),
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
    quota: { sent_today: a.sentToday, limit: a.dailyLimit, warning: a.sentToday >= a.dailyLimit * 0.8 },
  };
}
