/**
 * LIVE end-to-end test against production with REAL email, using a second AgentMail inbox as the guest
 * (and host), so no personal mailbox is involved and only ONE new recipient is used.
 *
 *   npx tsx --env-file=.env.local scripts/live-e2e.ts https://your-app.vercel.app basilbrass-guest-test@agentmail.to
 */
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";
import { check, sleep, summary } from "./_lib";

const BASE = (process.argv[2] ?? "").replace(/\/$/, "");
const GUEST = process.argv[3] ?? "";
const KEY = process.env.AGENTMAIL_API_KEY ?? "";
const MAIN = process.env.AGENTMAIL_INBOX ?? "";
if (!BASE || !GUEST || !KEY || !MAIN) { console.error("usage: live-e2e.ts <base-url> <guest-inbox>; needs AGENTMAIL_API_KEY and AGENTMAIL_INBOX"); process.exit(2); }

const EV = `LIVE-${Date.now().toString(36).toUpperCase().slice(-5)}`;
const am = (p: string, init: RequestInit = {}) => fetch(`https://api.agentmail.to/v0${p}`, { ...init, headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });

type Msg = { message_id: string; subject: string; timestamp: string; labels?: string[]; from?: unknown };
async function inbox(): Promise<Msg[]> {
  const r = await am(`/inboxes/${encodeURIComponent(GUEST)}/messages?limit=50`);
  return ((await r.json()) as { messages?: Msg[] }).messages ?? [];
}
async function bodyOf(m: Msg): Promise<string> {
  const r = await am(`/inboxes/${encodeURIComponent(GUEST)}/messages/${encodeURIComponent(m.message_id)}`);
  const j = (await r.json()) as { text?: string; extracted_text?: string };
  return j.text ?? j.extracted_text ?? "";
}
async function waitFor<T>(label: string, fn: () => Promise<T | null | undefined | false>, ms: number, every = 4000): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  console.log(`   (timed out waiting for: ${label})`);
  return null;
}
const dash = async () => ((await (await fetch(`${BASE}/api/events/${EV}`)).json()) as any); // eslint-disable-line @typescript-eslint/no-explicit-any
const seen = new Set<string>();
const newMail = async (pred: (m: Msg) => boolean) => (await inbox()).find((m) => pred(m) && !seen.has(m.message_id) && m.labels?.includes("received"));

async function main() {
  console.log(`LIVE test ${EV} on ${BASE}; guest+host = ${GUEST}`);
  const h = (await (await fetch(`${BASE}/api/health`)).json()) as { email: string; db: string };
  check("production is in real-email mode with a database", h.email === "agentmail" && h.db === "configured", h);

  // ---- 1. upload (1 guest, 3-minute window)
  const guests = [GUEST_HEADER, ["G001", "Live Guest", GUEST, "No"]];
  const event = [EVENT_HEADER, [EV, "Live Check Dinner", 5, GUEST, 1, 3]];
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array(await buildXlsx({ guests, event }))]), "live.xlsx");
  const up = await fetch(`${BASE}/api/events`, { method: "POST", body: fd });
  const upj = (await up.json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  check("upload -> 200", up.status === 200 && upj.ok, upj);
  if (!upj.ok) process.exit(1);

  // ---- 2. the invite arrives as a REAL email
  const inv = await waitFor("invite in guest inbox", () => newMail((m) => m.subject.includes(`[${EV}] Invitation`)), 90_000);
  check("invite delivered to the guest inbox with subject [EV-ID] Invitation…", !!inv, inv?.subject);
  if (!inv) process.exit(1);
  seen.add(inv.message_id);
  const invBody = await bodyOf(inv);
  check("invite body asks about attending, plus-ones and dietary needs", /coming\?/.test(invBody) && /bringing anyone/.test(invBody) && /dietary/.test(invBody));

  // ---- 3. reply by real email -> real inbound webhook
  const send = await am(`/inboxes/${encodeURIComponent(GUEST)}/messages/send`, {
    method: "POST",
    body: JSON.stringify({ to: MAIN, subject: `Re: ${inv.subject}`, text: "yes! me and my wife, both veg" }),
  });
  check("guest reply sent through AgentMail", send.ok, await send.clone().text());

  const ack = await waitFor("acknowledgement email", () => newMail((m) => m.subject.includes(`[${EV}] RSVP received`)), 90_000);
  check("guest gets an acknowledgement (real inbound webhook worked end to end)", !!ack, ack?.subject);
  if (ack) {
    seen.add(ack.message_id);
    const b = await bodyOf(ack);
    check("acknowledgement records party size 2 and vegetarian: 2", /Party size: 2/.test(b) && /vegetarian: 2/.test(b), b.slice(0, 300));
    check("acknowledgement promises no seat", /only email you again if seating changes/.test(b) && !/confirmed seat/i.test(b));
  }
  const d1 = await dash();
  check("dashboard shows G001 ATTENDING, party 2", d1.guests?.[0]?.state === "ATTENDING" && d1.guests?.[0]?.party_size === 2, d1.guests?.[0]);
  check("inbound message recorded as processed", d1.inbound?.some((m: any) => m.status === "processed")); // eslint-disable-line @typescript-eslint/no-explicit-any
  console.log("   parse source:", d1.inbound?.[0]?.parse_source, "| parsed:", JSON.stringify(d1.inbound?.[0]?.parse_result));

  // ---- 4. window closes (cron + lazy ticks) -> Final headcount as a REAL email
  console.log(`   waiting for the window to close (closes ${d1.event?.closes_at})...`);
  const fin = await waitFor("final headcount", async () => { await dash(); return newMail((m) => m.subject === `[${EV}] Final headcount`); }, 6 * 60_000, 10_000);
  check("Final headcount received with subject [EV-ID] Final headcount", !!fin, fin?.subject);
  if (fin) {
    seen.add(fin.message_id);
    const body = (await bodyOf(fin)).replace(/\r\n/g, "\n").trim();
    const expected = "G001 | ATTENDING | 2\n\nTotal headcount: 2\n\nDietary requirements:\nvegetarian: 2";
    check("Final headcount body matches the required format EXACTLY", body === expected, JSON.stringify(body));
  }
  const d2 = await dash();
  check("event is closed on the dashboard", d2.event?.status === "closed", d2.event?.status);
  const finals = (d2.emails ?? []).filter((e: any) => e.kind === "final_headcount"); // eslint-disable-line @typescript-eslint/no-explicit-any
  check("exactly one Final headcount was sent", finals.length === 1, finals.length);

  // ---- 5. a late reply gets ONE closing notice and changes nothing
  await am(`/inboxes/${encodeURIComponent(GUEST)}/messages/send`, { method: "POST", body: JSON.stringify({ to: MAIN, subject: `Re: ${inv.subject}`, text: "actually make it +3" }) });
  const late = await waitFor("closing notice", () => newMail((m) => m.subject.includes("are closed")), 90_000);
  check("late reply gets a closing notice", !!late, late?.subject);
  if (late) check("closing notice states the recorded status (ATTENDING, party of 2)", /ATTENDING \(party of 2\)/.test(await bodyOf(late)));
  const d3 = await dash();
  check("late reply changed nothing (still party 2, still one Final headcount)", d3.guests?.[0]?.party_size === 2 && (d3.emails ?? []).filter((e: any) => e.kind === "final_headcount").length === 1); // eslint-disable-line @typescript-eslint/no-explicit-any

  console.log(`\nEvent id for inspection: ${EV}`);
  process.exit(summary() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
