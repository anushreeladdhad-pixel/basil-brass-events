import { methodNotAllowed } from "@/lib/http";
export { POST } from "../route";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const GET = async () => methodNotAllowed();
