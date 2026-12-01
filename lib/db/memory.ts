import { randomUUID } from "node:crypto";
import {
  MAX_ATTEMPTS,
  StoreError,
  type EmailRow,
  type InboundPatch,
  type InboundRow,
  type NewInbound,
  type EventRow,
  type GuestPatch,
  type GuestRow,
  type NewEmail,
  type NewEventInput,
  type NewGuestInput,
  type Store,
} from "./store";

/**
 * In-memory Store: used by tests and local simulation ONLY (serverless
 * functions keep no state between requests, so production uses Supabase).
 * Every mutating method does its check-and-set synchronously after a yield,
 * so interleaved async callers behave like Postgres row-level atomicity.
 */
export class MemoryStore implements Store {
  events = new Map<string, EventRow & { lock_owner?: string | null; lock_until?: number | null }>();
  guests = new Map<string, GuestRow>();
  emails = new Map<string, EmailRow>();
  logs: { level: string; source: string; message: string; detail?: unknown }[] = [];
  private seq = 0;

  private y = () => Promise.resolve();

  async createEvent(ev: NewEventInput, guests: NewGuestInput[], replaceOf?: string) {
    await this.y();
    if (replaceOf) {
      const old = this.events.get(replaceOf);
      if (!old || old.status !== "active") throw new StoreError("replace_target_not_active");
    }
    for (const e of this.events.values())
      if (e.event_id === ev.event_id && (e.status === "active" || e.status === "closing") && e.run_id !== replaceOf)
        throw new StoreError("event_active");
    if (replaceOf) {
      const old = this.events.get(replaceOf)!;
      old.status = "superseded";
      for (const m of this.emails.values())
        if (m.run_id === replaceOf && (m.status === "queued" || m.status === "failed")) m.status = "suppressed";
    }
    const run_id = randomUUID();
    this.events.set(run_id, {
      run_id,
      event_id: ev.event_id,
      event_name: ev.event_name,
      venue_capacity: ev.venue_capacity,
      host_email: ev.host_email,
      reminder_gap_minutes: ev.reminder_gap_minutes,
      rsvp_window_minutes: ev.rsvp_window_minutes,
      status: "active",
      uploaded_at: Date.now() + this.seq++, // monotonic for ordering in tests
      t0: null,
      closes_at: null,
      closed_at: null,
      warnings: ev.warnings,
      replaces: replaceOf ?? null,
      replaced_by: null,
      lock_owner: null,
      lock_until: null,
    });
    if (replaceOf) this.events.get(replaceOf)!.replaced_by = run_id;
    for (const g of guests) {
      const row_id = randomUUID();
      this.guests.set(row_id, {
        row_id,
        run_id,
        guest_id: g.guest_id,
        sheet_order: g.sheet_order,
        vip: g.vip,
        name: g.name,
        email: g.email.toLowerCase(),
        state: "NOT_INVITED",
        party_size: null,
        dietary: [],
        seat_rank_ts: null,
        reminder_count: 0,
        clarification_sent: false,
        decline_ack_sent: false,
        reply_mail_count: 0,
        invited_at: null,
        reply_count: 0,
        first_reply_at: null,
        last_reply_at: null,
        reason: "",
        final_status: null,
        final_seats: null,
        email_bounced: false,
        closed_notice_sent: false,
        version: 0,
      });
    }
    return run_id;
  }

  private pub = (e: EventRow & { lock_owner?: unknown; lock_until?: unknown }): EventRow => {
    const { lock_owner: _o, lock_until: _u, ...rest } = e;
    void _o; void _u;
    return { ...rest };
  };

  async getRun(run_id: string) {
    await this.y();
    const e = this.events.get(run_id);
    return e ? this.pub(e) : null;
  }
  async findEvent(event_id: string) {
    await this.y();
    const list = [...this.events.values()].filter((e) => e.event_id === event_id).sort((a, b) => b.uploaded_at - a.uploaded_at);
    return list[0] ? this.pub(list[0]) : null;
  }
  async findOpenByEventId(event_id: string) {
    await this.y();
    const e = [...this.events.values()].find((x) => x.event_id === event_id && (x.status === "active" || x.status === "closing"));
    return e ? this.pub(e) : null;
  }
  async listOpenRuns() {
    await this.y();
    return [...this.events.values()].filter((e) => e.status === "active" || e.status === "closing").map(this.pub);
  }
  async countReplaces(event_id: string, sinceMs: number) {
    await this.y();
    return [...this.events.values()].filter((e) => e.event_id === event_id && e.replaces && e.uploaded_at >= sinceMs).length;
  }

  async tryLock(run_id: string, owner: string, leaseMs: number, nowMs: number) {
    await this.y();
    const e = this.events.get(run_id);
    if (!e) return false;
    if (e.lock_until && e.lock_until > nowMs) return false;
    e.lock_owner = owner;
    e.lock_until = nowMs + leaseMs;
    return true;
  }
  async unlock(run_id: string, owner: string) {
    await this.y();
    const e = this.events.get(run_id);
    if (e && e.lock_owner === owner) {
      e.lock_owner = null;
      e.lock_until = null;
    }
  }
  async setT0(run_id: string, t0: number) {
    await this.y();
    const e = this.events.get(run_id)!;
    if (e.t0 === null) {
      e.t0 = t0;
      e.closes_at = t0 + e.rsvp_window_minutes * 60_000;
    }
    return this.pub(e);
  }
  async touchTick() {
    await this.y();
  }
  async setRunStatus(run_id: string, status: EventRow["status"], closedAtMs?: number) {
    await this.y();
    const e = this.events.get(run_id);
    if (e) {
      e.status = status;
      if (closedAtMs !== undefined) e.closed_at = closedAtMs;
    }
  }

