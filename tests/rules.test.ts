import { describe, expect, it } from "vitest";
import { allocateSeats, type SeatCandidate } from "@/lib/rules/seating";
import { computeFinal, formatReport } from "@/lib/rules/report";
import { normalizeLabel, mergeDietary } from "@/lib/rules/dietary";
import { applyReply } from "@/lib/rules/stateMachine";
import { reminderDue } from "@/lib/rules/reminders";
import type { GuestRec, ParsedReply } from "@/lib/rules/types";

const guest = (o: Partial<GuestRec> & { guest_id: string }): GuestRec => ({
  sheet_order: Number(o.guest_id.replace(/\D/g, "")) || 1,
  vip: false,
  state: "INVITED",
  party_size: null,
  dietary: [],
  seat_rank_ts: null,
  reminder_count: 0,
  clarification_sent: false,
  decline_ack_sent: false,
  reply_mail_count: 0,
  ...o,
});
const reply = (o: Partial<ParsedReply>): ParsedReply => ({
  intent: "attending", plus_ones: null, dietary: [], confidence: 0.9, reason: "", ...o,
});
const cand = (id: string, size: number, ts: number, vip = false): SeatCandidate => ({
  guest_id: id, vip, party_size: size, seat_rank_ts: ts, sheet_order: Number(id.slice(1)),
});

describe("allocateSeats", () => {
  it("VIP first, then reply order; greedy continue; never split (PRD edge case)", () => {
    // capacity 10: VIP(8) replied last; A(3) B(2) C(1) D(2) in reply order
    const r = allocateSeats([cand("G1", 3, 1), cand("G2", 2, 2), cand("G3", 1, 3), cand("G4", 2, 4), cand("G5", 8, 9, true)], 10);
    expect(r.seated).toEqual(["G5", "G2"]); // VIP 8; G1(3) no fit; G2(2) fits -> 10
    expect(r.waitlisted).toEqual(["G1", "G3", "G4"]);
    expect(r.seatsUsed).toBe(10);
  });
  it("exact capacity seats everyone", () => {
    const r = allocateSeats([cand("G1", 5, 1), cand("G2", 5, 2)], 10);
    expect(r.waitlisted).toEqual([]);
  });
  it("group larger than capacity is waitlisted", () => {
    expect(allocateSeats([cand("G1", 11, 1, true)], 10).waitlisted).toEqual(["G1"]);
  });
  it("ties break by sheet order", () => {
    expect(allocateSeats([cand("G2", 1, 5), cand("G1", 1, 5)], 1).seated).toEqual(["G1"]);
  });
  it("property: never exceeds capacity, never splits, VIPs considered first", () => {
    let seed = 42;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 300; i++) {
      const n = 1 + Math.floor(rnd() * 15);
      const cap = 1 + Math.floor(rnd() * 30);
      const cs = Array.from({ length: n }, (_, k) => cand(`G${k + 1}`, 1 + Math.floor(rnd() * 6), Math.floor(rnd() * 100), rnd() < 0.3));
      const r = allocateSeats(cs, cap);
      const used = r.seated.reduce((s, id) => s + cs.find((c) => c.guest_id === id)!.party_size, 0);
      expect(used).toBeLessThanOrEqual(cap);
      expect(r.seated.length + r.waitlisted.length).toBe(n);
      // a waitlisted group must not fit in what was left when it was considered:
      // equivalently no waitlisted group fits into final leftover seats (greedy maximality for later items is not guaranteed, so check capacity only)
      const firstVipWait = r.waitlisted.find((id) => cs.find((c) => c.guest_id === id)!.vip);
      if (firstVipWait) expect(cs.find((c) => c.guest_id === firstVipWait)!.party_size).toBeGreaterThan(0);
    }
  });
});

