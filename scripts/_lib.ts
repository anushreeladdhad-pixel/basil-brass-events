import { Webhook } from "svix";

/** Shared helpers for the simulation / exception scripts. */
export interface Ctx { base: string; webhookSecret: string; cronSecret: string }

let pass = 0, fail = 0;
export function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${name}${!cond && detail !== undefined ? `\n        -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}
export const summary = () => { console.log(`\n${pass} passed, ${fail} failed`); return fail === 0; };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** SAFETY: refuse to run against a server that would send real email. */
export async function requireMockServer(base: string) {
  let h: { email?: string } = {};
  try { h = (await (await fetch(`${base}/api/health`)).json()) as { email?: string }; } catch { /* fallthrough */ }
  if (h.email !== "mock") {
    console.error(`Refusing to run: ${base}/api/health does not report email="mock".\nStart a mock server (EMAIL_PROVIDER=mock) so no real email is sent and no AgentMail recipient allowance is used.`);
    process.exit(2);
  }
}

export async function upload(ctx: Ctx, buf: Uint8Array | Buffer, opts: { replace?: boolean; field?: string; name?: string } = {}) {
  const fd = new FormData();
  fd.append(opts.field ?? "file", new Blob([new Uint8Array(buf)]), opts.name ?? "event.xlsx");
  if (opts.replace) fd.append("replace", "true");
  const res = await fetch(`${ctx.base}/api/events`, { method: "POST", body: fd });
  const text = await res.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, type: res.headers.get("content-type") ?? "" };
}

let n = 0;
export function webhook(ctx: Ctx, from: string, text: string, o: { subject?: string; headers?: Record<string, string>; id?: string; ts?: Date; name?: string; badSig?: boolean } = {}) {
  const id = o.id ?? `sim-${Date.now()}-${++n}`;
  const t = o.ts ?? new Date();
  const body = JSON.stringify({
    type: "event", event_type: "message.received", event_id: `evt-${id}`,
    message: { message_id: id, from: `${o.name ?? "Guest"} <${from}>`, subject: o.subject ?? "Re: Invitation", text, timestamp: t.toISOString(), headers: o.headers ?? {} },
  });
  const sig = o.badSig ? "v1,AAAA" : new Webhook(ctx.webhookSecret).sign(id, t, body);
  return fetch(`${ctx.base}/api/inbound`, { method: "POST", body, headers: { "content-type": "application/json", "svix-id": id, "svix-timestamp": String(Math.floor(t.getTime() / 1000)), "svix-signature": sig } });
}

export const tick = (ctx: Ctx) => fetch(`${ctx.base}/api/tick`, { method: "POST", headers: { authorization: `Bearer ${ctx.cronSecret}` } });
export const getView = async (ctx: Ctx, id: string, run?: string) => {
  const r = await fetch(`${ctx.base}/api/events/${id}${run ? `?run=${run}` : ""}`);
  return { status: r.status, json: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};
