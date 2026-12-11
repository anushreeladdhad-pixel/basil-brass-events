import { NextResponse } from "next/server";
export { POST } from "../api/events/route";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
// A browser visiting /upload gets the upload page.
export const GET = async (req: Request) => NextResponse.redirect(new URL("/", req.url), 307);
