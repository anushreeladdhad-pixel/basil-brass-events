/** Swappable email transport (PRD s7): AgentMail now, Gmail SMTP/IMAP later. */

export interface OutboundMail {
  to: string;
  subject: string;
  text: string;
  /** Idempotency / reconciliation marker (header X-BB-Key). */
  key: string;
}
export interface SendResult {
  messageId: string;
  threadId: string | null;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public opts: { permanent?: boolean; retryAfterMs?: number; status?: number } = {},
  ) {
    super(message);
  }
}

export interface EmailProvider {
  send(mail: OutboundMail): Promise<SendResult>;
}

/** AgentMail REST (docs.agentmail.to: POST /v0/inboxes/{inbox_id}/messages/send). */
export class AgentMailProvider implements EmailProvider {
  constructor(
    private apiKey: string,
    private inbox: string,
    private baseUrl = "https://api.agentmail.to",
    private timeoutMs = 15_000,
  ) {}

  async send(mail: OutboundMail): Promise<SendResult> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v0/inboxes/${encodeURIComponent(this.inbox)}/messages/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          headers: { "X-BB-Key": mail.key },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new ProviderError(`AgentMail request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    const raw = await res.text();
    if (!res.ok) {
      let detail = raw.slice(0, 300);
      try {
        const j = JSON.parse(raw);
        detail = j.message ?? j.error ?? j.code ?? detail;
      } catch { /* keep raw */ }
      const retryAfter = Number(res.headers.get("retry-after"));
      throw new ProviderError(`AgentMail ${res.status}: ${detail}`, {
        status: res.status,
        permanent: res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429,
        retryAfterMs: res.status === 429 ? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000) : undefined,
      });
    }
    let j: { message_id?: string; thread_id?: string } = {};
    try { j = JSON.parse(raw); } catch { /* ignore */ }
    if (!j.message_id) throw new ProviderError("AgentMail returned no message_id");
    return { messageId: j.message_id, threadId: j.thread_id ?? null };
  }
}

/** Records sends; optionally fails on demand. Used by tests, sim and EMAIL_PROVIDER=mock. */
export class MockProvider implements EmailProvider {
  sent: (OutboundMail & { messageId: string })[] = [];
  failNext: ProviderError[] = [];
  delayMs = 0;
  private n = 0;
  async send(mail: OutboundMail): Promise<SendResult> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    else await Promise.resolve();
    const f = this.failNext.shift();
    if (f) throw f;
    const messageId = `mock-${++this.n}`;
    this.sent.push({ ...mail, messageId });
    return { messageId, threadId: `thread-${mail.to}` };
  }
}
