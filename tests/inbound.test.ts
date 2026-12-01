import { beforeEach, describe, expect, it } from "vitest";
import { Webhook } from "svix";
import { MemoryStore } from "@/lib/db/memory";
import { MockProvider } from "@/lib/email/provider";
import type { Deps } from "@/lib/engine/deps";
import { drainPending, handleBounce, receiveInbound } from "@/lib/engine/inbound";
import { tickAll, tickRun } from "@/lib/engine/tick";
import { handleUpload } from "@/lib/engine/upload";
import { isAutoReply, normalizeWebhook, parseAddress, type InboundMsg } from "@/lib/email/inbound";
import { validateWorkbook } from "@/lib/validate";
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "./helpers/workbook";

const MIN = 60_000;
let clock: { t: number };
let store: MemoryStore;
let provider: MockProvider;
let deps: Deps;
let seq = 0;

beforeEach(() => {
  clock = { t: Date.now() };
  store = new MemoryStore();
  provider = new MockProvider();
  deps = { store, provider, now: () => clock.t, config: { ackDeclines: true, dailyLimit: 1000, appBaseUrl: "http://app" }, gemini: null, inbox: "basilbrass-events@agentmail.to" };
  seq = 0;
});

const guests = (n: number) => [GUEST_HEADER, ...Array.from({ length: n }, (_, i) => [`G00${i + 1}`, `Guest ${i + 1}`, `guest${i + 1}@example.com`, i === 3 ? "Yes" : "No"])];
const event = (id = "EV-01") => [EVENT_HEADER, [id, "Annual Client Dinner", 10, "host@example.com", 15, 45]];

async function setup(n = 5, id = "EV-01") {
  const r = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guests(n), event: event(id) })), { replace: false });
  if (r.status !== 200) throw new Error("upload failed");
  await tickRun(deps, r.body.run_id);
  return r.body.run_id;
}
const msg = (from: string, text: string, o: Partial<InboundMsg> = {}): InboundMsg => ({
  provider_message_id: `m-${++seq}`, webhook_event_id: null, thread_id: null, from_email: from,
  subject: "Re: [EV-01] Invitation: Annual Client Dinner — please RSVP", text, headers: {}, references: [],
  received_at: clock.t, ...o,
});
const reply = (n: number, text: string, o: Partial<InboundMsg> = {}) => receiveInbound(deps, msg(`guest${n}@example.com`, text, o));
const sentTo = (n: number) => provider.sent.filter((m) => m.to === `guest${n}@example.com`);
const guest = async (run: string, n: number) => (await store.listGuests(run))[n - 1];

