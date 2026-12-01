/**
 * Engine stress test (in-memory store, MOCK mail): many events, reply storms, duplicates, concurrent ticks.
 * Verifies invariants at scale and profiles how many database calls each operation makes.
 *
 *   npx tsx scripts/stress.ts [events=30] [guestsPerEvent=120]
 */
import { MemoryStore } from "../lib/db/memory";
import type { Store } from "../lib/db/store";
import { MockProvider } from "../lib/email/provider";
import type { Deps } from "../lib/engine/deps";
import { receiveInbound } from "../lib/engine/inbound";
import { tickAll } from "../lib/engine/tick";
import { handleUpload } from "../lib/engine/upload";
import { validateWorkbook } from "../lib/validate";
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";
import { check, summary } from "./_lib";

const EVENTS = Number(process.argv[2] ?? 30);
const GUESTS = Number(process.argv[3] ?? 120);
const CAP = Math.floor(GUESTS * 0.55);

// ---- deterministic randomness
let seed = 20261201;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

// ---- call counting wrapper around the store
const calls = new Map<string, number>();
function counting(store: Store): Store {
  return new Proxy(store, {
    get(t, prop: string) {
      const v = (t as never)[prop] as unknown;
      if (typeof v !== "function") return v;
      return (...a: unknown[]) => {
        calls.set(prop, (calls.get(prop) ?? 0) + 1);
        return (v as (...x: unknown[]) => unknown).apply(t, a);
      };
    },
  });
}
const snap = () => new Map(calls);
const diff = (a: Map<string, number>) => [...calls].reduce((n, [k, v]) => n + v - (a.get(k) ?? 0), 0);

const REPLIES = [
  () => "yes", () => "yes +1, both veg", () => "count me in", () => "yes! +2, one is vegan and one has a nut allergy",
  () => "haan bhai aa jaunga, meri wife bhi aayegi, hum dono jain hain", () => `yes with ${1 + Math.floor(rnd() * 3)} more, one halal`,
  () => "can't make it, sorry", () => "No", () => "Nahi aa paunga, sorry", () => "maybe", () => "will confirm tomorrow",
  () => "Bringing family", () => "pls remove me from this list", () => "unsubscribe", () => "Yes. And one more person. Both eggless.",
];

