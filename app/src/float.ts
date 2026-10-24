// The deposit float, as the page shows it (52G; dev, 2026-10-23). The float (ziran-treasury,
// MMMMMMMM) pays the rent of the records keepers open while mining, and gets it back when
// they close. Plain functions only, so the checks run this very code.

/** Always left in the float (ziran-treasury's FLOAT_RESERVE_LAMPORTS): it never pays this out. */
export const FLOAT_RESERVE_LAMPORTS = BigInt(1_000_000);

/** How many windows as busy as the busiest so far the float can pay records for, rounded
 *  down; null before any record was opened (nothing to measure against yet). */
export function floatCovers(balance: bigint, busiestWindow: bigint): number | null {
  if (busiestWindow <= BigInt(0)) return null;
  const spendable = balance > FLOAT_RESERVE_LAMPORTS ? balance - FLOAT_RESERVE_LAMPORTS : BigInt(0);
  return Number(spendable / busiestWindow);
}

/** In words, for the page. */
export function coversText(balance: bigint, busiestWindow: bigint): string {
  const n = floatCovers(balance, busiestWindow);
  if (n === null) return "No records opened yet, so nothing to measure against.";
  if (n === 0) return "Not even one window as busy as the busiest so far: keepers front the rest and get it back.";
  return `About ${n} window${n === 1 ? "" : "s"} as busy as the busiest so far.`;
}