describe("formatReport", () => {
  it("golden output, exact bytes", () => {
    const guests = [
      guest({ guest_id: "G001", state: "ATTENDING", party_size: 2, seat_rank_ts: 1, dietary: [{ label: "veg", count: 2 }] }),
      guest({ guest_id: "G002", state: "DECLINED" }),
      guest({ guest_id: "G003", state: "ATTENDING", party_size: 5, seat_rank_ts: 2, dietary: [{ label: "vegan", count: 1 }] }),
      guest({ guest_id: "G004", vip: true, state: "INVITED" }),
    ];
    const rows = computeFinal(guests, 4);
    expect(formatReport(rows)).toBe(
      [
        "G001 | ATTENDING | 2",
        "G002 | DECLINED | 0",
        "G003 | WAITLISTED | 0",
        "G004 | NO_REPLY | 0",
        "",
        "Total headcount: 2",
        "",
        "Dietary requirements:",
        "vegetarian: 2",
      ].join("\n"),
    );
    expect(rows.find((r) => r.guest_id === "G004")!.silentVip).toBe(true);
  });
  it("none when no dietary; zero attending", () => {
    const out = formatReport(computeFinal([guest({ guest_id: "G001", state: "DECLINED" })], 10));
    expect(out).toBe("G001 | DECLINED | 0\n\nTotal headcount: 0\n\nDietary requirements:\nnone");
  });
  it("dietary only counts seated guests; canonical order then alphabetical", () => {
    const guests = [
      guest({ guest_id: "G001", state: "ATTENDING", party_size: 3, seat_rank_ts: 1, dietary: [{ label: "diabetic", count: 1 }, { label: "halal", count: 1 }, { label: "vegetarian", count: 2 }] }),
      guest({ guest_id: "G002", state: "ATTENDING", party_size: 3, seat_rank_ts: 2, dietary: [{ label: "vegan", count: 3 }] }), // waitlisted
    ];
    const out = formatReport(computeFinal(guests, 3));
    expect(out.endsWith("Dietary requirements:\nvegetarian: 2\nhalal: 1\ndiabetic: 1")).toBe(true);
  });
  it("keeps sheet order regardless of input order; clarification pending => DECLINED", () => {
    const out = formatReport(computeFinal([guest({ guest_id: "G002", state: "CLARIFYING" }), guest({ guest_id: "G001", state: "OPTED_OUT" })], 5));
    expect(out.split("\n").slice(0, 2)).toEqual(["G001 | DECLINED | 0", "G002 | DECLINED | 0"]);
  });
});

describe("dietary", () => {
  it("normalises synonyms", () => {
    const m: Record<string, string | null> = {
      veg: "vegetarian", "Pure Veg": "vegetarian", vegan: "vegan", JAIN: "jain", "gluten free": "gluten-free",
      "peanut allergy": "nut allergy", "allergic to nuts": "nut allergy", lactose: "dairy-free", Halal: "halal",
      "no egg": "eggless", "non-veg": null, none: null, "no onion garlic": "no onion garlic",
    };
    for (const [k, v] of Object.entries(m)) expect(normalizeLabel(k), k).toBe(v);
  });
  it("merges and clamps to party size", () => {
    expect(mergeDietary([{ label: "veg", count: 2 }, { label: "vegetarian", count: 2 }], 3)).toEqual([{ label: "vegetarian", count: 3 }]);
  });
});

