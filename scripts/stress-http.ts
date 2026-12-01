/**
 * HTTP load test against a running MOCK-MAIL server: concurrent uploads, a signed-webhook storm,
 * dashboard read storm, scheduler storm, then verifies every event closed correctly with ONE report.
 *
 *   EMAIL_PROVIDER=mock CRON_SECRET=... AGENTMAIL_WEBHOOK_SECRET=... DAILY_EMAIL_LIMIT=1000000 npm start -- -p 3140
 *   AGENTMAIL_WEBHOOK_SECRET=... CRON_SECRET=... npx tsx scripts/stress-http.ts http://localhost:3140 [events=20] [guests=50]
 */
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";
import { check, getView, requireMockServer, sleep, summary, tick, upload, webhook, type Ctx } from "./_lib";

const ctx: Ctx = {
  base: (process.argv[2] ?? "http://localhost:3140").replace(/\/$/, ""),
  webhookSecret: process.env.AGENTMAIL_WEBHOOK_SECRET ?? "",
  cronSecret: process.env.CRON_SECRET ?? "",
};
const EVENTS = Number(process.argv[3] ?? 20);
const GUESTS = Number(process.argv[4] ?? 50);
const CAP = Math.floor(GUESTS * 0.6);
const STAMP = Date.now().toString(36).toUpperCase().slice(-4);

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0;
async function timed<T>(fn: () => Promise<T>) {
  const s = Date.now();
  try { return { v: await fn(), ms: Date.now() - s, err: null as unknown }; } catch (e) { return { v: null as T | null, ms: Date.now() - s, err: e }; }
}
async function waves<T>(items: T[], size: number, fn: (x: T) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}
const REPLIES = ["yes", "yes +1, both veg", "count me in", "yes! +2, one is vegan and one has a nut allergy", "haan bhai aa jaunga, meri wife bhi aayegi, hum dono jain hain", "can't make it, sorry", "No", "maybe", "pls remove me from this list", "Bringing family"];

