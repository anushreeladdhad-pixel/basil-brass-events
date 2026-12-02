import { describe, expect, it } from "vitest";
import { assignSeats, dietaryTotals, donutSegments, repliesSeries, seatXY, sparkPaths } from "@/lib/viz";

const g = (guest_id: string, seats: number, vip = false) => ({ guest_id, name: `Guest ${guest_id}`, vip, seats });

describe("assignSeats (floor plan)", () => {
  it("VIPs sit first, parties take consecutive seats, only the first seat of a party is the lead", () => {
    const t = assignSeats([g("G3", 2), g("G1", 3, true), g("G2", 1)], 8);
    const flat = t.flatMap((x) => x.seats);
    expect(flat.map((s) => s.guest_id ?? "-").join(",")).toBe("G1,G1,G1,G2,G3,G3,-,-");
    expect(flat.filter((s) => s.lead).map((s) => s.guest_id)).toEqual(["G1", "G2", "G3"]);
    expect(flat[0].vip).toBe(true);
  });
  it("splits capacity into tables of 8 with a smaller last table", () => {
    const t = assignSeats([], 21);
    expect(t.map((x) => x.seats.length)).toEqual([8, 8, 5]);
    expect(t.map((x) => x.index)).toEqual([1, 2, 3]);
    expect(t.flatMap((x) => x.seats).every((s) => !s.filled)).toBe(true);
  });
  it("seats fill across table boundaries and total seats never exceed capacity", () => {
    const t = assignSeats([g("A", 5), g("B", 5)], 12);
    expect(t.flatMap((x) => x.seats)).toHaveLength(12);
    expect(t.flatMap((x) => x.seats).filter((s) => s.filled)).toHaveLength(10);
    expect(t[0].seats[7].guest_id).toBe("B"); // party B spans tables
    expect(t[1].seats[0].guest_id).toBe("B");
  });
  it("ignores parties beyond capacity and zero/negative capacity", () => {
    expect(assignSeats([g("A", 9)], 4).flatMap((x) => x.seats).filter((s) => s.filled)).toHaveLength(4);
    expect(assignSeats([g("A", 2)], 0)).toEqual([]);
    expect(assignSeats([g("A", 2)], -3)).toEqual([]);
  });
});

describe("seatXY", () => {
  it("places seats on a circle starting at 12 o'clock", () => {
    const a = seatXY(0, 8, 50);
    expect(a.x).toBeCloseTo(0);
    expect(a.y).toBeCloseTo(-50);
    expect(seatXY(2, 8, 50).x).toBeCloseTo(50); // quarter turn = 3 o'clock
    for (let i = 0; i < 8; i++) expect(Math.hypot(seatXY(i, 8, 50).x, seatXY(i, 8, 50).y)).toBeCloseTo(50);
  });
});

describe("donutSegments", () => {
  it("segments add up to the full circumference and are laid end to end", () => {
    const r = 40, C = 2 * Math.PI * r;
    const s = donutSegments([{ key: "a", value: 3 }, { key: "b", value: 1 }, { key: "c", value: 0 }, { key: "d", value: 4 }], r);
    const lens = s.map((x) => Number(x.dasharray.split(" ")[0]));
    expect(lens.reduce((a, b) => a + b, 0)).toBeCloseTo(C);
    expect(lens[0]).toBeCloseTo(C * (3 / 8));
    expect(s[1].dashoffset).toBeCloseTo(-lens[0]);
    expect(s[3].dashoffset).toBeCloseTo(-(lens[0] + lens[1] + lens[2]));
  });
  it("returns nothing when there is nothing to draw", () => {
    expect(donutSegments([{ key: "a", value: 0 }], 40)).toEqual([]);
    expect(donutSegments([], 40)).toEqual([]);
  });
});

describe("repliesSeries and sparkPaths", () => {
  it("is cumulative, monotonic, starts at 0 and ends at the total", () => {
    const s = repliesSeries([10, 20, 20, 55, 90, 100], 0, 100, 10);
    expect(s).toHaveLength(11);
    expect(s[0]).toBe(0);
    expect(s.at(-1)).toBe(6);
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeGreaterThanOrEqual(s[i - 1]);
  });
  it("handles an empty or zero-length window", () => {
    expect(repliesSeries([], 5, 5, 4)).toEqual([0, 0, 0, 0, 0]);
  });
  it("builds valid path data inside the box", () => {
    const p = sparkPaths([0, 1, 3, 3, 6], 200, 60);
    expect(p.line.startsWith("M")).toBe(true);
    expect(p.line.match(/L/g)).toHaveLength(4);
    expect(p.area.endsWith("Z")).toBe(true);
    expect(p.last.x).toBeCloseTo(196);
    expect(p.last.y).toBeCloseTo(4); // the max value reaches the top padding
    expect(sparkPaths([0, 0], 100, 40).line).toContain("M"); // flat zero series does not divide by zero
    expect(sparkPaths([], 100, 40).line).toBe("");
  });
});

describe("dietaryTotals", () => {
  it("counts per person over seated guests only, in the report's order", () => {
    const t = dietaryTotals([
      { status: "ATTENDING", dietary: [{ label: "jain", count: 2 }, { label: "vegetarian", count: 1 }] },
      { status: "ATTENDING", dietary: [{ label: "vegetarian", count: 2 }, { label: "no onion garlic", count: 1 }] },
      { status: "WAITLISTED", dietary: [{ label: "vegan", count: 3 }] },
      { status: "DECLINED", dietary: [{ label: "halal", count: 1 }] },
    ]);
    expect(t).toEqual([{ label: "vegetarian", count: 3 }, { label: "jain", count: 2 }, { label: "no onion garlic", count: 1 }]);
  });
});
