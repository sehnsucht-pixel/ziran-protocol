// Figures several pages work out from the same readings.

import type { AppInfo, Chapter, History, Pool, State } from "./api";
import { units } from "./format";

export const pool = (s: State, name: "ZIRAN/SOL" | "ZIRAN/USDC"): Pool | undefined => s.pools.find((p) => p.name === name);

/** ZIRAN's dollar price: the ZIRAN/USDC pool's once it's open, otherwise ZIRAN/SOL through SOL's price. */
export function ziranUsd(s: State): number | null {
  const u = pool(s, "ZIRAN/USDC"), o = pool(s, "ZIRAN/SOL");
  return (u?.open ? u.priceUsd : null) ?? (o?.open ? o.priceUsd : null) ?? null;
}

/** ZIRAN's dollar price in each snapshot (the same choice as ziranUsd). */
export function priceSeries(hist: History | null): { x: number; y: number }[] {
  return (hist?.snapshots ?? []).flatMap((x) => {
    const y = x.usdc_price ?? (x.sol_price !== null && x.sol_usd != null ? x.sol_price * x.sol_usd : null);
    return y === null || !(y > 0) ? [] : [{ x: x.at, y }];
  });
}

/** The price's change over the last "day" (at this build's pace), or null without that much history. */
export function dayChange(hist: History | null, app: AppInfo | null, now: number): number | null {
  const pts = priceSeries(hist);
  if (pts.length < 2 || !app) return null;
  const from = now - app.constants.daySecs;
  if (pts[0].x > from) return null; // less than a day of history
  let base = pts[0];
  for (const p of pts) if (p.x <= from) base = p; else break;
  const last = pts[pts.length - 1];
  return base.y > 0 ? last.y / base.y - 1 : null;
}

/** Trading volume in dollars over windows that closed in the last `secs` (null = all). */
export function volumeUsd(hist: History | null, now: number, secs: number | null): number | null {
  if (!hist) return null;
  const closed = new Map(hist.windows.map((w) => [w.idx, w.closed_at]));
  let total = 0, any = false;
  for (const w of hist.trading.windows) {
    if (secs !== null && (closed.get(w.idx) ?? 0) < now - secs) continue;
    if (w.usd !== null) { total += w.usd; any = true; }
  }
  return any || hist.trading.windows.length > 0 ? total : null;
}

/** A pool's value in dollars: twice its quote side (both sides are worth the same at its price). */
export function poolValueUsd(p: Pool | undefined, solUsd: number | null): number | null {
  if (!p?.open) return null;
  const q = units(p.quoteReserve, p.quoteDecimals);
  return p.name === "ZIRAN/USDC" ? 2 * q : solUsd === null ? null : 2 * q * solUsd;
}

/** The protocol's own share of a pool, 0 to 1. */
export const protocolShare = (p: Pool | undefined): number | null =>
  p && BigInt(p.lpSupply) > BigInt(0) ? Number(BigInt(p.protocolLp)) / Number(BigInt(p.lpSupply)) : null;

/** The chapter being revealed now: the first one with characters still hidden. */
export const currentChapter = (chapters: Chapter[] | null): Chapter | null => chapters?.find((c) => c.revealed < c.length) ?? null;

/** How far through its open window the chain is, 0 to 1 (null when no window is open). */
export function windowElapsed(s: State, now: number): number | null {
  const w = s.current;
  if (!w || w.status !== "open" || w.closesAt <= w.openedAt) return null;
  return Math.max(0, Math.min(1, (now - w.openedAt) / (w.closesAt - w.openedAt)));
}

/** A build's name, for the badge (nothing for production). 56A: devnet's build has
 *  production's 3-hour windows - it isn't test timing, only not mainnet. */
export function buildBadge(s: State): string | null {
  if (s.build.speed === "devnet") return "devnet · 3-hour windows";
  return s.build.speed === "sim-10x" ? "10× sim speed" : s.build.testTiming ? `test timing · ${s.build.windowSecs}s windows` : null;
}

/** What a window's participants received on average, before maturation: everything but the treasury's share. */
export function ziranPerParticipant(w: { expected: string; participants: number } | undefined, app: AppInfo | null): number | null {
  if (!w || !w.participants || !app) return null;
  return (units(w.expected, 9) * (1 - app.constants.splitBps.treasury / 10_000)) / w.participants;
}

export const GOV_PARAMS: Record<string, { name: string; fmt: (v: string) => string; key?: string }> = {
  "0": { name: "Swap fee", fmt: (v) => `${(Number(v) / 100).toFixed(2)}%`, key: "ammFeeBps" },
  "1": { name: "Keeper stake rate", fmt: (v) => `${(Number(v) / 100).toFixed(2)}%`, key: "keeperStakeRateBps" },
  "2": { name: "Indexer stake rate", fmt: (v) => `${(Number(v) / 100).toFixed(2)}%`, key: "indexerStakeRateBps" },
  "3": { name: "Keeper uptime", fmt: (v) => `${(Number(v) / 100).toFixed(0)}%`, key: "keeperUptimeBps" },
  "4": { name: "Indexer uptime", fmt: (v) => `${(Number(v) / 100).toFixed(0)}%`, key: "indexerUptimeBps" },
  "5": { name: "Keepers on duty", fmt: (v) => v, key: "rotationSize" },
  "6": { name: "Wind-down", fmt: () => "end the protocol" },
  "7": { name: "Code upgrade", fmt: (v) => `program ${v}` },
  "8": { name: "Emergency code fix", fmt: (v) => `program ${v}` },
  "9": { name: "Freeze the code", fmt: () => "for good" },
  "10": { name: "Keeper fee refund", fmt: (v) => `${Number(v).toLocaleString("en-US")} lamports a transaction`, key: "keeperRefundLamports" },
};

/** Before Genesis is started (13N, 19B): what the protocol is waiting for, in one sentence;
 *  null once it has started. Nobody starts it for the operators - the keepers do, once 3
 *  are active and an indexer answers them. */
export function waitingForOperators(s: { protocol: { phase: string }; keepers: { status: string }[]; indexers: { status: string }[] }): string | null {
  if (s.protocol.phase !== "preGenesis") return null;
  const k = s.keepers.filter((o) => o.status === "active").length, i = s.indexers.filter((o) => o.status === "active").length;
  const need = [k < 3 ? `${3 - k} more keeper${3 - k === 1 ? "" : "s"}` : "", i < 1 ? "an indexer" : ""].filter(Boolean).join(" and ");
  return need ? `Genesis hasn't been started: the protocol is waiting for ${need} (${k} of 3 keepers active, ${i} indexer${i === 1 ? "" : "s"}).`
    : `Genesis hasn't been started yet: ${k} keepers and ${i} indexer${i === 1 ? " are" : "s are"} active - the keepers start it once an indexer answers them.`;
}
