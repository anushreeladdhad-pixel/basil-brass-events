import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "@/lib/db/memory";
import { MockProvider } from "@/lib/email/provider";
import type { Deps } from "@/lib/engine/deps";
import { receiveInbound } from "@/lib/engine/inbound";
import { tickAll, tickRun } from "@/lib/engine/tick";
import { handleUpload } from "@/lib/engine/upload";
import { buildEventView, LAZY_TICK_MIN_MS, maybeLazyTick, resolveRun } from "@/lib/engine/view";
import { validateWorkbook } from "@/lib/validate";
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "./helpers/workbook";

const MIN = 60_000;
let clock: { t: number };
let store: MemoryStore;
let provider: MockProvider;
let deps: Deps;

beforeEach(() => {
  clock = { t: Date.now() };
  store = new MemoryStore();
  provider = new MockProvider();
  deps = { store, provider, now: () => clock.t, config: { ackDeclines: true, dailyLimit: 10, appBaseUrl: "http://app" }, gemini: null, inbox: "basilbrass-events@agentmail.to" };
});

const guests = [GUEST_HEADER, ["G001", "Ana", "ana@example.com", "No"], ["G002", "Bo", "bo@example.com", "Yes"], ["G003", "Cy", "cy@example.com", "No"]];
const ev = [EVENT_HEADER, ["EV-01", "Annual Client Dinner", 3, "host@example.com", 15, 45]];
async function start() {
  const r = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests, event: ev })), { replace: false });
  if (r.status !== 200) throw new Error();
  return r.body.run_id;
}
const m = (from: string, text: string, id: string) => ({ provider_message_id: id, webhook_event_id: null, thread_id: null, from_email: from, subject: "Re: [EV-01] x", text, headers: {}, references: [], received_at: clock.t });

describe("buildEventView", () => {
  it("shows state, projected status, totals, logs, quota and a countdown while open", async () => {
    const id = await start();
    await tickRun(deps, id);
    clock.t += 1000;
    await receiveInbound(deps, m("ana@example.com", "yes +1, both veg", "a1"));
    await receiveInbound(deps, m("bo@example.com", "no", "a2"));
    const v = await buildEventView(deps, (await store.getRun(id))!);
    expect(v.event).toMatchObject({ event_id: "EV-01", status: "active", venue_capacity: 3 });
    expect(v.event.seconds_to_close).toBeGreaterThan(44 * 60 - 5);
    expect(v.guests.map((g) => `${g.guest_id}:${g.state}:${g.status}:${g.seats}`)).toEqual(["G001:ATTENDING:ATTENDING:2", "G002:DECLINED:DECLINED:0", "G003:INVITED:NO_REPLY:0"]);
    expect(v.guests[0]).toMatchObject({ party_size: 2, dietary: [{ label: "vegetarian", count: 2 }], is_final: false });
    expect(v.totals).toEqual({ attending_seats: 2, waitlisted: 0, declined: 1, no_reply: 1, pending: 1 });
    expect(v.emails.filter((e) => e.kind === "invite")).toHaveLength(3);
    expect(v.emails[0].guest_id).toBe("G001");
    expect(v.inbound).toHaveLength(2);
    expect(v.inbound[0]).toMatchObject({ guest_id: "G001", status: "processed", parse_source: "fallback" });
    expect(v.quota).toEqual({ sent_today: 5, limit: 10, warning: false });
  });

  it("quota warning at >= 80% of the daily limit", async () => {
    deps.config.dailyLimit = 5; // reserve is 3, so only 2 invites go out; two reply acks bring it to 4/5
    const id = await start();
    await tickRun(deps, id);
    expect((await buildEventView(deps, (await store.getRun(id))!)).quota.warning).toBe(false); // 2/5
    await receiveInbound(deps, m("ana@example.com", "yes", "q1"));
    await receiveInbound(deps, m("bo@example.com", "yes", "q2"));
    const v = await buildEventView(deps, (await store.getRun(id))!);
    expect(v.quota).toEqual({ sent_today: 4, limit: 5, warning: true });
  });

  it("after close: final statuses and total headcount match the report; seconds_to_close is 0", async () => {
    const id = await start();
    await tickRun(deps, id);
    clock.t += 1000;
    await receiveInbound(deps, m("ana@example.com", "yes +1", "b1")); // party 2
    clock.t += 1000;
    await receiveInbound(deps, m("cy@example.com", "yes +1", "b2")); // party 2 -> waitlisted (VIP G002 silent, cap 3)
    clock.t = (await store.getRun(id))!.closes_at! + 1000;
    await tickAll(deps);
    const v = await buildEventView(deps, (await store.getRun(id))!);
    expect(v.event.status).toBe("closed");
    expect(v.event.seconds_to_close).toBe(0);
    expect(v.guests.map((g) => `${g.guest_id}:${g.status}`)).toEqual(["G001:ATTENDING", "G002:NO_REPLY", "G003:WAITLISTED"]);
    expect(v.guests.every((g) => g.is_final)).toBe(true);
    expect(v.totals).toMatchObject({ attending_seats: 2, waitlisted: 1, no_reply: 1 });
    expect(v.emails.some((e) => e.kind === "final_headcount" && e.status === "sent")).toBe(true);
    expect(v.emails.some((e) => e.kind === "escalation")).toBe(true);
  });

  it("ignored inbound mail from a known guest appears with its reason", async () => {
    const id = await start();
    await tickRun(deps, id);
    await receiveInbound(deps, { ...m("ana@example.com", "OOO", "c1"), headers: { "auto-submitted": "auto-replied" } });
    const v = await buildEventView(deps, (await store.getRun(id))!);
    expect(v.inbound[0]).toMatchObject({ status: "ignored", ignore_reason: "auto_reply" });
  });
});

