import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "@/lib/db/memory";
import { MockProvider, ProviderError } from "@/lib/email/provider";
import type { Deps } from "@/lib/engine/deps";
import { ESCALATION_GRACE_MS } from "@/lib/engine/close";
import { receiveInbound } from "@/lib/engine/inbound";
import { retryDue } from "@/lib/engine/send";
import { tickAll, tickRun } from "@/lib/engine/tick";
import { handleUpload } from "@/lib/engine/upload";
import type { InboundMsg } from "@/lib/email/inbound";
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

const rows = (vip: number[], n = 8) => [
  GUEST_HEADER,
  ...Array.from({ length: n }, (_, i) => [`G00${i + 1}`, `Guest ${i + 1}`, `guest${i + 1}@example.com`, vip.includes(i + 1) ? "Yes" : "No"]),
];
const ev = (cap: number) => [EVENT_HEADER, ["EV-01", "Annual Client Dinner", cap, "host@example.com", 15, 45]];

async function start(n: number, vip: number[], cap: number) {
  const r = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests: rows(vip, n), event: ev(cap) })), { replace: false });
  if (r.status !== 200) throw new Error("upload");
  await tickRun(deps, r.body.run_id);
  return r.body.run_id;
}
const msg = (from: string, text: string, o: Partial<InboundMsg> = {}): InboundMsg => ({
  provider_message_id: `m-${++seq}`, webhook_event_id: null, thread_id: null, from_email: from,
  subject: "Re: [EV-01] Invitation", text, headers: {}, references: [], received_at: clock.t, ...o,
});
const reply = async (n: number, text: string) => {
  clock.t += 1000; // distinct reply times => deterministic order
  return receiveInbound(deps, msg(`guest${n}@example.com`, text));
};
const closesAt = async (run: string) => (await store.getRun(run))!.closes_at!;
const hostMail = () => provider.sent.filter((m) => m.to === "host@example.com");