async function main() {
  await requireMockServer(ctx.base);
  console.log(`HTTP stress on ${ctx.base}: ${EVENTS} events x ${GUESTS} guests (cap ${CAP})\n`);

  // ---- 1. concurrent uploads
  const ids = Array.from({ length: EVENTS }, (_, e) => `H${STAMP}${String(e + 1).padStart(2, "0")}`);
  let t = Date.now();
  const ups = await Promise.all(ids.map(async (ev) => {
    const guests = [GUEST_HEADER, ...Array.from({ length: GUESTS }, (_, i) => [`G${String(i + 1).padStart(3, "0")}`, `Guest ${i + 1}`, `${ev.toLowerCase()}.g${i + 1}@example.com`, i % 15 === 0 ? "Yes" : "No"])];
    const event = [EVENT_HEADER, [ev, `Load ${ev}`, CAP, `host-${ev.toLowerCase()}@example.com`, 1, 2]];
    return timed(async () => upload(ctx, await buildXlsx({ guests, event })));
  }));
  console.log(`uploads: ${Date.now() - t} ms, latency p50 ${pct(ups.map((u) => u.ms), 0.5)} ms / p95 ${pct(ups.map((u) => u.ms), 0.95)} ms`);
  check(`all ${EVENTS} concurrent uploads returned 200`, ups.every((u) => u.v?.status === 200), ups.map((u) => u.v?.status));
  const runs = ups.map((u) => u.v?.json?.run_id as string);

  // ---- 2. invites went out exactly once each
  await sleep(4000);
  await Promise.all(Array.from({ length: 5 }, () => tick(ctx)));
  let inviteOk = 0;
  for (let i = 0; i < EVENTS; i++) {
    const v = (await getView(ctx, ids[i], runs[i])).json;
    if (v.emails.filter((e: any) => e.kind === "invite").length === GUESTS) inviteOk++; // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  check("every event has exactly one invite per guest", inviteOk === EVENTS, `${inviteOk}/${EVENTS}`);

  // ---- 3. webhook storm: EVENTS x 40 signed replies, 100 at a time
  const msgs = ids.flatMap((ev) => Array.from({ length: Math.min(40, GUESTS) }, (_, i) => ({ ev, n: i + 1, text: REPLIES[(i * 7 + ev.length) % REPLIES.length] })));
  const lat: number[] = [];
  const codes = new Map<number, number>();
  const bodies: string[] = [];
  t = Date.now();
  await waves(msgs, 100, async (m) => {
    const r = await timed(() => webhook(ctx, `${m.ev.toLowerCase()}.g${m.n}@example.com`, m.text, { subject: `Re: [${m.ev}] Invitation`, id: `s-${STAMP}-${m.ev}-${m.n}` }));
    lat.push(r.ms);
    const status = r.v?.status ?? 0;
    codes.set(status, (codes.get(status) ?? 0) + 1);
    if (status !== 200 && bodies.length < 3) bodies.push(await (r.v as Response).text());
  });
  console.log(`webhooks: ${msgs.length} in ${Date.now() - t} ms (${Math.round((msgs.length / (Date.now() - t)) * 1000)}/s), latency p50 ${pct(lat, 0.5)} ms / p95 ${pct(lat, 0.95)} ms / max ${Math.max(...lat)} ms; codes ${JSON.stringify([...codes])}`);
  check("all signed webhooks answered 200 under 100-way concurrency", (codes.get(200) ?? 0) === msgs.length, bodies);
  // redeliver a sample: must all be duplicates
  const redo = await Promise.all(msgs.slice(0, 80).map((m) => webhook(ctx, `${m.ev.toLowerCase()}.g${m.n}@example.com`, m.text, { subject: `Re: [${m.ev}] Invitation`, id: `s-${STAMP}-${m.ev}-${m.n}` }).then((r) => r.json())));
  check("80 redeliveries all reported 'duplicate'", redo.every((r: any) => r.status === "duplicate")); // eslint-disable-line @typescript-eslint/no-explicit-any

  // ---- 4. dashboard + health read storm
  const reads = await Promise.all(Array.from({ length: 300 }, (_, i) => timed(() => getView(ctx, ids[i % EVENTS], runs[i % EVENTS]))));
  const health = await Promise.all(Array.from({ length: 200 }, () => timed(() => fetch(`${ctx.base}/api/health`))));
  const pages = await Promise.all(Array.from({ length: 60 }, (_, i) => timed(() => fetch(`${ctx.base}/events/${ids[i % EVENTS]}`))));
  console.log(`dashboard JSON x300: p50 ${pct(reads.map((r) => r.ms), 0.5)} ms / p95 ${pct(reads.map((r) => r.ms), 0.95)} ms | health x200: p95 ${pct(health.map((r) => r.ms), 0.95)} ms | HTML pages x60: p95 ${pct(pages.map((r) => r.ms), 0.95)} ms`);
  check("300 concurrent dashboard reads all 200", reads.every((r) => r.v?.status === 200));
  check("200 concurrent health checks all 200", health.every((r) => r.v?.status === 200));
  check("60 concurrent dashboard pages all 200", pages.every((r) => r.v?.status === 200));

  // ---- 5. scheduler storm
  const ticks = await Promise.all(Array.from({ length: 40 }, () => timed(() => tick(ctx))));
  check("40 parallel scheduler calls all 200 (locks, no errors)", ticks.every((r) => r.v?.status === 200));
  const noAuth = await Promise.all(Array.from({ length: 20 }, () => fetch(`${ctx.base}/api/tick`)));
  check("scheduler without the secret is always 401", noAuth.every((r) => r.status === 401));

  // ---- 6. let the 2-minute windows close, then verify every report
  console.log("   waiting for the windows to close...");
  const LINE = /^G\d{3} \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$/;
  let closed = 0;
  for (let i = 0; i < 40 && closed < EVENTS; i++) {
    await tick(ctx);
    closed = 0;
    for (let k = 0; k < EVENTS; k++) if ((await getView(ctx, ids[k], runs[k])).json.event.status === "closed") closed++;
    process.stdout.write(`\r   closed ${closed}/${EVENTS}   `);
    if (closed < EVENTS) await sleep(5000);
  }
  console.log("");
  check(`all ${EVENTS} events closed`, closed === EVENTS, closed);
  let badReports = 0, dupFinals = 0, strays = 0;
  for (let k = 0; k < EVENTS; k++) {
    const v = (await getView(ctx, ids[k], runs[k])).json;
    const finals = v.emails.filter((e: any) => e.kind === "final_headcount"); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (finals.length !== 1) { dupFinals++; continue; }
    const lines: string[] = finals[0].body.split("\n");
    const g = lines.slice(0, GUESTS);
    const total = Number(lines[GUESTS + 1]?.split(": ")[1]);
    const sum = g.reduce((s, l) => s + Number(l.split(" | ")[2]), 0);
    if (!g.every((l) => LINE.test(l)) || total !== sum || total > CAP || lines[GUESTS + 3] !== "Dietary requirements:") badReports++;
    const guestsEmails = new Set(v.guests.map((x: any) => x.email)); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (v.emails.some((e: any) => e.to !== v.event.host_email && !guestsEmails.has(e.to))) strays++; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (v.emails.some((e: any) => e.status !== "sent")) strays++; // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  check("every event produced exactly ONE Final headcount", dupFinals === 0, dupFinals);
  check("every report: exact format, total = sum of seats, within capacity", badReports === 0, badReports);
  check("no stray recipients and every email 'sent'", strays === 0, strays);
  const health2 = await fetch(`${ctx.base}/api/health`);
  check("server healthy after the whole run", health2.status === 200);
  process.exit(summary() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
