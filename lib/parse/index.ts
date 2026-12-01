import type { ParsedReply } from "@/lib/rules/types";
import { fallbackParse, hasUnquantifiedGroup, OPT_OUT_RE } from "./fallback";
import type { GeminiFn } from "./gemini";
import { stripQuoted } from "./strip";

export interface ParseOutcome {
  parsed: ParsedReply;
  source: "gemini" | "fallback";
  clean_text: string;
}

export const CONFIDENCE_FLOOR = 0.5;
export const MAX_PLUS_ONES = 50;

/**
 * strip quoted history -> (Gemini | regex fallback) -> deterministic guards (PRD §8.4).
 * The model never decides: the guards below override it.
 */
export async function parseReply(
  rawText: string,
  extractedText: string | undefined,
  ctx: { eventName: string; gemini?: GeminiFn | null },
): Promise<ParseOutcome> {
  let clean = stripQuoted(rawText ?? "");
  if (!clean && extractedText) clean = stripQuoted(extractedText);
  if (!clean) {
    return { parsed: { intent: "unclear", plus_ones: null, dietary: [], confidence: 0.3, reason: "empty_reply" }, source: "fallback", clean_text: "" };
  }

  const fb = fallbackParse(clean);
  let ai: ParsedReply | null = null;
  if (ctx.gemini) {
    try {
      ai = await ctx.gemini(clean, ctx.eventName);
    } catch {
      ai = null;
    }
  }
  const useAi = !!ai && ai.confidence >= CONFIDENCE_FLOOR;
  let parsed: ParsedReply = { ...(useAi ? (ai as ParsedReply) : fb) };
  const source = useAi ? "gemini" : "fallback";

  // Guard 1: anyone who asked to be left alone is never emailed again, whatever the model said.
  if (OPT_OUT_RE.test(clean)) parsed = { ...parsed, intent: "opt_out", reason: "opt_out_guard" };

  // Guard 2: an unquantified group ("bringing family") is unclear (brief + PRD FR-23).
  if (parsed.intent === "attending" && (parsed.plus_ones === null || parsed.plus_ones === 0) && hasUnquantifiedGroup(clean)) {
    parsed = { ...parsed, intent: "unclear", plus_ones: null, dietary: [], reason: "ambiguous_group" };
  }

  // Guard 3: implausible party size.
  if (parsed.intent === "attending" && (parsed.plus_ones ?? 0) > MAX_PLUS_ONES) {
    parsed = { ...parsed, intent: "unclear", plus_ones: null, dietary: [], reason: "party_too_large" };
  }

  if (parsed.intent !== "attending") parsed = { ...parsed, plus_ones: null, dietary: [] };
  return { parsed, source, clean_text: clean };
}
