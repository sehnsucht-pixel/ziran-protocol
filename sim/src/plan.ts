// The simulation's decisions, as pure functions of the scenario and the seed - no chain
// here, so they're unit-tested (tests/sim-plan.ts) and a run can be replayed.

import { Rng } from "./rng";
import { Scenario, TypeSettings, UserType } from "./scenario";

export interface PlannedUser {
  id: number;
  type: UserType;
  arrivalDay: number;
  /** The day the user stops (drifts away), or null: stays. */
  quitDay: number | null;
  /** "Hoping to lose" users: the attempt count they keep every window. */
  fixedCount: number | null;
  /** SSSSSSSS: the share of each reward this user sells (0 = holds, 0.5, 1). */
  sellShare: number;
  /** VVVVVVVV: how many times a holder buys before holding (0 for other types). */
  holderBuys: number;
}

/** The types whose rewards follow a selling habit (SSSSSSSS). "Hoping to lose" users
 *  always hold: a sale is a transaction, and theirs are a fixed count per window (the
 *  BBBBB study). Whales hold too (they trade and provide liquidity as whales). */
export const SELLING_TYPES: readonly UserType[] = ["casual", "regular", "heavy", "accelerator", "voter"];

/** How many users have arrived by each day (QQQQQQQ): grows by `dailyGrowth` a day
 *  from `startUsers`; on some days "word gets out" and the total jumps. Capped. */
export class Arrivals {
  private day = -1;
  private factor = 1;
  private readonly rng: Rng;
  readonly history: { day: number; target: number; spike: boolean }[] = [];

  constructor(private readonly s: Scenario, seed: Rng) {
    this.rng = seed.fork("arrivals");
  }

  /** Total users that should have arrived by `day` (days are advanced in order). */
  targetBy(day: number): number {
    while (this.day < day) {
      this.day++;
      const a = this.s.arrivals;
      let spike = false;
      if (this.day > 0 && this.rng.chance(a.spikeChance)) {
        spike = true;
        this.factor *= 1 + a.spikeExtra[0] + this.rng.next() * (a.spikeExtra[1] - a.spikeExtra[0]);
      }
      const target = Math.min(a.cap, Math.floor(a.startUsers * Math.pow(1 + a.dailyGrowth, this.day) * this.factor));
      this.history.push({ day: this.day, target, spike });
    }
    return this.history[day].target;
  }
}

/** A new user (PPPPPPP): type by the scenario's mix, whether and when they drift away. */
export function planUser(s: Scenario, seed: Rng, id: number, arrivalDay: number, forcedType?: UserType): PlannedUser {
  const r = seed.fork(`user-${id}`);
  const drawn = r.weighted(s.mix);
  const type = forcedType ?? drawn;
  const quits = !forcedType && r.chance(s.churn.share); // an arbitrageur stays
  const counts = s.types.hopingToLose.fixedCounts ?? [1];
  // Their own generators, so adding these habits didn't change who arrives or when they quit.
  const habit = s.selling && SELLING_TYPES.includes(type) ? r.fork("sell").weighted(s.selling as unknown as Record<string, number>) : "hold";
  const hb = s.types[type].holderBuys;
  return {
    sellShare: habit === "all" ? 1 : habit === "half" ? 0.5 : 0,
    holderBuys: hb ? r.fork("holder").int(hb[0], hb[1]) : 0,
    id,
    type,
    arrivalDay,
    quitDay: quits ? arrivalDay + 1 + Math.floor(r.next() * s.churn.withinDays) : null,
    // Spread evenly over the counts (by id), so every group in the BBBBB study fills up.
    fixedCount: type === "hopingToLose" ? counts[id % counts.length] : null,
  };
}

/** Stress runs: how many users should have arrived once window `window` is open
 *  (-1 = none open yet): each window brings `usersPerWindow` newcomers, who bless in it. */
export function stressTarget(s: Scenario, window: number): number {
  const st = s.stress!;
  return Math.min(st.cap, st.usersPerWindow * (Math.max(-1, window) + 1));
}

/** Stress runs: the load multiplier for `window`, counted from the first window users
 *  mined in (1 for other runs). */
export function loadFactor(s: Scenario, window: number, firstWindow: number): number {
  if (!s.stress) return 1;
  return Math.pow(1 + s.stress.loadStep, Math.max(0, window - firstWindow));
}

