import { useEffect, useRef, useState } from "react";

export const IST = "Asia/Kolkata";
export const fmtTime = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(new Date(iso)) + " IST"
    : "—";
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export const KIND_LABEL: Record<string, string> = {
  invite: "Invite", reminder: "Reminder", clarification: "Clarification", ack_attending: "RSVP acknowledgement",
  ack_decline: "Decline acknowledgement", marked_not_attending: "Marked not attending", optout_confirmation: "Unsubscribed",
  closed_notice: "Closing notice", waitlist: "Waitlist notice", escalation: "VIP escalation", final_headcount: "Final headcount",
  upload_error: "Upload error", replace_notice: "Event replaced",
};
export const KIND_ICON: Record<string, string> = {
  invite: "💌", reminder: "⏰", clarification: "❓", ack_attending: "✅", ack_decline: "👋", marked_not_attending: "🤷",
  optout_confirmation: "🔕", closed_notice: "🔒", waitlist: "⏳", escalation: "🚨", final_headcount: "📊", upload_error: "⚠️", replace_notice: "🔁",
};
export const AVATAR = ["#2f6f4f", "#b08d3e", "#5b6fb0", "#a65a7a", "#3f8f99", "#8a6a4a"];
export const colorOf = (id: string) => AVATAR[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
export const initials = (n: string, id: string) => (n.trim() ? n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") : id.slice(-2));

export const prefersReduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Smoothly animates a number toward its target. */
export function useCountUp(target: number, ms = 700) {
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
