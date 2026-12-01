import { describe, expect, it } from "vitest";
import * as t from "@/lib/email/templates";
import { formatIst } from "@/lib/time";

const base = { event_id: "EV-01", event_name: "Annual Client Dinner", name: "Neha", close_time: "6:45 pm, 1 Dec 2026 IST" };

describe("templates", () => {
  const all: [string, t.Mail][] = [
    ["invite", t.invite(base)],
    ["invite replaced", t.invite({ ...base, replaces: true })],
    ["reminder1", t.reminder({ ...base, n: 1 })],
    ["reminder2", t.reminder({ ...base, n: 2 })],
    ["clarification", t.clarification({ ...base, reply_snippet: "maybe" })],
    ["ack", t.ackAttending({ ...base, party_size: 2, dietary: [{ label: "vegetarian", count: 2 }] })],
    ["decline", t.ackDecline(base)],
    ["marked", t.markedNotAttending(base)],
    ["waitlist", t.waitlist({ ...base, capacity: 60, n: 3 })],
    ["optout", t.optoutConfirmation(base)],
    ["closed", t.closedNotice({ ...base, final: { status: "WAITLISTED" } })],
    ["escalation", t.escalation({ event_id: "EV-01", event_name: "X", guest_id: "G004", guest_name: "A", guest_email: "a@x.com", invited_at: "t", reminder_count: 2, close_time: "t", bounced: false })],
    ["final", t.finalHeadcount({ event_id: "EV-01", report: "G001 | ATTENDING | 1" })],
    ["upload error", t.uploadError({ event_id: "EV-01", errors: ["a", "b"] })],
    ["replaced", t.eventReplaced({ event_id: "EV-01", old_event_name: "X", close_time: "t", dashboard_url: "u" })],
  ];
  it.each(all)("%s: subject starts with [EV-01]", (_n, m) => {
    expect(m.subject.startsWith("[EV-01] ")).toBe(true);
    expect(m.body.length).toBeGreaterThan(0);
  });
  it("exact subjects required by the brief", () => {
    expect(t.finalHeadcount({ event_id: "EV-01", report: "" }).subject).toBe("[EV-01] Final headcount");
    expect(all.find(([n]) => n === "escalation")![1].subject).toBe("[EV-01] ESCALATION [G004]");
    expect(t.uploadError({ errors: ["x"] }).subject).toBe("[NO-EVENT-ID] Upload error");
  });
  it("final headcount body is exactly the report", () => {
    expect(t.finalHeadcount({ event_id: "EV-01", report: "R" }).body).toBe("R");
  });
  it("attending ack never promises a seat", () => {
    const m = t.ackAttending({ ...base, party_size: 1, dietary: [] });
    expect(m.body).toMatch(/only email you again if seating changes/);
    expect(m.body.toLowerCase()).not.toMatch(/confirmed seat|your seat is|seat is reserved/);
    expect(m.body).toMatch(/Dietary requirements: none/);
  });
  it("waitlist email says WAITLIST clearly", () => {
    expect(t.waitlist({ ...base, capacity: 10, n: 4 }).body).toMatch(/WAITLIST/);
  });
  it("blank guest name falls back to 'there'", () => {
    expect(t.invite({ ...base, name: " " }).body.startsWith("Hello there,")).toBe(true);
  });
  it("formatIst renders IST", () => {
    expect(formatIst(Date.UTC(2026, 11, 1, 13, 15))).toBe("6:45 pm, 1 Dec 2026 IST");
  });
});
