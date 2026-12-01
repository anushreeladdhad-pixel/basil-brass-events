"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { EventView, GuestView } from "@/lib/engine/compose";

const IST = "Asia/Kolkata";
const fmtTime = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(new Date(iso)) + " IST"
    : "—";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const KIND_LABEL: Record<string, string> = {
  invite: "Invite", reminder: "Reminder", clarification: "Clarification", ack_attending: "RSVP acknowledgement",
  ack_decline: "Decline acknowledgement", marked_not_attending: "Marked not attending", optout_confirmation: "Unsubscribed",
  closed_notice: "Closing notice", waitlist: "Waitlist notice", escalation: "VIP escalation", final_headcount: "Final headcount",
  upload_error: "Upload error", replace_notice: "Event replaced",
};
const KIND_ICON: Record<string, string> = {
  invite: "💌", reminder: "⏰", clarification: "❓", ack_attending: "✅", ack_decline: "👋", marked_not_attending: "🤷",
  optout_confirmation: "🔕", closed_notice: "🔒", waitlist: "⏳", escalation: "🚨", final_headcount: "📊", upload_error: "⚠️", replace_notice: "🔁",
};
const AVATAR = ["#2f6f4f", "#b08d3e", "#5b6fb0", "#a65a7a", "#3f8f99", "#8a6a4a"];
const colorOf = (id: string) => AVATAR[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
const initials = (n: string, id: string) => (n.trim() ? n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") : id.slice(-2));

const prefersReduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Smoothly animates a number toward its target. */
function useCountUp(target: number, ms = 700) {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    if (prefersReduced() || cur.current === target) { cur.current = target; setV(target); return; }
    const from = cur.current;
    const start = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      cur.current = Math.round(from + (target - from) * e);
      setV(cur.current);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** Guest ids whose visible state just changed (for a highlight flash). */
function useChangeFlash(guests: GuestView[]) {
  const prev = useRef<Map<string, string> | null>(null);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  useEffect(() => {
    const now = new Map(guests.map((g) => [g.guest_id, `${g.state}|${g.status}|${g.party_size}`]));
    if (prev.current) {
      const changed = new Set<string>();
      for (const [id, sig] of now) if (prev.current.get(id) !== sig) changed.add(id);
      if (changed.size) {
        setFlash(changed);
        const t = setTimeout(() => setFlash(new Set()), 1500);
        prev.current = now;
        return () => clearTimeout(t);
      }
    }
    prev.current = now;
  }, [guests]);
  return flash;
}

function Ring({ frac, label, sub, tone, done }: { frac: number; label: string; sub: string; tone: "" | "warn" | "hot"; done: boolean }) {
  const r = 56, c = 2 * Math.PI * r;
  return (
    <div className={`ring ${tone} ${done ? "done" : ""}`} role="timer" aria-label={`${sub}: ${label}`}>
      <svg width="132" height="132" viewBox="0 0 132 132">
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#2ed3a3" /><stop offset="55%" stopColor="#2fa8e0" /><stop offset="100%" stopColor="#7a5cff" /></linearGradient>
          <linearGradient id="ringWarn" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#ffb020" /><stop offset="100%" stopColor="#ff7a59" /></linearGradient>
          <linearGradient id="ringHot" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#ff7a59" /><stop offset="100%" stopColor="#ff5fa2" /></linearGradient>
        </defs>
        <circle className="track" cx="66" cy="66" r={r} fill="none" strokeWidth="9" />
        <circle className="bar" cx="66" cy="66" r={r} fill="none" strokeWidth="9" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(1, frac)))} />
      </svg>
      <div className="center">
        <div className={`t ${label.length > 5 ? "sm" : ""}`} data-testid="countdown">{label}</div>
        <div className="l">{sub}</div>
      </div>
    </div>
  );
}

function Burst() {
  const spans = useMemo(
    () => Array.from({ length: 22 }, (_, i) => {
      const a = (i / 22) * Math.PI * 2, d = 70 + ((i * 37) % 60);
      return { dx: Math.cos(a) * d, dy: Math.sin(a) * d - 20, r: (i * 53) % 360, c: ["#b08d3e", "#2f6f4f", "#e3c36d", "#5bb487", "#b4503a"][i % 5], delay: (i % 5) * 40 };
    }),
    [],
  );
  return (
    <div className="burst" aria-hidden>
      {spans.map((s, i) => (
        <span key={i} style={{ ["--dx" as string]: `${s.dx}px`, ["--dy" as string]: `${s.dy}px`, ["--r" as string]: `${s.r}deg`, ["--c" as string]: s.c, animationDelay: `${s.delay}ms` }} />
      ))}
    </div>
  );
}

