/**
 * User-configurable date / time / number formats (Settings → Appearance →
 * Formatting), modelled on GitHub Desktop's Formatting section. The prefs
 * live in the app store; these helpers are the single place that turns a
 * timestamp or a number into display text.
 */

export type DateFormat = "mdy" | "dmy" | "iso" | "ymd";
export type TimeFormat = "h12" | "h24" | "h12s";
export type NumberFormat = "en" | "de" | "fr";

export interface FormattingPrefs {
  date: DateFormat;
  time: TimeFormat;
  number: NumberFormat;
  /** Absolute ("Oct 19, 2026 2:30 pm") instead of relative ("3 hours ago"). */
  absoluteDates: boolean;
}

export const DEFAULT_FORMATTING: FormattingPrefs = {
  date: "mdy",
  time: "h12",
  number: "en",
  absoluteDates: false,
};

/** Dropdown choices (label = what the menu shows, incl. a sample). */
export const DATE_FORMATS: { value: DateFormat; label: string }[] = [
  { value: "mdy", label: "Oct 19, 2017 (MMM d, yyyy)" },
  { value: "dmy", label: "19 Oct 2017 (d MMM yyyy)" },
  { value: "iso", label: "2017-10-19 (yyyy-MM-dd)" },
  { value: "ymd", label: "10/19/2017 (MM/dd/yyyy)" },
];

export const TIME_FORMATS: { value: TimeFormat; label: string }[] = [
  { value: "h12", label: "2:30 pm (h:mm aa)" },
  { value: "h24", label: "14:30 (HH:mm)" },
  { value: "h12s", label: "2:30:45 pm (h:mm:ss aa)" },
];

export const NUMBER_FORMATS: { value: NumberFormat; label: string }[] = [
  { value: "en", label: "1,234,567.89" },
  { value: "de", label: "1.234.567,89" },
  { value: "fr", label: "1 234 567,89" },
];

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

export function formatDate(d: Date, f: DateFormat): string {
  switch (f) {
    case "mdy":
      return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    case "dmy":
      return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    case "iso":
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    case "ymd":
      return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
  }
}

export function formatTime(d: Date, f: TimeFormat): string {
  const h = d.getHours();
  const m = pad(d.getMinutes());
  switch (f) {
    case "h12":
      return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "am" : "pm"}`;
    case "h24":
      return `${pad(h)}:${m}`;
    case "h12s":
      return `${h % 12 === 0 ? 12 : h % 12}:${m}:${pad(d.getSeconds())} ${
        h < 12 ? "am" : "pm"
      }`;
  }
}

export function formatDateTime(ms: number, p: FormattingPrefs): string {
  const d = new Date(ms);
  return `${formatDate(d, p.date)} ${formatTime(d, p.time)}`;
}

/** "3 minutes ago" style — used when absoluteDates is OFF. */
export function formatRelative(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.floor(s / 60);
  if (m < 1) return "a minute ago";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo} month${mo === 1 ? "" : "s"} ago`;
  const y = Math.floor(mo / 12);
  return `${y} year${y === 1 ? "" : "s"} ago`;
}

/** The date shown in the app for a timestamp, per the user's prefs. */
export function formatTimestamp(ms: number, p: FormattingPrefs): string {
  return p.absoluteDates ? formatDateTime(ms, p) : formatRelative(ms);
}

const LOCALES: Record<NumberFormat, string> = {
  en: "en-US",
  de: "de-DE",
  fr: "fr-FR",
};

export function formatNumber(n: number, f: NumberFormat): string {
  return new Intl.NumberFormat(LOCALES[f]).format(n);
}
