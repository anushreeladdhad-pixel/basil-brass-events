import ExcelJS from "exceljs";

/** PRD §9 validator. Collects ALL problems; never throws. */

export interface Issue {
  code: string;
  sheet?: "Guests" | "Event";
  row?: number;
  field?: string;
  message: string;
}

export interface ParsedGuest {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  sheet_order: number;
}

export interface ParsedEvent {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
}

export interface ValidationResult {
  ok: boolean;
  errors: Issue[];
  warnings: string[];
  event?: ParsedEvent;
  guests?: ParsedGuest[];
  /** Best-effort values to address the "Upload error" email even when invalid. */
  hostEmailForNotice?: string;
  eventIdForNotice?: string;
  eventNameForNotice?: string;
}

// Vercel functions reject request bodies over 4.5 MB, so stay safely below that.
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_GUESTS = 500;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

const GUEST_COLS = ["guest_id", "name", "email", "vip"] as const;
const EVENT_COLS = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
] as const;

export const isValidEmail = (s: string) => EMAIL_RE.test(s);

const normName = (s: string) => s.trim().toLowerCase();
const normHeader = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, "_");

/** Flatten any ExcelJS cell value to a trimmed string ("" if empty). */
export function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  const o = v as unknown as Record<string, unknown>;
  if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join("").trim();
  if ("result" in o && o.result !== undefined && o.result !== null) return cellText(o.result as ExcelJS.CellValue);
  if (typeof o.text === "string") return o.text.trim(); // hyperlink
  return "";
}

