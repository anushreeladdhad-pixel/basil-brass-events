import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { jsonError, wrapRoute } from "@/lib/http";
import { getDeps } from "@/lib/engine/deps";
import { tickAll } from "@/lib/engine/tick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const url = new URL(req.url);
  const auth = req.headers.get("authorization");
  const given = (auth?.startsWith("Bearer ") ? auth.slice(7) : null) ?? req.headers.get("x-cron-secret") ?? url.searchParams.get("secret") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const handler = wrapRoute("tick", async (req) => {
  if (!authorized(req)) return jsonError(401, ["Unauthorized"]);
  const d = getDeps();
  if ("missing" in d) return jsonError(503, [`The server is not fully configured (missing: ${d.missing.join(", ")}).`]);
  const t = Date.now();
  const summary = await tickAll(d.deps);
  return NextResponse.json({
    ok: true,
    inbound_processed: summary.inbound,
    events_processed: summary.events,
    skipped_locked: summary.skipped_locked,
    actions: { closed: summary.closed, invites: summary.invites, reminders: summary.reminders, retries: summary.retries, deferred: summary.deferred },
    errors: summary.errors,
    duration_ms: Date.now() - t,
  });
});

export const GET = handler;
export const POST = handler;
