// Turning chain numbers into readable text.

/** An integer amount in base units (text, exact) as a decimal number. */
export const units = (raw: string, decimals: number): number => Number(BigInt(raw)) / 10 ** decimals;

const nf = (max: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: max });

/** A token amount with sensible precision: 1,234,567 / 12.35 / 0.0042 */
export function amount(v: number): string {
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1000) return nf(0).format(v);
  if (a >= 1) return nf(2).format(v);
  return nf(6).format(v);
}

export const ziran = (raw: string) => amount(units(raw, 9));
export const sol = (raw: string) => amount(units(raw, 9));

/** Compact: 12.5M, 340K. */
export const compact = (v: number) =>
  new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v);

export function price(v: number | null, quote: string): string {
  if (v === null) return "—";
  const digits = v >= 1 ? 4 : Math.min(10, 2 - Math.floor(Math.log10(v)) + 2);
  return `${v.toFixed(digits)} ${quote}`;
}

export function duration(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(r).padStart(2, "0")}s`;
  return `${r}s`;
}

export const ago = (secs: number) => (secs <= 1 ? "just now" : `${duration(secs)} ago`);

export const clock = (unix: number) =>
  new Date(unix * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });

/** Date and time with seconds, for rows only seconds apart. */
export const stamp = (unix: number) =>
  new Date(unix * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });

export const dateTime = (unix: number) =>
  new Date(unix * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** "settingsChange" -> "Settings change" */
export const words = (camel: string) => {
  const t = camel.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** "7xKp…93Qd" */
export const shortKey = (k: string) => (k.length > 10 ? `${k.slice(0, 4)}…${k.slice(-4)}` : k);

/** Dollars: $1,234 / $12.34 / $0.0214 */
export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1000) return `$${nf(0).format(v)}`;
  if (a >= 1) return `$${v.toFixed(2)}`;
  if (a === 0) return "$0";
  return `$${v.toPrecision(3)}`;
}

/** A share as a percentage: 0.821 -> "82.1%" */
export const pct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

/** A countdown: 1:42:18 (or 4:07 under an hour). */
export function countdown(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (x: number) => String(x).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

/** A long span: 5d 19h / 3h 12m / 45s. */
export function span(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${String(h).padStart(2, "0")}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${s}s`;
}

export const day = (unix: number) => new Date(unix * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const NUM = "零一二三四五六七八九";
/** 12 -> "十二" (chapter numbers, 1-81). */
export function chineseNumber(n: number): string {
  if (n < 10) return NUM[n];
  const t = Math.floor(n / 10), o = n % 10;
  return (t === 1 ? "" : NUM[t]) + "十" + (o === 0 ? "" : NUM[o]);
}

/** A window's length as an adjective: "3-hour", "18-minute", "60-second". */
export function windowName(secs: number): string {
  if (secs % 3600 === 0) return `${secs / 3600}-hour`;
  if (secs % 60 === 0 && secs > 60) return `${secs / 60}-minute`;
  return `${secs}-second`;
}
