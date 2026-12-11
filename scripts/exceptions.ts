/**
 * Exception sweep (rubric "Exceptions as expected"): every invalid fixture must give HTTP 400 with a clear
 * error, create nothing, and the app must keep running. Then fuzz the endpoints: never a 500, always JSON.
 *
 * Usage (mock server only):  npm run fixtures && npm run exceptions -- http://localhost:3000
 *   env: AGENTMAIL_WEBHOOK_SECRET, CRON_SECRET must match the server's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildXlsx, eventWith, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";
import { check, getView, requireMockServer, summary, upload, type Ctx } from "./_lib";

const ctx: Ctx = {
  base: (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, ""),
  webhookSecret: process.env.AGENTMAIL_WEBHOOK_SECRET ?? "",
  cronSecret: process.env.CRON_SECRET ?? "",
};
const fx = (n: string) => readFileSync(path.join(process.cwd(), "fixtures", `${n}.xlsx`));

const EXPECT: Record<string, string[]> = {
  err_missing_guests_sheet: ["SHEET_MISSING"],
  err_missing_event_sheet: ["SHEET_MISSING"],
  err_missing_columns: ["COLUMN_MISSING"],
  err_empty_guests: ["NO_GUESTS"],
  err_guest_no_email: ["EMAIL_MISSING"],
  err_guest_bad_email: ["EMAIL_INVALID"],
  err_guest_no_id: ["GUEST_ID_MISSING"],
  err_dup_guest_id: ["GUEST_ID_DUPLICATE"],
  err_dup_email: ["EMAIL_DUPLICATE"],
  err_vip_invalid: ["VIP_INVALID"],
  err_event_two_rows: ["EVENT_ROWS"],
  err_event_zero_rows: ["EVENT_ROWS"],
  err_no_event_id: ["EVENT_ID_MISSING"],
  err_no_host_email: ["HOST_EMAIL_MISSING"],
  err_bad_host_email: ["HOST_EMAIL_INVALID"],
  err_capacity_zero: ["NUMBER_INVALID"],
  err_capacity_text: ["NUMBER_INVALID"],
  err_gap_negative: ["NUMBER_INVALID"],
  err_window_missing: ["NUMBER_INVALID"],
  err_many_errors: ["EMAIL_MISSING", "GUEST_ID_DUPLICATE", "EMAIL_INVALID", "VIP_INVALID", "HOST_EMAIL_MISSING"],
  err_not_xlsx: ["NOT_XLSX"],
};

async function main() {
  await requireMockServer(ctx.base);

  console.log("\n== 1. Every invalid fixture: 400 + the right error code, JSON, nothing persisted");
  for (const [name, codes] of Object.entries(EXPECT)) {
    const r = await upload(ctx, fx(name));
    const got: string[] = (r.json?.error_details ?? []).map((d: { code: string }) => d.code);
    check(
      `${name} -> 400 [${codes.join(",")}]`,
      r.status === 400 && r.json?.ok === false && codes.every((c) => got.includes(c)) && Array.isArray(r.json?.errors) && r.json.errors.every((e: unknown) => typeof e === "string" && e.length > 5),
      { status: r.status, got, errors: r.json?.errors },
    );
  }
  const nf = await getView(ctx, "EV-01");
  check("nothing was persisted by any invalid upload (GET /api/events/EV-01 -> 404)", nf.status === 404, nf.status);
  check("err_many_errors lists ALL problems (>= 5 messages)", ((await upload(ctx, fx("err_many_errors"))).json?.errors?.length ?? 0) >= 5);

  console.log("\n== 2. Request-shape fuzz: never a 500, always JSON");
  const big = new Uint8Array(6 * 1024 * 1024).fill(7);
  const cases: [string, () => Promise<{ status: number; json: any; type: string }>][] = [ // eslint-disable-line @typescript-eslint/no-explicit-any
    ["GET /api/events", async () => raw("GET", "/api/events")],
    ["PUT /api/events", async () => raw("PUT", "/api/events")],
    ["DELETE /api/events", async () => raw("DELETE", "/api/events")],
    ["POST /api/events (no body)", async () => raw("POST", "/api/events")],
    ["POST /api/events (JSON body)", async () => raw("POST", "/api/events", JSON.stringify({ file: "x" }), { "content-type": "application/json" })],
    ["POST /api/events (other field name, junk file)", async () => upload(ctx, Buffer.from("junk"), { field: "upload" })],
    ["POST /api/events (zero-byte file)", async () => upload(ctx, new Uint8Array(0))],
    ["POST /api/events (6 MB junk)", async () => upload(ctx, big)],
    ["POST /api/events (random bytes as .xlsx)", async () => upload(ctx, crypto.getRandomValues(new Uint8Array(5000)))],
    ["POST /api/events (a PDF-looking file)", async () => upload(ctx, Buffer.from("%PDF-1.4 fake"), { name: "x.pdf" })],
    ["GET /api/events/<weird id>", async () => raw("GET", "/api/events/%00%20..%2F..%2Fetc")],
    ["GET /api/events/<very long id>", async () => raw("GET", `/api/events/${"A".repeat(3000)}`)],
    ["POST /api/events/EV-01", async () => raw("POST", "/api/events/EV-01")],
    ["GET /api/tick (no secret)", async () => raw("GET", "/api/tick")],
    ["GET /api/tick (wrong secret)", async () => raw("GET", "/api/tick?secret=wrong")],
    ["GET /api/inbound", async () => raw("GET", "/api/inbound")],
    ["POST /api/inbound (no signature)", async () => raw("POST", "/api/inbound", "{}")],
    ["POST /api/inbound (garbage signature)", async () => raw("POST", "/api/inbound", "{}", { "svix-id": "x", "svix-timestamp": "1", "svix-signature": "v1,zzzz" })],
  ];
  for (const [name, fn] of cases) {
    try {
      const r = await fn();
      const jsonOk = r.json !== null || r.type.includes("json");
      check(`${name} -> ${r.status} (not 5xx, JSON)`, r.status < 500 && jsonOk, { status: r.status, type: r.type });
    } catch (e) {
      check(`${name} (request failed)`, false, String(e));
    }
  }
  const health = await fetch(`${ctx.base}/api/health`);
  check("app is still healthy after fuzzing", health.status === 200 && ((await health.json()) as { ok: boolean }).ok === true);

  console.log("\n== 3. Duplicate / replace guardrails over HTTP");
  const good = await buildXlsx({});
  const a = await upload(ctx, good);
  check("valid upload -> 200 with run_id and dashboard_url", a.status === 200 && !!a.json?.run_id && String(a.json?.dashboard_url).endsWith("/events/EV-01"), a.json);
  const dup = await upload(ctx, good);
  check("same event_id again -> 400 EVENT_ACTIVE", dup.status === 400 && dup.json?.error_details?.[0]?.code === "EVENT_ACTIVE", dup.json);
  const other = await buildXlsx({ event: [EVENT_HEADER, ["EV-01", "Other", 60, "other-host@example.com", 15, 45]] });
  const mism = await upload(ctx, other, { replace: true });
  check("replace with a different host -> 400 REPLACE_HOST_MISMATCH", mism.status === 400 && mism.json?.error_details?.[0]?.code === "REPLACE_HOST_MISMATCH", mism.json);
  const bad = await upload(ctx, await buildXlsx({ guests: [GUEST_HEADER], event: eventWith("event_id", "EV-01") }), { replace: true });
  check("replace with an INVALID file leaves the running event untouched", bad.status === 400 && (await getView(ctx, "EV-01")).json?.event?.status === "active", bad.json);
  const rep = await upload(ctx, good, { replace: true });
  check("replace with the same host -> 200 replaced=true", rep.status === 200 && rep.json?.replaced === true, rep.json);
  const old = await getView(ctx, "EV-01", a.json?.run_id);
  check("old run is now 'superseded' and still viewable by run id", old.json?.event?.status === "superseded", old.json?.event);
  const latest = await getView(ctx, "EV-01");
  check("default dashboard shows the newest run", latest.json?.event?.run_id === rep.json?.run_id);

  process.exit(summary() ? 0 : 1);
}

async function raw(method: string, p: string, body?: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${ctx.base}${p}`, { method, body, headers });
  const text = await res.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, type: res.headers.get("content-type") ?? "" };
}

main().catch((e) => { console.error(e); process.exit(1); });
