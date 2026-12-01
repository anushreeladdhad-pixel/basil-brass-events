import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import ws from "ws";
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

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const iso = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : null);

function unwrap<T>(res: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data as T;
}

const mapEvent = (r: Row): EventRow => ({
  run_id: r.id,
  event_id: r.event_id,
  event_name: r.event_name,
  venue_capacity: r.venue_capacity,
  host_email: r.host_email,
  reminder_gap_minutes: r.reminder_gap_minutes,
  rsvp_window_minutes: r.rsvp_window_minutes,
  status: r.status,
  uploaded_at: ms(r.uploaded_at) as number,
  t0: ms(r.t0),
  closes_at: ms(r.closes_at),
  closed_at: ms(r.closed_at),
  warnings: r.warnings ?? [],
  replaces: r.replaces,
  replaced_by: r.replaced_by,
});

const mapGuest = (r: Row): GuestRow => ({
  row_id: r.id,
  run_id: r.event_run_id,
  guest_id: r.guest_id,
  sheet_order: r.sheet_order,
  name: r.name,
  email: r.email,
  vip: r.vip,
  state: r.rsvp_state,
  party_size: r.party_size,
  dietary: r.dietary ?? [],
  reminder_count: r.reminder_count,
  clarification_sent: r.clarification_sent,
  decline_ack_sent: r.decline_ack_sent,
  reply_mail_count: r.reply_mail_count,
  invited_at: ms(r.invited_at),
  reply_count: r.reply_count,
  first_reply_at: ms(r.first_reply_at),
  last_reply_at: ms(r.last_reply_at),
  seat_rank_ts: ms(r.seat_rank_ts),
  reason: r.reason ?? "",
  final_status: r.final_status,
  final_seats: r.final_seats,
  email_bounced: r.email_bounced,
  closed_notice_sent: r.closed_notice_sent,
  version: r.version,
});

const mapEmail = (r: Row): EmailRow => ({
  id: r.id,
  run_id: r.event_run_id,
  guest_row_id: r.guest_row_id,
  recipient: r.recipient,
  kind: r.kind,
  seq: r.seq,
  idem_key: r.idem_key,
  subject: r.subject,
  body: r.body,
  status: r.status,
  attempts: r.attempts,
  next_attempt_at: ms(r.next_attempt_at) as number,
  lease_until: ms(r.lease_until),
  provider_message_id: r.provider_message_id,
  provider_thread_id: r.provider_thread_id,
  error: r.error,
  created_at: ms(r.created_at) as number,
  sent_at: ms(r.sent_at),
});

const mapInbound = (r: Row): InboundRow => ({
  id: r.id,
  provider_message_id: r.provider_message_id,
  webhook_event_id: r.webhook_event_id,
  thread_id: r.thread_id,
  run_id: r.event_run_id,
  guest_row_id: r.guest_row_id,
  from_email: r.from_email ?? "",
  subject: r.subject ?? "",
  raw_text: r.raw_text ?? "",
  clean_text: r.clean_text,
  headers: r.headers ?? {},
  received_at: ms(r.received_at) as number,
  status: r.processing_status,
  ignore_reason: r.ignore_reason,
  parse_source: r.parse_source,
  parse_result: r.parse_result,
  created_at: ms(r.created_at) as number,
});

const GUEST_COLUMN: Record<string, string> = { state: "rsvp_state" };
const GUEST_TIME_FIELDS = new Set(["invited_at", "first_reply_at", "last_reply_at", "seat_rank_ts"]);

