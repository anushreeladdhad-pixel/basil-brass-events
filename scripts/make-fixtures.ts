import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildXlsx, eventWith, goodEvent, goodGuests, EVENT_HEADER, GUEST_HEADER } from "../tests/helpers/workbook";

/** Generates fixtures/*.xlsx (PRD §14.3). Run: npm run fixtures */
async function main() {
  const dir = path.join(process.cwd(), "fixtures");
  mkdirSync(dir, { recursive: true });
  const w = async (name: string, spec: Parameters<typeof buildXlsx>[0]) =>
    writeFileSync(path.join(dir, `${name}.xlsx`), await buildXlsx(spec));

  await w("valid_basic", {});
  await w("valid_messy_headers", {
    guests: [[" Guest ID ", "NAME", "Email ", "VIP"], ["G001", "A", "a@example.com", "y"]],
    event: [EVENT_HEADER.map((h) => ` ${h.toUpperCase()} `), ["EV-02", "X", "60", "h@example.com", " 15 ", 45]],
    guestSheetName: " guests ",
    eventSheetName: "EVENT",
  });
  await w("warn_gap_ge_window", { event: [EVENT_HEADER, ["EV-03", "X", 60, "h@example.com", 60, 45]] });
  await w("err_missing_guests_sheet", { guests: null });
  await w("err_missing_event_sheet", { event: null });
  await w("err_missing_columns", { guests: [["guest_id", "name"], ["G001", "A"]] });
  await w("err_empty_guests", { guests: [GUEST_HEADER] });
  await w("err_guest_no_email", { guests: [GUEST_HEADER, ["G001", "A", "", "No"]] });
  await w("err_guest_bad_email", { guests: [GUEST_HEADER, ["G001", "A", "bob@", "No"]] });
  await w("err_guest_no_id", { guests: [GUEST_HEADER, ["", "A", "a@example.com", "No"]] });
  await w("err_dup_guest_id", { guests: [GUEST_HEADER, ["G001", "A", "a@example.com", "No"], ["g001", "B", "b@example.com", "No"]] });
  await w("err_dup_email", { guests: [GUEST_HEADER, ["G001", "A", "a@example.com", "No"], ["G002", "B", "A@example.com", "No"]] });
  await w("err_vip_invalid", { guests: [GUEST_HEADER, ["G001", "A", "a@example.com", "perhaps"]] });
  await w("err_event_two_rows", { event: [...goodEvent(), goodEvent()[1]] });
  await w("err_event_zero_rows", { event: [EVENT_HEADER] });
  await w("err_no_event_id", { event: eventWith("event_id", "") });
  await w("err_no_host_email", { event: eventWith("host_email", "") });
  await w("err_bad_host_email", { event: eventWith("host_email", "not-an-email") });
  await w("err_capacity_zero", { event: eventWith("venue_capacity", 0) });
  await w("err_capacity_text", { event: eventWith("venue_capacity", "abc") });
  await w("err_gap_negative", { event: eventWith("reminder_gap_minutes", -5) });
  await w("err_window_missing", { event: eventWith("rsvp_window_minutes", "") });
  await w("err_many_errors", {
    guests: [GUEST_HEADER, ["G001", "A", "", "No"], ["G001", "B", "bad", "maybe"]],
    event: eventWith("host_email", ""),
  });
  writeFileSync(path.join(dir, "err_not_xlsx.xlsx"), "this is not a workbook");
  void goodGuests;
  console.log("fixtures written to", dir);
}
main();
