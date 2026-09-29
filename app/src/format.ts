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

export const tao = (raw: string) => amount(units(raw, 9));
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