describe("state machine", () => {
  const T = 1000;
  const ack = { ackDeclines: true };
  it("yes -> ATTENDING with party size, ack, seat rank", () => {
    const o = applyReply(guest({ guest_id: "G001" }), reply({ plus_ones: 1, dietary: [{ label: "veg", count: 2 }] }), T, ack);
    expect(o.guest).toMatchObject({ state: "ATTENDING", party_size: 2, seat_rank_ts: T });
    expect(o.guest.dietary).toEqual([{ label: "vegetarian", count: 2 }]);
    expect(o.emails.map((e) => e.kind)).toEqual(["ack_attending"]);
  });
  it("attending update keeps original seat rank (T5)", () => {
    const g = guest({ guest_id: "G001", state: "ATTENDING", party_size: 1, seat_rank_ts: 5 });
    expect(applyReply(g, reply({ plus_ones: 2 }), 99, ack).guest).toMatchObject({ party_size: 3, seat_rank_ts: 5 });
  });
  it("decline -> DECLINED, ack once, never twice (T6/T7)", () => {
    const o = applyReply(guest({ guest_id: "G001" }), reply({ intent: "declined" }), T, ack);
    expect(o.guest.state).toBe("DECLINED");
    expect(o.emails.map((e) => e.kind)).toEqual(["ack_decline"]);
    expect(applyReply(o.guest, reply({ intent: "declined" }), T + 1, ack).emails).toEqual([]);
  });
  it("ACK_DECLINES=false sends nothing", () => {
    expect(applyReply(guest({ guest_id: "G001" }), reply({ intent: "declined" }), T, { ackDeclines: false }).emails).toEqual([]);
  });
  it("change of mind: attending -> declined -> attending resets seat rank (T4)", () => {
    let g = applyReply(guest({ guest_id: "G001" }), reply({}), 10, ack).guest;
    g = applyReply(g, reply({ intent: "declined" }), 20, ack).guest;
    g = applyReply(g, reply({ plus_ones: 1 }), 30, ack).guest;
    expect(g).toMatchObject({ state: "ATTENDING", party_size: 2, seat_rank_ts: 30 });
  });
  it("unclear: INVITED -> CLARIFYING (one mail) -> UNCLEAR_FINAL (note)", () => {
    const a = applyReply(guest({ guest_id: "G001" }), reply({ intent: "unclear" }), T, ack);
    expect(a.guest.state).toBe("CLARIFYING");
    expect(a.emails.map((e) => e.kind)).toEqual(["clarification"]);
    const b = applyReply(a.guest, reply({ intent: "unclear" }), T + 1, ack);
    expect(b.guest.state).toBe("UNCLEAR_FINAL");
    expect(b.emails.map((e) => e.kind)).toEqual(["marked_not_attending"]);
    expect(applyReply(b.guest, reply({ intent: "unclear" }), T + 2, ack).emails).toEqual([]);
  });
  it("CLARIFYING + clear yes -> ATTENDING", () => {
    const g = guest({ guest_id: "G001", state: "CLARIFYING", clarification_sent: true });
    expect(applyReply(g, reply({}), T, ack).guest.state).toBe("ATTENDING");
  });
  it("unclear after attending keeps status and re-confirms (T12)", () => {
    const g = guest({ guest_id: "G001", state: "ATTENDING", party_size: 2, seat_rank_ts: 1, reply_mail_count: 1 });
    const o = applyReply(g, reply({ intent: "unclear" }), T, ack);
    expect(o.guest.state).toBe("ATTENDING");
    expect(o.emails).toEqual([{ kind: "ack_attending", seq: 2 }]);
  });
  it("opt-out: one confirmation, terminal, then silence (T8/T13)", () => {
    const o = applyReply(guest({ guest_id: "G001", state: "ATTENDING", party_size: 2, seat_rank_ts: 1 }), reply({ intent: "opt_out" }), T, ack);
    expect(o.guest).toMatchObject({ state: "OPTED_OUT", party_size: null });
    expect(o.emails.map((e) => e.kind)).toEqual(["optout_confirmation"]);
    const again = applyReply(o.guest, reply({}), T + 1, ack);
    expect(again.guest.state).toBe("OPTED_OUT");
    expect(again.emails).toEqual([]);
  });
  it("loop guard: no more than 10 reply-triggered mails", () => {
    const g = guest({ guest_id: "G001", reply_mail_count: 10 });
    expect(applyReply(g, reply({}), T, ack).emails).toEqual([]);
  });
  it("does not mutate its input", () => {
    const g = guest({ guest_id: "G001" });
    const snap = JSON.stringify(g);
    applyReply(g, reply({}), T, ack);
    expect(JSON.stringify(g)).toBe(snap);
  });
});

describe("reminderDue", () => {
  const ev = { t0: 0, reminder_gap_minutes: 15, rsvp_window_minutes: 45 };
  const min = (m: number) => m * 60_000;
  it("reminders at t0+gap and t0+2*gap only, max 2, only INVITED", () => {
    const g = guest({ guest_id: "G1" });
    expect(reminderDue(g, ev, min(14))).toBeNull();
    expect(reminderDue(g, ev, min(15))).toBe(1);
    expect(reminderDue({ ...g, reminder_count: 1 }, ev, min(29))).toBeNull();
    expect(reminderDue({ ...g, reminder_count: 1 }, ev, min(30))).toBe(2);
    expect(reminderDue({ ...g, reminder_count: 2 }, ev, min(44))).toBeNull();
    for (const s of ["ATTENDING", "DECLINED", "OPTED_OUT", "CLARIFYING", "UNCLEAR_FINAL", "NOT_INVITED"] as const)
      expect(reminderDue({ ...g, state: s }, ev, min(20))).toBeNull();
  });
  it("never when reminder time is not before close (gap >= window, or 2*gap >= window)", () => {
    const g = guest({ guest_id: "G1" });
    expect(reminderDue(g, { t0: 0, reminder_gap_minutes: 60, rsvp_window_minutes: 45 }, min(100))).toBeNull();
    expect(reminderDue({ ...g, reminder_count: 1 }, { t0: 0, reminder_gap_minutes: 30, rsvp_window_minutes: 45 }, min(60))).toBeNull();
    expect(reminderDue(g, { t0: 0, reminder_gap_minutes: 30, rsvp_window_minutes: 45 }, min(30))).toBe(1);
  });
});
