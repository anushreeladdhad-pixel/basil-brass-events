import type { DietaryItem } from "./types";

/** Canonical report order (PRD §5.7). */
export const CANONICAL_ORDER = [
  "vegetarian",
  "vegan",
  "jain",
  "gluten-free",
  "nut allergy",
  "dairy-free",
  "halal",
  "eggless",
] as const;

const DROP = /^(non[\s-]?veg(etarian)?|no (dietary )?(restrictions?|requirements?|preferences?)|none|nothing|anything|nil|n\/a|no)$/;

/**
 * Normalise one raw dietary label (PRD §8.5).
 * Returns null when the label is not a restriction (dropped).
 */
export function normalizeLabel(raw: string): string | null {
  const s = raw.toLowerCase().replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s || DROP.test(s)) return null;
  if (/\bnon[\s-]?veg/.test(s)) return null;
  if (/\bvegan\b/.test(s)) return "vegan";
  if (/\bjain\b/.test(s)) return "jain";
  if (/\bgluten|\bcel?iac\b/.test(s)) return "gluten-free";
  if (/\bhalal\b/.test(s)) return "halal";
  if (/\begg[\s-]?less\b|\bno eggs?\b|\bwithout eggs?\b/.test(s)) return "eggless";
  if (/\bdairy|\blactose/.test(s)) return "dairy-free";
  if (/\b(peanut|tree nut|nut)s?\b/.test(s)) return "nut allergy";
  if (/\bveg\b|\bvegetarian\b|\bveggie\b|\bshakahari\b|\bpure veg\b/.test(s)) return "vegetarian";
  const cleaned = s.replace(/[^a-z0-9 -]/g, "").trim().slice(0, 30).trim();
  return cleaned || null;
}

/**
 * Normalise + merge a guest's dietary list. Duplicate labels are summed, then
 * each count is clamped to [1, partySize].
 */
export function mergeDietary(items: DietaryItem[], partySize: number): DietaryItem[] {
  const acc = new Map<string, number>();
  for (const it of items ?? []) {
    const label = normalizeLabel(String(it.label ?? ""));
    if (!label) continue;
    const c = Number.isFinite(it.count) && it.count >= 1 ? Math.floor(it.count) : 1;
    acc.set(label, (acc.get(label) ?? 0) + c);
  }
  return [...acc.entries()].map(([label, count]) => ({
    label,
    count: Math.max(1, Math.min(count, Math.max(1, partySize))),
  }));
}

export function sortLabels(labels: string[]): string[] {
  const idx = (l: string) => {
    const i = (CANONICAL_ORDER as readonly string[]).indexOf(l);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...labels].sort((a, b) => idx(a) - idx(b) || a.localeCompare(b));
}
