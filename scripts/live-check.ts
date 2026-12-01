/**
 * Live integration check: real Supabase + real Gemini, MOCK mail (nothing is emailed).
 * Run: npx tsx --env-file=.env.local scripts/live-check.ts
 * Creates event id LIVE-TEST and deletes everything it created at the end.
 */
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import { SupabaseStore } from "../lib/db/supabase";
import { MockProvider } from "../lib/email/provider";
import { makeGemini } from "../lib/parse/gemini";
import { handleUpload } from "../lib/engine/upload";
import { tickAll, tickRun } from "../lib/engine/tick";
import { receiveInbound } from "../lib/engine/inbound";
import { validateWorkbook } from "../lib/validate";
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";
import type { Deps } from "../lib/engine/deps";

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing ${k}`); return v; };
const warn = (c: boolean, msg: string) => console.log(`${c ? "PASS" : "WARN"}  ${msg}`);
const ok = (c: boolean, msg: string) => { console.log(`${c ? "PASS" : "FAIL"}  ${msg}`); if (!c) process.exitCode = 1; };

async function main() {
  const url = need("SUPABASE_URL"), key = need("SUPABASE_SERVICE_ROLE_KEY");
  const db = createClient(url, key, { auth: { persistSession: false }, realtime: { transport: ws as unknown as never } });
  const cleanup = async () => { await db.from("events").delete().eq("event_id", "LIVE-TEST"); await db.from("inbound_messages").delete().like("provider_message_id", "live-%"); await db.from("email_log").delete().eq("idem_key", "upload_error:live"); };
  await cleanup();

  const gemini = makeGemini(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL);
  ok(!!gemini, `Gemini configured (${process.env.GEMINI_MODEL})`);
  let offset = 0;
  const nowFn = () => Date.now() + offset;
  const provider = new MockProvider();
  const deps: Deps = { store: new SupabaseStore(url, key), provider, now: nowFn, config: { ackDeclines: true, dailyLimit: 1000, appBaseUrl: "http://localhost" }, gemini, inbox: "basilbrass-events@agentmail.to" };

  // --- Gemini live structured output
  if (gemini) {
    for (const [text, want] of [["me and my wife, both veg", "attending"], ["can't make it, sorry", "declined"], ["pls remove me from this list", "opt_out"], ["maybe", "unclear"], ["haan bhai aa jaunga, meri wife bhi aayegi, hum dono veg hain", "attending"]] as const) {
      const r = await gemini(text, "Dinner");
      warn(r?.intent === want, `Gemini "${text}" -> ${r ? `${r.intent} plus=${r.plus_ones} diet=${JSON.stringify(r.dietary)}` : "null (fell back)"}`);
    }
  }

  // --- upload -> persist
  const guests = [GUEST_HEADER, ["G001", "A One", "g1@example.com", "No"], ["G002", "B Two", "g2@example.com", "No"], ["G003", "C Three", "g3@example.com", "No"], ["G004", "D Vip", "g4@example.com", "Yes"]];
  const event = [EVENT_HEADER, ["LIVE-TEST", "Live Check Dinner", 3, "host@example.com", 1, 3]];
  const up = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests, event })), { replace: false });
  ok(up.status === 200, "upload persisted to Supabase");
  if (up.status !== 200) return;
  const run = up.body.run_id;
  const dup = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests, event })), { replace: false });
  ok(dup.status === 400 && dup.body.error_details[0].code === "EVENT_ACTIVE", "duplicate active event rejected (DB unique index)");

  // --- invites + concurrency
  await Promise.all([tickRun(deps, run), tickRun(deps, run), tickRun(deps, run), tickRun(deps, run)]);
  const invites = provider.sent.filter((m) => m.subject.includes("Invitation"));
  ok(invites.length === 4 && new Set(invites.map((m) => m.to)).size === 4, `4 concurrent ticks -> exactly 4 invites (got ${invites.length})`);
  const g = await deps.store.listGuests(run);
  ok(g.every((x) => x.state === "INVITED"), "all guests INVITED in DB");

  // --- replies (real Gemini path)
  let n = 0;
  const reply = (num: number, text: string) => receiveInbound(deps, { provider_message_id: `live-${++n}`, webhook_event_id: null, thread_id: null, from_email: `g${num}@example.com`, subject: "Re: [LIVE-TEST] Invitation", text, headers: {}, references: [], received_at: nowFn() });
  await reply(1, "me and my wife, both veg");
  await reply(2, "can't make it, sorry");
  await reply(3, "yes! +2, one is vegan and one has a nut allergy");
  const dup2 = await receiveInbound(deps, { provider_message_id: "live-1", webhook_event_id: null, thread_id: null, from_email: "g1@example.com", subject: "x", text: "yes", headers: {}, references: [], received_at: nowFn() });
  ok(dup2.result === "duplicate", "duplicate inbound message deduped by DB unique key");
  const g2 = await deps.store.listGuests(run);
  ok(g2[0].state === "ATTENDING" && g2[0].party_size === 2, "G001 ATTENDING party 2");
  ok(g2[1].state === "DECLINED", "G002 DECLINED");
  ok(g2[2].state === "ATTENDING" && g2[2].party_size === 3, "G003 ATTENDING party 3");
  const inbound = await deps.store.listInbound(run);
  console.log("      parse sources:", inbound.map((i) => i.parse_source).join(", "));

  // --- close
  const closes = (await deps.store.getRun(run))!.closes_at!;
  offset = closes + 2000 - Date.now();
  const s = await tickAll(deps);
  ok(s.closed === 1, "window closed by tick");
  const final = provider.sent.find((m) => m.subject === "[LIVE-TEST] Final headcount");
  const esc = provider.sent.find((m) => m.subject === "[LIVE-TEST] ESCALATION [G004]");
  ok(!!esc, "escalation for silent VIP G004 sent");
  ok(!!final && provider.sent.indexOf(esc!) < provider.sent.indexOf(final), "escalation precedes Final headcount");
  console.log("---- Final headcount body ----\n" + final?.text + "\n------------------------------");
  const waits = provider.sent.filter((m) => m.subject.includes("waitlist"));
  ok(waits.length === 1 && waits[0].to === "g3@example.com", "G003 (party 3, capacity 3 but G001 seated first) waitlist notice");
  ok((await deps.store.getRun(run))!.status === "closed", "event status closed");
  const after = provider.sent.length;
  await tickAll(deps); await tickAll(deps);
  ok(provider.sent.length === after, "further ticks send nothing");

  await cleanup();
  const left = await db.from("events").select("id", { count: "exact", head: true }).eq("event_id", "LIVE-TEST");
  ok((left.count ?? 0) === 0, "test data cleaned up");
}
main().catch((e) => { console.error("ERROR", e); process.exit(1); });
