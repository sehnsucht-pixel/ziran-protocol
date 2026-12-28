// A calendar entry for the next chapter's first window (177C). Pure, for the tests.

const SITE = "https://ziranprotocol.org";
const HALF_HOUR = 1800;

/** Unix seconds as a calendar's UTC stamp: 20261228T060000Z. */
export const stamp = (secs: number): string => new Date(secs * 1000).toISOString().replace(/[-:]|\.\d{3}/g, "");

const title = (chapter: number) => `Ziran: chapter ${chapter} begins`;
const words = `Tickets and mining start again at ${SITE}`;

/** An .ics file, with a reminder 10 minutes before. */
export function chapterIcs(chapter: number, start: number, now: number): string {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Ziran Protocol//Chapters//EN",
    "BEGIN:VEVENT", `UID:ziran-chapter-${chapter}@ziranprotocol.org`, `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(start)}`, `DTEND:${stamp(start + HALF_HOUR)}`,
    `SUMMARY:${title(chapter)}`, `DESCRIPTION:${words}`, `URL:${SITE}`,
    "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${title(chapter)}`, "TRIGGER:-PT10M", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

/** The same entry in Google Calendar, which Android opens more readily than a file. */
export function chapterGoogleUrl(chapter: number, start: number): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: title(chapter), dates: `${stamp(start)}/${stamp(start + HALF_HOUR)}`, details: words });
  return `https://calendar.google.com/calendar/render?${q}`;
}