export class SupabaseStore implements Store {
  private db: SupabaseClient;
  constructor(url: string, serviceKey: string) {
    // We never use Realtime, but supabase-js builds its client eagerly and throws on Node < 22 without a
    // WebSocket implementation. Supplying `ws` makes the store work on any Node version.
    this.db = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws as unknown as never },
    });
  }

  async createEvent(ev: NewEventInput, guests: NewGuestInput[], replaceOf?: string) {
    const { data, error } = await this.db.rpc("create_event_with_guests", {
      p_event: ev,
      p_guests: guests,
      p_replace_of: replaceOf ?? null,
    });
    if (error) {
      if (error.code === "23505") throw new StoreError("event_active");
      if (error.message.includes("replace_target_not_active")) throw new StoreError("replace_target_not_active");
      throw new Error(error.message);
    }
    return data as string;
  }

  async getRun(run_id: string) {
    const r = unwrap(await this.db.from("events").select("*").eq("id", run_id).maybeSingle());
    return r ? mapEvent(r) : null;
  }
  async findEvent(event_id: string) {
    const r = unwrap(await this.db.from("events").select("*").eq("event_id", event_id).order("uploaded_at", { ascending: false }).limit(1));
    return r && r[0] ? mapEvent(r[0]) : null;
  }
  async findOpenByEventId(event_id: string) {
    const r = unwrap(await this.db.from("events").select("*").eq("event_id", event_id).in("status", ["active", "closing"]).limit(1));
    return r && r[0] ? mapEvent(r[0]) : null;
  }
  async listOpenRuns() {
    const r = unwrap(await this.db.from("events").select("*").in("status", ["active", "closing"]).order("uploaded_at"));
    return (r ?? []).map(mapEvent);
  }
  async countReplaces(event_id: string, sinceMs: number) {
    const res = await this.db.from("events").select("id", { count: "exact", head: true }).eq("event_id", event_id).not("replaces", "is", null).gte("uploaded_at", iso(sinceMs) as string);
    if (res.error) throw new Error(res.error.message);
    return res.count ?? 0;
  }

  async tryLock(run_id: string, owner: string, leaseMs: number, nowMs: number) {
    const r = unwrap(
      await this.db
        .from("events")
        .update({ lock_owner: owner, lock_until: iso(nowMs + leaseMs) })
        .eq("id", run_id)
        .or(`lock_until.is.null,lock_until.lt.${iso(nowMs)}`)
        .select("id"),
    );
    return (r ?? []).length > 0;
  }
  async unlock(run_id: string, owner: string) {
    await this.db.from("events").update({ lock_owner: null, lock_until: null }).eq("id", run_id).eq("lock_owner", owner);
  }
  async setT0(run_id: string, t0: number) {
    const cur = await this.getRun(run_id);
    if (!cur) throw new Error("event not found");
    if (cur.t0 === null) {
      unwrap(
        await this.db
          .from("events")
          .update({ t0: iso(t0), closes_at: iso(t0 + cur.rsvp_window_minutes * 60_000) })
          .eq("id", run_id)
          .is("t0", null),
      );
    }
    return (await this.getRun(run_id)) as EventRow;
  }
  async touchTick(run_id: string, nowMs: number) {
    await this.db.from("events").update({ last_tick_at: iso(nowMs) }).eq("id", run_id);
  }

  async setRunStatus(run_id: string, status: EventRow["status"], closedAtMs?: number) {
    const upd: Row = { status };
    if (closedAtMs !== undefined) upd.closed_at = iso(closedAtMs);
    unwrap(await this.db.from("events").update(upd).eq("id", run_id));
  }

  async listGuests(run_id: string) {
    const r = unwrap(await this.db.from("guests").select("*").eq("event_run_id", run_id).order("sheet_order").limit(1000));
    return (r ?? []).map(mapGuest);
  }
  async updateGuest(row_id: string, expectedVersion: number, patch: GuestPatch) {
    const upd: Row = { version: expectedVersion + 1 };
    for (const [k, v] of Object.entries(patch)) {
      upd[GUEST_COLUMN[k] ?? k] = GUEST_TIME_FIELDS.has(k) ? iso(v as number | null) : v;
    }
    const r = unwrap(await this.db.from("guests").update(upd).eq("id", row_id).eq("version", expectedVersion).select("id"));
    return (r ?? []).length > 0;
  }

  async enqueueEmail(e: NewEmail) {
    const row = {
      event_run_id: e.run_id,
      guest_row_id: e.guest_row_id,
      recipient: e.recipient,
      kind: e.kind,
      seq: e.seq,
      idem_key: e.idem_key,
      subject: e.subject,
      body: e.body,
      // Set from the APP side (epoch): a DB-default now() could be ahead of the app clock and make the
      // first claim fail until the next tick.
      next_attempt_at: iso(0),
    };
    // One request for a NEW email (ON CONFLICT DO NOTHING returns the inserted row); a second only for duplicates.
    const ins = unwrap(await this.db.from("email_log").upsert(row, { onConflict: "idem_key", ignoreDuplicates: true }).select("*"));
    if (ins && ins[0]) return mapEmail(ins[0] as Row);
    const r = unwrap(await this.db.from("email_log").select("*").eq("idem_key", e.idem_key).single());
    return mapEmail(r as unknown as Row);
  }
  async claimEmail(id: string, nowMs: number, leaseMs: number) {
    const t = iso(nowMs);
    const r = unwrap(
      await this.db
        .from("email_log")
        .update({ status: "sending", lease_until: iso(nowMs + leaseMs) })
        .eq("id", id)
        .lt("attempts", MAX_ATTEMPTS)
        .or(`and(status.in.(queued,failed),next_attempt_at.lte.${t}),and(status.eq.sending,lease_until.lt.${t})`)
        .select("*"),
    );
    return r && r[0] ? mapEmail(r[0]) : null;
  }
  async finishEmail(id: string, patch: Parameters<Store["finishEmail"]>[1]) {
    const upd: Row = { lease_until: null };
    for (const [k, v] of Object.entries(patch)) upd[k] = k === "next_attempt_at" || k === "sent_at" ? iso(v as number | null) : v;
    unwrap(await this.db.from("email_log").update(upd).eq("id", id));
  }
  async listEmails(run_id: string) {
    const r = unwrap(await this.db.from("email_log").select("*").eq("event_run_id", run_id).order("created_at").limit(2000));
    return (r ?? []).map(mapEmail);
  }
  async listDueEmails(nowMs: number, limit: number) {
    const r = unwrap(
      await this.db
        .from("email_log")
        .select("*")
        .in("status", ["queued", "failed"])
        .lt("attempts", MAX_ATTEMPTS)
        .lte("next_attempt_at", iso(nowMs) as string)
        .order("created_at")
        .limit(limit),
    );
    return (r ?? []).map(mapEmail);
  }
  async sentToday(nowMs: number) {
    const d = new Date(nowMs);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    // Sent today PLUS in-flight claims, so parallel workers cannot overshoot the quota.
    const sent = await this.db.from("email_log").select("id", { count: "exact", head: true }).eq("status", "sent").gte("sent_at", iso(start) as string);
    if (sent.error) throw new Error(sent.error.message);
    const inflight = await this.db.from("email_log").select("id", { count: "exact", head: true }).eq("status", "sending").gte("lease_until", iso(nowMs) as string);
    if (inflight.error) throw new Error(inflight.error.message);
    return (sent.count ?? 0) + (inflight.count ?? 0);
  }
  async insertInbound(m: NewInbound) {
    const row = {
      provider_message_id: m.provider_message_id,
      webhook_event_id: m.webhook_event_id,
      thread_id: m.thread_id,
      from_email: m.from_email,
      subject: m.subject,
      raw_text: m.raw_text,
      headers: m.headers,
      received_at: iso(m.received_at),
    };
    const ins = await this.db.from("inbound_messages").insert(row).select("*");
    if (ins.error) {
      if (ins.error.code === "23505") {
        const ex = unwrap(await this.db.from("inbound_messages").select("*").eq("provider_message_id", m.provider_message_id).maybeSingle());
        if (ex) return { row: mapInbound(ex), inserted: false };
        // duplicate on webhook_event_id only
        const ex2 = unwrap(await this.db.from("inbound_messages").select("*").eq("webhook_event_id", m.webhook_event_id as string).maybeSingle());
        if (ex2) return { row: mapInbound(ex2), inserted: false };
      }
      throw new Error(ins.error.message);
    }
    return { row: mapInbound((ins.data as Row[])[0]), inserted: true };
  }
  async updateInbound(id: string, patch: InboundPatch) {
    const upd: Row = {};
    for (const [k, v] of Object.entries(patch)) {
      const col = k === "run_id" ? "event_run_id" : k === "status" ? "processing_status" : k;
      upd[col] = v;
    }
    unwrap(await this.db.from("inbound_messages").update(upd).eq("id", id));
  }
  async listInbound(run_id: string) {
    const r = unwrap(await this.db.from("inbound_messages").select("*").eq("event_run_id", run_id).order("received_at").limit(2000));
    return (r ?? []).map(mapInbound);
  }
  async listPendingInbound(limit: number) {
    const r = unwrap(await this.db.from("inbound_messages").select("*").eq("processing_status", "pending").order("received_at").limit(limit));
    return (r ?? []).map(mapInbound);
  }
  async findGuestsByEmail(email: string, closedSinceMs: number) {
    const gs = unwrap(await this.db.from("guests").select("*, events!inner(*)").eq("email", email.toLowerCase()));
    const out: { run: EventRow; guest: GuestRow }[] = [];
    for (const g of (gs ?? []) as Row[]) {
      if (!g.events) continue;
      const run = mapEvent(g.events as Row);
      const open = run.status === "active" || run.status === "closing";
      const recentlyClosed = run.status === "closed" && (run.closed_at ?? 0) >= closedSinceMs;
      if (open || recentlyClosed) out.push({ run, guest: mapGuest(g) });
    }
    return out;
  }
  async findEmailByProviderIds(ids: string[]) {
    const list = ids.filter(Boolean);
    if (!list.length) return null;
    const quoted = list.map((x) => `"${x.replace(/"/g, "")}"`).join(",");
    const r = unwrap(await this.db.from("email_log").select("*").or(`provider_message_id.in.(${quoted}),provider_thread_id.in.(${quoted})`).limit(1));
    return r && r[0] ? mapEmail(r[0]) : null;
  }
  async markBounced(email: string) {
    const gs = unwrap(await this.db.from("guests").select("id,event_run_id").eq("email", email.toLowerCase()));
    let n = 0;
    for (const g of gs ?? []) {
      const run = await this.getRun(g.event_run_id);
      if (run && (run.status === "active" || run.status === "closing")) {
        unwrap(await this.db.from("guests").update({ email_bounced: true }).eq("id", g.id));
        n++;
      }
    }
    return n;
  }
  async log(level: "info" | "warn" | "error", source: string, message: string, detail?: unknown, run_id?: string) {
    try {
      await this.db.from("system_log").insert({ level, source, message: message.slice(0, 1000), detail: detail ?? null, event_run_id: run_id ?? null });
    } catch { /* logging must never throw */ }
  }
}
