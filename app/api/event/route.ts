import { methodNotAllowed } from "@/lib/http";
export { POST } from "../events/route";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const GET = async () => methodNotAllowed();