function ConfettiRain() {
  const [on, setOn] = useState(true);
  useEffect(() => { const t = setTimeout(() => setOn(false), 6500); return () => clearTimeout(t); }, []);
  const bits = useMemo(
    () => Array.from({ length: 80 }, (_, i) => ({
      left: `${(i * 137) % 100}%`, c: ["#ff7a59", "#2ed3a3", "#ffb020", "#7a5cff", "#ff5fa2", "#2fa8e0", "#b08d3e"][i % 7],
      d: `${2.6 + ((i * 29) % 30) / 10}s`, w: `${((i * 53) % 12) / 10}s`, x: `${((i * 71) % 160) - 80}px`, r: `${((i * 97) % 900) - 300}deg`,
    })),
    [],
  );
  if (!on) return null;
  return (
    <div className="rain" aria-hidden>
      {bits.map((b, i) => <i key={i} style={{ left: b.left, ["--c" as string]: b.c, ["--d" as string]: b.d, ["--w" as string]: b.w, ["--x" as string]: b.x, ["--r" as string]: b.r }} />)}
    </div>
  );
}

export default function DashboardView({ view, clockMs, stale = false, demo = false }: { view: EventView; clockMs: number; stale?: boolean; demo?: boolean }) {
  const e = view.event;
  const [tab, setTab] = useState<"all" | "out" | "in">("all");
  const open = e.status === "active" || e.status === "closing";
  const secs = e.closes_at ? Math.max(0, Math.round((Date.parse(e.closes_at) - clockMs) / 1000)) : null;
  const total = e.rsvp_window_minutes * 60;
  const frac = e.status === "closed" ? 0 : secs === null ? 1 : secs / total;
  const tone = frac < 0.1 ? "hot" : frac < 0.25 ? "warn" : "";
  const ringLabel = e.status === "superseded" ? "—" : e.status === "closed" ? "Closed" : e.status === "closing" || secs === 0 ? "Closing" : secs === null ? "Waiting" : mmss(secs);
  const ringSub = e.status === "closed" ? "RSVPs" : secs === null ? "to start" : "until close";

  const seated = useMemo(
    () => [...view.guests].filter((g) => g.status === "ATTENDING").sort((a, b) => Number(b.vip) - Number(a.vip) || a.guest_id.localeCompare(b.guest_id)),
    [view.guests],
  );
  const used = seated.reduce((n, g) => n + g.seats, 0);
  const waitlisted = view.guests.filter((g) => g.status === "WAITLISTED");
  const replied = view.guests.filter((g) => !["NOT_INVITED", "INVITED"].includes(g.state)).length;

  const nSeats = useCountUp(used);
  const nReplied = useCountUp(replied);
  const nWait = useCountUp(view.totals.waitlisted);
  const nSilent = useCountUp(view.totals.no_reply);
  const flash = useChangeFlash(view.guests);

  const log = useMemo(() => {
    const all = [...view.emails, ...view.inbound].sort((a, b) => b.ts.localeCompare(a.ts));
    return tab === "all" ? all : all.filter((m) => m.direction === tab);
  }, [view.emails, view.inbound, tab]);

  const finalMail = view.emails.find((m) => m.kind === "final_headcount");

  // Confetti the moment the window closes (not when merely opening an already-closed event).
  const prevStatus = useRef(e.status);
  const [boom, setBoom] = useState(0);
  useEffect(() => {
    if (prevStatus.current !== "closed" && e.status === "closed") setBoom((b) => b + 1);
    prevStatus.current = e.status;
  }, [e.status]);

  const nameOf = useMemo(() => new Map(view.guests.map((g) => [g.guest_id, g.name || g.guest_id])), [view.guests]);
  const ticker = useMemo(
    () => [...view.emails.map((m) => ({ ts: m.ts, t: `${KIND_ICON[m.kind] ?? "✉️"} ${KIND_LABEL[m.kind] ?? m.kind} → ${m.guest_id ? nameOf.get(m.guest_id) : "host"}` })),
      ...view.inbound.map((m) => ({ ts: m.ts, t: `${m.status === "ignored" ? "🤖" : "💬"} ${(m.guest_id && nameOf.get(m.guest_id)) || "someone"}: “${m.text.slice(0, 38)}${m.text.length > 38 ? "…" : ""}”` }))]
      .sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 8).map((x) => x.t),
    [view.emails, view.inbound, nameOf],
  );

  return (
    <div>
      {e.status === "superseded" && (
        <p role="status" className="card" style={{ background: "var(--brass-soft)", marginBottom: 14 }}>
          This run was replaced by a newer upload. <a href={`/events/${encodeURIComponent(e.event_id)}`}>Open the newest run</a>.
        </p>
      )}
      {stale && <p role="status" style={{ color: "var(--rust)", fontSize: 13 }}>Connection issue — showing the last data we received. Retrying…</p>}
      {view.quota.warning && (
        <p role="alert" className="card" style={{ background: "var(--rust-soft)", marginBottom: 14 }}>
          Email quota warning: {view.quota.sent_today} of {view.quota.limit} emails used today. Invites and reminders pause near the limit.
        </p>
      )}

      <section className="card hero" aria-label="Event summary">
        <div>
          <span className="eyebrow">{demo ? "Simulated event" : "Event"} · {e.event_id}</span>
          <h1>{e.event_name}</h1>
          <div className="meta">
            <span className={`pill ${e.status === "active" ? "open" : e.status}`}><span className="live-dot" />{e.status === "active" ? "Collecting RSVPs" : e.status === "closing" ? "Closing…" : e.status === "closed" ? "Closed" : "Superseded"}</span>
            <span>Host {e.host_email}</span>
            <span>Capacity {e.venue_capacity}</span>
            <span>Reminder every {e.reminder_gap_minutes} min</span>
            <span>Window {e.rsvp_window_minutes} min</span>
          </div>
          {e.closes_at && <div className="meta" style={{ marginTop: 6 }}><span>{open ? "Closes" : "Closed"} {fmtTime(e.closes_at)}</span></div>}
        </div>
        <Ring frac={frac} label={ringLabel} sub={ringSub} tone={tone} done={e.status === "closed" || e.status === "superseded"} />
      </section>

      {boom > 0 && <ConfettiRain key={boom} />}
      {ticker.length > 0 && (
        <div className="ticker" aria-label="Latest activity" style={{ ["--dur" as string]: `${Math.max(18, ticker.length * 5)}s` }}>
          <div className="ticker-track">{[...ticker, ...ticker].map((x, i) => <span key={i}>{x}</span>)}</div>
        </div>
      )}

      {e.warnings.length > 0 && (
        <ul className="card flat" style={{ background: "#fff8e6", margin: "12px 0", paddingLeft: 30 }}>{e.warnings.map((w, i) => <li key={i} style={{ fontSize: 13 }}>{w}</li>)}</ul>
      )}

      <div className="stat-grid">
        <div className="card stat s-mint">
          <span className="ico" aria-hidden>🪑</span>
          <div className="eyebrow">Seats filled</div>
          <div className="num">{nSeats}<span style={{ fontSize: 18, color: "var(--muted)" }}> / {e.venue_capacity}</span></div>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.min(100, (used / e.venue_capacity) * 100)}%` }} /></div>
          <div className="sub" style={{ marginTop: 6 }}>{open ? "projected if the window closed now" : "final headcount"}</div>
        </div>
        <div className="card stat s-sky"><span className="ico" aria-hidden>💌</span><div className="eyebrow">Replies in</div><div className="num">{nReplied}<span style={{ fontSize: 18, color: "var(--muted)" }}> / {view.guests.length}</span></div><div className="sub">{view.totals.pending} still pending</div></div>
        <div className="card stat s-amber"><span className="ico" aria-hidden>⏳</span><div className="eyebrow">Waitlisted</div><div className="num">{nWait}</div><div className="sub">didn&apos;t fit, told clearly</div></div>
        <div className="card stat s-pink"><span className="ico" aria-hidden>🔕</span><div className="eyebrow">No reply</div><div className="num">{nSilent}</div><div className="sub">{view.guests.filter((g) => g.vip && g.status === "NO_REPLY").length} VIP escalation(s)</div></div>
      </div>

      <section className="card" aria-label="Seat map" style={{ marginBottom: 14 }}>
        <h2 className="card-title">Seat map</h2>
        <div className="seats" role="img" aria-label={`${used} of ${e.venue_capacity} seats filled`}>
          {seated.flatMap((g) => Array.from({ length: g.seats }, (_, i) => <span key={`${g.guest_id}-${i}`} className={`seat on ${g.vip ? "vip" : ""}`} title={`${g.name || g.guest_id}${g.vip ? " (VIP)" : ""}`} style={{ animationDelay: `${i * 70}ms`, ...(g.vip ? {} : { background: colorOf(g.guest_id) }) }} />))}
          {Array.from({ length: Math.max(0, e.venue_capacity - used) }, (_, i) => <span key={`e${i}`} className="seat" />)}
        </div>
        <div className="legend"><span><i style={{ background: "linear-gradient(135deg,#2f6f4f,#5b6fb0,#a65a7a)" }} />Guest (one colour each)</span><span><i style={{ background: "var(--brass)" }} />VIP (seated first)</span><span><i style={{ border: "2px dashed var(--line)" }} />Free seat</span></div>
        {waitlisted.length > 0 && (
          <div className="chips" aria-label="Waitlisted guests">
            {waitlisted.map((g) => <span key={g.guest_id} className="chip wait">{g.name || g.guest_id} · party of {g.party_size} · waitlisted</span>)}
          </div>
        )}
      </section>

      {finalMail && (
        <section className="receipt" aria-label="Final headcount email" style={{ marginBottom: 14 }}>
          <Burst />
          <div className="eyebrow">Sent to the host</div>
          <div className="subj">{finalMail.subject}</div>
          {finalMail.body.split("\n").map((l, i) => (
            <div key={i} className={`line ${l === "" ? "blank" : ""}`} style={{ animationDelay: `${300 + i * 90}ms` }}>{l || " "}</div>
          ))}
        </section>
      )}

      <h2 className="card-title" style={{ marginTop: 22 }}>Guests</h2>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr>{["Guest", "State", e.status === "closed" ? "Final" : "Projected", "Party", "Dietary", "Reminders", "Why"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {view.guests.map((g) => (
              <tr key={g.guest_id} className={`st-${g.status} ${flash.has(g.guest_id) ? "flash" : ""}`}>
                <td>
                  <div className="who">
                    <span className="avatar" style={{ background: colorOf(g.guest_id) }}>{initials(g.name, g.guest_id)}</span>
                    <div>{g.name || g.guest_id} {g.vip && <span className="vipstar" title="VIP">★ VIP</span>}<small>{g.guest_id} · {g.email}{g.email_bounced ? " · bounced" : ""}</small></div>
                  </div>
                </td>
                <td className="state">{g.state.replace("_", " ").toLowerCase()}</td>
                <td key={`${g.state}-${g.status}`}><span className={`badge ${g.status}`}>{g.status.replace("_", " ")}</span>{g.seats ? <b style={{ marginLeft: 6 }}>{g.seats}</b> : null}</td>
                <td>{g.party_size ?? "—"}</td>
                <td>{g.dietary.length ? g.dietary.map((d) => <span className="diet" key={d.label}>{d.label} ×{d.count}</span>) : "—"}</td>
                <td className="dots" aria-label={`${g.reminder_count} of 2 reminders`}>{"●".repeat(g.reminder_count)}{"○".repeat(2 - g.reminder_count)}</td>
                <td style={{ color: "var(--muted)" }}>{g.reason || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="card-title" style={{ marginTop: 26 }}>Email activity</h2>
      <div className="tabs" role="tablist">
        {(["all", "out", "in"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={`tab ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
            {t === "all" ? `All (${view.emails.length + view.inbound.length})` : t === "out" ? `Sent (${view.emails.length})` : `Received (${view.inbound.length})`}
          </button>
        ))}
      </div>
      <div className="feed">
        {log.length === 0 && <div className="card flat">Nothing yet.</div>}
        {log.slice(0, 60).map((m, i) => (
          <div className={`item ${m.direction} ${m.direction === "out" ? `k-${m.kind}` : m.status === "ignored" ? "ig" : ""}`} key={`${m.ts}-${m.subject}-${m.direction}-${m.direction === "out" ? m.to : m.from}-${log.length - i}`}>
            <div className="ico" aria-hidden>{m.direction === "out" ? KIND_ICON[m.kind] ?? "✉️" : m.status === "ignored" ? "🤖" : "💬"}</div>
            <div>
              <div className="subj">{m.subject}</div>
              <div className="addr">{m.guest_id ? `${m.guest_id} · ` : ""}{m.direction === "out" ? `to ${m.to}` : `from ${m.from}`}</div>
              <span className={`kind ${m.direction === "out" ? m.kind : m.status === "ignored" ? "ignored" : ""}`}>
                {m.direction === "out" ? `${KIND_LABEL[m.kind] ?? m.kind} · ${m.status}${m.attempts > 1 ? ` (${m.attempts} tries)` : ""}` : `Reply · ${m.status}${m.ignore_reason ? ` · ${m.ignore_reason.replace("_", " ")}` : ""}`}
              </span>
              {m.direction === "out" && m.error ? <div style={{ color: "var(--rust)", fontSize: 11 }}>{m.error}</div> : null}
              <details>
                <summary style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{m.direction === "out" ? "Show email" : "Show reply & how it was read"}</summary>
                <pre>{m.direction === "out" ? m.body : m.text}</pre>
                {m.direction === "in" && m.parse_result ? <pre>{`read by ${m.parse_source}: ${JSON.stringify(m.parse_result)}`}</pre> : null}
              </details>
            </div>
            <div className="when">{fmtTime(m.ts)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
