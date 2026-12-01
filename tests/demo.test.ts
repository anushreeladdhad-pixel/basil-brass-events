import { describe, expect, it } from "vitest";
import { buildDemo, simMs, tryReply, TRY_EXAMPLES } from "@/lib/demo/scenario";

const EXPECTED = [
  "G001 | ATTENDING | 2", "G002 | ATTENDING | 4", "G003 | DECLINED | 0", "G004 | DECLINED | 0", "G005 | DECLINED | 0",
  "G006 | WAITLISTED | 0", "G007 | DECLINED | 0", "G008 | ATTENDING | 2", "G009 | NO_REPLY | 0", "G010 | WAITLISTED | 0",
  "G011 | WAITLISTED | 0", "G012 | NO_REPLY | 0", "", "Total headcount: 8", "", "Dietary requirements:", "vegetarian: 2", "jain: 2",
].join("\n");

describe("demo scenario (real rules, parser and templates)", () => {
  it("produces the exact required final report", async () => {
    const d = await buildDemo();
    expect(d.expectedReport).toBe(EXPECTED);
    const last = d.frames.at(-1)!.view;
    const fin = last.emails.filter((e) => e.kind === "final_headcount");
    expect(fin).toHaveLength(1);
    expect(fin[0].body).toBe(EXPECTED);
    expect(fin[0].to).toBe("host@example.com");
    expect(fin[0].subject).toBe("[DEMO-01] Final headcount");
  });

  it("frames are in time order and the event moves active -> closing -> closed", async () => {
    const d = await buildDemo();
    const ts = d.frames.map((f) => f.t);
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
    expect(d.frames[0].view.event.status).toBe("active");
    expect(d.frames[0].view.event.closes_at).toBeNull(); // waits for the first invite
    const st = d.frames.map((f) => f.view.event.status);
    expect(st.indexOf("closing")).toBeGreaterThan(st.indexOf("active"));
    expect(st.at(-1)).toBe("closed");
    expect(d.frames.every((f) => f.caption.length > 5)).toBe(true);
  });

  it("window = 3 simulated minutes = 45 demo seconds after the first invite", async () => {
    const d = await buildDemo();
    const ev = d.frames.find((f) => f.view.event.closes_at)!.view.event;
    expect(Date.parse(ev.closes_at!) - Date.parse(ev.t0!)).toBe(180_000);
    expect(simMs(46) - simMs(1)).toBe(180_000);
  });

  it("never seats more than capacity in any frame; VIP seated first at close", async () => {
    const d = await buildDemo();
    for (const f of d.frames) expect(f.view.totals.attending_seats).toBeLessThanOrEqual(8);
    const g = d.frames.at(-1)!.view.guests;
    expect(g.find((x) => x.guest_id === "G002")).toMatchObject({ vip: true, status: "ATTENDING", seats: 4 });
    expect(g.filter((x) => x.status === "WAITLISTED").map((x) => x.guest_id)).toEqual(["G006", "G010", "G011"]);
  });

  it("emails: one invite each, reminders only to silent guests (max 2), correct escalation/waitlist, only guests+host, [EV-ID] subjects", async () => {
    const d = await buildDemo();
    const em = d.frames.at(-1)!.view.emails;
    expect(em.filter((e) => e.kind === "invite")).toHaveLength(12);
    const rem = (n: string) => em.filter((e) => e.kind === "reminder" && e.guest_id === n).length;
    for (const id of ["G001", "G003", "G004", "G005", "G006", "G007", "G008", "G010", "G011"]) expect(rem(id), id).toBe(0);
    expect(rem("G009")).toBe(2);
    expect(rem("G012")).toBe(2);
    expect(rem("G002")).toBe(1); // replied between reminder 1 and 2
    const esc = em.filter((e) => e.kind === "escalation");
    expect(esc.map((e) => e.subject)).toEqual(["[DEMO-01] ESCALATION [G009]"]);
    expect(em.filter((e) => e.kind === "waitlist").map((e) => e.guest_id).sort()).toEqual(["G006", "G010", "G011"]);
    const iFinal = em.findIndex((e) => e.kind === "final_headcount");
    expect(em.findIndex((e) => e.kind === "escalation")).toBeLessThan(iFinal);
    expect(em.filter((e) => e.kind === "waitlist").every((e) => em.indexOf(e) < iFinal)).toBe(true);
    const allowed = new Set([...Array.from({ length: 12 }, (_, i) => d.frames[0].view.guests[i].email), "host@example.com"]);
    expect(em.every((e) => allowed.has(e.to))).toBe(true);
    expect(em.every((e) => e.subject.startsWith("[DEMO-01] "))).toBe(true);
    // declined / opted out guests only ever got their one response
    expect(em.filter((e) => e.guest_id === "G007").map((e) => e.kind)).toEqual(["invite", "optout_confirmation"]);
    expect(em.filter((e) => e.guest_id === "G003").map((e) => e.kind)).toEqual(["invite", "ack_decline"]);
  });

  it("late reply: ignored with reason, ONE closing notice, report unchanged", async () => {
    const d = await buildDemo();
    const v = d.frames.at(-1)!.view;
    expect(v.inbound.at(-1)).toMatchObject({ status: "ignored", ignore_reason: "after_close", guest_id: "G012" });
    expect(v.emails.filter((e) => e.kind === "closed_notice")).toHaveLength(1);
    expect(v.emails.filter((e) => e.kind === "final_headcount")).toHaveLength(1);
    expect(v.guests.find((g) => g.guest_id === "G012")!.status).toBe("NO_REPLY");
  });

  it("clarification flow: maybe -> still unclear = marked not attending; maybe -> yes = attending", async () => {
    const d = await buildDemo();
    const g = d.frames.at(-1)!.view.guests;
    expect(g.find((x) => x.guest_id === "G005")!.state).toBe("UNCLEAR_FINAL");
    expect(g.find((x) => x.guest_id === "G011")).toMatchObject({ state: "ATTENDING", party_size: 2 });
    expect(g.find((x) => x.guest_id === "G004")!.state).toBe("CLARIFYING");
  });
});

describe("try a reply", () => {
  it("runs the real parser and state machine", async () => {
    const a = await tryReply("me and my wife, both veg");
    expect(a).toMatchObject({ source: "fallback", state: "ATTENDING", party: 2, emails: ["ack_attending"] });
    expect(a.dietary).toEqual([{ label: "vegetarian", count: 2 }]);
    expect(await tryReply("maybe")).toMatchObject({ state: "CLARIFYING", emails: ["clarification"] });
    expect(await tryReply("pls remove me from this list")).toMatchObject({ state: "OPTED_OUT", emails: ["optout_confirmation"] });
    expect(await tryReply("Bringing family")).toMatchObject({ state: "CLARIFYING" });
    for (const t of TRY_EXAMPLES) expect((await tryReply(t)).parsed.intent).toBeTruthy();
  });
});
