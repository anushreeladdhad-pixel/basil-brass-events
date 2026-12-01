import type { GuestPatch, GuestRow } from "@/lib/db/store";
import type { Deps } from "./deps";

/** Optimistic guest update: try with the version we hold, refetch once on conflict. */
export async function patchGuest(
  deps: Deps,
  g: GuestRow,
  build: (cur: GuestRow) => GuestPatch | null,
): Promise<boolean> {
  let cur = g;
  for (let attempt = 0; attempt < 3; attempt++) {
    const patch = build(cur);
    if (!patch) return true;
    if (await deps.store.updateGuest(cur.row_id, cur.version, patch)) return true;
    const fresh = (await deps.store.listGuests(cur.run_id)).find((x) => x.row_id === cur.row_id);
    if (!fresh) return false;
    cur = fresh;
  }
  return false;
}

