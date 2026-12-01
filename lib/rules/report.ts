import { allocateSeats } from "./seating";
import { mergeDietary, sortLabels } from "./dietary";
import type { DietaryItem, FinalStatus, GuestRec } from "./types";

export interface FinalRow {
  guest_id: string;
  sheet_order: number;
  vip: boolean;
  status: FinalStatus;
  seats: number;
  dietary: DietaryItem[]; // only meaningful for ATTENDING
  silentVip: boolean;
}

/** PRD §4.3 mapping + seating (FR-35 b/36/38). Pure. */
export function computeFinal(guests: GuestRec[], capacity: number): FinalRow[] {
  const attending = guests.filter((g) => g.state === "ATTENDING" && (g.party_size ?? 0) >= 1);
  const seating = allocateSeats(
    attending.map((g) => ({
      guest_id: g.guest_id,
      vip: g.vip,
      party_size: g.party_size as number,
      seat_rank_ts: g.seat_rank_ts ?? Number.MAX_SAFE_INTEGER,
      sheet_order: g.sheet_order,
    })),
    capacity,
  );
  const seated = new Set(seating.seated);

  return [...guests]
    .sort((a, b) => a.sheet_order - b.sheet_order)
    .map((g): FinalRow => {
      let status: FinalStatus;
      switch (g.state) {
        case "NOT_INVITED":
        case "INVITED":
          status = "NO_REPLY";
          break;
        case "ATTENDING":
          status = seated.has(g.guest_id) ? "ATTENDING" : "WAITLISTED";
          break;
        default: // CLARIFYING, DECLINED, OPTED_OUT, UNCLEAR_FINAL
          status = "DECLINED";
      }
      const seats = status === "ATTENDING" ? (g.party_size as number) : 0;
      return {
        guest_id: g.guest_id,
        sheet_order: g.sheet_order,
        vip: g.vip,
        status,
        seats,
        dietary: status === "ATTENDING" ? mergeDietary(g.dietary, seats) : [],
        silentVip: g.vip && status === "NO_REPLY",
      };
    });
}

/**
 * The exact Final headcount body (PRD §5.7). No greeting, no signature.
 * Lines are joined with "\n"; there is no trailing newline.
 */
export function formatReport(rows: FinalRow[]): string {
  const ordered = [...rows].sort((a, b) => a.sheet_order - b.sheet_order);
  const lines = ordered.map((r) => `${r.guest_id} | ${r.status} | ${r.seats}`);
  const total = ordered.reduce((s, r) => s + r.seats, 0);

  const counts = new Map<string, number>();
  for (const r of ordered) {
    if (r.status !== "ATTENDING") continue;
    for (const d of r.dietary) counts.set(d.label, (counts.get(d.label) ?? 0) + d.count);
  }
  const dietLines = sortLabels([...counts.keys()]).map((l) => `${l}: ${counts.get(l)}`);

  return [
    ...lines,
    "",
    `Total headcount: ${total}`,
    "",
    "Dietary requirements:",
    ...(dietLines.length ? dietLines : ["none"]),
  ].join("\n");
}