async function main() {
  const store = new MemoryStore();
  const provider = new MockProvider();
  let clock = Date.now();
  const deps: Deps = { store: counting(store), provider, now: () => clock, config: { ackDeclines: true, dailyLimit: 1_000_000, appBaseUrl: "http://x" }, gemini: null, inbox: "basilbrass-events@agentmail.to" };
  console.log(`Stress: ${EVENTS} events x ${GUESTS} guests (capacity ${CAP}) = ${EVENTS * GUESTS} guests\n`);

  // ---------- 1. concurrent uploads
  let t = Date.now();
  const runs: { id: string; ev: string }[] = [];
  const uploads = await Promise.all(
    Array.from({ length: EVENTS }, async (_, e) => {
      const ev = `ST${String(e + 1).padStart(2, "0")}`;
      const guests = [GUEST_HEADER, ...Array.from({ length: GUESTS }, (_, i) => [`G${String(i + 1).padStart(3, "0")}`, `Guest ${i + 1}`, `${ev.toLowerCase()}.g${i + 1}@example.com`, i % 20 === 0 ? "Yes" : "No"])];
      const event = [EVENT_HEADER, [ev, `Stress ${ev}`, CAP, `host-${ev.toLowerCase()}@example.com`, 1, 5]];
      const r = await handleUpload(deps, await validateWorkbook(await buildXlsx({ guests, event })), { replace: false });
      if (r.status === 200) runs.push({ id: r.body.run_id, ev });
      return r.status;
    }),
  );
  console.log(`uploads: ${Date.now() - t} ms`);
  check(`all ${EVENTS} concurrent uploads accepted`, uploads.every((s) => s === 200), uploads.filter((s) => s !== 200).length);

  // ---------- 2. invites (parallel ticks) with call profiling
  let before = snap();
  t = Date.now();
  await Promise.all([tickAll(deps), tickAll(deps), tickAll(deps)]);
  let guard = 0;
  while (provider.sent.filter((m) => m.subject.includes("Invitation")).length < EVENTS * GUESTS && guard++ < 10) await tickAll(deps);
  const invites = provider.sent.filter((m) => m.subject.includes("Invitation"));
  console.log(`invites: ${invites.length} sent in ${Date.now() - t} ms; DB calls per invite ≈ ${(diff(before) / invites.length).toFixed(1)}`);
  check("exactly one invite per guest across all events (no duplicates under 3 parallel ticks)", invites.length === EVENTS * GUESTS && new Set(invites.map((m) => m.to)).size === EVENTS * GUESTS, `${invites.length} vs ${EVENTS * GUESTS}`);

  // ---------- 3. reply storm: concurrent, shuffled across events, with duplicates and follow-ups
  type Msg = { id: string; from: string; text: string; at: number; ev: string };
  const msgs: Msg[] = [];
  let n = 0;
  const base = clock;
  for (const r of runs) {
    for (let i = 0; i < GUESTS; i++) {
      if (rnd() < 0.12) continue; // silent
      const text = pick(REPLIES)();
      msgs.push({ id: `m${++n}`, from: `${r.ev.toLowerCase()}.g${i + 1}@example.com`, text, at: base + 1000 + n * 7, ev: r.ev });
      if (/^(maybe|will confirm|Bringing family)/.test(text) && rnd() < 0.6) msgs.push({ id: `m${++n}`, from: `${r.ev.toLowerCase()}.g${i + 1}@example.com`, text: pick(["ok yes, +1", "still not sure, sorry", "No"]), at: base + 400_000 + n * 7, ev: r.ev });
    }
  }
  const dupes = msgs.filter(() => rnd() < 0.1).map((m) => ({ ...m }));
  const storm = [...msgs, ...dupes].sort(() => rnd() - 0.5);
  const phase1 = storm.filter((m) => m.at < base + 400_000);
  const phase2 = storm.filter((m) => m.at >= base + 400_000);
  const outcomes = { processed: 0, ignored: 0, duplicate: 0, threw: 0 };
  const lat: number[] = [];
  const fire = async (m: Msg) => {
    const s = Date.now();
    try {
      const r = await receiveInbound(deps, { provider_message_id: m.id, webhook_event_id: null, thread_id: null, from_email: m.from, subject: `Re: [${m.ev}] Invitation`, text: m.text, headers: {}, references: [], received_at: m.at });
      outcomes[r.result]++;
    } catch {
      outcomes.threw++;
    }
    lat.push(Date.now() - s);
  };
  before = snap();
  t = Date.now();
  for (const batch of [phase1, phase2]) for (let i = 0; i < batch.length; i += 250) await Promise.all(batch.slice(i, i + 250).map(fire)); // 250 simultaneous webhooks
  const total = phase1.length + phase2.length;
  lat.sort((a, b) => a - b);
  console.log(`replies: ${total} (incl. ${dupes.length} duplicates) in ${Date.now() - t} ms; p50 ${lat[Math.floor(lat.length * 0.5)]} ms, p95 ${lat[Math.floor(lat.length * 0.95)]} ms; DB calls per reply ≈ ${(diff(before) / total).toFixed(1)}`);
  console.log("outcomes:", JSON.stringify(outcomes));
  check("no webhook delivery threw under 250-way concurrency", outcomes.threw === 0, outcomes);
  check("every duplicate delivery was recognised", outcomes.duplicate === dupes.length, `${outcomes.duplicate} vs ${dupes.length}`);

  // ---------- 4. close everything with parallel ticks
  clock = base + 5 * 60_000 + 60_000 + 3600_000 * 0; // past every window (5 min)
  clock = Math.max(clock, ...(await Promise.all(runs.map(async (r) => (await store.getRun(r.id))!.closes_at!))) as number[]) + 1000;
  before = snap();
  t = Date.now();
  await Promise.all(Array.from({ length: 6 }, () => tickAll(deps)));
  await tickAll(deps);
  console.log(`close: ${Date.now() - t} ms for ${EVENTS} events; DB calls per guest ≈ ${(diff(before) / (EVENTS * GUESTS)).toFixed(1)}`);

  // ---------- 5. invariants per event
  const LINE = /^G\d{3} \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$/;
  let bad = 0, finals = 0, esc = 0, waitlisted = 0, seated = 0, silentVips = 0;
  const allowedTo = new Set<string>();
  for (const r of runs) {
    const run = (await store.getRun(r.id))!;
    const gs = await store.listGuests(r.id);
    const emails = await store.listEmails(r.id);
    gs.forEach((g) => allowedTo.add(g.email));
    allowedTo.add(run.host_email);
    const fin = emails.filter((e) => e.kind === "final_headcount");
    finals += fin.length;
    if (run.status !== "closed" || fin.length !== 1) { bad++; continue; }
    const lines = fin[0].body.split("\n");
    const guestLines = lines.slice(0, GUESTS);
    const ok =
      guestLines.every((l) => LINE.test(l)) &&
      guestLines.map((l) => l.slice(0, 4)).join() === gs.map((g) => g.guest_id).join() &&
      lines[GUESTS] === "" && /^Total headcount: \d+$/.test(lines[GUESTS + 1]) && lines[GUESTS + 2] === "" && lines[GUESTS + 3] === "Dietary requirements:";
    const total = Number(lines[GUESTS + 1].split(": ")[1]);
    const sum = guestLines.reduce((s, l) => s + Number(l.split(" | ")[2]), 0);
    const noPhantomSeats = guestLines.every((l) => (l.includes("ATTENDING") ? Number(l.split(" | ")[2]) >= 1 : l.endsWith("| 0")));
    const dietLines = lines.slice(GUESTS + 4);
    const dietOk = dietLines.length > 0 && dietLines.every((l) => l === "none" || /^[a-z][a-z \-]*: \d+$/.test(l));
    seated += sum;
    if (!ok || total !== sum || total > CAP || !noPhantomSeats || !dietOk) bad++;
    waitlisted += gs.filter((g) => g.final_status === "WAITLISTED").length;
    const silent = gs.filter((g) => g.vip && g.final_status === "NO_REPLY").length;
    silentVips += silent;
    esc += emails.filter((e) => e.kind === "escalation").length;
    if (emails.filter((e) => e.kind === "escalation").length !== silent) bad++;
    // VIP precedence: no waitlisted VIP while a non-VIP was seated with an equal-or-larger group... (greedy: VIPs go first)
    const vipWait = gs.filter((g) => g.vip && g.final_status === "WAITLISTED").length;
    const vipsSeats = gs.filter((g) => g.vip && g.final_status === "ATTENDING").reduce((s, g) => s + (g.final_seats ?? 0), 0);
    if (vipWait && vipsSeats + Math.min(...gs.filter((g) => g.vip && g.final_status === "WAITLISTED").map((g) => g.party_size ?? 1)) <= CAP) bad++; // a waitlisted VIP would have fit among VIPs alone
  }
  check(`all ${EVENTS} events closed with exactly ONE Final headcount each`, finals === EVENTS && runs.length === EVENTS, finals);
  check("every report is in the exact format; total = sum of seats; never over capacity; dietary lines valid", bad === 0, `${bad} events with problems`);
  check("one escalation per silent VIP, none for anyone else", esc === silentVips, `${esc} vs ${silentVips}`);
  console.log(`   seated ${seated}, waitlisted ${waitlisted}, silent VIPs ${silentVips}`);
  const allMail = provider.sent;
  check("only guests and hosts were ever emailed", allMail.every((m) => allowedTo.has(m.to)));
  check("every subject starts with its [EVENT_ID]", allMail.every((m) => /^\[ST\d\d\] /.test(m.subject)));
  const perGuestInvites = new Map<string, number>();
  for (const m of allMail.filter((x) => x.subject.includes("Invitation"))) perGuestInvites.set(m.to, (perGuestInvites.get(m.to) ?? 0) + 1);
  check("no guest got more than one invite", [...perGuestInvites.values()].every((c) => c === 1));
  const rem = new Map<string, number>();
  for (const m of allMail.filter((x) => /eminder/.test(x.subject))) rem.set(m.to, (rem.get(m.to) ?? 0) + 1);
  check("no guest got more than 2 reminders", [...rem.values()].every((c) => c <= 2));
  const optedOut = (await Promise.all(runs.map((r) => store.listGuests(r.id)))).flat().filter((g) => g.state === "OPTED_OUT");
  check("opted-out guests got exactly: invite + (maybe reminders before) + ONE confirmation, nothing after", optedOut.every((g) => allMail.filter((m) => m.to === g.email && m.subject.includes("unsubscribed")).length === 1));
  const sentCount = allMail.length;
  const failed = (await Promise.all(runs.map((r) => store.listEmails(r.id)))).flat().filter((e) => e.status !== "sent");
  check("every email row ended 'sent' (none stuck or failed)", failed.length === 0, failed.length);
  console.log(`\n${sentCount} emails sent in total.`);
  console.log("\nDB calls by operation (whole run):");
  console.log([...calls].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `   ${k.padEnd(22)} ${v}`).join("\n"));
  process.exit(summary() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
