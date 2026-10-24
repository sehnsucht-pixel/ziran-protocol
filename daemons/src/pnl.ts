// What being an operator earns against what it costs (46G, 46I, 46J; dev 2026-10-15/16).
//
// PAY is read from the chain: every payout (ziran-treasury `pay_operator`) writes one log line,
//   "Payout day <d>: <operator> paid [SOL, USDC, ZIRAN units] [s, u, z] + fee refund <r> lamports ..."
// and every one of those transactions touches its payout day's record, whose address is
// worked out from the role and the day. So a day's pay is: the transactions of that one
// address, read once each, after the day has been paid. (An operator that wasn't active
// gets "inactive, share kept in pool" - nothing paid, nothing counted here.)
//
// COST is two bills (46I):
//   - its node: credits a month, priced at the smallest Helius plan that covers them (an
//     operator pays for a plan, not by the credit). Above the biggest listed plan the price
//     is that plan's, scaled by the credits - an estimate; Helius quotes those itself;
//   - its transaction fees (SOL). The keepers' fee refund comes back inside its pay.
//   Deposits for records it opens are NOT a cost: each comes back when its record closes
//   (Claude's call, flagged 2026-10-16 - "what is still owed back" is shown elsewhere).
//
// VALUES in dollars: SOL at the price the chain's Pyth feed gives (the practice exchange
// uses the same), USDC at $1, ZIRAN at its ZIRAN/SOL pool price.
//
// Plain arithmetic and parsing, no chain, except `payoutsOfDay` (tests/pnl.ts checks the rest).

import { Connection, PublicKey } from "@solana/web3.js";
import { PYTH_SOL_USD } from "./route";

/** Helius's plans (helius.dev/pricing, checked 2026-10-15): price a month, credits a month. */
export const HELIUS_PLANS = [
  { name: "Free", usdPerMonth: 0, credits: 1_000_000 },
  { name: "Developer", usdPerMonth: 49, credits: 10_000_000 },
  { name: "Business", usdPerMonth: 499, credits: 100_000_000 },
  { name: "Professional", usdPerMonth: 999, credits: 200_000_000 },
] as const;

/** The plan an operator using `creditsPerMonth` would need, and what it costs a month.
 *  `estimate` is true above the biggest listed plan (priced pro rata from it). */
export function planFor(creditsPerMonth: number): { name: string; usdPerMonth: number; estimate: boolean } {
  const c = Math.max(0, creditsPerMonth);
  const fit = HELIUS_PLANS.find((p) => c <= p.credits);
  if (fit) return { name: fit.name, usdPerMonth: fit.usdPerMonth, estimate: false };
  const top = HELIUS_PLANS[HELIUS_PLANS.length - 1];
  return { name: `beyond ${top.name}`, usdPerMonth: (top.usdPerMonth * c) / top.credits, estimate: true };
}

/** One operator's payout for one day, as its log line gives it (amounts in base units). */
export interface Payout {
  day: number;
  operator: string;
  sol: bigint;
  usdc: bigint;
  ziran: bigint;
  refund: bigint;
}

const PAY_LINE = /Payout day (-?\d+): ([1-9A-HJ-NP-Za-km-z]{32,44}) paid \[SOL, USDC, ZIRAN units\] \[(\d+), (\d+), (\d+)\] \+ fee refund (\d+) lamports/;

/** The payouts in a transaction's log lines (ziran-treasury's `msg!` comes out as "Program log: ..."). */
export function parsePayouts(logs: readonly string[] | null | undefined): Payout[] {
  const out: Payout[] = [];
  for (const line of logs ?? []) {
    const m = PAY_LINE.exec(line);
    if (m) out.push({ day: Number(m[1]), operator: m[2], sol: BigInt(m[3]), usdc: BigInt(m[4]), ziran: BigInt(m[5]), refund: BigInt(m[6]) });
  }
  return out;
}

/** A payout day's record address (ziran-treasury: [b"payout_day", role, day as 8 bytes]). */
export function payoutDayAddress(treasury: PublicKey, role: number, day: number): PublicKey {
  const d = Buffer.alloc(8);
  d.writeBigInt64LE(BigInt(day));
  return PublicKey.findProgramAddressSync([Buffer.from("payout_day"), Buffer.from([role]), d], treasury)[0];
}

/** Every payout made for one role's day, read from the chain: the transactions that touched
 *  the day's record (which stay listed after it closes), each read once. A few lookups per
 *  operator on the day's roll - fine for a site, or for an operator's own status now and then. */
