import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "@/lib/db/memory";
import { MockProvider, ProviderError } from "@/lib/email/provider";
import type { Deps } from "@/lib/engine/deps";
import { retryDue, sendMail } from "@/lib/engine/send";
import { tickAll, tickRun } from "@/lib/engine/tick";
import { handleUpload } from "@/lib/engine/upload";
import * as T from "@/lib/email/templates";
import { validateWorkbook } from "@/lib/validate";
import { buildXlsx, eventWith, EVENT_HEADER, GUEST_HEADER } from "./helpers/workbook";

const MIN = 60_000;
let clock: { t: number };
let store: MemoryStore;
let provider: MockProvider;
let deps: Deps;

beforeEach(() => {
  clock = { t: Date.now() };
  store = new MemoryStore();
  provider = new MockProvider();
  deps = { store, provider, now: () => clock.t, config: { ackDeclines: true, dailyLimit: 100, appBaseUrl: "http://app" } };
});

const guestRows = (n: number, vipIdx = -1) => [
  GUEST_HEADER,
  ...Array.from({ length: n }, (_, i) => [`G${String(i + 1).padStart(3, "0")}`, `Guest ${i + 1}`, `guest${i + 1}@example.com`, i === vipIdx ? "Yes" : "No"]),
];
const ev = (id = "EV-01", cap = 60, gap = 15, win = 45, host = "host@example.com") => [EVENT_HEADER, [id, "Annual Client Dinner", cap, host, gap, win]];
const upload = async (n = 12, event = ev(), replace = false) =>
  handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: guestRows(n), event })), { replace });
const runId = (r: Awaited<ReturnType<typeof upload>>) => (r.status === 200 ? r.body.run_id : "");

describe("upload service", () => {
  it("valid upload persists the event and sends NOTHING by itself", async () => {
    const r = await upload();
    expect(r.status).toBe(200);
    expect(provider.sent).toHaveLength(0);
    expect((await store.listGuests(runId(r))).every((g) => g.state === "NOT_INVITED")).toBe(true);
  });

  it("invalid file: 400, host gets ONE upload error, guests get nothing", async () => {
    const bad = await validateWorkbook(await buildXlsx({ guests: [GUEST_HEADER, ["G1", "A", "", "No"]] }));
    const r = await handleUpload(deps, bad, { replace: false });
    expect(r.status).toBe(400);
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]).toMatchObject({ to: "host@example.com", subject: "[EV-01] Upload error" });
    expect(provider.sent[0].text).toMatch(/Guests row 2: email is missing/);
    // same minute, same host: deduped
    await handleUpload(deps, bad, { replace: false });
    expect(provider.sent).toHaveLength(1);
  });

  it("no host email => no email at all; missing event id => [NO-EVENT-ID]", async () => {
    const a = await validateWorkbook(await buildXlsx({ event: eventWith("host_email", "") }));
    expect((await handleUpload(deps, a, { replace: false })).status).toBe(400);
    expect(provider.sent).toHaveLength(0);
    const b = await validateWorkbook(await buildXlsx({ event: eventWith("event_id", "") }));
    await handleUpload(deps, b, { replace: false });
    expect(provider.sent[0].subject).toBe("[NO-EVENT-ID] Upload error");
  });

  it("duplicate active event_id is rejected; first event untouched", async () => {
    const first = await upload();
    const second = await upload();
    expect(second.status).toBe(400);
    if (second.status === 400) expect(second.body.error_details[0].code).toBe("EVENT_ACTIVE");
    expect((await store.getRun(runId(first)))!.status).toBe("active");
  });

  it("guarded replace: ok for same host, supersedes old run, suppresses its queued mail, notifies host", async () => {
    const first = await upload();
    await tickRun(deps, runId(first));
    const sentBefore = provider.sent.length;
    const second = await upload(5, ev(), true);
    expect(second.status).toBe(200);
    if (second.status === 200) expect(second.body.replaced).toBe(true);
    expect((await store.getRun(runId(first)))!.status).toBe("superseded");
    expect(await tickRun(deps, runId(first))).toEqual({ skipped: "not_active" });
    const notice = provider.sent.slice(sentBefore).find((m) => m.subject === "[EV-01] Event replaced");
    expect(notice?.to).toBe("host@example.com");
    await tickRun(deps, runId(second));
    const newInvite = provider.sent.find((m) => m.to === "guest1@example.com" && m.text.includes("replaces our earlier invitation"));
    expect(newInvite).toBeTruthy();
  });

  it("replace guardrails: host mismatch, window closed, rate limit, invalid file", async () => {
    const first = await upload();
    const mismatch = await upload(3, ev("EV-01", 60, 15, 45, "other@example.com"), true);
    expect(mismatch.status === 400 && mismatch.body.error_details[0].code).toBe("REPLACE_HOST_MISMATCH");
    expect((await store.getRun(runId(first)))!.status).toBe("active");

    await tickRun(deps, runId(first)); // sets t0
    clock.t += 46 * MIN; // window over
    const late = await upload(3, ev(), true);
    expect(late.status === 400 && late.body.error_details[0].code).toBe("REPLACE_NOT_ALLOWED");
  });

  it("replace is limited to 5 per hour", async () => {
    await upload();
    for (let i = 0; i < 5; i++) expect((await upload(2, ev(), true)).status).toBe(200);
    const sixth = await upload(2, ev(), true);
    expect(sixth.status === 400 && sixth.body.error_details[0].code).toBe("REPLACE_LIMIT");
  });

  it("replace=true with nothing active just creates the event", async () => {
    const r = await upload(2, ev(), true);
    expect(r.status === 200 && r.body.replaced).toBe(false);
  });
});

