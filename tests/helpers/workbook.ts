import ExcelJS from "exceljs";

export const GUEST_HEADER = ["guest_id", "name", "email", "vip"];
export const EVENT_HEADER = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
];

export const goodGuests = (): unknown[][] => [
  GUEST_HEADER,
  ["G001", "Neha Joshi", "neha.joshi@example.com", "Yes"],
  ["G002", "Raj Mehta", "raj.mehta@example.com", "No"],
  ["G003", "Asha Rao", "asha.rao@example.com", ""],
];
export const goodEvent = (): unknown[][] => [
  EVENT_HEADER,
  ["EV-01", "Annual Client Dinner", 60, "host@example.com", 15, 45],
];

export interface Spec {
  guests?: unknown[][] | null; // null => omit sheet
  event?: unknown[][] | null;
  guestSheetName?: string;
  eventSheetName?: string;
}

export async function buildXlsx(spec: Spec = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const g = spec.guests === undefined ? goodGuests() : spec.guests;
  const e = spec.event === undefined ? goodEvent() : spec.event;
  if (g) wb.addWorksheet(spec.guestSheetName ?? "Guests").addRows(g as never[][]);
  if (e) wb.addWorksheet(spec.eventSheetName ?? "Event").addRows(e as never[][]);
  if (!g && !e) wb.addWorksheet("Other").addRow(["x"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Replace one cell of a good event row, e.g. eventWith("venue_capacity", "abc"). */
export function eventWith(field: string, value: unknown): unknown[][] {
  const ev = goodEvent();
  ev[1][EVENT_HEADER.indexOf(field)] = value;
  return ev;
}
