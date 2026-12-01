import { describe, expect, it } from "vitest";
import { parsePositiveInt, parseVip, validateWorkbook } from "@/lib/validate";
import { buildXlsx, eventWith, goodEvent, goodGuests, EVENT_HEADER, GUEST_HEADER } from "./helpers/workbook";

const codes = async (spec: Parameters<typeof buildXlsx>[0]) =>
  (await validateWorkbook(await buildXlsx(spec))).errors.map((e) => e.code);

describe("validateWorkbook: happy path and tolerance", () => {
  it("accepts the template", async () => {
    const r = await validateWorkbook(await buildXlsx());
    expect(r.ok).toBe(true);
    expect(r.event).toMatchObject({ event_id: "EV-01", venue_capacity: 60, host_email: "host@example.com" });
    expect(r.guests).toHaveLength(3);
    expect(r.guests![0]).toMatchObject({ guest_id: "G001", vip: true, sheet_order: 1 });
    expect(r.guests![2].vip).toBe(false); // blank => No
  });

  it("is tolerant of sheet/header case, whitespace, text numbers", async () => {
    const r = await validateWorkbook(
      await buildXlsx({
        guests: [[" Guest ID ", "NAME", "Email ", "VIP"], ["G001", "A", " A@Example.com ", "y"]],
        event: [EVENT_HEADER.map((h) => ` ${h.toUpperCase()} `), ["EV-02", "X", "60", "h@example.com", " 15 ", "45.0"]],
        guestSheetName: " guests ",
        eventSheetName: "EVENT",
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.event).toMatchObject({ venue_capacity: 60, reminder_gap_minutes: 15, rsvp_window_minutes: 45 });
    expect(r.guests![0]).toMatchObject({ email: "a@example.com", vip: true });
  });

  it("ignores blank rows and extra columns", async () => {
    const guests = [[...GUEST_HEADER, "notes"], ["G001", "A", "a@example.com", "No", "x"], [], ["", "", "", "", ""]];
    const r = await validateWorkbook(await buildXlsx({ guests }));
    expect(r.ok).toBe(true);
    expect(r.guests).toHaveLength(1);
  });
});

describe("validateWorkbook: errors (each code)", () => {
  it("NOT_XLSX for garbage / empty", async () => {
    expect((await validateWorkbook(Buffer.from("hello"))).errors[0].code).toBe("NOT_XLSX");
    expect((await validateWorkbook(Buffer.alloc(0))).errors[0].code).toBe("NOT_XLSX");
  });
  it("SHEET_MISSING", async () => {
    expect(await codes({ guests: null })).toContain("SHEET_MISSING");
    expect(await codes({ event: null })).toContain("SHEET_MISSING");
    expect((await codes({ guests: null, event: null })).filter((c) => c === "SHEET_MISSING")).toHaveLength(2);
  });
  it("COLUMN_MISSING", async () => {
    expect(await codes({ guests: [["guest_id", "name"], ["G001", "A"]] })).toContain("COLUMN_MISSING");
  });
  it("NO_GUESTS", async () => expect(await codes({ guests: [GUEST_HEADER] })).toContain("NO_GUESTS"));
  it("GUEST_ID_MISSING / EMAIL_MISSING / EMAIL_INVALID", async () => {
    expect(await codes({ guests: [GUEST_HEADER, ["", "A", "a@example.com", "No"]] })).toContain("GUEST_ID_MISSING");
    expect(await codes({ guests: [GUEST_HEADER, ["G1", "A", "", "No"]] })).toContain("EMAIL_MISSING");
    expect(await codes({ guests: [GUEST_HEADER, ["G1", "A", "bob@", "No"]] })).toContain("EMAIL_INVALID");
  });
  it("duplicates are case-insensitive", async () => {
    const g = [GUEST_HEADER, ["G001", "A", "a@example.com", "No"], ["g001", "B", "A@example.com", "No"]];
    const c = await codes({ guests: g });
    expect(c).toContain("GUEST_ID_DUPLICATE");
    expect(c).toContain("EMAIL_DUPLICATE");
  });
  it("VIP_INVALID", async () =>
    expect(await codes({ guests: [GUEST_HEADER, ["G1", "A", "a@example.com", "perhaps"]] })).toContain("VIP_INVALID"));
  it("EVENT_ROWS (0 and 2)", async () => {
    expect(await codes({ event: [EVENT_HEADER] })).toContain("EVENT_ROWS");
    expect(await codes({ event: [...goodEvent(), goodEvent()[1]] })).toContain("EVENT_ROWS");
  });
  it("EVENT_ID / HOST_EMAIL", async () => {
    expect(await codes({ event: eventWith("event_id", "") })).toContain("EVENT_ID_MISSING");
    expect(await codes({ event: eventWith("event_id", "EV 01!") })).toContain("EVENT_ID_INVALID");
    expect(await codes({ event: eventWith("host_email", "") })).toContain("HOST_EMAIL_MISSING");
    expect(await codes({ event: eventWith("host_email", "nope") })).toContain("HOST_EMAIL_INVALID");
  });
  it("NUMBER_INVALID for 0, negative, text, fractional, blank", async () => {
    for (const bad of [0, -5, "abc", 12.5, ""]) {
      expect(await codes({ event: eventWith("venue_capacity", bad) })).toContain("NUMBER_INVALID");
    }
    expect(await codes({ event: eventWith("reminder_gap_minutes", -1) })).toContain("NUMBER_INVALID");
    expect(await codes({ event: eventWith("rsvp_window_minutes", "") })).toContain("NUMBER_INVALID");
  });
  it("collects ALL problems, with rows", async () => {
    const r = await validateWorkbook(
      await buildXlsx({
        guests: [GUEST_HEADER, ["G001", "A", "", "No"], ["G001", "B", "bad", "maybe"]],
        event: eventWith("host_email", ""),
      }),
    );
    const c = r.errors.map((e) => e.code);
    expect(c).toEqual(expect.arrayContaining(["EMAIL_MISSING", "GUEST_ID_DUPLICATE", "EMAIL_INVALID", "VIP_INVALID", "HOST_EMAIL_MISSING"]));
    expect(r.errors.find((e) => e.code === "EMAIL_MISSING")).toMatchObject({ sheet: "Guests", row: 2 });
    expect(r.ok).toBe(false);
    expect(r.event).toBeUndefined();
  });
  it("exposes a valid host email for the upload-error notice even when file is invalid", async () => {
    const r = await validateWorkbook(await buildXlsx({ guests: [GUEST_HEADER] }));
    expect(r.hostEmailForNotice).toBe("host@example.com");
    expect(r.eventIdForNotice).toBe("EV-01");
  });
});

describe("warnings", () => {
  it("gap >= window", async () => {
    const r = await validateWorkbook(await buildXlsx({ event: [EVENT_HEADER, ["EV-1", "X", 10, "h@example.com", 60, 45]] }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/no reminders/);
  });
  it("2*gap >= window and window > 120", async () => {
    const r = await validateWorkbook(await buildXlsx({ event: [EVENT_HEADER, ["EV-1", "X", 10, "h@example.com", 30, 45]] }));
    expect(r.warnings.join(" ")).toMatch(/only 1 reminder/);
    const r2 = await validateWorkbook(await buildXlsx({ event: [EVENT_HEADER, ["EV-1", "X", 10, "h@example.com", 15, 200]] }));
    expect(r2.warnings.join(" ")).toMatch(/2 hours/);
  });
});

describe("cell parsers", () => {
  it("parsePositiveInt", () => {
    expect(parsePositiveInt("60")).toBe(60);
    expect(parsePositiveInt(" 60 ")).toBe(60);
    expect(parsePositiveInt(60)).toBe(60);
    expect(parsePositiveInt("60.0")).toBe(60);
    for (const bad of ["0", "-1", "1.5", "abc", "", null, "1e3"]) expect(parsePositiveInt(bad as never)).toBeNull();
  });
  it("parseVip", () => {
    for (const y of ["Yes", "y", "TRUE", "1", 1, true]) expect(parseVip(y as never)).toBe(true);
    for (const n of ["No", "n", "false", "0", 0, false, "", null]) expect(parseVip(n as never)).toBe(false);
    expect(parseVip("maybe")).toBeNull();
  });
});

void goodGuests;
