import { mergeDietary } from "./dietary";
import type { EmailKind, GuestRec, ParsedReply } from "./types";

export interface ReplyOutcome {
  guest: GuestRec;
  /** Emails to send as a consequence, in order (PRD §4.2). */
  emails: { kind: EmailKind; seq: number }[];
}

export const MAX_REPLY_MAILS = 10; // FR-33

/**
 * Apply one accepted reply (received before close) to a guest.
 * Pure: no I/O, no clock. `receivedAtMs` is the provider timestamp.
 * Covers transitions T4–T13 (PRD §4.2).
 */
export function applyReply(
  prev: GuestRec,
  parsed: ParsedReply,
  receivedAtMs: number,
  opts: { ackDeclines: boolean },
): ReplyOutcome {
  const g: GuestRec = { ...prev, dietary: [...prev.dietary] };
  const emails: ReplyOutcome["emails"] = [];
  const send = (kind: EmailKind, seq = 1) => {
    if (g.reply_mail_count < MAX_REPLY_MAILS) {
      emails.push({ kind, seq });
      g.reply_mail_count += 1;
    }
  };

  // T13: opted-out is terminal; log only.
  if (prev.state === "OPTED_OUT") return { guest: g, emails: [] };

  switch (parsed.intent) {
    case "opt_out": {
      // T8
      g.state = "OPTED_OUT";
      g.party_size = null;
      g.dietary = [];
      g.seat_rank_ts = null;
      send("optout_confirmation");
      break;
    }
    case "attending": {
      // T4 / T5
      const party = 1 + Math.max(0, parsed.plus_ones ?? 0);
      if (prev.state !== "ATTENDING") g.seat_rank_ts = receivedAtMs;
      g.state = "ATTENDING";
      g.party_size = party;
      g.dietary = mergeDietary(parsed.dietary, party);
      send("ack_attending", g.reply_mail_count + 1);
      break;
    }
    case "declined": {
      // T6 / T7
      const wasDeclined = prev.state === "DECLINED";
      g.state = "DECLINED";
      g.party_size = null;
      g.dietary = [];
      g.seat_rank_ts = null;
      if (!wasDeclined && opts.ackDeclines && !g.decline_ack_sent) {
        g.decline_ack_sent = true;
        send("ack_decline");
      }
      break;
    }
    case "unclear": {
      switch (prev.state) {
        case "NOT_INVITED":
        case "INVITED": // T9
          g.state = "CLARIFYING";
          if (!g.clarification_sent) {
            g.clarification_sent = true;
            send("clarification");
          }
          break;
        case "CLARIFYING": // T10
          g.state = "UNCLEAR_FINAL";
          send("marked_not_attending");
          break;
        case "ATTENDING": // T12: keep status, re-confirm
          send("ack_attending", g.reply_mail_count + 1);
          break;
        default: // DECLINED / UNCLEAR_FINAL: no mail
          break;
      }
      break;
    }
  }
  return { guest: g, emails };
}