describe("inbound replies", () => {
  it("yes +1 both veg -> ATTENDING 2, ack recorded details, no seat promise", async () => {
    const run = await setup();
    const before = sentTo(1).length;
    expect(await reply(1, "me and my wife, both veg")).toEqual({ result: "processed" });
    const g = await guest(run, 1);
    expect(g).toMatchObject({ state: "ATTENDING", party_size: 2, reply_count: 1 });
    expect(g.dietary).toEqual([{ label: "vegetarian", count: 2 }]);
    const ack = sentTo(1)[before];
    expect(ack.subject).toBe("[EV-01] RSVP received — Annual Client Dinner");
    expect(ack.text).toMatch(/Party size: 2 \(you \+ 1\)/);
    expect(ack.text).toMatch(/vegetarian: 2/);
    expect(ack.text).toMatch(/only email you again if seating changes/);
    expect(ack.text.toLowerCase()).not.toMatch(/confirmed seat|seat is reserved/);
  });

  it("decline: one ack, never another; ACK_DECLINES=false sends none", async () => {
    await setup();
    await reply(1, "No");
    const n = sentTo(1).length;
    expect(sentTo(1)[n - 1].subject).toBe("[EV-01] Thanks for letting us know");
    await reply(1, "no really, can't make it");
    expect(sentTo(1)).toHaveLength(n);
    deps.config.ackDeclines = false;
    const k = sentTo(2).length;
    await reply(2, "can't make it, sorry");
    expect(sentTo(2)).toHaveLength(k);
  });

  it("maybe -> one clarification; unclear again -> note + counted not attending; then silence", async () => {
    const run = await setup();
    const base = sentTo(1).length;
    await reply(1, "maybe");
    expect((await guest(run, 1)).state).toBe("CLARIFYING");
    expect(sentTo(1)[base].subject).toBe("[EV-01] Quick question about your RSVP");
    expect(sentTo(1)[base].text).toContain('"maybe"');
    await reply(1, "will confirm tomorrow");
    expect((await guest(run, 1)).state).toBe("UNCLEAR_FINAL");
    expect(sentTo(1)[base + 1].subject).toBe("[EV-01] We have marked you as not attending");
    const n = sentTo(1).length;
    await reply(1, "still thinking");
    expect(sentTo(1)).toHaveLength(n);
  });

  it("maybe then a clear yes -> ATTENDING (clarification flow succeeds)", async () => {
    const run = await setup();
    await reply(1, "maybe");
    await reply(1, "Yes, +1");
    expect(await guest(run, 1)).toMatchObject({ state: "ATTENDING", party_size: 2 });
  });

  it("opt-out: one confirmation, status terminal, later replies ignored silently", async () => {
    const run = await setup();
    await reply(1, "pls remove me from this list");
    const g = await guest(run, 1);
    expect(g.state).toBe("OPTED_OUT");
    const n = sentTo(1).length;
    expect(sentTo(1)[n - 1].subject).toBe("[EV-01] You have been unsubscribed");
    const r = await reply(1, "yes I'm coming");
    expect(r).toEqual({ result: "ignored", reason: "opted_out" });
    expect(sentTo(1)).toHaveLength(n);
    expect((await guest(run, 1)).state).toBe("OPTED_OUT");
    // reminders never go to an opted-out guest
    clock.t += 20 * MIN;
    await tickRun(deps, run);
    expect(sentTo(1)).toHaveLength(n);
  });

  it("latest clear reply wins; seat rank keeps first yes, resets after leaving", async () => {
    const run = await setup();
    clock.t += 1000;
    await reply(1, "yes");
    const first = (await guest(run, 1)).seat_rank_ts;
    clock.t += 1000;
    await reply(1, "actually +2");
    expect(await guest(run, 1)).toMatchObject({ party_size: 3, seat_rank_ts: first });
    clock.t += 1000;
    await reply(1, "sorry, can't make it");
    expect((await guest(run, 1)).state).toBe("DECLINED");
    clock.t += 1000;
    await reply(1, "ok yes I can");
    const g = await guest(run, 1);
    expect(g.state).toBe("ATTENDING");
    expect(g.seat_rank_ts).toBe(clock.t);
  });

  it("unclear follow-up after yes keeps ATTENDING and re-confirms", async () => {
    const run = await setup();
    await reply(1, "yes +1");
    const n = sentTo(1).length;
    await reply(1, "thanks!");
    expect((await guest(run, 1)).state).toBe("ATTENDING");
    expect(sentTo(1)).toHaveLength(n + 1);
  });

  it("duplicate delivery has no side effects", async () => {
    const run = await setup();
    const m = msg("guest1@example.com", "yes");
    expect((await receiveInbound(deps, m)).result).toBe("processed");
    const n = provider.sent.length;
    expect((await receiveInbound(deps, m)).result).toBe("duplicate");
    expect((await receiveInbound(deps, { ...m, provider_message_id: "other-id", webhook_event_id: null })).result).toBe("processed"); // distinct message
    expect(provider.sent.length).toBe(n + 1); // only the genuinely new message was answered
    expect((await guest(run, 1)).reply_count).toBe(2);
  });

  it("auto-replies, bounces, mailer-daemon, our own inbox and unknown senders are logged and ignored", async () => {
    const run = await setup();
    const n = provider.sent.length;
    expect(await reply(1, "I am out of office", { headers: { "auto-submitted": "auto-replied" } })).toEqual({ result: "ignored", reason: "auto_reply" });
    expect(await reply(1, "Out of office until Monday", { subject: "Automatic reply: [EV-01] Invitation" })).toEqual({ result: "ignored", reason: "auto_reply" });
    expect(await receiveInbound(deps, msg("mailer-daemon@googlemail.com", "Delivery failed"))).toEqual({ result: "ignored", reason: "auto_reply" });
    expect(await receiveInbound(deps, msg("basilbrass-events@agentmail.to", "loop"))).toEqual({ result: "ignored", reason: "self" });
    expect(await receiveInbound(deps, msg("stranger@example.com", "yes"))).toEqual({ result: "ignored", reason: "unknown_sender" });
    expect(provider.sent).toHaveLength(n); // no replies to any of them
    expect((await guest(run, 1)).state).toBe("INVITED"); // still counts as no reply -> still gets reminders
    const rows = await store.listInbound(run);
    expect(rows.filter((r) => r.status === "ignored").length).toBeGreaterThanOrEqual(2);
  });

  it("Auto-Submitted: no is a normal message", () => {
    expect(isAutoReply({ "auto-submitted": "no" }, "a@b.com", "Re: hi")).toBe(false);
    expect(isAutoReply({ precedence: "bulk" }, "a@b.com", "hi")).toBe(true);
  });

  it("bounce is recorded but changes no status", async () => {
    const run = await setup();
    expect(await handleBounce(deps, ["guest2@example.com"])).toBe(1);
    const g = await guest(run, 2);
    expect(g.email_bounced).toBe(true);
    expect(g.state).toBe("INVITED");
  });
});