describe("invites", () => {
  it("sends exactly one invite per guest, sets t0/closes_at, marks INVITED", async () => {
    const id = runId(await upload(12));
    const res = await tickRun(deps, id);
    expect(res).toMatchObject({ actions: { invites: 12 } });
    expect(provider.sent).toHaveLength(12);
    expect(new Set(provider.sent.map((m) => m.to)).size).toBe(12);
    for (const m of provider.sent) {
      expect(m.subject.startsWith("[EV-01] ")).toBe(true);
      expect(m.text).toMatch(/Please reply by \d+:\d\d (am|pm), \d+ \w+ \d{4} IST/);
    }
    const run = (await store.getRun(id))!;
    expect(run.t0).toBe(clock.t);
    expect(run.closes_at).toBe(clock.t + 45 * MIN);
    expect((await store.listGuests(id)).every((g) => g.state === "INVITED" && g.invited_at !== null)).toBe(true);
  });

  it("a second tick sends nothing new", async () => {
    const id = runId(await upload(6));
    await tickRun(deps, id);
    await tickRun(deps, id);
    expect(provider.sent).toHaveLength(6);
  });

  it("concurrent ticks never duplicate (lock) and even the raw send is idempotent", async () => {
    provider.delayMs = 2;
    const id = runId(await upload(12));
    const results = await Promise.all(Array.from({ length: 6 }, () => tickRun(deps, id)));
    expect(results.filter((r) => "skipped" in r && r.skipped === "locked").length).toBeGreaterThanOrEqual(1);
    expect(provider.sent).toHaveLength(12);
    expect(new Set(provider.sent.map((m) => m.to)).size).toBe(12);
  });

  it("same idem_key sent from 10 workers at once => one provider call", async () => {
    const id = runId(await upload(1));
    const run = (await store.getRun(id))!;
    const g = (await store.listGuests(id))[0];
    const mail = T.invite({ event_id: "EV-01", event_name: "X", name: "A", close_time: "t" });
    const outs = await Promise.all(Array.from({ length: 10 }, () => sendMail(deps, { run, to: { type: "guest", guest: g }, kind: "invite", seq: 1, mail, priority: "invite" })));
    expect(provider.sent).toHaveLength(1);
    expect(outs.filter((o) => o === "sent")).toHaveLength(1);
  });

  it("tickAll runs several events; a locked/failed event does not stop others", async () => {
    await upload(3, ev("EV-A"));
    await upload(3, ev("EV-B"));
    const s = await tickAll(deps);
    expect(s).toMatchObject({ events: 2, invites: 6, errors: 0 });
    expect(provider.sent.filter((m) => m.subject.startsWith("[EV-A]"))).toHaveLength(3);
    expect(provider.sent.filter((m) => m.subject.startsWith("[EV-B]"))).toHaveLength(3);
  });

  it("never invites after the window has closed", async () => {
    const id = runId(await upload(3));
    await store.setT0(id, clock.t - 60 * MIN); // t0 an hour ago, window 45
    expect(await tickRun(deps, id)).toMatchObject({ actions: { invites: 0, closed: 1 } });
    // nothing to any guest; the only mail is the host's Final headcount
    expect(provider.sent.map((m) => m.to)).toEqual(["host@example.com"]);
    expect(provider.sent[0].subject).toBe("[EV-01] Final headcount");
  });
});