export async function payoutsOfDay(conn: Connection, treasury: PublicKey, role: number, day: number): Promise<Payout[]> {
  const address = payoutDayAddress(treasury, role, day);
  const sigs: string[] = [];
  for (let before: string | undefined; ;) {
    const page = await conn.getSignaturesForAddress(address, { before, limit: 1000 }, "confirmed");
    sigs.push(...page.filter((x) => !x.err).map((x) => x.signature));
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  const out: Payout[] = [];
  for (const sig of sigs) {
    const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    out.push(...parsePayouts(tx?.meta?.logMessages).filter((p) => p.day === day));
  }
  return out;
}

/** Prices to put pay and fees into dollars (null: not known yet). */
export interface Prices { solUsd: number | null; ziranUsd: number | null }

/** A payout in dollars (null if a price it needs isn't known). */
export function payoutUsd(p: Pick<Payout, "sol" | "usdc" | "ziran" | "refund">, prices: Prices): number | null {
  const sol = Number(p.sol + p.refund) / 1e9, usdc = Number(p.usdc) / 1e6, ziran = Number(p.ziran) / 1e9;
  if ((sol > 0 && prices.solUsd === null) || (ziran > 0 && prices.ziranUsd === null)) return null;
  return sol * (prices.solUsd ?? 0) + usdc + ziran * (prices.ziranUsd ?? 0);
}

export interface Pnl {
  /** Average pay a day, per operator, in dollars. */
  payUsd: number | null;
  /** The node plan its credits need, and that plan's cost a day. */
  plan: { name: string; usdPerMonth: number; estimate: boolean };
  creditsPerMonth: number;
  nodeUsd: number;
  /** Its transaction fees a day, in dollars. */
  feesUsd: number | null;
  /** Pay less both bills, a day. */
  netUsd: number | null;
}

/** One operator's day: pay against its node plan and fees (all per production day). */
export function pnl(payUsdPerDay: number | null, creditsPerDay: number, feesSolPerDay: number, solUsd: number | null): Pnl {
  const creditsPerMonth = Math.round(creditsPerDay * 30);
  const plan = planFor(creditsPerMonth);
  const nodeUsd = plan.usdPerMonth / 30;
  const feesUsd = solUsd === null ? null : feesSolPerDay * solUsd;
  const netUsd = payUsdPerDay === null || feesUsd === null ? null : payUsdPerDay - nodeUsd - feesUsd;
  return { payUsd: payUsdPerDay, plan, creditsPerMonth, nodeUsd, feesUsd, netUsd };
}

/** SOL's dollar price from the Pyth account the protocol reads (null if it can't be read). */
export function solUsdFrom(data: Buffer | null | undefined): number | null {
  if (!data || data.length < 93 || data[40] !== 1) return null;
  const price = Number(data.readBigInt64LE(73));
  const expo = data.readInt32LE(89);
  return price > 0 && expo <= 0 && expo >= -18 ? price * 10 ** expo : null;
}

/** Today's prices, read from the chain: SOL from Pyth, ZIRAN from its ZIRAN/SOL pool. */
export async function pricesNow(conn: Connection, solPool: () => Promise<{ ziranReserve: any; quoteReserve: any; open: boolean } | null>): Promise<Prices> {
  const solUsd = solUsdFrom((await conn.getAccountInfo(PYTH_SOL_USD, "confirmed"))?.data);
  const pool = await solPool();
  const ziran = pool ? Number(pool.ziranReserve.toString()) : 0;
  const ziranUsd = pool && pool.open && ziran > 0 && solUsd !== null ? (Number(pool.quoteReserve.toString()) / ziran) * solUsd : null;
  return { solUsd, ziranUsd };
}

/** 46J: what one operator was paid by the payout days paid in the last `secs` (by when each
 *  day's roll call ended, which is when it is paid): its own lines only. `dayLen` and
 *  `rollCall` are the build's (timing.ts). Reads each such day's transactions - a few
 *  lookups per operator of the role a day, so `ziran-operator status` costs a little more. */
export async function paidLately(conn: Connection, treasury: PublicKey, role: number, operator: string, now: number, secs: number, dayLen: number, rollCall: number) {
  const total = { days: 0, sol: BigInt(0), usdc: BigInt(0), ziran: BigInt(0), refund: BigInt(0) };
  const first = Math.max(0, Math.floor((now - secs - rollCall) / dayLen) - 1);
  for (let d = first; (d + 1) * dayLen + rollCall <= now; d++) {
    if ((d + 1) * dayLen + rollCall < now - secs) continue;
    total.days++;
    for (const p of await payoutsOfDay(conn, treasury, role, d)) {
      if (p.operator !== operator) continue;
      total.sol += p.sol; total.usdc += p.usdc; total.ziran += p.ziran; total.refund += p.refund;
    }
  }
  return total;
}
