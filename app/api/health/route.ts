import { NextResponse } from "next/server";
import { wrapRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = wrapRoute("health", async () =>
  NextResponse.json({
    ok: true,
    time: new Date().toISOString(),
    commit: process.env.VERCEL_GIT_COMMIT_SHA || process.env.APP_COMMIT_SHA || "local",
    email: process.env.EMAIL_PROVIDER ?? "agentmail", // "mock" => no real mail is ever sent
    db: process.env.EMAIL_PROVIDER === "mock" ? "memory" : process.env.SUPABASE_URL ? "configured" : "unconfigured",
  }),
);
