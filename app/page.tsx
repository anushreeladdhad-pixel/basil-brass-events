"use client";

import { useRef, useState } from "react";

type Result =
  | { ok: true; event_id: string; dashboard_url: string; warnings: string[]; replaced?: boolean }
  | { ok: false; errors: string[]; error_details?: { code: string }[]; warnings?: string[] };

export default function UploadPage() {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);

  async function send(file: File, replace = false) {
    setBusy(true);
    setResult(null);
    setConfirmReplace(false);
    setLastFile(file);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (replace) fd.append("replace", "true");
      const res = await fetch("/api/events", { method: "POST", body: fd });
      setResult((await res.json()) as Result);
    } catch {
      setResult({ ok: false, errors: ["Could not reach the server. Please try again."] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="up-hero" style={{ maxWidth: 760, margin: "0 auto" }}>
      <div className="floaters" aria-hidden>
        <span style={{ right: -10, top: 0, ["--t" as string]: "9s" }}>🥂</span>
        <span style={{ right: 70, top: 90, ["--t" as string]: "11s" }}>💌</span>
        <span style={{ right: -30, top: 170, ["--t" as string]: "13s" }}>🍽️</span>
        <span style={{ right: 110, top: 10, ["--t" as string]: "10s" }}>🪑</span>
      </div>
      <span className="eyebrow">Event RSVP agent</span>
      <h1 style={{ fontFamily: "var(--serif)", fontSize: 40, margin: "6px 0 8px", lineHeight: 1.1 }}>
        One file in.<br /><span className="gradtext">One reliable headcount out.</span>
      </h1>
      <p className="hero-note">
        Upload your guest list (an <code>.xlsx</code> with <code>Guests</code> and <code>Event</code> sheets). We email every guest, chase the
        ones who haven&apos;t replied, understand free-text answers, respect your venue capacity, and send the host a single final headcount with a dietary summary.
      </p>

      <div style={{ display: "flex", gap: 10, margin: "16px 0 22px", flexWrap: "wrap" }}>
        <a className="btn green glow" href="/demo" style={{ textDecoration: "none", display: "inline-block" }}>▶ Watch a simulated event</a>
        <span style={{ alignSelf: "center", color: "var(--muted)", fontSize: 13 }}>No file needed, no emails sent.</span>
      </div>

      <div
        className={`dropzone ${drag ? "drag" : ""}`}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") input.current?.click(); }}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void send(f);
        }}
        onClick={() => input.current?.click()}
      >
        <div className="big">{busy ? "Checking your file…" : "Drop your .xlsx here"}</div>
        <div style={{ color: "var(--muted)", marginTop: 6, fontSize: 14 }}>{busy ? "One moment" : "or click to choose a file"}</div>
        <input
          ref={input}
          data-testid="file-input"
          type="file"
          accept=".xlsx"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void send(f);
            e.target.value = "";
          }}
        />
      </div>

      {result && result.ok && (
        <div role="status" className="notice ok">
          <strong>File accepted for event {result.event_id}.</strong>{" "}
          <a href={result.dashboard_url}>Open the live dashboard →</a>
          {result.replaced && <div style={{ color: "var(--muted)" }}>The earlier run of this event was replaced.</div>}
          {result.warnings?.length ? <ul>{result.warnings.map((w, i) => <li key={i}>Warning: {w}</li>)}</ul> : null}
        </div>
      )}
      {result && !result.ok && (
        <div role="alert" className="notice err">
          <strong>We could not process this file. Nothing was sent to any guest.</strong>
          <ol>{result.errors.map((e, i) => <li key={i}>{e}</li>)}</ol>
          {lastFile && result.error_details?.some((d) => d.code === "EVENT_ACTIVE") && (
            <div>
              {!confirmReplace ? (
                <button className="btn ghost" onClick={() => setConfirmReplace(true)}>Replace the active event…</button>
              ) : (
                <div>
                  <p style={{ margin: "8px 0" }}>
                    This stops the running event (no further reminders, no headcount for it) and starts a new one. Guests must reply again. The host_email must match the active event.
                  </p>
                  <button className="btn" onClick={() => void send(lastFile, true)} style={{ marginRight: 8 }}>Yes, replace it</button>
                  <button className="btn ghost" onClick={() => setConfirmReplace(false)}>Cancel</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="steps">
        {[
          ["Upload", "We check the file and tell you every problem at once. Nothing goes out if it's wrong."],
          ["Invite & chase", "One invite each, then up to two reminders, only to guests who haven't replied."],
          ["Understand replies", "“Bringing my wife, both veg”, “maybe”, “can't make it”: read, recorded, answered."],
          ["One headcount", "VIPs seated first, overflow waitlisted, and the host gets one exact final report."],
        ].map(([h, p], i) => (
          <div className="card" key={h}>
            <div className="n">{i + 1}</div>
            <h3>{h}</h3>
            <p>{p}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