describe("resolveRun", () => {
  it("newest run by event id; explicit run id must belong to that event", async () => {
    const a = await start();
    clock.t += 1;
    const r2 = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests, event: ev })), { replace: true });
    if (r2.status !== 200) throw new Error();
    expect((await resolveRun(deps, "EV-01"))!.run_id).toBe(r2.body.run_id);
    expect((await resolveRun(deps, "EV-01", a))!.status).toBe("superseded");
    expect(await resolveRun(deps, "OTHER", a)).toBeNull();
    expect(await resolveRun(deps, "EV-99")).toBeNull();
    expect(await resolveRun(deps, "EV-01", "not-a-run")).toBeNull();
  });
});

describe("lazy tick (FR-43)", () => {
  it("fires at most every 20s per run, only for open runs, and sends the invites", async () => {
    const id = await start();
    const run = (await store.getRun(id))!;
    expect(maybeLazyTick(deps, run)).toBe(true);
    expect(maybeLazyTick(deps, run)).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(provider.sent.filter((x) => x.subject.includes("Invitation"))).toHaveLength(3);
    clock.t += LAZY_TICK_MIN_MS + 1;
    expect(maybeLazyTick(deps, run)).toBe(true);
    expect(maybeLazyTick(deps, { ...run, status: "closed" })).toBe(false);
  });
});

describe("GET /api/events/[eventId] (route)", () => {
  async function call(path: string, method = "GET") {
    const mod = await import("@/app/api/events/[eventId]/route");
    const id = decodeURIComponent(path.split("?")[0].split("/").pop()!);
    const handler = (mod as unknown as Record<string, (r: Request, c: { params: Promise<{ eventId: string }> }) => Promise<Response>>)[method];
    return handler(new Request(`http://localhost${path}`, { method }), { params: Promise.resolve({ eventId: id }) });
  }
  it("200 JSON for a known event, 404 JSON for unknown, 405 for POST", async () => {
    process.env.EMAIL_PROVIDER = "mock";
    (globalThis as unknown as { __bbMem?: unknown }).__bbMem = { store, provider };
    const g = await import("@/lib/engine/deps");
    const d = g.getDeps();
    if ("missing" in d) throw new Error("deps");
    deps = { ...d.deps, now: Date.now, config: { ...d.deps.config, dailyLimit: 100 } };
    clock.t = Date.now();
    await start();

    const ok = await call("/api/events/EV-01");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const j = await ok.json();
    expect(j).toMatchObject({ ok: true, event: { event_id: "EV-01" } });
    expect(j.guests).toHaveLength(3);
    expect(Object.keys(j)).toEqual(expect.arrayContaining(["event", "totals", "guests", "emails", "inbound", "quota"]));

    const nf = await call("/api/events/EV-99");
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ ok: false, errors: ["Event 'EV-99' not found."] });

    const bad = await call(`/api/events/EV-01?run=${"x".repeat(5)}`);
    expect(bad.status).toBe(404);

    const post = await call("/api/events/EV-01", "POST");
    expect(post.status).toBe(405);
  });
});
