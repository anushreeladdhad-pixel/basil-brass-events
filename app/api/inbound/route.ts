import { NextResponse } from "next/server";
import { Webhook, WebhookVerificationError } from "svix";
import { jsonError, methodNotAllowed, wrapRoute } from "@/lib/http";
import { getDeps } from "@/lib/engine/deps";
import { handleBounce, receiveInbound } from "@/lib/engine/inbound";
import { normalizeWebhook } from "@/lib/email/inbound";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/inbound: AgentMail webhook (PRD §7A).
 * Verifies the Svix signature on the RAW body, then stores/dedupes/processes the message.
 * Valid deliveries always get 2xx (even ignored mail) so AgentMail does not retry-storm us.
 */
export const POST = wrapRoute("inbound", async (req) => {
  const secret = process.env.AGENTMAIL_WEBHOOK_SECRET;
  if (!secret) return jsonError(503, ["Webhook secret is not configured (AGENTMAIL_WEBHOOK_SECRET)."]);

  const raw = await req.text();
  try {
    new Webhook(secret).verify(raw, {
      "svix-id": req.headers.get("svix-id") ?? "",
      "svix-timestamp": req.headers.get("svix-timestamp") ?? "",
      "svix-signature": req.headers.get("svix-signature") ?? "",
    });
  } catch (e) {
    // svix.verify also JSON-parses the body: a bad signature is 401, a validly signed non-JSON body is 400.
    if (e instanceof WebhookVerificationError) return jsonError(401, ["Invalid webhook signature"]);
    return jsonError(400, ["Webhook body is not valid JSON"]);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return jsonError(400, ["Webhook body is not valid JSON"]);
  }

  const d = getDeps();
  if ("missing" in d) return jsonError(503, [`The server is not fully configured (missing: ${d.missing.join(", ")}).`]);

  const n = normalizeWebhook(payload);
  if (n.kind === "ignored") return NextResponse.json({ ok: true, status: "ignored", reason: n.reason });
  if (n.kind === "bounce") {
    const marked = await handleBounce(d.deps, n.recipients);
    return NextResponse.json({ ok: true, status: "processed", reason: `bounce_recorded:${marked}` });
  }
  const out = await receiveInbound(d.deps, n.msg);
  return NextResponse.json({ ok: true, status: out.result, ...(out.reason ? { reason: out.reason } : {}) });
});

export const GET = async () => methodNotAllowed();
export const PUT = GET;
export const DELETE = GET;
export const PATCH = GET;
