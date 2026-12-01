"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DashboardView from "@/components/DashboardView";
import { buildDemo, simMs, tryReply, TRY_EXAMPLES, type Demo } from "@/lib/demo/scenario";

type Tried = Awaited<ReturnType<typeof tryReply>>;
const KIND: Record<string, string> = {
  ack_attending: "an RSVP acknowledgement", ack_decline: "a decline acknowledgement", clarification: "one clarifying question",
  marked_not_attending: "a “marked not attending” note", optout_confirmation: "an unsubscribe confirmation",
};

export default function DemoPage() {
  const [demo, setDemo] = useState<Demo | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const last = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    void buildDemo().then((d) => {
      if (!alive) return;
      setDemo(d);
      if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) setPlaying(true);
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!playing || !demo) { last.current = null; return; }
    let raf = 0;
    const step = (now: number) => {
      const dt = last.current === null ? 0 : (now - last.current) / 1000;
      last.current = now;
      setT((cur) => {
        const next = cur + dt * speed;
        if (next >= demo.duration) { setPlaying(false); return demo.duration; }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, demo, speed]);

  const frame = useMemo(() => {
    if (!demo) return null;
    let f = demo.frames[0];
    for (const x of demo.frames) if (x.t <= t) f = x; else break;
    return f;
  }, [demo, t]);

  // A direct link to #try must scroll once the (client-built) page exists.
  useEffect(() => {
    if (demo && window.location.hash === "#try") document.getElementById("try")?.scrollIntoView();
  }, [demo]);

  const restart = useCallback(() => { setT(0); setPlaying(true); }, []);

  // ---- try a reply
  const [text, setText] = useState("");
  const [tried, setTried] = useState<Tried | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (s: string) => {
    if (!s.trim()) return;
    setBusy(true);
    setTried(await tryReply(s));
    setBusy(false);
  };

  if (!demo || !frame) return <div className="card" role="status">Preparing the simulated event…</div>;
  const done = t >= demo.duration;

  return (
    <div>
      <div className="demo-banner" role="note">
        <strong>Trial demo</strong>
        <span>A simulated event running on the real rules engine, reply parser and email templates. No emails are sent and nothing is stored.</span>
        <a href="/" style={{ marginLeft: "auto" }}>Upload a real file →</a>
      </div>

      <div className="controls" aria-label="Demo controls">
        <button className="btn green" onClick={() => (done ? restart() : setPlaying((p) => !p))}>{done ? "↻ Replay" : playing ? "❚❚ Pause" : "▶ Play"}</button>
        <button className="btn ghost" onClick={restart}>Restart</button>
        <span className="speed" role="group" aria-label="Speed">
          {[1, 2, 4].map((s) => <button key={s} className={speed === s ? "on" : ""} onClick={() => setSpeed(s)} aria-pressed={speed === s}>{s}×</button>)}
        </span>
        <input type="range" min={0} max={demo.duration} step={0.1} value={t} aria-label="Timeline" onChange={(e) => { setPlaying(false); setT(Number(e.target.value)); }} />
        <span className="state" style={{ minWidth: 70 }}>{t.toFixed(0)}s / {demo.duration.toFixed(0)}s</span>
        <a href="#try" className="btn ghost" style={{ textDecoration: "none" }}>Try your own reply ↓</a>
      </div>
      <p className="caption" key={frame.caption} aria-live="polite">{frame.caption}</p>

      <DashboardView view={frame.view} clockMs={simMs(t)} demo />

      <section id="try" className="card" style={{ marginTop: 26, scrollMarginTop: 16 }} aria-label="Try a reply">
        <h2 className="card-title">Try a reply</h2>
        <p style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 14 }}>
          Type what a guest might write — English, Hinglish, anything (the demo pauses while you try). The real parser reads it and the real state machine decides what happens (it runs here in your browser; no email is sent).
        </p>
        <textarea className="try" value={text} onFocus={() => setPlaying(false)} onChange={(e) => setText(e.target.value)} placeholder="e.g. “yes! me and my wife, both vegetarian”" aria-label="Guest reply" />
        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <button className="btn green" disabled={busy || !text.trim()} onClick={() => { setPlaying(false); void run(text); }}>{busy ? "Reading…" : "Read this reply"}</button>
        </div>
        <div className="examples" aria-label="Examples">
          {TRY_EXAMPLES.map((ex) => <button key={ex} onClick={() => { setPlaying(false); setText(ex); void run(ex); }}>{ex}</button>)}
        </div>
        {tried && (
          <div className="parse-out" key={`${tried.parsed.intent}-${tried.party}-${tried.emails.join()}`} aria-live="polite">
            <span className={`intent ${tried.parsed.intent}`}>{tried.parsed.intent.replace("_", " ")}</span>
            {tried.state === "ATTENDING" && <span className="chip">party of {tried.party}</span>}
            {tried.dietary.map((d) => <span key={d.label} className="diet">{d.label} ×{d.count}</span>)}
            <span className="state">→ guest becomes <b>{tried.state.replace("_", " ").toLowerCase()}</b>{tried.emails.length ? `; we send ${tried.emails.map((k) => KIND[k] ?? k).join(", ")}` : "; no email is sent"}</span>
          </div>
        )}
      </section>
    </div>
  );
}
