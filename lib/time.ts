/** "6:45 pm, 1 Dec 2026 IST" — display format used in emails. */
export function formatIst(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).formatToParts(new Date(ms));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${g("hour")}:${g("minute")} ${g("dayPeriod").toLowerCase()}, ${g("day")} ${g("month")} ${g("year")} IST`;
}