describe("closing the window", () => {
  it("full scenario: VIP-first seating, greedy waitlist, escalation, exact final report, correct order", async () => {
    const run = await start(8, [4, 6], 6);
    await reply(1, "me and my wife, both veg"); // G001 non-VIP party 2, first
    await reply(2, "can't make it, sorry"); // G002 declined
    await reply(3, "maybe"); // G003 clarification never answered => DECLINED
    // G004 VIP silent
    await reply(5, "yes! +2"); // G005 party 3, second
    await reply(6, "yes +1"); // G006 VIP party 2, replied after G001/G005 but seated first
    await reply(7, "count me in"); // G007 party 1
    await reply(8, "unsubscribe"); // G008 opted out
    const mailsBeforeClose = provider.sent.length;

    clock.t = (await closesAt(run)) + 5000;
    const s = await tickAll(deps);
    expect(s.closed).toBe(1);
    expect((await store.getRun(run))!.status).toBe("closed");

    const after = provider.sent.slice(mailsBeforeClose);
    const subjects = after.map((m) => `${m.to} :: ${m.subject}`);
    // order: escalation, waitlist, final headcount (last)
    expect(subjects[0]).toBe("host@example.com :: [EV-01] ESCALATION [G004]");
    expect(subjects.at(-1)).toBe("host@example.com :: [EV-01] Final headcount");
    expect(subjects.indexOf("guest5@example.com :: [EV-01] You are on the waitlist for Annual Client Dinner")).toBeGreaterThan(0);
    expect(after).toHaveLength(3);

    // exact report, byte for byte
    expect(after.at(-1)!.text).toBe(
      [
        "G001 | ATTENDING | 2",
        "G002 | DECLINED | 0",
        "G003 | DECLINED | 0",
        "G004 | NO_REPLY | 0",
        "G005 | WAITLISTED | 0",
        "G006 | ATTENDING | 2",
        "G007 | ATTENDING | 1",
        "G008 | DECLINED | 0",
        "",
        "Total headcount: 5",
        "",
        "Dietary requirements:",
        "vegetarian: 2",
      ].join("\n"),
    );
    const total = Number(after.at(-1)!.text.match(/Total headcount: (\d+)/)![1]);
    expect(total).toBeLessThanOrEqual(6); // capacity never exceeded

    // escalation content, waitlist content
    expect(after[0].text).toMatch(/Guest: G004/);
    expect(after.find((m) => m.to === "guest5@example.com")!.text).toMatch(/WAITLIST/);
    // nobody who declined / opted out / was unclear / seated got a closing-time email
    for (const n of [1, 2, 3, 6, 7, 8]) expect(after.some((m) => m.to === `guest${n}@example.com`)).toBe(false);
    // only guests and the host were ever emailed
    const allowed = new Set([...Array.from({ length: 8 }, (_, i) => `guest${i + 1}@example.com`), "host@example.com"]);
    expect(provider.sent.every((m) => allowed.has(m.to))).toBe(true);
    // every subject starts with the event id
    expect(provider.sent.every((m) => m.subject.startsWith("[EV-01] "))).toBe(true);

    // persisted results
    const g = await store.listGuests(run);
    expect(g.map((x) => `${x.final_status}:${x.final_seats}`)).toEqual([
      "ATTENDING:2", "DECLINED:0", "DECLINED:0", "NO_REPLY:0", "WAITLISTED:0", "ATTENDING:2", "ATTENDING:1", "DECLINED:0",
    ]);
  });

  it("repeat ticks and 6 concurrent ticks at close send ONE final headcount and ONE escalation", async () => {
    provider.delayMs = 2;
    const run = await start(4, [1], 10);
    await reply(2, "yes");
    clock.t = (await closesAt(run)) + 1000;
    await Promise.all(Array.from({ length: 6 }, () => tickAll(deps)));
    await tickAll(deps);
    await tickAll(deps);
    expect(hostMail().filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    expect(hostMail().filter((m) => m.subject === "[EV-01] ESCALATION [G001]")).toHaveLength(1);
    expect((await store.getRun(run))!.status).toBe("closed");
  });

  it("nothing to a guest after close except waitlist; a closed event is never ticked again", async () => {
    const run = await start(3, [], 10);
    clock.t = (await closesAt(run)) + 1000;
    await tickAll(deps);
    const n = provider.sent.length;
    clock.t += 60 * MIN;
    expect(await tickRun(deps, run)).toEqual({ skipped: "not_active" });
    await tickAll(deps);
    expect(provider.sent).toHaveLength(n);
  });

  it("no reply from anyone: all NO_REPLY, total 0, dietary none; VIPs escalated, non-VIPs not", async () => {
    const run = await start(3, [2], 10);
    clock.t = (await closesAt(run)) + 1000;
    await tickAll(deps);
    const finalMail = hostMail().find((m) => m.subject === "[EV-01] Final headcount")!;
    expect(finalMail.text).toBe("G001 | NO_REPLY | 0\nG002 | NO_REPLY | 0\nG003 | NO_REPLY | 0\n\nTotal headcount: 0\n\nDietary requirements:\nnone");
    expect(hostMail().filter((m) => m.subject.includes("ESCALATION")).map((m) => m.subject)).toEqual(["[EV-01] ESCALATION [G002]"]);
  });

  it("a VIP who declined, opted out or was unclear is NOT escalated", async () => {
    const run = await start(3, [1, 2, 3], 10);
    await reply(1, "no");
    await reply(2, "unsubscribe");
    await reply(3, "maybe");
    clock.t = (await closesAt(run)) + 1000;
    await tickAll(deps);
    expect(hostMail().some((m) => m.subject.includes("ESCALATION"))).toBe(false);
  });

  it("group bigger than the venue is waitlisted; capacity exactly met seats everyone", async () => {
    const run = await start(3, [], 4);
    await reply(1, "yes +5"); // party 6 > capacity 4
    await reply(2, "yes +1"); // 2
    await reply(3, "yes +1"); // 2 => exactly 4
    clock.t = (await closesAt(run)) + 1000;
    await tickAll(deps);
    const rep = hostMail().find((m) => m.subject === "[EV-01] Final headcount")!.text;
    expect(rep.split("\n").slice(0, 3)).toEqual(["G001 | WAITLISTED | 0", "G002 | ATTENDING | 2", "G003 | ATTENDING | 2"]);
    expect(rep).toContain("Total headcount: 4");
  });

  it("a reply stamped before close but still pending is drained and counted", async () => {
    const run = await start(2, [], 10);
    const closes = await closesAt(run);
    await store.insertInbound({ provider_message_id: "slow", webhook_event_id: null, thread_id: null, from_email: "guest1@example.com", subject: "Re: [EV-01] x", raw_text: "yes +1", headers: {}, received_at: closes - 3000 });
    clock.t = closes + 20_000;
    await tickAll(deps);
    expect(hostMail().find((m) => m.subject === "[EV-01] Final headcount")!.text).toContain("G001 | ATTENDING | 2");
  });

  it("a reply stamped AFTER close does not change the report and gets a closing notice", async () => {
    const run = await start(2, [], 10);
    const closes = await closesAt(run);
    await reply(1, "yes");
    clock.t = closes + 1000;
    await tickAll(deps);
    await receiveInbound(deps, msg("guest2@example.com", "yes +3", { received_at: closes + 2000 }));
    expect(hostMail().filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    const notice = provider.sent.filter((m) => m.to === "guest2@example.com").at(-1)!;
    expect(notice.subject).toBe("[EV-01] RSVPs for Annual Client Dinner are closed");
    expect(notice.text).toContain("NO REPLY RECEIVED");
  });

  it("no reminders are sent at or after close", async () => {
    const run = await start(2, [], 10);
    const before = provider.sent.length;
    clock.t = (await closesAt(run)) + 1000;
    await tickAll(deps);
    expect(provider.sent.slice(before).some((m) => m.subject.includes("eminder"))).toBe(false);
  });
});

describe("resumable close (failures)", () => {
  it("a failing escalation holds back the final; after retry both go out in order", async () => {
    const run = await start(3, [2], 10);
    clock.t = (await closesAt(run)) + 1000;
    provider.failNext.push(new ProviderError("503", { status: 503 }));
    await tickAll(deps);
    expect(hostMail()).toHaveLength(0); // escalation failed => final waits
    expect((await store.getRun(run))!.status).toBe("closing");
    clock.t += 2 * MIN;
    await tickAll(deps); // sweeper retries escalation, close resumes
    clock.t += 1000;
    await tickAll(deps);
    const subjects = hostMail().map((m) => m.subject);
    expect(subjects).toEqual(["[EV-01] ESCALATION [G002]", "[EV-01] Final headcount"]);
    expect((await store.getRun(run))!.status).toBe("closed");
  });

  it("a permanently failing escalation does not block the final past the grace period", async () => {
    const run = await start(3, [2], 10);
    const closes = await closesAt(run);
    clock.t = closes + 1000;
    provider.failNext.push(new ProviderError("403", { status: 403, permanent: true }));
    await tickAll(deps); // escalation is permanently failed => counts as settled
    expect(hostMail().map((m) => m.subject)).toEqual(["[EV-01] Final headcount"]);
  });

  it("final headcount send failure is retried and sent exactly once", async () => {
    const run = await start(2, [], 10);
    clock.t = (await closesAt(run)) + 1000;
    provider.failNext.push(new ProviderError("503", { status: 503 }));
    await tickAll(deps);
    expect(hostMail()).toHaveLength(0);
    clock.t += 2 * MIN;
    await retryDue(deps);
    await tickAll(deps);
    await tickAll(deps);
    expect(hostMail().filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    expect((await store.getRun(run))!.status).toBe("closed");
  });

  it("escalation grace constant is 60 minutes", () => {
    expect(ESCALATION_GRACE_MS).toBe(60 * MIN);
  });
});
