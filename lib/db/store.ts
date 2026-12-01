import type { DietaryItem, EmailKind, GuestRec, RsvpState } from "@/lib/rules/types";

export type RunStatus = "active" | "closing" | "closed" | "superseded";

export interface EventRow {
  run_id: string;
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
  status: RunStatus;
  uploaded_at: number; // ms
  t0: number | null;
  closes_at: number | null;
  closed_at: number | null;
  warnings: string[];
  replaces: string | null;
  replaced_by: string | null;
}

export interface GuestRow extends GuestRec {
  row_id: string;
  run_id: string;
  name: string;
  email: string;
  invited_at: number | null;
  reply_count: number;
  first_reply_at: number | null;
  last_reply_at: number | null;
  reason: string;
  final_status: string | null;
  final_seats: number | null;
  email_bounced: boolean;
  closed_notice_sent: boolean;
  version: number;
}

export type GuestPatch = Partial<
  Pick<
    GuestRow,
    | "state"
    | "party_size"
    | "dietary"
    | "seat_rank_ts"
    | "reminder_count"
    | "clarification_sent"
    | "decline_ack_sent"
    | "reply_mail_count"
    | "invited_at"
    | "reply_count"
    | "first_reply_at"
    | "last_reply_at"
    | "reason"
    | "final_status"
    | "final_seats"
    | "email_bounced"
    | "closed_notice_sent"
  >
>;

export type EmailStatus = "queued" | "sending" | "sent" | "failed" | "suppressed";

export interface EmailRow {
  id: string;
  run_id: string | null;
  guest_row_id: string | null;
  recipient: string;
  kind: EmailKind;
  seq: number;
  idem_key: string;
  subject: string;
  body: string;
  status: EmailStatus;
  attempts: number;
  next_attempt_at: number;
  lease_until: number | null;
  provider_message_id: string | null;
  provider_thread_id: string | null;
  error: string | null;
  created_at: number;
  sent_at: number | null;
}

export type NewEmail = Pick<EmailRow, "run_id" | "guest_row_id" | "recipient" | "kind" | "seq" | "idem_key" | "subject" | "body">;

export interface NewEventInput {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
  warnings: string[];
}
export interface NewGuestInput {
  guest_id: string;
  sheet_order: number;
  name: string;
  email: string;
  vip: boolean;
}

export class StoreError extends Error {
  constructor(public code: "event_active" | "replace_target_not_active" | "other", message?: string) {
    super(message ?? code);
  }
}

export const MAX_ATTEMPTS = 5;
export const EMPTY_DIET: DietaryItem[] = [];
export type { RsvpState };

/** Everything the engine needs from persistence. Implemented by Supabase and in-memory stores. */
export interface Store {
  createEvent(ev: NewEventInput, guests: NewGuestInput[], replaceOf?: string): Promise<string>; // run_id
  getRun(run_id: string): Promise<EventRow | null>;
  /** Newest run for a sheet event_id (or a specific run). */
  findEvent(event_id: string): Promise<EventRow | null>;
  findOpenByEventId(event_id: string): Promise<EventRow | null>;
  listOpenRuns(): Promise<EventRow[]>; // status active|closing
  countReplaces(event_id: string, sinceMs: number): Promise<number>;

  tryLock(run_id: string, owner: string, leaseMs: number, nowMs: number): Promise<boolean>;
  unlock(run_id: string, owner: string): Promise<void>;
  /** Sets t0/closes_at only if still null; returns the current row either way. */
  setT0(run_id: string, t0: number): Promise<EventRow>;
  touchTick(run_id: string, nowMs: number): Promise<void>;

  listGuests(run_id: string): Promise<GuestRow[]>;
  /** Optimistic update; false if version changed. */
  updateGuest(row_id: string, expectedVersion: number, patch: GuestPatch): Promise<boolean>;

  /** Insert if idem_key unused, else return the existing row. */
  enqueueEmail(e: NewEmail): Promise<EmailRow>;
  /** Atomically move a due queued/failed (or lease-expired sending) row to 'sending'. */
  claimEmail(id: string, nowMs: number, leaseMs: number): Promise<EmailRow | null>;
  finishEmail(
    id: string,
    patch: Partial<Pick<EmailRow, "status" | "attempts" | "next_attempt_at" | "error" | "provider_message_id" | "provider_thread_id" | "sent_at">>,
  ): Promise<void>;
  listEmails(run_id: string): Promise<EmailRow[]>;
  listDueEmails(nowMs: number, limit: number): Promise<EmailRow[]>;
  sentToday(nowMs: number): Promise<number>;

  log(level: "info" | "warn" | "error", source: string, message: string, detail?: unknown, run_id?: string): Promise<void>;
}
