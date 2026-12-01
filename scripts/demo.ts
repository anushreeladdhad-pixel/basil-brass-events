/**
 * Seeds a running dev/mock server with a demo event and signed webhook replies.
 * Usage: npx tsx scripts/demo.ts http://localhost:3115 <WEBHOOK_SECRET>
 */
import { Webhook } from "svix";
import { buildXlsx, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";

const [base = "http://localhost:3000", secret = ""] = process.argv.slice(2);
const names = ["Neha Joshi", "Raj Mehta", "Asha Rao", "Vikram Shah", "Priya Nair", "Karan Malhotra", "Divya Iyer", "Sameer Khan"];
const guests = [GUEST_HEADER, ...names.map((n, i) => [`G00${i + 1}`, n, `guest${i + 1}@example.com`, i === 3 || i === 5 ? "Yes" : "No"])];
const event = [EVENT_HEADER, ["DEMO-01", "Annual Client Dinner", 6, "host@example.com", 1, 10]];

async function main() {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array(await buildXlsx({ guests, event }))]), "demo.xlsx");
  const up = await fetch(`${base}/api/events`, { method: "POST", body: fd });
  console.log("upload", up.status, await up.text());
  await new Promise((r) => setTimeout(r, 1500));
  const wh = new Webhook(secret);
  let n = 0;
  const send = async (num: number, text: string, extra: Record<string, unknown> = {}) => {
    const id = `demo-${++n}`;
    const body = JSON.stringify({ type: "event", event_type: "message.received", event_id: `evt-${id}`, message: { message_id: id, from: `${names[num - 1]} <guest${num}@example.com>`, subject: "Re: [DEMO-01] Invitation: Annual Client Dinner — please RSVP", text, timestamp: new Date().toISOString(), headers: {}, ...extra } });
    const t = new Date();
    const r = await fetch(`${base}/api/inbound`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(Math.floor(t.getTime() / 1000)), "svix-signature": wh.sign(id, t, body), "content-type": "application/json" } });
    console.log(`reply from G00${num}: ${JSON.stringify(text).slice(0, 50)} -> ${r.status} ${(await r.text()).slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 300));
  };
  await send(1, "me and my wife, both veg");
  await send(2, "can't make it, sorry");
  await send(3, "maybe");
  await send(5, "yes! +2, one is vegan and one has a nut allergy");
  await send(6, "haan bhai aa jaunga, meri wife bhi aayegi, hum dono jain hain");
  await send(7, "pls remove me from this list");
  await send(8, "Out of office until Monday", { headers: { "Auto-Submitted": "auto-replied" } });
}
main().catch((e) => { console.error(e); process.exit(1); });
