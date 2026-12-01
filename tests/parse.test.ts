import { describe, expect, it } from "vitest";
import { stripQuoted } from "@/lib/parse/strip";
import { fallbackParse } from "@/lib/parse/fallback";
import { parseReply } from "@/lib/parse";
import { makeGemini, validateParsed } from "@/lib/parse/gemini";
import { mergeDietary } from "@/lib/rules/dietary";

const d = (x: { label: string; count: number }[]) => x.map((i) => `${i.label}:${i.count}`).sort().join(",");

/** PRD §8.8 examples through the full pipeline (no Gemini => fallback). */
const EXAMPLES: [string, string, number | null, string][] = [
  ["me and my wife, both veg", "attending", 1, "vegetarian:2"],
  ["can't make it, sorry", "declined", null, ""],
  ["maybe", "unclear", null, ""],
  ["will confirm tomorrow", "unclear", null, ""],
  ["pls remove me from this list", "opt_out", null, ""],
  ["yes! +2, one is vegan and one has a nut allergy", "attending", 2, "nut allergy:1,vegan:1"],
  ["No", "declined", null, ""],
  ["count me in", "attending", null, ""],
  ["haan bhai aa jaunga, meri wife bhi aayegi, hum dono veg hain", "attending", 1, "vegetarian:2"],
  ["Bringing family", "unclear", null, ""],
  ["Yes, coming with 2 kids, all jain", "attending", 2, "jain:3"],
  ["I'll come alone. No onion garlic please.", "attending", 0, "no onion garlic:1"],
  ["Unsubscribe", "opt_out", null, ""],
  ["Sorry can't make it. Please don't email me again.", "opt_out", null, ""],
  ["Not sure yet, will let you know", "unclear", null, ""],
  ["Yes +1 (gluten free)", "attending", 1, "gluten-free:1"],
  ["Nahi aa paunga, sorry", "declined", null, ""],
  ["I may not be able to come", "unclear", null, ""],
  ["Attending with my husband, he's halal.", "attending", 1, "halal:1"],
  ["Yes. And one more person. Both eggless.", "attending", 1, "eggless:2"],
  ["Thanks!\n\nOn Mon, 1 Dec 2026, Basil & Brass wrote:\n> Are you coming?", "unclear", null, ""],
  ["Yes we are 3 of us, one vegetarian", "attending", 2, "vegetarian:1"],
];

describe("parseReply (PRD §8.8 examples, fallback path)", () => {
  it.each(EXAMPLES)("%j", async (text, intent, plus, diet) => {
    const { parsed, source } = await parseReply(text, undefined, { eventName: "X" });
    expect(source).toBe("fallback");
    expect(parsed.intent).toBe(intent);
    if (intent === "attending") {
      expect(parsed.plus_ones ?? 0).toBe(plus ?? 0);
      const party = 1 + (parsed.plus_ones ?? 0);
      expect(d(mergeDietary(parsed.dietary, party))).toBe(diet);
    } else {
      expect(parsed.plus_ones).toBeNull();
      expect(parsed.dietary).toEqual([]);
    }
  });

  it("more edge phrases", async () => {
    const intent = async (t: string) => (await parseReply(t, undefined, { eventName: "X" })).parsed.intent;
    expect(await intent("Yes")).toBe("attending");
    expect(await intent("Yeah sure, see you there")).toBe("attending");
    expect(await intent("No problem, I'll be there")).toBe("attending");
    expect(await intent("Can't make it, maybe next time")).toBe("declined");
    expect(await intent("Please stop emailing me")).toBe("opt_out");
    expect(await intent("???")).toBe("unclear");
    expect(await intent("")).toBe("unclear");
    expect(await intent("Yes, 5 May works for me")).toBe("attending"); // 'May' the month is not a hedge
    expect(await intent("Not coming")).toBe("declined");
  });

  it("'non-veg' is not a restriction", () => {
    expect(fallbackParse("Yes, we eat non-veg").dietary).toEqual([]);
  });

  it("alone beats a family mention", async () => {
    const { parsed } = await parseReply("I'll come alone, my family is travelling", undefined, { eventName: "X" });
    expect(parsed.intent).toBe("attending");
    expect(parsed.plus_ones).toBe(0);
  });
});