/** Accepts 60, "60", " 60 ", 60.0, "60.0". Returns null otherwise or if <= 0. */
export function parsePositiveInt(raw: ExcelJS.CellValue): number | null {
  const s = cellText(raw);
  if (!s) return null;
  if (!/^\d+(\.0+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

/** Returns true/false, or null if unrecognised. Blank => false (PRD FR-5). */
export function parseVip(raw: ExcelJS.CellValue): boolean | null {
  if (typeof raw === "boolean") return raw;
  const s = cellText(raw).toLowerCase();
  if (s === "") return false;
  if (["yes", "y", "true", "1"].includes(s)) return true;
  if (["no", "n", "false", "0"].includes(s)) return false;
  return null;
}

interface SheetRows {
  headers: Map<string, number>; // normalised header -> column index
  rows: { rowNumber: number; get: (col: string) => ExcelJS.CellValue }[];
}

function readSheet(ws: ExcelJS.Worksheet): SheetRows {
  const headers = new Map<string, number>();
  const headerRow = ws.getRow(1);
  headerRow.eachCell({ includeEmpty: false }, (cell, col) => {
    const h = normHeader(cellText(cell.value));
    if (h && !headers.has(h)) headers.set(h, col);
  });
  const rows: SheetRows["rows"] = [];
  const last = ws.rowCount;
  for (let r = 2; r <= last; r++) {
    const row = ws.getRow(r);
    let blank = true;
    for (const col of headers.values()) {
      if (cellText(row.getCell(col).value) !== "") {
        blank = false;
        break;
      }
    }
    if (blank) continue;
    rows.push({
      rowNumber: r,
      get: (name) => {
        const col = headers.get(name);
        return col ? row.getCell(col).value : null;
      },
    });
  }
  return { headers, rows };
}

export async function validateWorkbook(input: Buffer | ArrayBuffer | Uint8Array): Promise<ValidationResult> {
  const errors: Issue[] = [];
  const warnings: string[] = [];
  const fail = (): ValidationResult => ({ ok: false, errors, warnings });

  let size = 0;
  try {
    size = (input as Buffer).byteLength;
  } catch {
    /* ignore */
  }
  if (size === 0) {
    errors.push({ code: "NOT_XLSX", message: "The file is empty." });
    return fail();
  }
  if (size > MAX_FILE_BYTES) {
    errors.push({ code: "NOT_XLSX", message: `The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.` });
    return fail();
  }

  const wb = new ExcelJS.Workbook();
  try {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input as ArrayBuffer);
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch {
    errors.push({ code: "NOT_XLSX", message: "The file is not a readable .xlsx workbook." });
    return fail();
  }

  const findSheet = (name: string) => wb.worksheets.find((w) => normName(w.name) === name.toLowerCase());
  const guestWs = findSheet("Guests");
  const eventWs = findSheet("Event");
  if (!guestWs) errors.push({ code: "SHEET_MISSING", sheet: "Guests", message: "Sheet 'Guests' is missing." });
  if (!eventWs) errors.push({ code: "SHEET_MISSING", sheet: "Event", message: "Sheet 'Event' is missing." });

  let event: ParsedEvent | undefined;
  let hostEmailForNotice: string | undefined;
  let eventIdForNotice: string | undefined;
  let eventNameForNotice: string | undefined;

  // ---------- Event sheet ----------
  if (eventWs) {
    const { headers, rows } = readSheet(eventWs);
    const missingCols = EVENT_COLS.filter((c) => !headers.has(c));
    for (const c of missingCols)
      errors.push({ code: "COLUMN_MISSING", sheet: "Event", field: c, message: `Event sheet is missing column '${c}'.` });

    if (rows.length !== 1) {
      errors.push({
        code: "EVENT_ROWS",
        sheet: "Event",
        message: `Event sheet must have exactly one data row (found ${rows.length}).`,
      });
    }
    if (rows.length >= 1) {
      const r = rows[0];
      const rn = r.rowNumber;
      const t = (c: string) => (headers.has(c) ? cellText(r.get(c)) : "");
      const event_id = t("event_id");
      const event_name = t("event_name");
      const host = t("host_email").toLowerCase();
      eventIdForNotice = event_id || undefined;
      eventNameForNotice = event_name || undefined;
      if (host && isValidEmail(host)) hostEmailForNotice = host;

      if (headers.has("event_id")) {
        if (!event_id) errors.push({ code: "EVENT_ID_MISSING", sheet: "Event", row: rn, field: "event_id", message: `Event row ${rn}: event_id is missing.` });
        else if (!EVENT_ID_RE.test(event_id))
          errors.push({ code: "EVENT_ID_INVALID", sheet: "Event", row: rn, field: "event_id", message: `Event row ${rn}: event_id '${event_id}' may only contain letters, digits, '-' and '_' (max 40 characters).` });
      }
      if (headers.has("event_name") && !event_name)
        errors.push({ code: "EVENT_NAME_MISSING", sheet: "Event", row: rn, field: "event_name", message: `Event row ${rn}: event_name is missing.` });
      if (headers.has("host_email")) {
        if (!host) errors.push({ code: "HOST_EMAIL_MISSING", sheet: "Event", row: rn, field: "host_email", message: `Event row ${rn}: host_email is missing.` });
        else if (!isValidEmail(host))
          errors.push({ code: "HOST_EMAIL_INVALID", sheet: "Event", row: rn, field: "host_email", message: `Event row ${rn}: host_email '${host}' is not a valid email address.` });
      }
      const nums: Record<string, number | null> = {};
      for (const c of ["venue_capacity", "reminder_gap_minutes", "rsvp_window_minutes"] as const) {
        if (!headers.has(c)) continue;
        const n = parsePositiveInt(r.get(c));
        nums[c] = n;
        if (n === null) {
          const raw = cellText(r.get(c));
          errors.push({
            code: "NUMBER_INVALID",
            sheet: "Event",
            row: rn,
            field: c,
            message: raw
              ? `Event row ${rn}: ${c} '${raw}' must be a positive whole number.`
              : `Event row ${rn}: ${c} is missing (must be a positive whole number).`,
          });
        }
      }
      if (
        rows.length === 1 &&
        missingCols.length === 0 &&
        event_id && EVENT_ID_RE.test(event_id) && event_name && host && isValidEmail(host) &&
        nums.venue_capacity && nums.reminder_gap_minutes && nums.rsvp_window_minutes
      ) {
        event = {
          event_id,
          event_name,
          host_email: host,
          venue_capacity: nums.venue_capacity,
          reminder_gap_minutes: nums.reminder_gap_minutes,
          rsvp_window_minutes: nums.rsvp_window_minutes,
        };
      }
    }
  }

  // ---------- Guests sheet ----------
  const guests: ParsedGuest[] = [];
  if (guestWs) {
    const { headers, rows } = readSheet(guestWs);
    const missingCols = GUEST_COLS.filter((c) => !headers.has(c));
    for (const c of missingCols)
      errors.push({ code: "COLUMN_MISSING", sheet: "Guests", field: c, message: `Guests sheet is missing column '${c}'.` });

    if (rows.length === 0) {
      errors.push({ code: "NO_GUESTS", sheet: "Guests", message: "The Guests sheet has no guests." });
    } else if (rows.length > MAX_GUESTS) {
      errors.push({ code: "TOO_MANY_GUESTS", sheet: "Guests", message: `The Guests sheet has ${rows.length} guests; the maximum is ${MAX_GUESTS}.` });
    }

    const idRows = new Map<string, number>();
    const emailRows = new Map<string, number>();
    rows.forEach((r, idx) => {
      const rn = r.rowNumber;
      const has = (c: string) => headers.has(c);
      const guest_id = has("guest_id") ? cellText(r.get("guest_id")) : "";
      const name = has("name") ? cellText(r.get("name")) : "";
      const email = has("email") ? cellText(r.get("email")).toLowerCase() : "";
      const label = guest_id ? ` (${guest_id})` : "";
      let rowOk = true;

      if (has("guest_id")) {
        if (!guest_id) {
          errors.push({ code: "GUEST_ID_MISSING", sheet: "Guests", row: rn, field: "guest_id", message: `Guests row ${rn}: guest_id is missing.` });
          rowOk = false;
        } else {
          const key = guest_id.toLowerCase();
          const prev = idRows.get(key);
          if (prev !== undefined) {
            errors.push({ code: "GUEST_ID_DUPLICATE", sheet: "Guests", row: rn, field: "guest_id", message: `Guests rows ${prev} and ${rn}: duplicate guest_id '${guest_id}'.` });
            rowOk = false;
          } else idRows.set(key, rn);
        }
      }
      if (has("email")) {
        if (!email) {
          errors.push({ code: "EMAIL_MISSING", sheet: "Guests", row: rn, field: "email", message: `Guests row ${rn}: email is missing${label}.` });
          rowOk = false;
        } else if (!isValidEmail(email)) {
          errors.push({ code: "EMAIL_INVALID", sheet: "Guests", row: rn, field: "email", message: `Guests row ${rn}: '${email}' is not a valid email address${label}.` });
          rowOk = false;
        } else {
          const prev = emailRows.get(email);
          if (prev !== undefined) {
            errors.push({ code: "EMAIL_DUPLICATE", sheet: "Guests", row: rn, field: "email", message: `Guests rows ${prev} and ${rn}: duplicate email '${email}'.` });
            rowOk = false;
          } else emailRows.set(email, rn);
        }
      }
      let vip = false;
      if (has("vip")) {
        const v = parseVip(r.get("vip"));
        if (v === null) {
          errors.push({ code: "VIP_INVALID", sheet: "Guests", row: rn, field: "vip", message: `Guests row ${rn}: vip '${cellText(r.get("vip"))}' must be Yes/No (or Y/N, True/False, 1/0, blank)${label}.` });
          rowOk = false;
        } else vip = v;
      }
      if (rowOk && missingCols.length === 0) guests.push({ guest_id, name, email, vip, sheet_order: idx + 1 });
    });
  }

  // ---------- warnings ----------
  if (event) {
    const { reminder_gap_minutes: gap, rsvp_window_minutes: win } = event;
    if (gap >= win)
      warnings.push(`reminder_gap_minutes (${gap}) is not less than rsvp_window_minutes (${win}): no reminders will be sent.`);
    else if (2 * gap >= win)
      warnings.push(`2 x reminder_gap_minutes (${2 * gap}) is not less than rsvp_window_minutes (${win}): only 1 reminder will be sent.`);
    if (win > 120)
      warnings.push(`rsvp_window_minutes is ${win}; the owner expects the window to close within 2 hours (120 minutes).`);
    if (guests.some((g) => g.email === event!.host_email))
      warnings.push("The host's email address also appears on the guest list.");
    if (guests.length > 100)
      warnings.push(`${guests.length} guests: the AgentMail free tier allows 100 emails a day, so some emails may be deferred.`);
  }

  const ok = errors.length === 0 && !!event && guests.length > 0;
  return {
    ok,
    errors,
    warnings,
    event: ok ? event : undefined,
    guests: ok ? guests : undefined,
    hostEmailForNotice,
    eventIdForNotice,
    eventNameForNotice,
  };
}

export const issueStrings = (issues: Issue[]) => issues.map((i) => i.message);
