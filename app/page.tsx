"use client";

import { useRef, useState } from "react";

type Result =
  | { ok: true; event_id: string; dashboard_url: string; warnings: string[]; persisted?: boolean }
  | { ok: false; errors: string[]; warnings?: string[] };

export default function UploadPage() {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  async function send(file: File) {
    setBusy(true);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/events", { method: "POST", body: fd });
      setResult((await res.json()) as Result);
    } catch {
      setResult({ ok: false, errors: ["Could not reach the server. Please try again."] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 style={{ marginBottom: 4 }}>Basil &amp; Brass RSVP Agent</h1>
      <p style={{ marginTop: 0, color: "#555" }}>
        Upload one event file (.xlsx with <code>Guests</code> and <code>Event</code> sheets). We email every guest,
        chase non-replies, and send the host one final headcount.
      </p>

      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void send(f);
        }}
        onClick={() => input.current?.click()}
        style={{
          border: `2px dashed ${drag ? "#2f6f4f" : "#9a9a9a"}`,
          borderRadius: 12,
          padding: 40,
          textAlign: "center",
          cursor: "pointer",
          background: drag ? "#eef6f1" : "#fff",
        }}
      >
        {busy ? "Checking file…" : "Drag and drop your .xlsx here, or click to choose"}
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
        <div role="status" style={{ marginTop: 20, padding: 16, background: "#eef6f1", borderRadius: 8 }}>
          <strong>File accepted for event {result.event_id}.</strong>{" "}
          <a href={result.dashboard_url}>Open the event dashboard</a>
          {result.persisted === false && <div style={{ color: "#555" }}>(Validation only; sending is not enabled yet.)</div>}
          {result.warnings?.length ? (
            <ul>{result.warnings.map((w, i) => <li key={i}>Warning: {w}</li>)}</ul>
          ) : null}
        </div>
      )}
      {result && !result.ok && (
        <div role="alert" style={{ marginTop: 20, padding: 16, background: "#fbeeee", borderRadius: 8 }}>
          <strong>We could not process this file. Nothing was sent to any guest.</strong>
          <ol>{result.errors.map((e, i) => <li key={i}>{e}</li>)}</ol>
        </div>
      )}
    </div>
  );
}
