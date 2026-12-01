import { MAX_ATTEMPTS, type EmailRow, type EventRow, type GuestRow } from "@/lib/db/store";
import { ProviderError } from "@/lib/email/provider";
import type { Mail } from "@/lib/email/templates";
import type { EmailKind } from "@/lib/rules/types";
import type { Deps } from "./deps";

/** invite/reminder are deferrable when the daily quota is nearly used (FR-46). */
export type Priority = "critical" | "response" | "invite" | "reminder";
export type SendOutcome = "sent" | "duplicate" | "deferred" | "retry_later" | "failed";

export type Recipient = { type: "guest"; guest: GuestRow } | { type: "host"; email: string };

export interface SendIntent {
  run: Pick<EventRow, "event_id" | "host_email"> & { run_id: string | null };
  to: Recipient;
  kind: EmailKind;
  seq: number;
  mail: Mail;
  priority: Priority;
  /** Override for mail that has no run yet (upload_error). */
  idemKey?: string;
}

/** Serialises "check quota -> enqueue -> claim" within one instance so parallel workers cannot overshoot the daily limit. */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
const quotaMutex = new Mutex();

const BACKOFF_MIN = [1, 2, 4, 8];
const LEASE_MS = 120_000;
export const reserveFor = (limit: number) => Math.max(3, Math.ceil(limit * 0.1));

/**
 * The one place emails leave the system. Guarantees (PRD s10.3):
 *  - recipient must be the guest on the sheet or the host (FR-40);
 *  - subject must start with [EVENT_ID] (FR-41);
 *  - one email_log row per idem_key, claimed atomically, so a key is sent at most once.
 */
export async function sendMail(deps: Deps, intent: SendIntent): Promise<SendOutcome> {
  const { run, to, kind, seq, mail } = intent;
  if (!mail.subject.startsWith(`[${run.event_id}] `)) {
    throw new Error(`Subject must start with [${run.event_id}]: ${mail.subject}`);
  }
  const recipient = to.type === "guest" ? to.guest.email : to.email;
  const allowed = to.type === "guest" ? to.guest.email : run.host_email;
  if (recipient.toLowerCase() !== allowed.toLowerCase()) throw new Error("Recipient not permitted");

  const idem = intent.idemKey ?? `${run.run_id}:${to.type === "guest" ? to.guest.row_id : "host"}:${kind}:${seq}`;
  const now = deps.now();

  const guardQuota = intent.priority === "invite" || intent.priority === "reminder";
  const prepare = async (): Promise<{ outcome: SendOutcome } | { claimed: EmailRow }> => {
    if (guardQuota) {
      // sentToday counts sent + in-flight ("sending") rows, so claims made below are visible to the next check.
      const used = await deps.store.sentToday(now);
      if (deps.config.dailyLimit - used <= reserveFor(deps.config.dailyLimit)) return { outcome: "deferred" };
    }
    const row = await deps.store.enqueueEmail({
      run_id: run.run_id,
      guest_row_id: to.type === "guest" ? to.guest.row_id : null,
      recipient,
      kind,
      seq,
      idem_key: idem,
      subject: mail.subject,
      body: mail.body,
    });
    if (row.status === "sent" || row.status === "suppressed") return { outcome: "duplicate" };
    const claimed = await deps.store.claimEmail(row.id, deps.now(), LEASE_MS);
    if (!claimed) return { outcome: row.attempts >= MAX_ATTEMPTS ? "failed" : "retry_later" };
    return { claimed };
  };
  const prepared = guardQuota ? await quotaMutex.run(prepare) : await prepare();
  if ("outcome" in prepared) return prepared.outcome;
  return transmit(deps, prepared.claimed);
}

/** Claim + send + record. Used for fresh sends and for retries of due rows. */
export async function attemptSend(deps: Deps, row: EmailRow): Promise<SendOutcome> {
  const claimed = await deps.store.claimEmail(row.id, deps.now(), LEASE_MS);
  if (!claimed) {
    // Another worker has it, it already went out, or it is not due yet.
    return row.attempts >= MAX_ATTEMPTS ? "failed" : "retry_later";
  }
  return transmit(deps, claimed);
}

/** Send an already-claimed row and record the result. */
async function transmit(deps: Deps, claimed: EmailRow): Promise<SendOutcome> {
  try {
    const res = await deps.provider.send({ to: claimed.recipient, subject: claimed.subject, text: claimed.body, key: claimed.idem_key });
    await deps.store.finishEmail(claimed.id, {
      status: "sent",
      attempts: claimed.attempts + 1,
      sent_at: deps.now(),
      provider_message_id: res.messageId,
      provider_thread_id: res.threadId,
      error: null,
    });
    return "sent";
  } catch (e) {
    const err = e instanceof ProviderError ? e : new ProviderError(e instanceof Error ? e.message : String(e));
    const attempts = err.opts.permanent ? MAX_ATTEMPTS : claimed.attempts + 1;
    const wait = err.opts.retryAfterMs ?? BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60_000;
    await deps.store.finishEmail(claimed.id, {
      status: "failed",
      attempts,
      next_attempt_at: deps.now() + wait,
      error: err.message.slice(0, 500),
    });
    await deps.store.log("warn", "send", `send failed (${claimed.kind} → ${claimed.recipient}): ${err.message}`, { attempts, permanent: !!err.opts.permanent }, claimed.run_id ?? undefined);
    return attempts >= MAX_ATTEMPTS ? "failed" : "retry_later";
  }
}

/** Retries rows that are due (FR-45). Returns how many were sent. */
export async function retryDue(deps: Deps, limit = 50): Promise<number> {
  const due = await deps.store.listDueEmails(deps.now(), limit);
  let sent = 0;
  for (const row of due) if ((await attemptSend(deps, row)) === "sent") sent++;
  return sent;
}
