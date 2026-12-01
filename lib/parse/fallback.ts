import type { DietaryItem, ParsedReply } from "@/lib/rules/types";

/** Deterministic keyword/regex parser (PRD §8.6). Also used for the guards in parseReply. */

export const OPT_OUT_RE =
  /\b(unsubscribe|opt[\s-]?out|stop\s+(emailing|sending|mailing|contacting|messaging)|remove\s+me|take\s+me\s+off|do\s*n[o']?t\s+(email|contact|mail|send)|do\s+not\s+(email|contact|mail|send)|leave\s+me\s+alone|mat\s+bhejo|email\s+mat\s+karo|mail\s+mat)\b/i;

const DEFINITIVE_DECLINE_RE =
  /\b((can'?t|cannot|can\s+not)\s+(make|attend|come|join|be\s+there)|won'?t\s+be\s+(coming|able\s+to\s+(make|attend|come|join))|unable\s+to\s+(attend|make|come|join)|not\s+coming|will\s+not\s+(attend|come)|not\s+attending|regret|declin\w*|nahi\s+(aa|aaunga|aunga|aayenge|aa\s+paunga|aa\s+paungi|aa\s+payenge|aa\s+sakta|aa\s+sakti|aa\s+sakte)|won'?t\s+(attend|come))\b/i;

const HEDGE_RE =
  /\b(maybe|might|may\s+(not|be|come|join|attend|make|bring)|perhaps|not\s+sure|unsure|not\s+certain|tentative|depends|let\s+me\s+check|will\s+check|will\s+confirm|will\s+let\s+you\s+know|let\s+you\s+know|get\s+back\s+to\s+you|i'?ll\s+(confirm|check|let\s+you\s+know|get\s+back)|confirm\s+(it\s+)?(later|tomorrow)|yet\s+to\s+decide|still\s+thinking|shayad|pata\s+nahi|dekhte\s+hain|baad\s+mein)\b/i;

const DECLINE_SIMPLE_RE =
  /^\W*(no|nope|nah|nahi|na|nay)\W*$|\bnot\s+able\s+to\s+(make|attend|come)\b|\b(sorry|unfortunately)\b[^.]*\b(no|not|can'?t|cannot)\b|\bpass\s+on\s+this\b/i;

const ATTEND_RE =
  /\b(yes+|yeah|yep|yup|sure|definitely|absolutely|count\s+(me|us)\s+in|confirm(ed)?|i'?ll\s+(be\s+there|come|attend|join)|will\s+(be\s+there|attend|come|join)|attending|coming|see\s+you|looking\s+forward|haan|han|haa|ha|zaroor|jarur|pakka|aa\s+jaunga|aa\s+jaungi|aunga|aaunga|aayenge|aa\s+rahe(\s+hain)?)\b/i;

const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, do: 2, teen: 3 };
const NUM = "(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)";
const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUM_WORDS[s.toLowerCase()] ?? NaN);

const RELATIONS =
  "wife|husband|spouse|partner|girlfriend|boyfriend|fianc[eé]e?|friend|colleague|son|daughter|mother|mom|father|dad|boss|brother|sister|kid|child|biwi|patni|pati";

export const GROUP_WORD_RE = /\b(family|kids|children|friends|colleagues|team|few|some|couple\s+of|parivar|bachche|bachhe)\b/i;
const ALONE_RE = /\b(alone|solo|just\s+me|only\s+me|by\s+myself|akela|akele|akeli)\b/i;
const HAS_COUNT_RE = new RegExp(`\\b(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\b`, "i");

export function hasUnquantifiedGroup(text: string): boolean {
  return GROUP_WORD_RE.test(text) && !ALONE_RE.test(text) && !HAS_COUNT_RE.test(text);
}

/** Additional people the guest is bringing, or null if not stated. */
export function extractPlusOnes(text: string): number | null {
  if (ALONE_RE.test(text)) return 0;
  let m: RegExpMatchArray | null;
  if ((m = text.match(/\+\s*(\d+)/))) return Number(m[1]);
  if ((m = text.match(new RegExp(`\\bplus\\s+${NUM}\\b`, "i")))) return toNum(m[1]);
  if ((m = text.match(new RegExp(`\\bwe\\s+(?:are|r)\\s+${NUM}\\b`, "i")))) return Math.max(0, toNum(m[1]) - 1);
  if ((m = text.match(new RegExp(`\\bparty\\s+of\\s+${NUM}\\b`, "i")))) return Math.max(0, toNum(m[1]) - 1);
  if ((m = text.match(new RegExp(`\\b${NUM}\\s+of\\s+us\\b`, "i")))) return Math.max(0, toNum(m[1]) - 1);
  if ((m = text.match(new RegExp(`\\b${NUM}\\s+(?:more|others?|additional|extra|guests?|people|persons?|friends|kids|children|colleagues)\\b`, "i")))) return toNum(m[1]);
  if ((m = text.match(new RegExp(`\\bbring(?:ing)?\\s+${NUM}\\b`, "i")))) return toNum(m[1]);
  const rel = new Set<string>();
  const relRe = new RegExp(`\\b(?:my|meri|mera|with\\s+(?:a|one))\\s+(${RELATIONS})\\b`, "gi");
  for (const r of text.matchAll(relRe)) rel.add(r[1].toLowerCase());
  if (rel.size) return rel.size;
  return null;
}

const DIET_PATTERNS: [string, RegExp][] = [
  ["vegan", /\bvegan\b/i],
  ["jain", /\bjain\b/i],
  ["gluten free", /\bgluten[\s-]?free\b|\bceliac\b|\bcoeliac\b/i],
  ["nut allergy", /\bnut\s+allerg\w*|\bpeanut\w*|\ballergic\s+to\s+(?:tree\s+)?nuts?\b|\bnut[\s-]?free\b/i],
  ["dairy free", /\bdairy[\s-]?free\b|\blactose\b/i],
  ["halal", /\bhalal\b/i],
  ["eggless", /\begg[\s-]?less\b|\bno\s+eggs?\b|\bwithout\s+eggs?\b/i],
  ["vegetarian", /(?<!non[\s-]?)\b(?:pure\s+)?(?:veg|vegetarian|veggie|shakahari)\b/i],
  ["no onion garlic", /\bno\s+onions?(?:[\s,]+(?:and\s+|or\s+)?(?:no\s+)?garlic)?\b|\bno\s+garlic\b/i],
];
const ALL_RE = /\b(both|all|everyone|everybody|dono|hum\s+sab|sabhi|all\s+of\s+us|we\s+are\s+all)\b/i;

export function extractDietary(text: string, partySize: number): DietaryItem[] {
  const out: DietaryItem[] = [];
  for (const [label, re] of DIET_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    // an explicit "N <label>" quantity wins; else both/all => party size; else 1
    const q = text.match(new RegExp(`${NUM}\\s+(?:are\\s+|is\\s+|of\\s+them\\s+)?(?:pure\\s+)?(?:${re.source.replace(/\(\?<![^)]*\)/g, "")})`, "i"));
    let count = q && !Number.isNaN(toNum(q[1])) && !/^\+/.test(q[1]) ? toNum(q[1]) : ALL_RE.test(text) ? partySize : 1;
    count = Math.max(1, Math.min(count, partySize));
    out.push({ label, count });
  }
  return out;
}

/** Full fallback parse (PRD §8.6). `text` must already have quoted history stripped. */
export function fallbackParse(text: string): ParsedReply {
  const t = text.trim();
  const mk = (intent: ParsedReply["intent"], reason: string, confidence: number, plus: number | null = null, dietary: DietaryItem[] = []): ParsedReply => ({
    intent, plus_ones: plus, dietary, confidence, reason,
  });
  if (!t) return mk("unclear", "empty_reply", 0.3);
  if (OPT_OUT_RE.test(t)) return mk("opt_out", "opt_out_phrase", 0.9);
  if (DEFINITIVE_DECLINE_RE.test(t)) return mk("declined", "definitive_decline", 0.8);
  if (HEDGE_RE.test(t)) return mk("unclear", "hedged", 0.7);
  if (DECLINE_SIMPLE_RE.test(t)) return mk("declined", "decline_keyword", 0.7);
  if (ATTEND_RE.test(t)) {
    const plus = extractPlusOnes(t);
    const party = 1 + (plus ?? 0);
    return mk("attending", "attend_keyword", 0.7, plus, extractDietary(t, party));
  }
  // No explicit yes, but the guest described who is coming or what they eat (and did not decline or hedge):
  // "me and my wife, both veg", "just me, jain" => attending.
  const plus = extractPlusOnes(t);
  const diet = extractDietary(t, 1 + (plus ?? 0));
  if (plus !== null || diet.length) return mk("attending", "implied_attend", 0.55, plus, diet);
  return mk("unclear", "no_keyword", 0.3);
}
