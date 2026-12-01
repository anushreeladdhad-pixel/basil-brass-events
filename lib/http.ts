import { NextResponse } from "next/server";

/** Standard JSON error body (PRD §7A). */
export function jsonError(status: number, errors: string[], extra: Record<string, unknown> = {}) {
  return NextResponse.json({ ok: false, errors, ...extra }, { status });
}

type Handler<A extends unknown[]> = (req: Request, ...args: A) => Promise<Response> | Response;

/**
 * FR-47: wrap every route so an unexpected exception becomes a JSON error,
 * never an HTML 500 page. (DB logging to system_log is added in M1b/M4.)
 */
export function wrapRoute<A extends unknown[]>(source: string, handler: Handler<A>): Handler<A> {
  return async (req, ...args) => {
    try {
      return await handler(req, ...args);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[route:${source}]`, err);
      return jsonError(500, [`Internal error: ${msg.slice(0, 200)}`]);
    }
  };
}

export const methodNotAllowed = () => jsonError(405, ["Method not allowed"]);
