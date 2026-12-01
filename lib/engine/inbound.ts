import type { EventRow, GuestRow, InboundRow } from "@/lib/db/store";
import * as T from "@/lib/email/templates";
import { isAutoReply, type InboundMsg } from "@/lib/email/inbound";
import { parseReply } from "@/lib/parse";
import { computeFinal } from "@/lib/rules/report";
import { applyReply } from "@/lib/rules/stateMachine";
import type { ParsedReply } from "@/lib/rules/types";
import { formatIst } from "@/lib/time";
import type { Deps } from "./deps";
import { sendMail } from "./send";
import { patchGuest } from "./patch";

export type InboundResult = "processed" | "ignored" | "duplicate";
export const CLOSED_LOOKBACK_MS = 7 * 24 * 60 * 60_000;

const evTag = (subject: string) => [...subject.matchAll(/\[([A-Za-z0-9_-]{1,40})\]/g)].map((m) => m[1]);

/** Webhook entry: store once (dedupe, FR-16), then process. */
export async function receiveInbound(deps: Deps, msg: InboundMsg): Promise<{ result: InboundResult; reason?: string }> {
  const { row, inserted } = await deps.store.insertInbound({
    provider_message_id: msg.provider_message_id,
    webhook_event_id: msg.webhook_event_id,
    thread_id: msg.thread_id,
    from_email: msg.from_email,
    subject: msg.subject,
    raw_text: msg.text,
    headers: msg.headers,
    received_at: msg.received_at,
  });
  if (!inserted) return { result: "duplicate" };
  return processStored(deps, row, msg);
}

