import { notFound } from "next/navigation";
import { getDeps } from "@/lib/engine/deps";
import { buildEventView, maybeLazyTick, resolveRun } from "@/lib/engine/view";
import Dashboard from "./Dashboard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function EventPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { eventId } = await params;
  const sp = await searchParams;
  const d = getDeps();
  if ("missing" in d) {
    return (
      <div role="alert" style={{ padding: 16, background: "#fbeeee", borderRadius: 8 }}>
        The server is not fully configured (missing: {d.missing.join(", ")}).
      </div>
    );
  }
  const run = await resolveRun(d.deps, decodeURIComponent(eventId), typeof sp.run === "string" ? sp.run : null);
  if (!run) notFound();
  maybeLazyTick(d.deps, run);
  const view = await buildEventView(d.deps, run);
  return <Dashboard initial={view} />;
}