export interface WindowResult {
  window: number;
  /** The users' transactions that count by the protocol's rule. */
  counted: number;
  /** Facts the chain confirmed. */
  confirmed: number;
}

export interface StressVerdict {
  stop: boolean;
  reason: string;
  /** The busiest window with nothing missed (users' transactions), or 0. */
  ceiling: number;
}

/** Stress runs (decision E): stop once misses pass `stopMissShare` in
 *  `stopAfterWindows` windows in a row, or after `maxWindows`. */
export function stressVerdict(s: Scenario, rows: WindowResult[]): StressVerdict {
  const st = s.stress!;
  const mined = rows.filter((r) => r.counted > 0);
  const clean = mined.filter((r) => r.confirmed >= r.counted);
  const ceiling = clean.reduce((m, r) => Math.max(m, r.counted), 0);
  const share = (r: WindowResult) => (r.counted - r.confirmed) / r.counted;
  const tail = mined.slice(-st.stopAfterWindows);
  if (tail.length === st.stopAfterWindows && tail.every((r) => share(r) > st.stopMissShare)) {
    return { stop: true, reason: `more than ${st.stopMissShare * 100}% of transactions unconfirmed in ${st.stopAfterWindows} windows in a row (windows ${tail.map((r) => r.window).join(", ")})`, ceiling };
  }
  if (mined.length >= st.maxWindows) return { stop: true, reason: `reached ${st.maxWindows} windows without hitting the ceiling`, ceiling };
  return { stop: false, reason: "", ceiling };
}

/** Stress runs stop when the chain stops moving (decision KKKKKKKK, dev 2026-10-01): no
 *  window has closed for 3 window-lengths. (On the tower's stress run the keepers ran out
 *  of SOL, no window closed for nine hours, and the run never judged another window - so
 *  it never stopped or wrote its summary.) `lastProgressAt` is when the number of closed
 *  windows last changed. */
export const STALL_WINDOWS = 3;
export function stalledFor(lastProgressAt: number | null, now: number, windowSecs: number): number | null {
  if (lastProgressAt === null) return null;
  const idle = now - lastProgressAt;
  return idle > STALL_WINDOWS * windowSecs ? idle : null;
}

/** How many transactions a blessed user sends in a window (0 = sits it out). `load`
 *  scales the counts in stress runs (fixed "hoping to lose" counts stay fixed). */
export function attemptsInWindow(s: Scenario, seed: Rng, u: PlannedUser, window: number, day: number, load = 1): number {
  const t: TypeSettings = s.types[u.type];
  if (!t.blesses) return 0;
  if (u.quitDay !== null && day >= u.quitDay) return 0;
  const r = seed.fork(`u${u.id}-w${window}`);
  if (t.dayOffChance && seed.fork(`u${u.id}-d${day}`).chance(t.dayOffChance)) return 0;
  if (u.fixedCount !== null) return u.fixedCount;
  if (!r.chance(t.activeShare ?? 1)) return 0;
  const [lo, hi] = t.attempts ?? [1, 1];
  const n = r.int(lo, hi);
  return load === 1 ? n : Math.max(lo, Math.round(n * load));
}

/** Whether a user is still around on `day`. */
export const present = (u: PlannedUser, day: number) => day >= u.arrivalDay && (u.quitDay === null || day < u.quitDay);

// ---- the market (piece 3: realistic users, decisions RRRRRRRR-WWWWWWWW) ---------------

/** A pool as the planner sees it: reserves in whole tokens, and the quote token's dollar
 *  price (SOL's Pyth price for TAO/SOL, 1 for TAO/USDC). */
export interface PoolView {
  tao: number;
  quote: number;
  quoteUsd: number;
}

/** TAO's dollar price in a pool. */
export const poolPriceUsd = (p: PoolView) => (p.quote * p.quoteUsd) / p.tao;

/** How far apart two prices are: the dearer over the cheaper, minus 1 (0.86 = 86%). */
export const priceGap = (x: number, y: number) => Math.max(x, y) / Math.min(x, y) - 1;

/** The AMM's swap, exactly (programs/tao-amm/src/math.rs `swap_out`): the fee is rounded
 *  up and stays in the pool, the output rounded down. Returns [out, fee]. */
