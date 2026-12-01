/** Normalises AgentMail webhook payloads (docs.agentmail.to: message.received / message.bounced). */

export interface InboundMsg {
  provider_message_id: string;
  webhook_event_id: string | null;
  thread_id: string | null;
  from_email: string;
  subject: string;
  text: string;
  extracted_text?: string;
  headers: Record<string, string>;
  in_reply_to?: string;
  references: string[];
  received_at: number;
}

export type Normalized =
  | { kind: "message"; msg: InboundMsg }
  | { kind: "bounce"; recipients: string[]; message_id: string | null }
  | { kind: "ignored"; reason: string };

/** "Neha Joshi <Neha@Example.com>" -> "neha@example.com" */
export function parseAddress(raw: unknown): string {
  let s = "";
  if (typeof raw === "string") s = raw;
  else if (Array.isArray(raw)) s = typeof raw[0] === "string" ? raw[0] : (raw[0] as { email?: string } | undefined)?.email ?? "";
  else if (raw && typeof raw === "object") s = (raw as { email?: string; address?: string }).email ?? (raw as { address?: string }).address ?? "";
  const m = s.match(/<([^<>]+)>/);
  return (m ? m[1] : s).trim().toLowerCase();
}

const lowerKeys = (h: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (h && typeof h === "object") for (const [k, v] of Object.entries(h as Record<string, unknown>)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
  return out;
};

const AUTO_SUBJECT = /^\s*(automatic reply|auto[-\s]?reply|autoreply|out of office|undeliverable|delivery (status|failure)|mail delivery|returned mail)/i;
const AUTO_SENDER = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i;

/** FR-18: out-of-office, Auto-Submitted, bounces, mailer-daemon. */
export function isAutoReply(headers: Record<string, string>, fromEmail: string, subject: string): boolean {
  const h = headers;
  const autoSub = h["auto-submitted"];
  if (autoSub !== undefined && autoSub.trim().toLowerCase() !== "no") return true;
  if (/^(bulk|junk|auto_reply|auto-reply)$/i.test((h["precedence"] ?? "").trim())) return true;
  if ("x-autoreply" in h || "x-autorespond" in h || "x-auto-response-suppress" in h) return true;
  if (AUTO_SENDER.test(fromEmail)) return true;
  return AUTO_SUBJECT.test(subject);
}

export function normalizeWebhook(payload: unknown): Normalized {
  const p = payload as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!p || typeof p !== "object") return { kind: "ignored", reason: "malformed_payload" };
  const type = p.event_type ?? p.type;
  if (type === "message.bounced") {
    const b = p.bounce ?? {};
    const rec = Array.isArray(b.recipients) ? b.recipients.map((r: any) => parseAddress(r?.address ?? r)).filter(Boolean) : []; // eslint-disable-line @typescript-eslint/no-explicit-any
    return { kind: "bounce", recipients: rec, message_id: b.message_id ?? null };
  }
  if (type !== "message.received") return { kind: "ignored", reason: `event_type_${String(type)}` };
  const m = p.message;
  if (!m || typeof m !== "object" || !m.message_id) return { kind: "ignored", reason: "malformed_payload" };
  const ts = Date.parse(m.timestamp ?? m.created_at ?? "");
  return {
    kind: "message",
    msg: {
      provider_message_id: String(m.message_id),
      webhook_event_id: p.event_id ? String(p.event_id) : null,
      thread_id: m.thread_id ? String(m.thread_id) : null,
      from_email: parseAddress(m.from),
      subject: String(m.subject ?? ""),
      text: String(m.text ?? m.preview ?? ""),
      extracted_text: typeof m.extracted_text === "string" ? m.extracted_text : undefined,
      headers: lowerKeys(m.headers),
      in_reply_to: m.in_reply_to ? String(m.in_reply_to) : undefined,
      references: Array.isArray(m.references) ? m.references.map(String) : [],
      received_at: Number.isFinite(ts) ? ts : Date.now(),
    },
  };
}
