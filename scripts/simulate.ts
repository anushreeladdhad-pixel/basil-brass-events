/**
 * End-to-end simulation in REAL TIME against a running MOCK-MAIL server (PRD §14.4).
 * 12 guests, capacity 8, reminder gap 1 min, window 3 min. Replies arrive as signed AgentMail webhooks.
 *
 *   EMAIL_PROVIDER=mock CRON_SECRET=... AGENTMAIL_WEBHOOK_SECRET=whsec_... npm run start
 *   AGENTMAIL_WEBHOOK_SECRET=... CRON_SECRET=... npm run sim -- http://localhost:3000
 *
 * Refuses to run unless /api/health reports email="mock" (so no real mail is sent and no AgentMail
 * recipient allowance is used).
 */
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";
import { check, getView, requireMockServer, sleep, summary, tick, upload, webhook, type Ctx } from "./_lib";

const ctx: Ctx = {
  base: (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, ""),
  webhookSecret: process.env.AGENTMAIL_WEBHOOK_SECRET ?? "",
  cronSecret: process.env.CRON_SECRET ?? "",
};
const WINDOW_MIN = Number(process.env.SIM_WINDOW_MIN ?? 3);
const GAP_MIN = Number(process.env.SIM_GAP_MIN ?? 1);
const EV = `SIM-${Date.now().toString(36).toUpperCase()}`;
const HOST = "host@example.com";
const addr = (n: number) => `guest${n}@example.com`;
const gid = (n: number) => `G${String(n).padStart(3, "0")}`;
const VIPS = new Set([2, 9]);

type Email = { kind: string; to: string; subject: string; body: string; status: string; ts: string };

const view = async (run: string) => (await getView(ctx, EV, run)).json;
const emails = (v: any): Email[] => v.emails; // eslint-disable-line @typescript-eslint/no-explicit-any
const to = (v: any, n: number) => emails(v).filter((e) => e.to === addr(n)); // eslint-disable-line @typescript-eslint/no-explicit-any
const by = (xs: Email[], kind: string) => xs.filter((e) => e.kind === kind);

const EXPECTED_REPORT = [
  "G001 | ATTENDING | 2",
  "G002 | ATTENDING | 4",
  "G003 | DECLINED | 0",
  "G004 | DECLINED | 0",
  "G005 | DECLINED | 0",
  "G006 | WAITLISTED | 0",
  "G007 | DECLINED | 0",
  "G008 | ATTENDING | 2",
  "G009 | NO_REPLY | 0",
  "G010 | WAITLISTED | 0",
  "G011 | WAITLISTED | 0",
  "G012 | NO_REPLY | 0",
  "",
  "Total headcount: 8",
  "",
  "Dietary requirements:",
  "vegetarian: 2",
  "jain: 2",
].join("\n");

