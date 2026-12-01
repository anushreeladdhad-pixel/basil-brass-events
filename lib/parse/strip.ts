/** PRD §8.3: remove quoted history, signatures and forwarding headers before parsing. */

const CUT_LINE = [
  /^\s*On\s.{0,200}wrote:\s*$/i,
  /^\s*-{2,}\s*(Original|Forwarded) Message\s*-{2,}/i,
  /^\s*_{5,}\s*$/,
  /^\s*Sent from my\b/i,
  /^\s*Get Outlook for\b/i,
  /^-- ?$/,
];

export function stripQuoted(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*>/.test(line)) continue; // quoted line
    if (CUT_LINE.some((re) => re.test(line))) break;
    // "On Mon, 1 Dec 2026 at 10:00, Name <a@b> wrote:" wrapped over up to 3 lines
    if (/^\s*On\s/i.test(line)) {
      const joined = [line, lines[i + 1] ?? "", lines[i + 2] ?? ""].join(" ");
      if (/^\s*On\s.{0,250}wrote:\s*/i.test(joined)) break;
    }
    // "From: x" followed within 6 lines by Sent:/Date:/To:/Subject:
    if (/^\s*From:\s.+/i.test(line) && lines.slice(i + 1, i + 7).some((l) => /^\s*(Sent|Date|To|Subject):/i.test(l))) break;
    kept.push(line);
  }
  return kept.join("\n").trim();
}
