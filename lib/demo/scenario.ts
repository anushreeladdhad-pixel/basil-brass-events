import type { EmailRow, EventRow, GuestRow, InboundRow } from "@/lib/db/store";
import * as T from "@/lib/email/templates";
import { composeEventView, type EventView } from "@/lib/engine/compose";
import { parseReply } from "@/lib/parse";
import { reminderDue } from "@/lib/rules/reminders";
import { computeFinal, formatReport } from "@/lib/rules/report";
import { applyReply } from "@/lib/rules/stateMachine";
import type { EmailKind, ParsedReply } from "@/lib/rules/types";
import { formatIst } from "@/lib/time";

/**
 * In-browser demo: replays a scripted event through the REAL rules engine, reply parser and email templates.
 * No network, no database, no email: purely a simulation for trying the product.
 *
 * Time: 1 demo second = 4 simulated seconds, so the 3-minute RSVP window plays out in 45 demo seconds.
 */
export const K = 4;
export const BASE = Date.UTC(2026, 11, 1, 12, 30, 0); // 6:00 pm IST
export const simMs = (t: number) => BASE + t * K * 1000;

const EVENT_ID = "DEMO-01";
const EVENT_NAME = "Annual Client Dinner";
const HOST = "host@example.com";
const CAPACITY = 8;
const GAP_MIN = 1;
const WINDOW_MIN = 3;

export interface DemoFrame {
  t: number;
  caption: string;
  view: EventView;
}
export interface Demo {
  frames: DemoFrame[];
  duration: number;
  expectedReport: string;
}

const PEOPLE: [string, boolean][] = [
  ["Neha Joshi", false], ["Meera Kapoor", true], ["Raj Mehta", false], ["Asha Rao", false],
  ["Priya Nair", false], ["Karan Malhotra", false], ["Divya Iyer", false], ["Sameer Khan", false],
  ["Vikram Shah", true], ["Anita Desai", false], ["Rohan Verma", false], ["Tara Menon", false],
];
const gid = (n: number) => `G${String(n).padStart(3, "0")}`;
const first = (n: number) => PEOPLE[n - 1][0].split(" ")[0];

type Step =
  | { t: number; kind: "reply"; n: number; text: string }
  | { t: number; kind: "auto"; n: number; text: string }
  | { t: number; kind: "reminders" }
  | { t: number; kind: "late"; n: number; text: string };

const REPLIES: Step[] = [
  { t: 5.0, kind: "reply", n: 1, text: "yes +1, both veg" },
  { t: 6.5, kind: "reply", n: 3, text: "can't make it, sorry" },
  { t: 8.0, kind: "reply", n: 4, text: "maybe" },
  { t: 9.5, kind: "reply", n: 6, text: "yes! +2, one is vegan and one has a nut allergy" },
  { t: 11.0, kind: "reply", n: 7, text: "pls remove me from this list" },
  { t: 12.5, kind: "reply", n: 8, text: "haan bhai aa jaunga, meri wife bhi aayegi, hum dono jain hain" },
  { t: 13.5, kind: "reply", n: 10, text: "count me in" },
  { t: 14.2, kind: "reply", n: 5, text: "will confirm tomorrow" },
  { t: 14.8, kind: "reply", n: 11, text: "maybe" },
  { t: 15.4, kind: "auto", n: 12, text: "I am out of office until Monday." },
  { t: 16.0, kind: "reminders" },
  { t: 19.0, kind: "reply", n: 5, text: "still not sure, sorry" },
  { t: 22.0, kind: "reply", n: 11, text: "ok yes, +1" },
  { t: 25.0, kind: "reply", n: 2, text: "yes +3" },
  { t: 31.0, kind: "reminders" },
  { t: 53.0, kind: "late", n: 12, text: "yes! sorry for the delay" },
];

const REPLY_SUBJECT = `Re: [${EVENT_ID}] Invitation: ${EVENT_NAME} — please RSVP`;

export const TRY_EXAMPLES = [
  "me and my wife, both veg",
  "can't make it, sorry",
  "maybe",
  "pls remove me from this list",
  "yes! +2, one is vegan and one has a nut allergy",
  "haan bhai aa jaunga, meri wife bhi aayegi, hum dono jain hain",
  "Bringing family",
];

