import { sortLabels } from "@/lib/rules/dietary";

/** Pure helpers behind the dashboard visuals (floor plan, donut, sparkline, dietary bars). */

export interface SeatSpec {
  filled: boolean;
  guest_id?: string;
  name?: string;
  vip?: boolean;
  /** First seat of a party (shows initials). */
  lead?: boolean;
}
export interface TableSpec {
  index: number;
  seats: SeatSpec[];
}

/**
 * Lays seated parties onto round tables: VIPs first, then by guest id, filling seat after seat, table after table.
 * A party of 3 takes 3 consecutive seats. Anything beyond capacity is ignored (the allocator never produces it).
 */
export function assignSeats(guests: { guest_id: string; name: string; vip: boolean; seats: number }[], capacity: number, perTable = 8): TableSpec[] {
  const order = guests.filter((g) => g.seats > 0).sort((a, b) => Number(b.vip) - Number(a.vip) || a.guest_id.localeCompare(b.guest_id));
  const flat: SeatSpec[] = [];
  for (const g of order) for (let i = 0; i < g.seats; i++) flat.push({ filled: true, guest_id: g.guest_id, name: g.name, vip: g.vip, lead: i === 0 });
  const total = Math.max(0, Math.floor(capacity));
  const tables: TableSpec[] = [];
  for (let t = 0; t < Math.ceil(total / perTable); t++) {
    const n = Math.min(perTable, total - t * perTable);
    tables.push({ index: t + 1, seats: Array.from({ length: n }, (_, i) => flat[t * perTable + i] ?? { filled: false }) });
  }
  return tables;
}

/** Position of seat i of n around a circle of radius r (seat 0 at 12 o'clock, clockwise). */
export function seatXY(i: number, n: number, r: number) {
  const a = (i / n) * Math.PI * 2 - Math.PI / 2;
  return { x: r * Math.cos(a), y: r * Math.sin(a) };
}

export interface DonutSeg {
  key: string;
  value: number;
  dasharray: string;
  dashoffset: number;
}
/** SVG stroke segments for a donut with radius r. Empty array when there is nothing to draw. */
export function donutSegments(items: { key: string; value: number }[], r: number): DonutSeg[] {
  const C = 2 * Math.PI * r;
  const total = items.reduce((s, x) => s + Math.max(0, x.value), 0);
  if (total <= 0) return [];
  let acc = 0;
  return items.map((x) => {
    const len = (Math.max(0, x.value) / total) * C;
    const seg = { key: x.key, value: x.value, dasharray: `${len} ${C - len}`, dashoffset: -acc };
    acc += len;
    return seg;
  });
}

/** Cumulative count of events at bins+1 evenly spaced points between start and end. */
export function repliesSeries(times: number[], startMs: number, endMs: number, bins = 14): number[] {
  const span = Math.max(1, endMs - startMs);
  return Array.from({ length: bins + 1 }, (_, i) => {
    const edge = startMs + (span * i) / bins;
    return times.filter((t) => t <= edge).length;
  });
}

/** SVG path data (line and filled area) for a series inside a w x h box. */
export function sparkPaths(values: number[], w: number, h: number, pad = 4) {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? (w - pad * 2) / (values.length - 1) : 0;
  const pts = values.map((v, i) => ({ x: pad + i * step, y: h - pad - (v / max) * (h - pad * 2) }));
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1] ?? { x: pad, y: h - pad };
  const area = pts.length ? `${line} L${last.x.toFixed(1)} ${h - pad} L${pts[0].x.toFixed(1)} ${h - pad} Z` : "";
  return { line, area, last };
}

export const DIET_EMOJI: Record<string, string> = {
  vegetarian: "🥬", vegan: "🌱", jain: "🪷", "gluten-free": "🌾", "nut allergy": "🥜", "dairy-free": "🥛", halal: "🍖", eggless: "🥚",
};

/** Per-person dietary totals over seated guests only, in the report's canonical order. */
export function dietaryTotals(guests: { status: string; dietary: { label: string; count: number }[] }[]) {
  const m = new Map<string, number>();
  for (const g of guests) {
    if (g.status !== "ATTENDING") continue;
    for (const d of g.dietary) m.set(d.label, (m.get(d.label) ?? 0) + d.count);
  }
  return sortLabels([...m.keys()]).map((label) => ({ label, count: m.get(label) as number }));
}
