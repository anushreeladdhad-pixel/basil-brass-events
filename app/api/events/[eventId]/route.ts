import { NextResponse } from "next/server";
import { jsonError, methodNotAllowed, wrapRoute } from "@/lib/http";
import { getDeps } from "@/lib/engine/deps";
import { buildEventView, maybeLazyTick, resolveRun } from "@/lib/engine/view";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/events/[eventId]  (PRD §7A). ?run=<uuid> selects a specific run; default = newest run. */
export const GET = wrapRoute("events.[id].GET", async (req, ctx: { params: Promise<{ eventId: string }> }) => {
  const { eventId } = await ctx.params;
  const d = getDeps();
  if ("missing" in d) return jsonError(503, [`The server is not fully configured (missing: ${d.missing.join(", ")}).`]);
  const run = await resolveRun(d.deps, decodeURIComponent(eventId), new URL(req.url).searchParams.get("run"));
  if (!run) return jsonError(404, [`Event '${decodeURIComponent(eventId)}' not found.`]);
  maybeLazyTick(d.deps, run);
  return NextResponse.json(await buildEventView(d.deps, run), { headers: { "Cache-Control": "no-store" } });
});

export const POST = async () => methodNotAllowed();
export const PUT = POST;
export const DELETE = POST;
export const PATCH = POST;