export function swapOutExact(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, feeBps: number): [bigint, bigint] {
  const fee = (amountIn * BigInt(feeBps) + BigInt(9_999)) / BigInt(10_000);
  const net = amountIn - fee;
  return [(reserveOut * net) / (reserveIn + net), fee];
}

const outF = (amountIn: number, rIn: number, rOut: number, feeBps: number) => {
  const net = amountIn * (1 - feeBps / 10_000);
  return (rOut * net) / (rIn + net);
};

export interface ArbPlan {
  /** Which pool TAO is cheaper in (bought there, sold in the other). */
  buyIn: "a" | "b";
  /** Paid into the cheaper pool, in whole units of its quote token. */
  quoteIn: number;
  /** TAO expected out of it. */
  tao: number;
  /** Expected back from the dearer pool, in whole units of ITS quote token. */
  quoteOut: number;
  /** In dollars. */
  usdIn: number;
  usdOut: number;
  /** The gap before trading. */
  gap: number;
}

/** RRRRRRRR: the arbitrage trade between two pools, or null if the gap isn't worth it.
 *  Buys TAO in the cheaper pool and sells it in the dearer one, sized for the most
 *  dollar profit after both fees (which is what closes the gap to about the two fees) -
 *  never more than `maxUsd` (what the trader has of the cheaper pool's quote token).
 *  Trades only when the gap is more than both fees plus `minGap`. */
export function planArb(a: PoolView, b: PoolView, feeBps: number, minGap: number, maxUsd: { a: number; b: number }): ArbPlan | null {
  if (!(a.tao > 0 && a.quote > 0 && b.tao > 0 && b.quote > 0)) return null;
  const pa = poolPriceUsd(a);
  const pb = poolPriceUsd(b);
  const gap = priceGap(pa, pb);
  if (gap <= (2 * feeBps) / 10_000 + minGap) return null;
  const buyIn = pa < pb ? "a" : "b";
  const [cheap, dear] = buyIn === "a" ? [a, b] : [b, a];
  const profit = (usd: number) => {
    const tao = outF(usd / cheap.quoteUsd, cheap.quote, cheap.tao, feeBps);
    return outF(tao, dear.tao, dear.quote, feeBps) * dear.quoteUsd - usd;
  };
  // Profit rises, peaks, then falls as the trade grows: narrow in on the peak.
  let lo = 0;
  let hi = Math.min(maxUsd[buyIn], cheap.quote * cheap.quoteUsd);
  if (!(hi > 0)) return null;
  for (let k = 0; k < 80; k++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (profit(m1) < profit(m2)) lo = m1;
    else hi = m2;
  }
  const usdIn = (lo + hi) / 2;
  if (!(profit(usdIn) > 0)) return null;
  const quoteIn = usdIn / cheap.quoteUsd;
  const tao = outF(quoteIn, cheap.quote, cheap.tao, feeBps);
  const quoteOut = outF(tao, dear.tao, dear.quote, feeBps);
  return { buyIn, quoteIn, tao, quoteOut, usdIn, usdOut: quoteOut * dear.quoteUsd, gap };
}

/** UUUUUUUU: the chance a trader's next swap is a buy. Even when the price sits at its
 *  recent average; leaning to buying after a dip and to selling after a rise (10% above
 *  the average: 30% buy), never surer than 90/10 either way. */
export function buyChance(price: number, recentAverage: number): number {
  if (!(price > 0 && recentAverage > 0)) return 0.5;
  return Math.min(0.9, Math.max(0.1, 0.5 - 2 * (price / recentAverage - 1)));
}

/** SSSSSSSS: which pool a seller gets more dollars from for `tao` TAO ("a", "b"). */
export function betterSale(tao: number, a: PoolView | null, b: PoolView | null, feeBps: number): "a" | "b" | null {
  const usd = (p: PoolView | null) => (p && p.tao > 0 && p.quote > 0 ? outF(tao, p.tao, p.quote, feeBps) * p.quoteUsd : -1);
  const [ua, ub] = [usd(a), usd(b)];
  if (ua < 0 && ub < 0) return null;
  return ua >= ub ? "a" : "b";
}

/** The middle value (0 for none). */
export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
