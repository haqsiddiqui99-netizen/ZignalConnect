export function formatISO(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The date and time in India, whatever clock the server or the browser runs on. India has no daylight saving. */
export function indiaTime(at = Date.now()) {
  const [date, clock] = new Date(at + 5.5 * 60 * 60 * 1000).toISOString().split("T");
  return { date, clock: clock.slice(0, 8), hour: Number(clock.slice(0, 2)) };
}

/** Reminders go out between 9 am and 8 pm in India, whatever clock the server runs on. */
export function reminderHours(at = Date.now()) {
  const { hour } = indiaTime(at);
  return hour >= 9 && hour < 20;
}

/** The moment a stored "2026-01-31 18:05" stands for. */
export function stampMillis(stamp: string) {
  const [date, time = "00:00"] = stamp.split(" ");
  return Date.parse(`${date}T${time.slice(0, 5)}:00+05:30`);
}

export function todayISO() {
  return indiaTime().date;
}

export function nowStamp(at = Date.now()) {
  const { date, clock } = indiaTime(at);
  return `${date} ${clock.slice(0, 5)}`;
}

export function nowClock() {
  const { date, clock } = indiaTime();
  return `${date} ${clock}`;
}

export function greeting() {
  const { hour } = indiaTime();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export function addDays(iso: string, days: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  return formatISO(date);
}

/** `day` is the day of the month to aim for, when a short month cut the date in `iso`: 28 February goes on to 31 March. */
export function addMonths(iso: string, months: number, day = 0) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1 + months, 1);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(Math.max(d, day), last));
  return formatISO(date);
}

export function daysUntil(iso: string) {
  return Math.round((Date.parse(iso) - Date.parse(todayISO())) / 86_400_000);
}

export function dueLabel(iso: string) {
  const days = daysUntil(iso);
  if (days < 0) {
    const n = Math.abs(days);
    return `${n} day${n === 1 ? "" : "s"} overdue`;
  }
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days} days`;
}

// Building a formatter is slow, so long lists share one of each.
const dayFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const rupeeFormats = new Map<number, Intl.NumberFormat>();

// Pages that work out thousands of bills write the same few dates over and over, and the formatter is slow.
const dayText = new Map<string, string>();

export function formatDate(iso: string) {
  const day = iso.slice(0, 10);
  const known = dayText.get(day);
  if (known !== undefined) return known;
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  // The shared formatter throws on a blank date. A page should not fail over one.
  const text = Number.isNaN(date.getTime()) ? "Invalid Date" : dayFormat.format(date);
  if (dayText.size >= 5000) dayText.clear();
  dayText.set(day, text);
  return text;
}

export function formatStamp(stamp: string) {
  const [date, time] = stamp.split(" ");
  // A payment dated by hand or from a bank list has a day but no time.
  return time && time !== "00:00" ? `${formatDate(date)} · ${time}` : formatDate(date);
}

export function formatClock(stamp: string) {
  const trimmed = stamp.trim();
  if (!trimmed) return "";
  const [date, time = ""] = trimmed.split(" ");
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  const day = String(d).padStart(2, "0");
  const month = new Date(y, m - 1, d).toLocaleDateString("en-IN", { month: "short" });
  const [hh = "00", mi = "00", ss = "00"] = time.split(":");
  return `${day} ${month} ${y}, ${hh.padStart(2, "0")}:${mi.padStart(2, "0")}:${ss.padStart(2, "0")}`;
}

export function formatInr(amount: number, fractionDigits = 0) {
  let format = rupeeFormats.get(fractionDigits);
  if (!format) {
    format = new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
    rupeeFormats.set(fractionDigits, format);
  }
  return format.format(amount);
}

export function formatSpeed(mbps: number) {
  if (mbps >= 1000 && mbps % 1000 === 0) return `${mbps / 1000} Gbps`;
  return `${mbps} Mbps`;
}

export function connectionId(id: number) {
  return `LN-${1000 + id}`;
}

export function monthLabel(iso: string) {
  const [y, m] = iso.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "short" });
}

export function monthBounds(today = todayISO()) {
  const start = `${today.slice(0, 7)}-01`;
  return { start, next: addMonths(start, 1) };
}

export function makeRef() {
  const stamp = todayISO().replaceAll("-", "");
  const n = Math.floor(1000 + Math.random() * 9000);
  return `ZIG${stamp}${n}`;
}

export function isDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}
