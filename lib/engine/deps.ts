import type { Store } from "@/lib/db/store";
import { SupabaseStore } from "@/lib/db/supabase";
import { MemoryStore } from "@/lib/db/memory";
import { makeGemini, type GeminiFn } from "@/lib/parse/gemini";
import { AgentMailProvider, MockProvider, type EmailProvider } from "@/lib/email/provider";

export interface Config {
  ackDeclines: boolean;
  dailyLimit: number;
  appBaseUrl: string;
}
export interface Deps {
  store: Store;
  provider: EmailProvider;
  now: () => number;
  config: Config;
  /** Reply interpreter; null => regex fallback only. */
  gemini?: GeminiFn | null;
  /** Our own inbox address; mail from it is ignored. */
  inbox?: string;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const limit = Number(env.DAILY_EMAIL_LIMIT);
  return {
    ackDeclines: (env.ACK_DECLINES ?? "true").toLowerCase() !== "false",
    dailyLimit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 100,
    appBaseUrl: (env.APP_BASE_URL ?? "").replace(/\/$/, ""),
  };
}

const g = globalThis as unknown as { __bbMem?: { store: MemoryStore; provider: MockProvider } };

/**
 * Builds production dependencies from env. Returns { deps } or { missing }
 * (list of absent env var names) so routes can answer with a clear JSON error.
 * EMAIL_PROVIDER=mock uses in-memory store + mock mail (local/demo only).
 */
export function getDeps(env: NodeJS.ProcessEnv = process.env): { deps: Deps } | { missing: string[] } {
  const config = readConfig(env);
  if ((env.EMAIL_PROVIDER ?? "agentmail") === "mock") {
    g.__bbMem ??= { store: new MemoryStore(), provider: new MockProvider() };
    return { deps: { store: g.__bbMem.store, provider: g.__bbMem.provider, now: Date.now, config, gemini: null, inbox: env.AGENTMAIL_INBOX } };
  }
  const need = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "AGENTMAIL_API_KEY", "AGENTMAIL_INBOX"];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) return { missing };
  return {
    deps: {
      store: new SupabaseStore(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!),
      provider: new AgentMailProvider(env.AGENTMAIL_API_KEY!, env.AGENTMAIL_INBOX!),
      now: Date.now,
      config,
      gemini: makeGemini(env.GEMINI_API_KEY, env.GEMINI_MODEL),
      inbox: env.AGENTMAIL_INBOX,
    },
  };
}