export async function buildDemo(): Promise<Demo> {
  // The REAL parser (regex path: no network in the browser) for every scripted reply.
  const parsed = new Map<string, ParsedReply>();
  for (const s of REPLIES) {
    if (s.kind === "reply" && !parsed.has(s.text)) parsed.set(s.text, (await parseReply(s.text, undefined, { eventName: EVENT_NAME })).parsed);
  }

  let emailSeq = 0;
  let inboundSeq = 0;
  const t0 = simMs(1);
  const run: EventRow = {
    run_id: "demo", event_id: EVENT_ID, event_name: EVENT_NAME, venue_capacity: CAPACITY, host_email: HOST,
    reminder_gap_minutes: GAP_MIN, rsvp_window_minutes: WINDOW_MIN, status: "active", uploaded_at: simMs(0),
    t0: null, closes_at: null, closed_at: null, warnings: ["Demo data: nothing here is real and no email is sent."], replaces: null, replaced_by: null,
  };
  const guests: GuestRow[] = PEOPLE.map(([name, vip], i) => ({
    row_id: `row${i + 1}`, run_id: "demo", guest_id: gid(i + 1), sheet_order: i + 1, vip, name,
    email: `${name.toLowerCase().replace(/\s+/g, ".")}@example.com`, state: "NOT_INVITED", party_size: null, dietary: [],
    seat_rank_ts: null, reminder_count: 0, clarification_sent: false, decline_ack_sent: false, reply_mail_count: 0,
    invited_at: null, reply_count: 0, first_reply_at: null, last_reply_at: null, reason: "", final_status: null,
    final_seats: null, email_bounced: false, closed_notice_sent: false, version: 0,
  }));
  const emails: EmailRow[] = [];
  const inbound: InboundRow[] = [];
  const frames: DemoFrame[] = [];
  const closeTime = () => formatIst((run.closes_at ?? t0 + WINDOW_MIN * 60_000));

  const snap = (t: number, caption: string) =>
    frames.push({ t, caption, view: composeEventView({ run, guests: [...guests], emails: [...emails], inbound: [...inbound], sentToday: emails.length, dailyLimit: 100, nowMs: simMs(t) }) });

  const sendMail = (t: number, to: string, guest: GuestRow | null, kind: EmailKind, mail: T.Mail) => {
    emails.push({
      id: `e${++emailSeq}`, run_id: "demo", guest_row_id: guest?.row_id ?? null, recipient: to, kind, seq: 1, idem_key: `demo-${emailSeq}`,
      subject: mail.subject, body: mail.body, status: "sent", attempts: 1, next_attempt_at: 0, lease_until: null,
      provider_message_id: `m${emailSeq}`, provider_thread_id: null, error: null, created_at: simMs(t), sent_at: simMs(t),
    });
  };
  const addInbound = (t: number, g: GuestRow, text: string, status: InboundRow["status"], extra: Partial<InboundRow> = {}) => {
    inbound.push({
      id: `i${++inboundSeq}`, provider_message_id: `in${inboundSeq}`, webhook_event_id: null, thread_id: null, run_id: "demo",
      guest_row_id: g.row_id, from_email: g.email, subject: REPLY_SUBJECT, raw_text: text, clean_text: text, headers: {},
      received_at: simMs(t), status, ignore_reason: null, parse_source: null, parse_result: null, created_at: simMs(t), ...extra,
    });
  };
  const base = (g: GuestRow) => ({ event_id: EVENT_ID, event_name: EVENT_NAME, name: g.name });
  const describe = (g: GuestRow, t: number) => {
    const when = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(new Date(simMs(t))).toLowerCase() + " IST";
    return g.state === "ATTENDING" ? `Replied yes, party of ${g.party_size} at ${when}`
      : g.state === "DECLINED" ? `Replied no at ${when}`
      : g.state === "OPTED_OUT" ? `Asked not to be emailed at ${when}`
      : g.state === "CLARIFYING" ? `Unclear reply at ${when}; clarification sent`
      : g.state === "UNCLEAR_FINAL" ? "Still unclear after clarification; counted as not attending" : `Reply at ${when}`;
  };

  // ---- 0. upload
  snap(0, "The host uploads the guest list (a valid file: nothing is sent to anyone yet)");

  // ---- 1. invites
  run.t0 = t0;
  run.closes_at = t0 + WINDOW_MIN * 60_000;
  guests.forEach((g, i) => {
    const t = 1 + i * 0.22;
    sendMail(t, g.email, g, "invite", T.invite({ ...base(g), close_time: closeTime() }));
    g.state = "INVITED";
    g.invited_at = simMs(t);
    snap(t, i === 0 ? "Every guest gets one invite; the RSVP window starts" : i === guests.length - 1 ? "All 12 invites are out" : `Invite sent to ${first(i + 1)}`);
  });

  // ---- 2. replies and reminders, in time order
  for (const s of REPLIES) {
    if (s.kind === "late") continue; // replayed after the close below
    if (s.kind === "reminders") {
      const timing = { t0, reminder_gap_minutes: GAP_MIN, rsvp_window_minutes: WINDOW_MIN };
      let n = 0;
      let lastK = 1;
      for (const g of guests) {
        const k = reminderDue(g, timing, simMs(s.t));
        if (k) {
          lastK = k;
          sendMail(s.t, g.email, g, "reminder", T.reminder({ ...base(g), close_time: closeTime(), n: k }));
          g.reminder_count = k;
          n++;
        }
      }
      snap(s.t, `Reminder ${lastK} of 2 goes ONLY to the ${n} guests who haven't replied`);
      continue;
    }
    const g = guests[s.n - 1];
    if (s.kind === "auto") {
      addInbound(s.t, g, s.text, "ignored", { ignore_reason: "auto_reply", headers: { "auto-submitted": "auto-replied" } });
      snap(s.t, `${first(s.n)}'s out-of-office reply is logged and ignored`);
      continue;
    }
    const p = parsed.get(s.text)!;
    const out = applyReply(g, p, simMs(s.t), { ackDeclines: true });
    Object.assign(g, {
      state: out.guest.state, party_size: out.guest.party_size, dietary: out.guest.dietary, seat_rank_ts: out.guest.seat_rank_ts,
      clarification_sent: out.guest.clarification_sent, decline_ack_sent: out.guest.decline_ack_sent, reply_mail_count: out.guest.reply_mail_count,
      reply_count: g.reply_count + 1, first_reply_at: g.first_reply_at ?? simMs(s.t), last_reply_at: simMs(s.t),
    });
    g.reason = describe(g, s.t);
    addInbound(s.t, g, s.text, "processed", { parse_source: "rules", parse_result: p });
    for (const e of out.emails) {
      const m =
        e.kind === "ack_attending" ? T.ackAttending({ ...base(g), close_time: closeTime(), party_size: g.party_size ?? 1, dietary: g.dietary })
        : e.kind === "ack_decline" ? T.ackDecline(base(g))
        : e.kind === "clarification" ? T.clarification({ ...base(g), close_time: closeTime(), reply_snippet: s.text })
        : e.kind === "marked_not_attending" ? T.markedNotAttending({ ...base(g), close_time: closeTime() })
        : e.kind === "optout_confirmation" ? T.optoutConfirmation(base(g))
        : null;
      if (m) sendMail(s.t, g.email, g, e.kind, m);
    }
    snap(s.t, `${first(s.n)} replies “${s.text.length > 46 ? s.text.slice(0, 44) + "…" : s.text}” → ${g.state.replace("_", " ").toLowerCase()}`);
  }
  frames.sort((a, b) => a.t - b.t);

  // ---- 3. the window closes at t0 + window (demo second 46)
  const tc = 1 + (WINDOW_MIN * 60) / K;
  run.status = "closing";
  const rows = computeFinal(guests, CAPACITY);
  for (const g of guests) {
    const r = rows.find((x) => x.guest_id === g.guest_id)!;
    g.final_status = r.status;
    g.final_seats = r.seats;
  }
  snap(tc, "The window closes: VIPs are seated first, then everyone else in reply order. Groups are never split");
  for (const r of rows.filter((x) => x.silentVip)) {
    const g = guests.find((x) => x.guest_id === r.guest_id)!;
    sendMail(tc + 1, HOST, null, "escalation", T.escalation({
      event_id: EVENT_ID, event_name: EVENT_NAME, guest_id: g.guest_id, guest_name: g.name, guest_email: g.email,
      invited_at: g.invited_at ? formatIst(g.invited_at) : "—", reminder_count: g.reminder_count, close_time: closeTime(), bounced: false,
    }));
    snap(tc + 1, `VIP ${g.name} never replied: the host is told straight away (ESCALATION [${g.guest_id}])`);
  }
  rows.filter((x) => x.status === "WAITLISTED").forEach((r, i) => {
    const g = guests.find((x) => x.guest_id === r.guest_id)!;
    sendMail(tc + 2.2 + i * 0.25, g.email, g, "waitlist", T.waitlist({ ...base(g), capacity: CAPACITY, n: g.party_size ?? 1 }));
  });
  snap(tc + 3, "Guests who didn't fit are clearly told they're on the waitlist");
  const report = formatReport(rows);
  sendMail(tc + 4.2, HOST, null, "final_headcount", T.finalHeadcount({ event_id: EVENT_ID, report }));
  run.status = "closed";
  run.closed_at = simMs(tc + 4.2);
  snap(tc + 4.2, "The host receives ONE final headcount, in the exact format");

  // ---- 4. late reply (appended after close frames)
  const late = REPLIES.find((s) => s.kind === "late") as Extract<Step, { kind: "late" }>;
  const gl = guests[late.n - 1];
  addInbound(late.t, gl, late.text, "ignored", { ignore_reason: "after_close" });
  sendMail(late.t, gl.email, gl, "closed_notice", T.closedNotice({ ...base(gl), close_time: closeTime(), final: { status: "NO_REPLY" } }));
  gl.closed_notice_sent = true;
  snap(late.t, `${first(late.n)} replies after the window closed: nothing changes, one polite notice goes back`);

  return { frames, duration: late.t + 5, expectedReport: report };
}

/** "Try a reply": runs the real parser and state machine on a fresh invited guest. */
export async function tryReply(text: string) {
  const { parsed, source } = await parseReply(text, undefined, { eventName: EVENT_NAME });
  const sample = {
    guest_id: "G999", sheet_order: 1, vip: false, state: "INVITED" as const, party_size: null, dietary: [], seat_rank_ts: null,
    reminder_count: 0, clarification_sent: false, decline_ack_sent: false, reply_mail_count: 0,
  };
  const out = applyReply(sample, parsed, Date.now(), { ackDeclines: true });
  return { parsed, source, state: out.guest.state, party: out.guest.party_size, dietary: out.guest.dietary, emails: out.emails.map((e) => e.kind) };
}

