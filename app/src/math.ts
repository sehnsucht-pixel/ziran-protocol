// The pools' arithmetic, as tao-amm computes it (programs/tao-amm/src/math.rs), in whole
// numbers - so a quote on the page is the amount the program would give at these reserves.

const BPS = BigInt(10_000);
const ZERO = BigInt(0);

/** The fee on `amountIn`: rounded up, as the program does. */
export function swapFee(amountIn: bigint, feeBps: number): bigint {
  const n = amountIn * BigInt(feeBps);
  return (n + BPS - BigInt(1)) / BPS;
}

/** What `amountIn` (fee included) buys against the reserves, rounded down. */
export function swapOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, feeBps: number): { out: bigint; fee: bigint } | null {
  if (reserveIn <= ZERO || reserveOut <= ZERO || amountIn <= ZERO) return null;
  const fee = swapFee(amountIn, feeBps);
  const net = amountIn - fee;
  return { out: (reserveOut * net) / (reserveIn + net), fee };
}

/** Adding liquidity with `tao` ZIRAN: the LP units it earns (rounded down) and the quote
 *  token it must come with (rounded up), at the pool's ratio. */
export function depositFor(tao: bigint, taoReserve: bigint, quoteReserve: bigint, lpSupply: bigint): { lp: bigint; tao: bigint; quote: bigint } | null {
  if (taoReserve <= ZERO || lpSupply <= ZERO || tao <= ZERO) return null;
  const lp = (tao * lpSupply) / taoReserve;
  if (lp <= ZERO) return null;
  const up = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;
  return { lp, tao: up(lp * taoReserve, lpSupply), quote: up(lp * quoteReserve, lpSupply) };
}

/** Text typed by a person ("1,234.5") as base units; null if it isn't a number. */
export function toUnits(text: string, decimals: number): bigint | null {
  const t = text.replace(/,/g, "").trim();
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole || "0") * BigInt(10) ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

/** The chance that at least one of `attempts` matches, each 1 in `odds`. */
export const winChance = (attempts: number, odds: number) => (attempts <= 0 ? 0 : 1 - Math.pow(1 - 1 / odds, attempts));

/** The LP units an amount of one side buys (rounded down): the side may be ZIRAN or the
 *  pool's other token; `reserve` is that same side's reserve. */
export function lpFor(amount: bigint, reserve: bigint, lpSupply: bigint): bigint | null {
  if (reserve <= ZERO || lpSupply <= ZERO || amount <= ZERO) return null;
  const lp = (amount * lpSupply) / reserve;
  return lp > ZERO ? lp : null;
}

/** What `lp` new LP units must come with, each side rounded UP, as tao-amm's
 *  `deposit_for_lp` does (a depositor never adds less than the share is worth). */
export function depositOf(lp: bigint, taoReserve: bigint, quoteReserve: bigint, lpSupply: bigint): { tao: bigint; quote: bigint } | null {
  if (lpSupply <= ZERO || lp <= ZERO) return null;
  const up = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;
  return { tao: up(lp * taoReserve, lpSupply), quote: up(lp * quoteReserve, lpSupply) };
}

/** What burning `lp` LP units gives back, each side rounded DOWN (`withdraw_for_lp`). */
export function withdrawalOf(lp: bigint, taoReserve: bigint, quoteReserve: bigint, lpSupply: bigint): { tao: bigint; quote: bigint } | null {
  if (lpSupply <= ZERO || lp <= ZERO) return null;
  return { tao: (lp * taoReserve) / lpSupply, quote: (lp * quoteReserve) / lpSupply };
}
