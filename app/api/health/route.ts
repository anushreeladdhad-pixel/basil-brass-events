import { NextResponse } from "next/server";
import { wrapRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = wrapRoute("health", async () =>
  NextResponse.json({
    ok: true,
    time: new Date().toISOString(),
    commit: process.env.VERCEL_GIT_COMMIT_SHA ?? "local",
    db: "unconfigured", // becomes "up"/"down" once Supabase is wired (M4)
  }),
);