describe("reminders (FR-12)", () => {
  it("t0+gap -> reminder 1, t0+2gap -> reminder 2, never a 3rd; only to silent guests", async () => {
    const id = runId(await upload(4, ev("EV-01", 60, 15, 50)));
    await tickRun(deps, id);
    const gs = await store.listGuests(id);
    // G001 replied (attending), G002 declined
    await store.updateGuest(gs[0].row_id, gs[0].version, { state: "ATTENDING", party_size: 1 });
    await store.updateGuest(gs[1].row_id, gs[1].version, { state: "DECLINED" });
    const base = provider.sent.length;

    clock.t += 14 * MIN;
    await tickRun(deps, id);
    expect(provider.sent.length).toBe(base);

    clock.t += 1 * MIN; // t0 + 15
    await tickRun(deps, id);
    await tickRun(deps, id); // repeat tick, same minute
    let rem = provider.sent.slice(base);
    expect(rem.map((m) => m.to).sort()).toEqual(["guest3@example.com", "guest4@example.com"]);
    expect(rem.every((m) => m.subject === "[EV-01] Reminder: please RSVP for Annual Client Dinner")).toBe(true);

    clock.t += 15 * MIN; // t0 + 30
    await tickRun(deps, id);
    rem = provider.sent.slice(base + 2);
    expect(rem).toHaveLength(2);
    expect(rem[0].subject).toBe("[EV-01] Final reminder: please RSVP for Annual Client Dinner");

    clock.t += 10 * MIN; // t0 + 40, still before close at +50
    await tickRun(deps, id);
    expect(provider.sent).toHaveLength(base + 4);
    const g3 = (await store.listGuests(id))[2];
    expect(g3.reminder_count).toBe(2);
  });

  it("no reminders when gap >= window", async () => {
    const id = runId(await upload(3, ev("EV-01", 60, 45, 45)));
    await tickRun(deps, id);
    clock.t += 44 * MIN;
    await tickRun(deps, id);
    expect(provider.sent).toHaveLength(3); // invites only
  });

  it("only one reminder when 2*gap >= window", async () => {
    const id = runId(await upload(2, ev("EV-01", 60, 30, 45)));
    await tickRun(deps, id);
    clock.t += 30 * MIN;
    await tickRun(deps, id);
    clock.t += 14 * MIN;
    await tickRun(deps, id);
    expect(provider.sent).toHaveLength(2 + 2);
  });
});

