export const metadata = {
  title: "Demo video · Basil & Brass RSVP Agent",
  description: "Silent walkthrough of the live app: upload, replies, seating, escalation and the final headcount.",
};

export default function WatchPage() {
  return (
    <div style={{ maxWidth: 960, margin: "0 auto" }}>
      <span className="eyebrow">Demo video · 1 min 24 s · no sound</span>
      <h1 style={{ fontFamily: "var(--serif)", fontSize: 34, margin: "6px 0 14px" }}>
        <span className="gradtext">Walkthrough of the live app</span>
      </h1>
      <div className="card" style={{ padding: 10 }}>
        <video controls playsInline preload="metadata" poster="/demo-poster.jpg" style={{ width: "100%", borderRadius: 10, display: "block", background: "#111" }}>
          <source src="/demo-video.mp4" type="video/mp4" />
          Your browser can&apos;t play this video. <a href="/demo-video.mp4">Download it</a>.
        </video>
      </div>
      <div className="card flat" style={{ marginTop: 16 }}>
        <h2 className="card-title">What you&apos;ll see</h2>
        <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7 }}>
          <li>The upload page, and a deliberately bad file: every problem listed at once, nothing sent to any guest.</li>
          <li>A simulated event: invites, replies in English and Hinglish with live notifications, reminders only to silent guests, animated insight cards (status mix, invite-to-seat funnel, dietary needs, replies over time), a venue floor plan that fills table by table with VIPs seated first, a silent VIP escalated, waitlist notices, and one final headcount in the exact format.</li>
          <li>&quot;Try a reply&quot;: the real parser and state machine reading any message.</li>
          <li>A real run on the live app, with real emails sent through AgentMail.</li>
        </ol>
        <p style={{ margin: "12px 0 0" }}><a href="/demo">▶ Try the interactive demo</a> · <a href="/">Upload a guest list</a> · <a href="/demo-video.mp4">Direct video file</a></p>
      </div>
    </div>
  );
}
