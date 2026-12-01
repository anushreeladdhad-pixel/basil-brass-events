import { after } from "next/server";

/**
 * Run work after the response is sent. Uses Next's after() inside a request; outside one
 * (tests, scripts) falls back to a detached promise. Never throws, never rejects.
 */
export function runInBackground(fn: () => Promise<unknown>): void {
  const safe = () => fn().catch(() => undefined);
  try {
    after(safe);
  } catch {
    void safe();
  }
}