describe("window close boundary (FR-18a, FR-20)", () => {
  it("reply after close: state unchanged, ONE closing notice with recorded status, then nothing", async () => {
    const run = await setup();
    await reply(1, "yes +1");
    const closes = (await store.getRun(run))!.closes_at!;
    clock.t = closes + MIN;
    const n = sentTo(1).length;
    expect(await reply(1, "actually make it +3", { received_at: closes + 1000 })).toEqual({ result: "ignored", reason: "after_close" });
    expect(await guest(run, 1)).toMatchObject({ state: "ATTENDING", party_size: 2 });
    expect(sentTo(1)).toHaveLength(n + 1);
    const notice = sentTo(1)[n];
    expect(notice.subject).toBe("[EV-01] RSVPs for Annual Client Dinner are closed");
    expect(notice.text).toContain("ATTENDING (party of 2)");
    await reply(1, "hello?", { received_at: closes + 5000 });
    expect(sentTo(1)).toHaveLength(n + 1);
  });

  it("late reply from a silent guest says no seat reserved; opted-out guest gets nothing", async () => {
    const run = await setup();
    await reply(2, "unsubscribe");
    const closes = (await store.getRun(run))!.closes_at!;
    clock.t = closes + MIN;
    await reply(1, "yes!", { received_at: closes + 10 });
    expect(sentTo(1).at(-1)!.text).toContain("NO REPLY RECEIVED (no seat reserved)");
    const n = sentTo(2).length;
    await reply(2, "wait yes", { received_at: closes + 10 });
    expect(sentTo(2)).toHaveLength(n);
  });

  it("a reply received BEFORE close but processed after still counts (provider timestamp)", async () => {
    const run = await setup();
    const closes = (await store.getRun(run))!.closes_at!;
    // webhook delivery delayed: stored pending with an early timestamp
    await store.insertInbound({ provider_message_id: "late-delivery", webhook_event_id: null, thread_id: null, from_email: "guest1@example.com", subject: "Re: [EV-01] x", raw_text: "yes +1", headers: {}, received_at: closes - 5000 });
    clock.t = closes + 30_000;
    expect(await drainPending(deps)).toBe(1);
    expect(await guest(run, 1)).toMatchObject({ state: "ATTENDING", party_size: 2 });
  });

  it("tickAll drains pending inbound", async () => {
    const run = await setup();
    await store.insertInbound({ provider_message_id: "p1", webhook_event_id: null, thread_id: null, from_email: "guest3@example.com", subject: "x", raw_text: "no", headers: {}, received_at: clock.t });
    const s = await tickAll(deps);
    expect(s.inbound).toBe(1);
    expect((await guest(run, 3)).state).toBe("DECLINED");
  });
});

describe("matching (FR-17)", () => {
  it("sender in two events: [EV-ID] in subject decides; none => ambiguous, nothing changes", async () => {
    const a = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guests(2), event: event("EV-A") })), { replace: false });
    const b = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guests(2), event: event("EV-B") })), { replace: false });
    if (a.status !== 200 || b.status !== 200) throw new Error();
    await tickRun(deps, a.body.run_id);
    await tickRun(deps, b.body.run_id);
    expect((await receiveInbound(deps, msg("guest1@example.com", "yes", { subject: "Re: [EV-B] Invitation" }))).result).toBe("processed");
    expect((await store.listGuests(b.body.run_id))[0].state).toBe("ATTENDING");
    expect((await store.listGuests(a.body.run_id))[0].state).toBe("INVITED");
    expect(await receiveInbound(deps, msg("guest1@example.com", "yes", { subject: "Re: hello" }))).toEqual({ result: "ignored", reason: "ambiguous" });
  });

  it("falls back to the thread of our outbound mail", async () => {
    const a = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guests(1), event: event("EV-A") })), { replace: false });
    const b = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guests(1), event: event("EV-B") })), { replace: false });
    if (a.status !== 200 || b.status !== 200) throw new Error();
    await tickRun(deps, a.body.run_id);
    await tickRun(deps, b.body.run_id);
    const out = (await store.listEmails(a.body.run_id))[0];
    const r = await receiveInbound(deps, msg("guest1@example.com", "no", { subject: "Re: hello", in_reply_to: out.provider_message_id! }));
    expect(r.result).toBe("processed");
    expect((await store.listGuests(a.body.run_id))[0].state).toBe("DECLINED");
  });

  it("sender is matched case-insensitively with a display name", () => {
    expect(parseAddress("Neha Joshi <Neha.Joshi@Example.com>")).toBe("neha.joshi@example.com");
    expect(parseAddress(["A <a@b.com>"])).toBe("a@b.com");
  });
});