  async listGuests(run_id: string) {
    await this.y();
    return [...this.guests.values()].filter((g) => g.run_id === run_id).sort((a, b) => a.sheet_order - b.sheet_order).map((g) => ({ ...g, dietary: [...g.dietary] }));
  }
  async updateGuest(row_id: string, expectedVersion: number, patch: GuestPatch) {
    await this.y();
    const g = this.guests.get(row_id);
    if (!g || g.version !== expectedVersion) return false;
    Object.assign(g, patch, { version: g.version + 1 });
    return true;
  }

  async enqueueEmail(e: NewEmail) {
    await this.y();
    const existing = [...this.emails.values()].find((m) => m.idem_key === e.idem_key);
    if (existing) return { ...existing };
    const row: EmailRow = {
      id: randomUUID(),
      ...e,
      status: "queued",
      attempts: 0,
      next_attempt_at: 0,
      lease_until: null,
      provider_message_id: null,
      provider_thread_id: null,
      error: null,
      created_at: Date.now(),
      sent_at: null,
    };
    this.emails.set(row.id, row);
    return { ...row };
  }
  async claimEmail(id: string, nowMs: number, leaseMs: number) {
    await this.y();
    const m = this.emails.get(id);
    if (!m) return null;
    const claimable =
      ((m.status === "queued" || m.status === "failed") && m.attempts < MAX_ATTEMPTS && m.next_attempt_at <= nowMs) ||
      (m.status === "sending" && (m.lease_until ?? 0) < nowMs);
    if (!claimable) return null;
    m.status = "sending";
    m.lease_until = nowMs + leaseMs;
    return { ...m };
  }
  async finishEmail(id: string, patch: Parameters<Store["finishEmail"]>[1]) {
    await this.y();
    const m = this.emails.get(id);
    if (m) Object.assign(m, patch, { lease_until: null });
  }
  async listEmails(run_id: string) {
    await this.y();
    return [...this.emails.values()].filter((m) => m.run_id === run_id).sort((a, b) => a.created_at - b.created_at).map((m) => ({ ...m }));
  }
  async listDueEmails(nowMs: number, limit: number) {
    await this.y();
    return [...this.emails.values()]
      .filter((m) => (m.status === "queued" || m.status === "failed") && m.attempts < MAX_ATTEMPTS && m.next_attempt_at <= nowMs)
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }
  async sentToday(nowMs: number) {
    await this.y();
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    // Counts sent today PLUS in-flight claims, so parallel workers cannot overshoot the quota.
    return [...this.emails.values()].filter(
      (m) => (m.status === "sent" && m.sent_at && day(m.sent_at) === day(nowMs)) || (m.status === "sending" && (m.lease_until ?? 0) >= nowMs),
    ).length;
  }
  inbound = new Map<string, InboundRow>();
  async insertInbound(m: NewInbound) {
    await this.y();
    const existing = [...this.inbound.values()].find(
      (r) => r.provider_message_id === m.provider_message_id || (m.webhook_event_id && r.webhook_event_id === m.webhook_event_id),
    );
    if (existing) return { row: { ...existing }, inserted: false };
    const row: InboundRow = {
      id: randomUUID(), ...m, run_id: null, guest_row_id: null, clean_text: null, status: "pending",
      ignore_reason: null, parse_source: null, parse_result: null, created_at: Date.now(),
    };
    this.inbound.set(row.id, row);
    return { row: { ...row }, inserted: true };
  }
  async updateInbound(id: string, patch: InboundPatch) {
    await this.y();
    const r = this.inbound.get(id);
    if (r) Object.assign(r, patch);
  }
  async listInbound(run_id: string) {
    await this.y();
    return [...this.inbound.values()].filter((r) => r.run_id === run_id).sort((a, b) => a.received_at - b.received_at).map((r) => ({ ...r }));
  }
  async listPendingInbound(limit: number) {
    await this.y();
    return [...this.inbound.values()].filter((r) => r.status === "pending").sort((a, b) => a.received_at - b.received_at).slice(0, limit).map((r) => ({ ...r }));
  }
  async findGuestsByEmail(email: string, closedSinceMs: number) {
    await this.y();
    const out: { run: EventRow; guest: GuestRow }[] = [];
    for (const g of this.guests.values()) {
      if (g.email !== email.toLowerCase()) continue;
      const run = this.events.get(g.run_id);
      if (!run) continue;
      const open = run.status === "active" || run.status === "closing";
      const recentlyClosed = run.status === "closed" && (run.closed_at ?? 0) >= closedSinceMs;
      if (open || recentlyClosed) out.push({ run: this.pub(run), guest: { ...g, dietary: [...g.dietary] } });
    }
    return out;
  }
  async findEmailByProviderIds(ids: string[]) {
    await this.y();
    const set = new Set(ids.filter(Boolean));
    const m = [...this.emails.values()].find((e) => (e.provider_message_id && set.has(e.provider_message_id)) || (e.provider_thread_id && set.has(e.provider_thread_id)));
    return m ? { ...m } : null;
  }
  async markBounced(email: string) {
    await this.y();
    let n = 0;
    for (const g of this.guests.values()) {
      const run = this.events.get(g.run_id);
      if (g.email === email.toLowerCase() && run && (run.status === "active" || run.status === "closing")) {
        g.email_bounced = true;
        n++;
      }
    }
    return n;
  }
  async log(level: "info" | "warn" | "error", source: string, message: string, detail?: unknown) {
    this.logs.push({ level, source, message, detail });
  }
}
