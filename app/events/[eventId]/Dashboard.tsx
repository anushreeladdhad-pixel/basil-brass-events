"use client";

import { useEffect, useMemo, useState } from "react";
import type { EventView } from "@/lib/engine/view";

const IST = "Asia/Kolkata";
const fmt = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(new Date(iso)) + " IST"
    : "—";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const COLORS: Record<string, { bg: string; fg: string }> = {
  ATTENDING: { bg: "#dff1e5", fg: "#14532d" },
  WAITLISTED: { bg: "#fdf0cf", fg: "#7a4b00" },
  DECLINED: { bg: "#e8e8e8", fg: "#444" },
  NO_REPLY: { bg: "#fbe0e0", fg: "#8a1c1c" },
};
const Badge = ({ s }: { s: string }) => {
  const c = COLORS[s] ?? { bg: "#eee", fg: "#333" };
  return <span style={{ background: c.bg, color: c.fg, borderRadius: 6, padding: "2px 8px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>{s}</span>;
};
const card: React.CSSProperties = { background: "#fff", border: "1px solid #e4e0d6", borderRadius: 10, padding: 14 };
const th: React.CSSProperties = { textAlign: "left", padding: "8px 10px", fontSize: 12, color: "#666", borderBottom: "1px solid #e4e0d6", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "8px 10px", fontSize: 13, borderBottom: "1px solid #f0ede4", verticalAlign: "top" };

export default function Dashboard({ initial }: { initial: EventView }) {
  const [view, setView] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const [stale, setStale] = useState(false);
  const [tab, setTab] = useState<"all" | "out" | "in">("all");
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

  const secs = e.closes_at ? Math.max(0, Math.round((Date.parse(e.closes_at) - now) / 1000)) : null;
  const log = useMemo(() => {
    const all = [...view.emails.map((m) => ({ ...m })), ...view.inbound.map((m) => ({ ...m }))].sort((a, b) => a.ts.localeCompare(b.ts));
    return tab === "all" ? all : all.filter((m) => m.direction === tab);
  }, [view, tab]);

  const countdown =
    e.status === "superseded" ? "Superseded"
    : e.status === "closed" ? "Window closed"
    : e.status === "closing" ? "Closing…"
    : secs === null ? "Starts with first invite"
    : secs === 0 ? "Closing…"
    : mmss(secs);

  return (
    <div>
      <p style={{ margin: 0 }}><a href="/">← Upload another file</a></p>
      <h1 style={{ margin: "6px 0 2px" }}>{e.event_name} <span style={{ color: "#777", fontWeight: 400, fontSize: 18 }}>[{e.event_id}]</span></h1>
      <p style={{ margin: 0, color: "#555", fontSize: 14 }}>
        Host {e.host_email} · Capacity {e.venue_capacity} · Reminder every {e.reminder_gap_minutes} min · Window {e.rsvp_window_minutes} min
      </p>

      {e.status === "superseded" && (
        <p role="status" style={{ ...card, background: "#fdf0cf", marginTop: 12 }}>This run was replaced by a newer upload. <a href={`/events/${encodeURIComponent(e.event_id)}`}>Open the newest run</a>.</p>
      )}
      {stale && <p role="status" style={{ color: "#8a1c1c", fontSize: 13 }}>Connection issue — showing the last data we received. Retrying…</p>}
      {view.quota.warning && (
        <p role="alert" style={{ ...card, background: "#fbeeee", marginTop: 12 }}>
          Email quota warning: {view.quota.sent_today} of {view.quota.limit} emails used today. Invites and reminders pause near the limit.
        </p>
      )}
      {e.warnings.length > 0 && (
        <ul style={{ ...card, background: "#fff8e6", marginTop: 12, paddingLeft: 30 }}>{e.warnings.map((w, i) => <li key={i} style={{ fontSize: 13 }}>{w}</li>)}</ul>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, margin: "14px 0" }}>
        <div style={card}><div style={{ fontSize: 12, color: "#666" }}>Status</div><div style={{ fontSize: 20, fontWeight: 700, textTransform: "capitalize" }}>{e.status}</div></div>
        <div style={card}><div style={{ fontSize: 12, color: "#666" }}>Closes in</div><div data-testid="countdown" style={{ fontSize: 20, fontWeight: 700 }}>{countdown}</div><div style={{ fontSize: 11, color: "#777" }}>{e.closes_at ? fmt(e.closes_at) : ""}</div></div>
        <div style={card}><div style={{ fontSize: 12, color: "#666" }}>{open ? "Seats (projected)" : "Total headcount"}</div><div style={{ fontSize: 20, fontWeight: 700 }}>{view.totals.attending_seats} / {e.venue_capacity}</div></div>
        <div style={card}><div style={{ fontSize: 12, color: "#666" }}>Waitlisted · Declined · No reply</div><div style={{ fontSize: 20, fontWeight: 700 }}>{view.totals.waitlisted} · {view.totals.declined} · {view.totals.no_reply}</div></div>
        <div style={card}><div style={{ fontSize: 12, color: "#666" }}>Emails sent today</div><div style={{ fontSize: 20, fontWeight: 700 }}>{view.quota.sent_today} / {view.quota.limit}</div></div>
      </div>

      <h2 style={{ fontSize: 18 }}>Guests</h2>
      <div style={{ overflowX: "auto", ...card, padding: 0 }}>
        <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 760 }}>
          <thead><tr>
            {["ID", "Name", "VIP", "State", e.status === "closed" ? "Final" : "Projected", "Party", "Dietary", "Reminders", "Reason"].map((h) => <th key={h} style={th}>{h}</th>)}
          </tr></thead>
          <tbody>
            {view.guests.map((g) => (
              <tr key={g.guest_id}>
                <td style={td}>{g.guest_id}</td>
                <td style={td}>{g.name || "—"}<div style={{ fontSize: 11, color: "#777" }}>{g.email}{g.email_bounced ? " · bounced" : ""}</div></td>
                <td style={td}>{g.vip ? "★ VIP" : ""}</td>
                <td style={td}>{g.state}</td>
                <td style={td}><Badge s={g.status} />{g.seats ? ` ${g.seats}` : ""}</td>
                <td style={td}>{g.party_size ?? "—"}</td>
                <td style={td}>{g.dietary.length ? g.dietary.map((d) => `${d.label}: ${d.count}`).join(", ") : "—"}</td>
                <td style={td}>{g.reminder_count} / 2</td>
                <td style={{ ...td, color: "#555" }}>{g.reason || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 style={{ fontSize: 18, marginTop: 22 }}>Email log</h2>
      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
        {(["all", "out", "in"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} style={{ padding: "5px 12px", borderRadius: 6, border: "1px solid #ccc", background: tab === t ? "#1c1c1c" : "#fff", color: tab === t ? "#fff" : "#222", cursor: "pointer" }}>
            {t === "all" ? `All (${view.emails.length + view.inbound.length})` : t === "out" ? `Outbox (${view.emails.length})` : `Inbox (${view.inbound.length})`}
          </button>
        ))}
      </div>
      <div style={{ overflowX: "auto", ...card, padding: 0 }}>
        <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 760 }}>
          <thead><tr>{["Time", "", "Guest / address", "Subject", "Result"].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
          <tbody>
            {log.length === 0 && <tr><td style={td} colSpan={5}>Nothing yet.</td></tr>}
            {[...log].reverse().map((m, i) => (
              <tr key={i}>
                <td style={td}>{fmt(m.ts)}</td>
                <td style={td}>{m.direction === "out" ? "→ out" : "← in"}</td>
                <td style={td}>{m.guest_id ?? ""}<div style={{ fontSize: 11, color: "#777" }}>{m.direction === "out" ? m.to : m.from}</div></td>
                <td style={td}>
                  <details>
                    <summary style={{ cursor: "pointer" }}>{m.subject}</summary>
                    <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, background: "#faf8f3", padding: 8, borderRadius: 6 }}>{m.direction === "out" ? m.body : m.text}</pre>
                    {m.direction === "in" && m.parse_result ? <pre style={{ fontSize: 11, color: "#555" }}>{`parsed (${m.parse_source}): ${JSON.stringify(m.parse_result)}`}</pre> : null}
                  </details>
                </td>
                <td style={td}>
                  {m.direction === "out" ? <>{m.kind} · {m.status}{m.attempts > 1 ? ` (${m.attempts} tries)` : ""}{m.error ? <div style={{ color: "#8a1c1c", fontSize: 11 }}>{m.error}</div> : null}</> : <>{m.status}{m.ignore_reason ? ` · ${m.ignore_reason}` : ""}</>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