describe("sending guarantees", () => {
  it("refuses a subject without [EVENT_ID] and a recipient that is not the guest/host", async () => {
    const id = runId(await upload(1));
    const run = (await store.getRun(id))!;
    const g = (await store.listGuests(id))[0];
    await expect(sendMail(deps, { run, to: { type: "guest", guest: g }, kind: "invite", seq: 1, mail: { subject: "Hello", body: "x" }, priority: "response" })).rejects.toThrow(/Subject must start/);
    await expect(
      sendMail(deps, { run, to: { type: "host", email: "caterer@example.com" }, kind: "final_headcount", seq: 1, mail: { subject: "[EV-01] Final headcount", body: "x" }, priority: "critical" }),
    ).rejects.toThrow(/Recipient not permitted/);
    expect(provider.sent).toHaveLength(0);
  });

  it("transient failure is retried with backoff (1 min), then succeeds once", async () => {
    const id = runId(await upload(1));
    provider.failNext.push(new ProviderError("AgentMail 503: down", { status: 503 }));
    await tickRun(deps, id);
    expect(provider.sent).toHaveLength(0);
    const [row] = await store.listEmails(id);
    expect(row).toMatchObject({ status: "failed", attempts: 1 });
    expect(row.next_attempt_at).toBe(clock.t + MIN);
    expect(await retryDue(deps)).toBe(0); // not due yet
    clock.t += MIN;
    expect(await retryDue(deps)).toBe(1);
    expect(provider.sent).toHaveLength(1);
    expect(await retryDue(deps)).toBe(0);
    // the invite tick then sees it as already sent and marks the guest INVITED, no 2nd mail
    await tickRun(deps, id);
    expect(provider.sent).toHaveLength(1);
    expect((await store.listGuests(id))[0].state).toBe("INVITED");
  });

  it("429 honours Retry-After; permanent 4xx is never retried", async () => {
    const id = runId(await upload(2));
    provider.failNext.push(new ProviderError("429", { status: 429, retryAfterMs: 5_000 }));
    provider.failNext.push(new ProviderError("403 rejected", { status: 403, permanent: true }));
    await tickRun(deps, id);
    const rows = await store.listEmails(id);
    const rl = rows.find((r) => r.error === "429")!;
    const perm = rows.find((r) => r.error === "403 rejected")!;
    expect(rl.next_attempt_at).toBe(clock.t + 5_000);
    expect(perm.attempts).toBe(5);
    clock.t += 10 * 60_000;
    await retryDue(deps);
    expect((await store.listEmails(id)).find((r) => r.id === perm.id)!.status).toBe("failed");
    expect(provider.sent).toHaveLength(1); // only the 429 one recovered
  });

  it("gives up after 5 attempts and surfaces status=failed", async () => {
    const id = runId(await upload(1));
    for (let i = 0; i < 5; i++) provider.failNext.push(new ProviderError("boom"));
    await tickRun(deps, id);
    for (let i = 0; i < 6; i++) {
      clock.t += 20 * MIN;
      await retryDue(deps);
    }
    const [row] = await store.listEmails(id);
    expect(row).toMatchObject({ status: "failed", attempts: 5 });
    expect(provider.sent).toHaveLength(0);
  });

  it("quota: invites are deferred near the daily limit, guests stay NOT_INVITED", async () => {
    deps.config.dailyLimit = 10; // reserve = 3 => at most 7 invites/reminders
    const id = runId(await upload(12));
    const res = await tickRun(deps, id);
    expect(provider.sent).toHaveLength(7);
    expect(res).toMatchObject({ actions: { invites: 7 } });
    expect((await store.listGuests(id)).filter((g) => g.state === "NOT_INVITED")).toHaveLength(5);
    // critical mail still goes through the reserve
    const run = (await store.getRun(id))!;
    const out = await sendMail(deps, { run, to: { type: "host", email: run.host_email }, kind: "final_headcount", seq: 1, mail: { subject: "[EV-01] Final headcount", body: "x" }, priority: "critical" });
    expect(out).toBe("sent");
  });
});