async function main() {
  await requireMockServer(ctx.base);
  console.log(`Simulating ${EV} (window ${WINDOW_MIN} min, gap ${GAP_MIN} min) against ${ctx.base}`);

  // ---- 1. upload
  const guests = [GUEST_HEADER, ...Array.from({ length: 12 }, (_, i) => [gid(i + 1), `Guest ${i + 1}`, addr(i + 1), VIPS.has(i + 1) ? "Yes" : "No"])];
  const event = [EVENT_HEADER, [EV, "Simulation Dinner", 8, HOST, GAP_MIN, WINDOW_MIN]];
  const file = await buildXlsx({ guests, event });
  const up = await upload(ctx, file);
  check("upload -> 200 with run_id", up.status === 200 && !!up.json?.run_id, up.json);
  const run: string = up.json.run_id;
  const dup = await upload(ctx, file);
  check("second upload of the active event -> 400 EVENT_ACTIVE", dup.status === 400 && dup.json?.error_details?.[0]?.code === "EVENT_ACTIVE");

  // ---- 2. invites
  let v: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let i = 0; i < 40; i++) {
    v = await view(run);
    if (by(emails(v), "invite").length >= 12) break;
    await sleep(500);
  }
  const invites = by(emails(v), "invite");
  check("12 invites sent, one per guest", invites.length === 12 && new Set(invites.map((e) => e.to)).size === 12, invites.length);
  check("every subject starts with [EVENT_ID]", emails(v).every((e) => e.subject.startsWith(`[${EV}] `)));
  check("event window opened (t0/closes_at set)", !!v.event.closes_at && v.event.seconds_to_close > 0);
  check("invites ask about attendance, plus-ones and dietary needs", /coming\?/.test(invites[0].body) && /bringing anyone/.test(invites[0].body) && /dietary/.test(invites[0].body));

  // ---- 3. replies (signed webhooks), in the order that defines seating
  const say = async (n: number, text: string, o: Parameters<typeof webhook>[3] = {}) => {
    const r = await webhook(ctx, addr(n), text, { subject: `Re: [${EV}] Invitation: Simulation Dinner — please RSVP`, name: `Guest ${n}`, ...o });
    await sleep(120);
    return r;
  };
  const first = await say(1, "yes +1, both veg", { id: `sim-fixed-${EV}` });
  check("signed reply accepted (200 processed)", first.status === 200 && (await first.json()).status === "processed");
  await say(3, "can't make it, sorry");
  await say(4, "maybe");
  await say(5, "will confirm tomorrow");
  await say(6, "yes! +2, one is vegan and one has a nut allergy");
  await say(7, "pls remove me from this list");
  await say(8, "haan bhai aa jaunga, meri wife bhi aayegi, hum dono jain hain");
  await say(10, "count me in");
  await say(11, "maybe");
  await say(5, "still not sure, sorry");
  await say(11, "ok yes, +1");
  await say(2, "yes +3"); // VIP, replies last, must be seated first

  // noise that must be handled and ignored
  const dupe = await say(1, "yes +1, both veg", { id: `sim-fixed-${EV}` });
  check("duplicate webhook delivery -> status duplicate", (await dupe.json()).status === "duplicate");
  const bad = await say(12, "yes", { badSig: true });
  check("bad webhook signature -> 401", bad.status === 401);
  const ooo = await say(12, "I am out of office", { headers: { "Auto-Submitted": "auto-replied" } });
  check("auto-reply ignored", (await ooo.json()).reason === "auto_reply");
  const unk = await webhook(ctx, "stranger@nowhere.test", "yes", { subject: "hello" });
  check("unknown sender ignored", (await unk.json()).reason === "unknown_sender");

  v = await view(run);
  const rows = Object.fromEntries(v.guests.map((g: any) => [g.guest_id, g])); // eslint-disable-line @typescript-eslint/no-explicit-any
  check("G001 ATTENDING party 2 veg:2", rows.G001.state === "ATTENDING" && rows.G001.party_size === 2 && rows.G001.dietary[0]?.count === 2, rows.G001);
  check("G003 DECLINED", rows.G003.state === "DECLINED");
  check("G004 CLARIFYING (one clarification, unanswered)", rows.G004.state === "CLARIFYING");
  check("G005 UNCLEAR_FINAL (unclear twice)", rows.G005.state === "UNCLEAR_FINAL");
  check("G007 OPTED_OUT", rows.G007.state === "OPTED_OUT");
  check("G011 ATTENDING after clarifying (party 2)", rows.G011.state === "ATTENDING" && rows.G011.party_size === 2);
  check("G012 still INVITED (auto-reply did not count)", rows.G012.state === "INVITED");

  const r1 = to(v, 1), r3 = to(v, 3), r4 = to(v, 4), r5 = to(v, 5), r7 = to(v, 7), r11 = to(v, 11);
  check("G001 ack records party size and promises no seat", /Party size: 2/.test(by(r1, "ack_attending")[0]?.body ?? "") && !/confirmed seat/i.test(by(r1, "ack_attending")[0]?.body ?? ""));
  check("G003 got exactly one decline ack", by(r3, "ack_decline").length === 1);
  check("G004 got exactly one clarification", by(r4, "clarification").length === 1);
  check("G005: one clarification then one marked-not-attending note", by(r5, "clarification").length === 1 && by(r5, "marked_not_attending").length === 1);
  check("G007 got exactly one unsubscribe confirmation", by(r7, "optout_confirmation").length === 1);
  check("G011: clarification then attending ack", by(r11, "clarification").length === 1 && by(r11, "ack_attending").length >= 1);

  // ---- 4. run the clock: reminders, then close. Ticks every 10 s like a cron job.
  console.log("   waiting for the window to close (real time)...");
  let closed = false;
  let concurrent = false;
  const deadline = Date.now() + (WINDOW_MIN + 4) * 60_000;
  while (Date.now() < deadline) {
    v = await view(run);
    if (v.event.status === "closed") { closed = true; break; }
    if (v.event.seconds_to_close === 0 && !concurrent) {
      concurrent = true; // hammer the scheduler with parallel ticks exactly at close
      const rs = await Promise.all(Array.from({ length: 5 }, () => tick(ctx)));
      check("5 parallel ticks at close all answered 200", rs.every((r) => r.status === 200));
    } else await tick(ctx);
    process.stdout.write(`\r   status=${v.event.status} closes in ${v.event.seconds_to_close}s, reminders so far=${by(emails(v), "reminder").length}   `);
    await sleep(10_000);
  }
  console.log("");
  check("window closed and event status is 'closed'", closed);
  v = await view(run);
  const all = emails(v);

  // ---- 5. assertions on what was sent
  const reminders = by(all, "reminder");
  const remindedTo = [...new Set(reminders.map((e) => e.to))].sort();
  check("reminders went ONLY to the silent guests (G009, G012)", JSON.stringify(remindedTo) === JSON.stringify([addr(9), addr(12)].sort()), remindedTo);
  check("at most 2 reminders each", [9, 12].every((n) => to(v, n).filter((e) => e.kind === "reminder").length === 2));
  check("reminder subjects: Reminder then Final reminder", by(to(v, 9), "reminder").map((e) => e.subject.split(":")[0].replace(`[${EV}] `, "")).join("|") === "Reminder|Final reminder");
  check("no reminder after any reply (declined / opted out / clarifying / attending)", [1, 2, 3, 4, 5, 6, 7, 8, 10, 11].every((n) => by(to(v, n), "reminder").length === 0));
  check("nobody who declined or opted out was emailed after their one response", by(to(v, 3), "ack_decline").length === 1 && to(v, 3).filter((e) => e.kind !== "invite").length === 1 && to(v, 7).filter((e) => e.kind !== "invite").length === 1);

  const esc = by(all, "escalation");
  check("exactly one escalation, for silent VIP G009, to the host", esc.length === 1 && esc[0].to === HOST && esc[0].subject === `[${EV}] ESCALATION [G009]`, esc.map((e) => e.subject));
  const finals = by(all, "final_headcount");
  check("exactly ONE Final headcount, to the host only (even with 5 concurrent ticks)", finals.length === 1 && finals[0].to === HOST && finals[0].subject === `[${EV}] Final headcount`, finals.length);
  check("escalation precedes Final headcount", all.indexOf(esc[0]) < all.indexOf(finals[0]));
  check("Final headcount body matches the required format EXACTLY", finals[0]?.body === EXPECTED_REPORT, finals[0]?.body);
  const wait = by(all, "waitlist");
  check("waitlist notices to G006, G010, G011 only, each once", JSON.stringify(wait.map((e) => e.to).sort()) === JSON.stringify([addr(6), addr(10), addr(11)].sort()) && wait.every((e) => /WAITLIST/.test(e.body)));
  check("waitlist notices go out before the final headcount", wait.every((e) => all.indexOf(e) < all.indexOf(finals[0])));
  check("total headcount never exceeds capacity (8)", Number(finals[0]?.body.match(/Total headcount: (\d+)/)?.[1]) <= 8);
  check("dietary counts only seated guests (vegan/nut from waitlisted G006 excluded)", !/vegan|nut allergy/.test(finals[0]?.body ?? ""));
  const allowed = new Set([HOST, ...Array.from({ length: 12 }, (_, i) => addr(i + 1))]);
  check("only guests and the host were ever emailed (never the caterer)", all.every((e) => allowed.has(e.to)));
  check("every email sent successfully", all.every((e) => e.status === "sent"), all.filter((e) => e.status !== "sent").length);
  check("no guest received more than 1 invite", by(all, "invite").length === new Set(by(all, "invite").map((e) => e.to)).size);
  check("dashboard statuses match the report", v.guests.map((g: any) => `${g.guest_id}:${g.status}`).join(",") === "G001:ATTENDING,G002:ATTENDING,G003:DECLINED,G004:DECLINED,G005:DECLINED,G006:WAITLISTED,G007:DECLINED,G008:ATTENDING,G009:NO_REPLY,G010:WAITLISTED,G011:WAITLISTED,G012:NO_REPLY"); // eslint-disable-line @typescript-eslint/no-explicit-any
  check("inbound log recorded ignored mail with reasons", ["auto_reply"].every((r) => v.inbound.some((m: any) => m.ignore_reason === r))); // eslint-disable-line @typescript-eslint/no-explicit-any

  // ---- 6. after close
  const before = emails(v).length;
  const late = await webhook(ctx, addr(12), "yes! sorry for the delay", { subject: `Re: [${EV}] Invitation`, name: "Guest 12" });
  check("late reply accepted but ignored (after_close)", (await late.json()).reason === "after_close");
  const late2 = await webhook(ctx, addr(12), "hello??", { subject: `Re: [${EV}] Invitation`, name: "Guest 12" });
  check("second late reply ignored", (await late2.json()).reason === "after_close");
  await tick(ctx);
  v = await view(run);
  const notices = by(to(v, 12), "closed_notice");
  check("late replier got ONE closing notice saying no seat reserved", notices.length === 1 && /NO REPLY RECEIVED/.test(notices[0].body) && emails(v).length === before + 1, notices.length);
  check("late reply changed nothing: still exactly one Final headcount and G012 NO_REPLY", by(emails(v), "final_headcount").length === 1 && v.guests.find((g: any) => g.guest_id === "G012").status === "NO_REPLY"); // eslint-disable-line @typescript-eslint/no-explicit-any
  const opted = await webhook(ctx, addr(7), "actually count me in", { subject: `Re: [${EV}] Invitation` });
  check("opted-out guest is never emailed again (even after close)", (await opted.json()).status === "ignored" && to(await view(run), 7).filter((e) => e.kind !== "invite").length === 1);

  process.exit(summary() ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
