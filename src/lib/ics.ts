/** A one-event calendar file (.ics), so a booked class can be added to the phone's calendar. Classes run an hour. */
export function classCalendarFile(title: string, startsAtIso: string): Blob {
  const start = new Date(startsAtIso);
  const end = new Date(start.getTime() + 60 * 60_000);
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const esc = (t: string) => t.replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Bizqwik//Member app//EN",
    "BEGIN:VEVENT",
    `UID:${stamp(start)}-${esc(title).replace(/\s+/g, "-")}@bizqwik`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${esc(title)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
}

/** Hands the file to the phone: it opens the calendar's "add event" sheet. */
export function addClassToCalendar(title: string, startsAtIso: string): void {
  const url = URL.createObjectURL(classCalendarFile(title, startsAtIso));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title.replace(/[^\w]+/g, "-").toLowerCase() || "class"}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