/** Process every pending inbound row (called by the tick; recovers from crashes/missed processing). */
export async function drainPending(deps: Deps, limit = 50): Promise<number> {
  const pending = await deps.store.listPendingInbound(limit);
  let n = 0;
  for (const row of pending) {
    try {
      await processStored(deps, row);
      n++;
    } catch (e) {
      await deps.store.updateInbound(row.id, { status: "error", ignore_reason: `processing_error: ${e instanceof Error ? e.message : e}`.slice(0, 300) });
      await deps.store.log("error", "inbound.drain", `processing failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  return n;
}

async function ignore(deps: Deps, row: InboundRow, reason: string, extra: { run_id?: string; guest_row_id?: string } = {}) {
  await deps.store.updateInbound(row.id, { status: "ignored", ignore_reason: reason, run_id: extra.run_id ?? null, guest_row_id: extra.guest_row_id ?? null });
  return { result: "ignored" as const, reason };
}

export async function processStored(deps: Deps, row: InboundRow, msg?: InboundMsg): Promise<{ result: InboundResult; reason?: string }> {
  const from = row.from_email;
  const headers = row.headers;

  // FR-18: automatic mail and our own mail are logged and ignored.
  if (isAutoReply(headers, from, row.subject)) {
    // Attach to the event when the sender is on exactly one open list, so the dashboard inbox log shows it.
    const known = (await deps.store.findGuestsByEmail(from, deps.now() - CLOSED_LOOKBACK_MS)).filter((c) => c.run.status === "active" || c.run.status === "closing");
    return ignore(deps, row, "auto_reply", known.length === 1 ? { run_id: known[0].run.run_id, guest_row_id: known[0].guest.row_id } : {});
  }
  if (deps.inbox && from === deps.inbox.toLowerCase()) return ignore(deps, row, "self");

  // FR-17: match by sender, then [EV-ID] / thread.
  let cands = await deps.store.findGuestsByEmail(from, deps.now() - CLOSED_LOOKBACK_MS);
  if (!cands.length) return ignore(deps, row, "unknown_sender");
  const open = cands.filter((c) => c.run.status === "active" || c.run.status === "closing");
  if (open.length) cands = open;
  if (cands.length > 1) {
    const tags = evTag(row.subject);
    let narrowed = cands.filter((c) => tags.includes(c.run.event_id));
    if (narrowed.length !== 1) {
      const ids = [msg?.in_reply_to, ...(msg?.references ?? []), row.thread_id ?? ""].filter(Boolean) as string[];
      const out = await deps.store.findEmailByProviderIds(ids);
      if (out?.run_id) narrowed = cands.filter((c) => c.run.run_id === out.run_id);
    }
    if (narrowed.length !== 1) return ignore(deps, row, "ambiguous");
    cands = narrowed;
  }
  const { run } = cands[0];
  let guest = cands[0].guest;
  const ids = { run_id: run.run_id, guest_row_id: guest.row_id };

  if (run.status === "superseded") return ignore(deps, row, "event_superseded", ids);

  // FR-18a / FR-20: replies after the window closed.
  const closesAt = run.closes_at;
  const late = run.status !== "active" || (closesAt !== null && row.received_at > closesAt);
  if (late) return handleLate(deps, row, run, guest);

  if (guest.state === "OPTED_OUT") return ignore(deps, row, "opted_out", ids);

  // Parse (Gemini -> fallback -> guards).
  const text = msg?.text ?? row.raw_text;
  const { parsed, source, clean_text } = await parseReply(text, msg?.extracted_text, { eventName: run.event_name, gemini: deps.gemini });

  // Apply the state machine, retrying on optimistic-lock conflicts.
  let outcome = applyReply(guest, parsed, row.received_at, { ackDeclines: deps.config.ackDeclines });
  const ok = await patchGuest(deps, guest, (cur) => {
    guest = cur;
    outcome = applyReply(cur, parsed, row.received_at, { ackDeclines: deps.config.ackDeclines });
    const g = outcome.guest;
    return {
      state: g.state,
      party_size: g.party_size,
      dietary: g.dietary,
      seat_rank_ts: g.seat_rank_ts,
      clarification_sent: g.clarification_sent,
      decline_ack_sent: g.decline_ack_sent,
      reply_mail_count: g.reply_mail_count,
      reply_count: cur.reply_count + 1,
      first_reply_at: cur.first_reply_at ?? row.received_at,
      last_reply_at: row.received_at,
      reason: describe(parsed, g, row.received_at),
    };
  });
  if (!ok) {
    await deps.store.updateInbound(row.id, { status: "error", ignore_reason: "guest_update_conflict", ...ids });
    throw new Error("guest update conflict");
  }

  // Responses (FR-29..33). Idempotent per inbound message, so reprocessing never double-sends.
  const base = { event_id: run.event_id, event_name: run.event_name, name: guest.name };
  const closeTime = closesAt ? formatIst(closesAt) : "the RSVP deadline";
  for (const e of outcome.emails) {
    const g = outcome.guest;
    let mail: T.Mail;
    switch (e.kind) {
      case "ack_attending":
        mail = T.ackAttending({ ...base, close_time: closeTime, party_size: g.party_size ?? 1, dietary: g.dietary });
        break;
      case "ack_decline":
        mail = T.ackDecline(base);
        break;
      case "clarification":
        mail = T.clarification({ ...base, close_time: closeTime, reply_snippet: clean_text });
        break;
      case "marked_not_attending":
        mail = T.markedNotAttending({ ...base, close_time: closeTime });
        break;
      case "optout_confirmation":
        mail = T.optoutConfirmation(base);
        break;
      default:
        continue;
    }
    await sendMail(deps, {
      run,
      to: { type: "guest", guest },
      kind: e.kind,
      seq: e.seq,
      mail,
      priority: "response",
      idemKey: `${run.run_id}:${guest.row_id}:${e.kind}:in-${row.id}`,
    });
  }

  await deps.store.updateInbound(row.id, { status: "processed", clean_text, parse_source: source, parse_result: parsed, ...ids });
  return { result: "processed" };
}

function describe(p: ParsedReply, g: Pick<GuestRow, "state" | "party_size">, at: number): string {
  const when = formatIst(at).replace(/, \d+ \w+ \d{4} IST$/, " IST");
  switch (g.state) {
    case "ATTENDING":
      return `Replied yes, party of ${g.party_size} at ${when}`;
    case "DECLINED":
      return `Replied no at ${when}`;
    case "OPTED_OUT":
      return `Asked not to be emailed at ${when}`;
    case "CLARIFYING":
      return `Unclear reply at ${when}; clarification sent`;
    case "UNCLEAR_FINAL":
      return `Still unclear after clarification (${p.reason}); counted as not attending`;
    default:
      return `Reply at ${when}`;
  }
}

/** A known guest replied after close: change nothing, send ONE closing notice (FR-18a). */
async function handleLate(deps: Deps, row: InboundRow, run: EventRow, guest: GuestRow) {
  const ids = { run_id: run.run_id, guest_row_id: guest.row_id };
  if (guest.state === "OPTED_OUT" || guest.closed_notice_sent || guest.reply_mail_count >= 10) return ignore(deps, row, "after_close", ids);

  const all = await deps.store.listGuests(run.run_id);
  const fin = computeFinal(all, run.venue_capacity).find((r) => r.guest_id === guest.guest_id);
  const final: T.LateStatus =
    fin?.status === "ATTENDING" ? { status: "ATTENDING", n: fin.seats } : fin?.status === "WAITLISTED" ? { status: "WAITLISTED" } : fin?.status === "DECLINED" ? { status: "DECLINED" } : { status: "NO_REPLY" };
  const mail = T.closedNotice({
    event_id: run.event_id,
    event_name: run.event_name,
    name: guest.name,
    close_time: run.closes_at ? formatIst(run.closes_at) : "the deadline",
    final,
  });
  const out = await sendMail(deps, { run, to: { type: "guest", guest }, kind: "closed_notice", seq: 1, mail, priority: "response" });
  if (out === "sent" || out === "duplicate") await patchGuest(deps, guest, () => ({ closed_notice_sent: true }));
  return ignore(deps, row, "after_close", ids);
}

/** message.bounced: record on the guest; never changes status (FR-18). */
export async function handleBounce(deps: Deps, recipients: string[]): Promise<number> {
  let n = 0;
  for (const r of recipients) n += await deps.store.markBounced(r);
  return n;
}
