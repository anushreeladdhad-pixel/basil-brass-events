"use client";

import { useEffect, useState } from "react";
import DashboardView from "@/components/DashboardView";
import type { EventView } from "@/lib/engine/compose";

/** Live dashboard: server-rendered first paint, then polls the JSON endpoint. */
export default function Dashboard({ initial }: { initial: EventView }) {
  const [view, setView] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const [stale, setStale] = useState(false);
  const e = view.event;
  const open = e.status === "active" || e.status === "closing";

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/events/${encodeURIComponent(e.event_id)}?run=${e.run_id}`, { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as EventView;
        if (alive) { setView(j); setStale(false); }
      } catch {
        if (alive) setStale(true);
      }
    };
    const t = setInterval(load, open ? 5000 : 30000);
    return () => { alive = false; clearInterval(t); };
  }, [e.event_id, e.run_id, open]);

  return <DashboardView view={view} clockMs={now} stale={stale} />;
}
