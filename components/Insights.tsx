"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { EventView } from "@/lib/engine/compose";
import { assignSeats, DIET_EMOJI, dietaryTotals, donutSegments, repliesSeries, seatXY, sparkPaths } from "@/lib/viz";
import { colorOf, initials, KIND_ICON, KIND_LABEL, useCountUp } from "./shared";

/* ------------------------------------------------------------------ floor plan */
export function FloorPlan({ view }: { view: EventView }) {
  const cap = view.event.venue_capacity;
  const seated = useMemo(() => view.guests.filter((g) => g.status === "ATTENDING").map((g) => ({ guest_id: g.guest_id, name: g.name, vip: g.vip, seats: g.seats })), [view.guests]);
  const tables = useMemo(() => assignSeats(seated, cap), [seated, cap]);
  const used = seated.reduce((n, g) => n + g.seats, 0);
  const waitlisted = view.guests.filter((g) => g.status === "WAITLISTED");
  let order = 0;
  // few tables -> draw them bigger, like zooming into the room
  const sz = tables.length <= 2 ? 210 : tables.length <= 6 ? 168 : 140;
  const ring = sz * 0.37, seat = Math.round(sz * 0.2);
  return (
    <section className="card reveal" aria-label="Venue floor plan" style={{ ["--i" as string]: 5 }}>
      <div className="row-between">
        <h2 className="card-title">Venue floor plan</h2>
        <span className="eyebrow">{used} of {cap} seats · {tables.length} table{tables.length === 1 ? "" : "s"}</span>
      </div>
      <div className="floor" role="img" aria-label={`${used} of ${cap} seats filled across ${tables.length} tables`}>
        {tables.map((t) => {
          const filled = t.seats.filter((s) => s.filled).length;
          return (
            <div className="rtable" key={t.index} style={{ width: sz, height: sz }}>
              <div className="rt-top" style={{ ["--fill" as string]: filled / t.seats.length, width: sz * 0.46, height: sz * 0.46 }}>
                <b>T{t.index}</b>
                <small>{filled}/{t.seats.length}</small>
              </div>
              {t.seats.map((s, i) => {
                const { x, y } = seatXY(i, t.seats.length, ring);
                return (
                  <span
                    key={`${t.index}-${i}-${s.guest_id ?? "free"}`}
                    className={`sit ${s.filled ? "on" : ""} ${s.vip ? "vip" : ""}`}
                    title={s.filled ? `${s.name || s.guest_id}${s.vip ? " (VIP)" : ""}` : "Free seat"}
                    style={{ width: seat, height: seat, fontSize: Math.round(seat * 0.36), left: `calc(50% + ${x.toFixed(1)}px - ${seat / 2}px)`, top: `calc(50% + ${y.toFixed(1)}px - ${seat / 2}px)`, animationDelay: `${s.filled ? order++ * 55 : 0}ms`, ...(s.filled && !s.vip ? { background: colorOf(s.guest_id as string) } : {}) }}
                  >
                    {s.filled && s.lead ? initials(s.name ?? "", s.guest_id ?? "") : s.filled ? "·" : ""}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="legend"><span><i style={{ background: "linear-gradient(135deg,#2f6f4f,#5b6fb0,#a65a7a)" }} />Guest (one colour each)</span><span><i style={{ background: "var(--brass)" }} />VIP (seated first)</span><span><i style={{ border: "2px dashed var(--line)" }} />Free seat</span></div>
      {waitlisted.length > 0 && (
        <div className="lobby" aria-label="Waitlist">
          <span className="lobby-ico" aria-hidden>⏳</span>
          <div className="chips" style={{ marginTop: 0 }}>{waitlisted.map((g) => <span key={g.guest_id} className="chip wait">{g.name || g.guest_id} · party of {g.party_size}</span>)}</div>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ donut */
const DONUT = [
  { key: "ATTENDING", label: "Attending", color: "#2ed3a3" },
  { key: "WAITLISTED", label: "Waitlisted", color: "#ffb020" },
  { key: "DECLINED", label: "Declined", color: "#aeb6bf" },
  { key: "NO_REPLY", label: "No reply", color: "#ff5fa2" },
];
export function StatusDonut({ view }: { view: EventView }) {
  const r = 46, C = 2 * Math.PI * r;
  const counts = DONUT.map((d) => ({ ...d, value: view.guests.filter((g) => g.status === d.key).length }));
  const segs = donutSegments(counts.map((c) => ({ key: c.key, value: c.value })), r);
  const [armed, setArmed] = useState(false);
  useEffect(() => { const id = setTimeout(() => setArmed(true), 80); return () => clearTimeout(id); }, []);
  const total = view.guests.length;
  const nTotal = useCountUp(total);
  return (
    <section className="card reveal" aria-label="Status mix" style={{ ["--i" as string]: 3 }}>
      <h2 className="card-title">Status mix</h2>
      <div className="donut-wrap">
        <div className="donut" role="img" aria-label={counts.map((c) => `${c.value} ${c.label}`).join(", ")}>
          <svg viewBox="0 0 120 120" width="150" height="150">
            <circle cx="60" cy="60" r={r} fill="none" stroke="var(--line)" strokeWidth="16" />
            {segs.map((s) => (
              <circle key={s.key} className="seg" cx="60" cy="60" r={r} fill="none" strokeWidth="16" stroke={counts.find((c) => c.key === s.key)!.color}
                strokeDasharray={armed ? s.dasharray : `0 ${C}`} strokeDashoffset={s.dashoffset} transform="rotate(-90 60 60)" />
            ))}
          </svg>
          <div className="center"><b>{nTotal}</b><small>guests</small></div>
        </div>
        <ul className="dlegend">
          {counts.map((c) => <li key={c.key}><i style={{ background: c.color }} /><span>{c.label}</span><b>{c.value}</b></li>)}
        </ul>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ funnel */
function Step({ label, n, of, color, icon }: { label: string; n: number; of: number; color: string; icon: string }) {
  const shown = useCountUp(n);
  return (
    <div className="fstep">
      <span className="fico" aria-hidden>{icon}</span>
      <div className="fmeta"><b>{shown}</b><small>{label}</small></div>
      <div className="ftrack"><div className="ffill" style={{ width: `${of ? Math.min(100, (n / of) * 100) : 0}%`, background: color }} /></div>
    </div>
  );
}
export function Funnel({ view }: { view: EventView }) {
  const total = view.guests.length;
  const invited = view.guests.filter((g) => g.state !== "NOT_INVITED").length;
  const replied = view.guests.filter((g) => !["NOT_INVITED", "INVITED"].includes(g.state)).length;
  const attending = view.guests.filter((g) => g.status === "ATTENDING").length;
  const seats = view.guests.reduce((n, g) => n + (g.status === "ATTENDING" ? g.seats : 0), 0);
  return (
    <section className="card reveal" aria-label="Guest funnel" style={{ ["--i" as string]: 3 }}>
      <h2 className="card-title">From invite to seat</h2>
      <div className="funnel">
        <Step label="Invited" n={invited} of={total} color="linear-gradient(90deg,#2fa8e0,#7a5cff)" icon="💌" />
        <Step label="Replied" n={replied} of={total} color="linear-gradient(90deg,#7a5cff,#ff5fa2)" icon="💬" />
        <Step label="Attending (parties)" n={attending} of={total} color="linear-gradient(90deg,#2ed3a3,#2fa8e0)" icon="✅" />
        <Step label="Seats filled" n={seats} of={view.event.venue_capacity} color="linear-gradient(90deg,#ffb020,#ff7a59)" icon="🪑" />
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ dietary bars */
export function DietaryBars({ view }: { view: EventView }) {
  const rows = useMemo(() => dietaryTotals(view.guests), [view.guests]);
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className="card reveal" aria-label="Dietary needs" style={{ ["--i" as string]: 4 }}>
      <h2 className="card-title">Dietary needs <small className="muted">(seated guests)</small></h2>
      {rows.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>🍽️ No dietary requirements recorded yet.</p>
      ) : (
        <ul className="diet-bars">
          {rows.map((r, i) => (
            <li key={r.label} style={{ ["--i" as string]: i }}>
              <span className="de" aria-hidden>{DIET_EMOJI[r.label] ?? "🍽️"}</span>
              <span className="dl">{r.label}</span>
              <span className="dt"><span className="df" style={{ width: `${(r.count / max) * 100}%` }} /></span>
              <b>{r.count}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ replies sparkline */
export function Sparkline({ view, clockMs }: { view: EventView; clockMs: number }) {
  const e = view.event;
  const times = useMemo(() => view.inbound.filter((m) => m.status === "processed").map((m) => Date.parse(m.ts)), [view.inbound]);
  const open = e.status === "active" || e.status === "closing";
  const start = e.t0 ? Date.parse(e.t0) : Date.parse(e.uploaded_at);
  const last = times.length ? Math.max(...times) : start;
  const end = open ? Math.max(clockMs, last, start + 1000) : Math.max(e.closes_at ? Date.parse(e.closes_at) : last, last, start + 1000);
  const series = repliesSeries(times, start, end, 16);
  const p = sparkPaths(series, 280, 80);
  return (
    <section className="card reveal" aria-label="Replies over time" style={{ ["--i" as string]: 4 }}>
      <div className="row-between"><h2 className="card-title">Replies over time</h2><span className="eyebrow">{times.length} in</span></div>
      <svg className="spark" viewBox="0 0 280 80" preserveAspectRatio="none" role="img" aria-label={`${times.length} replies received`}>
        <defs>
          <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#7a5cff" stopOpacity="0.35" /><stop offset="100%" stopColor="#7a5cff" stopOpacity="0" /></linearGradient>
          <linearGradient id="sparkLine" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor="#2ed3a3" /><stop offset="60%" stopColor="#2fa8e0" /><stop offset="100%" stopColor="#7a5cff" /></linearGradient>
        </defs>
        <path d={p.area} fill="url(#sparkFill)" />
        <path className="sline" d={p.line} fill="none" stroke="url(#sparkLine)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" pathLength={1} />
        <circle className="sdot" cx={p.last.x} cy={p.last.y} r="4.5" fill="#7a5cff" />
      </svg>
      <div className="spark-axis"><span>first invite</span><span>{open ? "now" : "close"}</span></div>
    </section>
  );
}

/* ------------------------------------------------------------------ live toasts */
interface Toast { id: number; icon: string; title: string; text: string }
export function Toasts({ view }: { view: EventView }) {
  const seen = useRef<Set<string> | null>(null);
  const nextId = useRef(1);
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    const nameOf = new Map(view.guests.map((g) => [g.guest_id, g.name || g.guest_id]));
    const items = [
      ...view.emails.map((m) => ({ key: `o|${m.ts}|${m.subject}|${m.to}`, icon: KIND_ICON[m.kind] ?? "✉️", title: `${KIND_LABEL[m.kind] ?? m.kind} sent`, text: `to ${(m.guest_id && nameOf.get(m.guest_id)) || "host"}`, ts: m.ts })),
      ...view.inbound.map((m) => ({ key: `i|${m.ts}|${m.subject}|${m.from}`, icon: m.status === "ignored" ? "🤖" : "💬", title: m.status === "ignored" ? "Mail ignored" : "Reply received", text: `${(m.guest_id && nameOf.get(m.guest_id)) || m.from}: “${m.text.slice(0, 44)}${m.text.length > 44 ? "…" : ""}”`, ts: m.ts })),
    ];
    if (seen.current === null) { seen.current = new Set(items.map((i) => i.key)); return; }
    const fresh = items.filter((i) => !seen.current!.has(i.key)).sort((a, b) => a.ts.localeCompare(b.ts));
    fresh.forEach((i) => seen.current!.add(i.key));
    if (!fresh.length) return;
    const add = fresh.slice(-3).map((i) => ({ id: nextId.current++, icon: i.icon, title: i.title, text: i.text }));
    setToasts((cur) => [...cur, ...add].slice(-4));
    const ids = add.map((a) => a.id);
    const t = setTimeout(() => setToasts((cur) => cur.filter((c) => !ids.includes(c.id))), 4200);
    return () => clearTimeout(t);
  }, [view.emails, view.inbound, view.guests]);
  if (!toasts.length) return null;
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div className="toast" key={t.id}>
          <span className="ti" aria-hidden>{t.icon}</span>
          <div><b>{t.title}</b><small>{t.text}</small></div>
        </div>
      ))}
    </div>
  );
}