describe("stripQuoted", () => {
  it("cuts Gmail 'On ... wrote:' (also wrapped) and > lines", () => {
    expect(stripQuoted("Yes!\n\nOn Mon, 1 Dec 2026 at 10:00, Basil & Brass <x@y.com> wrote:\n> Are you coming?")).toBe("Yes!");
    expect(stripQuoted("Yes!\nOn Mon, 1 Dec 2026 at 10:00 AM, Basil &\nBrass Events <x@y.com> wrote:\n> q")).toBe("Yes!");
    expect(stripQuoted("> old\nYes\n> older")).toBe("Yes");
  });
  it("cuts Outlook headers, original-message markers and signatures", () => {
    expect(stripQuoted("No thanks\n\nFrom: Basil <a@b.com>\nSent: Monday\nTo: me\nSubject: [EV-01]")).toBe("No thanks");
    expect(stripQuoted("Yes\n-----Original Message-----\nstuff")).toBe("Yes");
    expect(stripQuoted("Yes\n-- \nNeha")).toBe("Yes");
    expect(stripQuoted("Yes\nSent from my iPhone")).toBe("Yes");
  });
  it("does not cut a normal sentence starting with 'On'", () => {
    expect(stripQuoted("On second thought yes, I'm coming")).toBe("On second thought yes, I'm coming");
  });
});

describe("Gemini integration (mocked fetch)", () => {
  const body = (obj: unknown) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) }) as Response;

  it("uses valid high-confidence model output", async () => {
    const gem = makeGemini("k", "m", { fetchImpl: async () => body({ intent: "attending", plus_ones: 1, dietary: [{ label: "veg", count: 2 }], confidence: 0.95, reason: "ok" }) });
    const r = await parseReply("me and wife, both veg", undefined, { eventName: "X", gemini: gem });
    expect(r.source).toBe("gemini");
    expect(r.parsed).toMatchObject({ intent: "attending", plus_ones: 1 });
  });
  it("sends temperature 0, JSON schema and the model name", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const gem = makeGemini("k", "gemini-x", { fetchImpl: async (u, i) => ((seen = { url: String(u), init: i! }), body({ intent: "unclear", plus_ones: null, dietary: [], confidence: 0.9, reason: "" })) });
    await gem!("maybe", "Dinner");
    const sent = JSON.parse(seen!.init.body as string);
    expect(seen!.url).toContain("models/gemini-x:generateContent");
    expect(sent.generationConfig).toMatchObject({ temperature: 0, responseMimeType: "application/json" });
    expect(sent.generationConfig.responseSchema.required).toContain("intent");
  });
  it("falls back on HTTP error, timeout, garbage, or invalid schema", async () => {
    const mk = (f: typeof fetch) => makeGemini("k", "m", { fetchImpl: f, timeoutMs: 20 });
    const cases: typeof fetch[] = [
      async () => ({ ok: false, json: async () => ({}) }) as Response,
      async () => { throw new Error("timeout"); },
      async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "not json" }] } }] }) }) as Response,
      async () => body({ intent: "maybe-ish", plus_ones: null, dietary: [], confidence: 1, reason: "" }),
      async () => body({ intent: "attending", plus_ones: -3, dietary: [], confidence: 1, reason: "" }),
    ];
    for (const c of cases) {
      const r = await parseReply("No", undefined, { eventName: "X", gemini: mk(c) });
      expect(r.source).toBe("fallback");
      expect(r.parsed.intent).toBe("declined");
    }
  });
  it("low confidence => fallback result is used", async () => {
    const gem = makeGemini("k", "m", { fetchImpl: async () => body({ intent: "attending", plus_ones: 5, dietary: [], confidence: 0.2, reason: "" }) });
    const r = await parseReply("No", undefined, { eventName: "X", gemini: gem });
    expect(r.source).toBe("fallback");
    expect(r.parsed.intent).toBe("declined");
  });
  it("opt-out guard overrides the model", async () => {
    const gem = makeGemini("k", "m", { fetchImpl: async () => body({ intent: "declined", plus_ones: null, dietary: [], confidence: 0.99, reason: "" }) });
    const r = await parseReply("Can't make it. Unsubscribe me please", undefined, { eventName: "X", gemini: gem });
    expect(r.parsed.intent).toBe("opt_out");
  });
  it("ambiguous-group guard overrides the model", async () => {
    const gem = makeGemini("k", "m", { fetchImpl: async () => body({ intent: "attending", plus_ones: null, dietary: [], confidence: 0.99, reason: "" }) });
    const r = await parseReply("Yes, bringing my family", undefined, { eventName: "X", gemini: gem });
    expect(r.parsed.intent).toBe("unclear");
  });
  it("no key or model => no Gemini at all", () => {
    expect(makeGemini(undefined, "m")).toBeNull();
    expect(makeGemini("k", undefined)).toBeNull();
  });
  it("validateParsed rejects bad shapes", () => {
    expect(validateParsed(null)).toBeNull();
    expect(validateParsed({ intent: "attending", plus_ones: 1.5, dietary: [], confidence: 1 })).toBeNull();
    expect(validateParsed({ intent: "attending", plus_ones: 1, dietary: [{ label: "x", count: 0 }], confidence: 1 })).toBeNull();
    expect(validateParsed({ intent: "attending", plus_ones: 1, dietary: [], confidence: 2 })).toBeNull();
  });
});