describe("webhook payload normalisation", () => {
  it("maps AgentMail message.received", () => {
    const n = normalizeWebhook({
      type: "event", event_type: "message.received", event_id: "evt1",
      message: { message_id: "<m1@x>", thread_id: "t1", from: "Neha <neha@example.com>", subject: "Re: [EV-01] hi", text: "yes", extracted_text: "yes", headers: { "Auto-Submitted": "no" }, timestamp: "2026-12-01T08:00:00.000Z", in_reply_to: "<o@x>" },
    });
    expect(n.kind).toBe("message");
    if (n.kind === "message") {
      expect(n.msg).toMatchObject({ provider_message_id: "<m1@x>", webhook_event_id: "evt1", from_email: "neha@example.com", received_at: Date.parse("2026-12-01T08:00:00.000Z") });
      expect(n.msg.headers["auto-submitted"]).toBe("no");
    }
  });
  it("bounce, other events and junk", () => {
    expect(normalizeWebhook({ event_type: "message.bounced", bounce: { recipients: [{ address: "A@x.com", status: "bounced" }] } })).toEqual({ kind: "bounce", recipients: ["a@x.com"], message_id: null });
    expect(normalizeWebhook({ event_type: "message.sent" })).toMatchObject({ kind: "ignored" });
    expect(normalizeWebhook(null)).toMatchObject({ kind: "ignored" });
    expect(normalizeWebhook({ event_type: "message.received", message: {} })).toMatchObject({ kind: "ignored" });
  });
});

describe("POST /api/inbound (signed webhook through the real route)", () => {
  const SECRET = `whsec_${Buffer.from("test-secret-0123456789abcdef").toString("base64")}`;
  const sign = (body: string, id = "msg_1", t = Math.floor(Date.now() / 1000)) => ({
    "svix-id": id, "svix-timestamp": String(t), "svix-signature": new Webhook(SECRET).sign(id, new Date(t * 1000), body),
  });
  const call = async (body: string, headers: Record<string, string>) => {
    const { POST } = await import("@/app/api/inbound/route");
    return POST(new Request("http://localhost/api/inbound", { method: "POST", body, headers }));
  };
  const payload = (id: string, text = "yes +1") =>
    JSON.stringify({ type: "event", event_type: "message.received", event_id: `e-${id}`, message: { message_id: id, from: "Guest 1 <guest1@example.com>", subject: "Re: [EV-01] Invitation", text, timestamp: new Date().toISOString(), headers: {} } });

  it("401 bad/missing signature, 503 without secret, 400 bad JSON, 200 + dedupe, ignored events", async () => {
    process.env.EMAIL_PROVIDER = "mock";
    process.env.AGENTMAIL_WEBHOOK_SECRET = SECRET;
    process.env.AGENTMAIL_INBOX = "basilbrass-events@agentmail.to";
    const g = globalThis as unknown as { __bbMem?: { store: MemoryStore; provider: MockProvider } };
    g.__bbMem = { store, provider };
    const { getDeps } = await import("@/lib/engine/deps");
    const d = getDeps();
    if ("missing" in d) throw new Error("deps missing");
    deps = { ...d.deps, now: Date.now };
    clock.t = Date.now();
    const up = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guests(2), event: event() })), { replace: false });
    if (up.status !== 200) throw new Error();
    await tickRun(deps, up.body.run_id);

    const body = payload("wh-1");
    expect((await call(body, {})).status).toBe(401);
    expect((await call(body, { ...sign(body), "svix-signature": "v1,AAAA" })).status).toBe(401);
    expect((await call(body, sign(body + "tampered"))).status).toBe(401);

    const ok = await call(body, sign(body));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, status: "processed" });
    expect((await store.listGuests(up.body.run_id))[0]).toMatchObject({ state: "ATTENDING", party_size: 2 });
    expect(await (await call(body, sign(body, "msg_2"))).json()).toMatchObject({ status: "duplicate" });

    const junk = "not json";
    expect((await call(junk, sign(junk))).status).toBe(400);
    const other = JSON.stringify({ event_type: "message.delivered" });
    expect(await (await call(other, sign(other))).json()).toMatchObject({ ok: true, status: "ignored" });
    const bounce = JSON.stringify({ event_type: "message.bounced", bounce: { recipients: [{ address: "guest2@example.com" }] } });
    expect((await call(bounce, sign(bounce))).status).toBe(200);
    expect((await store.listGuests(up.body.run_id))[1].email_bounced).toBe(true);

    delete process.env.AGENTMAIL_WEBHOOK_SECRET;
    expect((await call(body, sign(body))).status).toBe(503);
  });
});
