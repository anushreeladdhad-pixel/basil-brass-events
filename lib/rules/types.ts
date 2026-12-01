export type RsvpState =
  | "NOT_INVITED"
  | "INVITED"
  | "CLARIFYING"
  | "ATTENDING"
  | "DECLINED"
  | "OPTED_OUT"
  | "UNCLEAR_FINAL";

export type FinalStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";
export type Intent = "attending" | "declined" | "unclear" | "opt_out";

export interface DietaryItem {
  label: string;
  count: number;
}

/** Output of the reply parser (PRD §8.2). */
export interface ParsedReply {
  intent: Intent;
  plus_ones: number | null;
  dietary: DietaryItem[];
  confidence: number;
  reason: string;
}

export type EmailKind =
  | "invite"
  | "reminder"
  | "clarification"
  | "ack_attending"
  | "ack_decline"
  | "marked_not_attending"
  | "optout_confirmation"
  | "closed_notice"
  | "waitlist"
  | "escalation"
  | "final_headcount"
  | "upload_error"
  | "replace_notice";

export interface GuestRec {
  guest_id: string;
  sheet_order: number;
  vip: boolean;
  state: RsvpState;
  party_size: number | null;
  dietary: DietaryItem[];
  /** ms epoch of the reply that put the guest into ATTENDING (FR-26). */
  seat_rank_ts: number | null;
  reminder_count: number;
  clarification_sent: boolean;
  decline_ack_sent: boolean;
  /** Reply-triggered emails already sent (loop guard, FR-33). */
  reply_mail_count: number;
}

export interface EventTiming {
  t0: number; // ms epoch
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
}

export const closesAtMs = (e: EventTiming) => e.t0 + e.rsvp_window_minutes * 60_000;
