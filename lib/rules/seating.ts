export interface SeatCandidate {
  guest_id: string;
  vip: boolean;
  party_size: number;
  seat_rank_ts: number;
  sheet_order: number;
}

export interface SeatingResult {
  seated: string[]; // guest_ids in seating order
  waitlisted: string[]; // guest_ids in consideration order
  seatsUsed: number;
}

/**
 * FR-36. VIPs first, then non-VIPs; each by (seat_rank_ts, sheet_order).
 * Greedy: a group is never split; if it does not fit it is waitlisted and we
 * continue with later (possibly smaller) groups. Capacity is never exceeded.
 */
export function allocateSeats(candidates: SeatCandidate[], capacity: number): SeatingResult {
  const cmp = (a: SeatCandidate, b: SeatCandidate) =>
    a.seat_rank_ts - b.seat_rank_ts || a.sheet_order - b.sheet_order;
  const ordered = [
    ...candidates.filter((c) => c.vip).sort(cmp),
    ...candidates.filter((c) => !c.vip).sort(cmp),
  ];
  let remaining = Math.max(0, capacity);
  const seated: string[] = [];
  const waitlisted: string[] = [];
  for (const c of ordered) {
    if (c.party_size >= 1 && c.party_size <= remaining) {
      seated.push(c.guest_id);
      remaining -= c.party_size;
    } else {
      waitlisted.push(c.guest_id);
    }
  }
  return { seated, waitlisted, seatsUsed: Math.max(0, capacity) - remaining };
}
