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
  /** 12G: sells only to earn back what it has spent (gift, accelerations, fees), then holds. */
  coversCosts: boolean;
  /** 12O, 12Q: buys about every this many days (0 = doesn't). */
  buyEveryDays: number;
  /** 12R: pairs half of the ZIRAN it holds with SOL once that's worth doing. */
  pairs: boolean;
  /** 12R: takes its liquidity out this many windows after adding it (null = leaves it in). */
  withdrawAfterWindows: number | null;
  /** 12S: sells what it holds over its last day before drifting away. */
  sellsOut: boolean;
  /** 12T: a splitter's wallets share a group (the id of its first wallet) and are numbered
   *  0, 1, 2... within it. Null and 0 for everyone else: one person, one wallet. */
  group: number | null;
  groupIndex: number;
  /** 46A: a bot's transactions a day, drawn on arrival (0 for everyone else). */
  perDay: number;
}

/** The types whose rewards follow a selling habit (SSSSSSSS). "Hoping to lose" users
 *  always hold: a sale is a transaction, and theirs are a fixed count per window (the
 *  BBBBB study). Whales hold too (they trade and provide liquidity as whales). */
export const SELLING_TYPES: readonly UserType[] = ["casual", "regular", "heavy", "accelerator", "voter"];

/** One protocol day: 8 windows. */
export const WINDOWS_PER_DAY = 8;

/** How many users have arrived by each day (QQQQQQQ): grows by `dailyGrowth` a day
 *  from `startUsers`; on some days "word gets out" and the total jumps. Capped only if
 *  the scenario sets a cap (12A: grassroots has none - the blessing slots are the limit,
 *  see `admit`).
 *
 *  12C: within a day, the ordinary newcomers are spread over its 8 windows, and a
 *  jump's newcomers land together, inside one or two windows - so a big enough jump
 *  asks for more blessings than a window has slots. */
export class Arrivals {
  private day = -1;
  private factor = 1;
  private readonly rng: Rng;
  private readonly base: Rng;
  readonly history: { day: number; target: number; spike: boolean; calm: number; spikeAt: [number, number] | null; phase: number }[] = [];

  constructor(private readonly s: Scenario, seed: Rng) {
    this.rng = seed.fork("arrivals");
    this.base = seed;
  }

  /** Total users that should have arrived by the end of `day` (days are advanced in order). */
  targetBy(day: number): number {
    while (this.day < day) {
      this.day++;
      const a = this.s.arrivals;
      const cap = a.cap ?? Infinity;
      const at = (factor: number) => Math.min(cap, Math.floor(a.startUsers * Math.pow(1 + a.dailyGrowth, this.day) * factor));
      const before = this.factor;
      let spike = false;
      if (this.day > 0 && this.rng.chance(a.spikeChance)) {
        spike = true;
        this.factor *= 1 + a.spikeExtra[0] + this.rng.next() * (a.spikeExtra[1] - a.spikeExtra[0]);
      }
      // Their own generator, so where in the day people arrive never changes who arrives.
      const r = this.base.fork(`arrivals-day-${this.day}`);
      const phase = r.next();
      const [lo, hi] = a.spikeWindows ?? [1, 2];
      const len = Math.max(1, Math.min(WINDOWS_PER_DAY, r.int(lo, hi)));
      const start = r.int(0, WINDOWS_PER_DAY - len);
      this.history.push({ day: this.day, target: at(this.factor), spike, calm: at(before), spikeAt: spike ? [start, len] : null, phase });
    }
    return this.history[day].target;
  }

  /** Total users that should have arrived once window `window` is open (12C). Day one's
   *  users are all there from the start; a day ends on that day's total. */
  targetByWindow(window: number): number {
    const day = Math.floor(Math.max(0, window) / WINDOWS_PER_DAY);
    const k = Math.max(0, window) % WINDOWS_PER_DAY;
    const end = this.targetBy(day);
    if (day === 0) return end;
    const prev = this.history[day - 1].target;
    const h = this.history[day];
    const calmEnd = Math.max(prev, Math.min(end, h.calm));
    const ordinary = calmEnd - prev;
    const jump = end - calmEnd;
    const last = k === WINDOWS_PER_DAY - 1;
    const ordinaryByNow = last ? ordinary : Math.min(ordinary, Math.floor((ordinary * (k + 1)) / WINDOWS_PER_DAY + h.phase));
    let jumpByNow = 0;
    if (jump > 0 && h.spikeAt) {
      const [start, len] = h.spikeAt;
      const done = Math.min(len, k - start + 1); // windows of the jump opened so far
      jumpByNow = done <= 0 ? 0 : done >= len ? jump : Math.ceil((jump * done) / len);
    } else if (jump > 0) {
      jumpByNow = jump; // (a capped curve can leave a remainder: it arrives with the day)
    }
    return prev + ordinaryByNow + jumpByNow;
  }
}

/** 12A: how many newcomers to let in now. No limit on users: the limit is the blessing
 *  slots. Newcomers who mean to bless and haven't yet are "waiting"; once the line is
 *  `waitingWindows` windows' worth of slots long, the rest stay outside until it moves
 *  (they are still owed by the arrival curve, so they come as soon as there's room). */
export function admit(target: number, have: number, waiting: number, slots: number, waitingWindows: number): number {
  const owed = Math.max(0, target - have);
  const room = Math.max(0, Math.floor(slots * waitingWindows) - waiting);
  return Math.min(owed, room);
}

export interface HoldSettings { missShare: number; windows: number; resumeAfter: number }

/** 12A (the safety): hold arrivals when the machine stops keeping up. `rows` are the
 *  checked windows, oldest first: the simulated users' transactions that count, and how
 *  many of them were NOT confirmed as facts. Arrivals are held once more than `missShare`
 *  went unconfirmed in `windows` windows in a row, and let go again after `resumeAfter`
 *  windows in a row with nothing missed. */
export function holdArrivals(rows: { counted: number; missed: number }[], s: HoldSettings, held: boolean): boolean {
  const mined = rows.filter((r) => r.counted > 0);
  if (!held) {
    const tail = mined.slice(-s.windows);
    return tail.length === s.windows && tail.every((r) => r.missed / r.counted > s.missShare);
  }
  const tail = mined.slice(-s.resumeAfter);
  return !(tail.length === s.resumeAfter && tail.every((r) => r.missed === 0));
}

/** 12L, check 5: the simulated users' transactions that count against a window's
 *  confirmed facts, leaving out the facts of wallets the simulator doesn't run (the dev's
 *  own practice wallets are mined like anyone's). `outside` is null when those facts
 *  couldn't be counted (the indexer didn't answer): then only a shortfall is certain. */
export function factsVerdict(users: number, facts: number, outside: number | null): { ok: boolean; missed: number; extra: number; unsure: boolean } {
  if (outside === null) return { ok: facts >= users, missed: Math.max(0, users - facts), extra: 0, unsure: facts > users };
  const theirs = facts - outside;
  return { ok: theirs === users, missed: Math.max(0, users - theirs), extra: Math.max(0, theirs - users), unsure: false };
}

/** 70F, check 5 in a window counted one wallet at a time (66): each simulated user's
 *  transactions that count (`sim`, by wallet: at most 50, as the rule) against its confirmed
 *  tally (`chain`, by wallet: the attempts its payout record holds). Wallets the simulator
 *  doesn't run (`ours` doesn't hold them) are theirs, not a miscount. A user may be off in
 *  either direction; each one off is listed. */
export function tallyVerdict(sim: Map<string, number>, chain: Map<string, number>, ours: Set<string>): {
  ok: boolean; users: number; confirmed: number; outside: number; missed: number; extra: number; off: { wallet: string; sim: number; chain: number }[];
} {
  let users = 0, confirmed = 0, outside = 0, missed = 0, extra = 0;
  const off: { wallet: string; sim: number; chain: number }[] = [];
  for (const [, k] of sim) users += k;
  for (const [wallet, k] of chain) {
    confirmed += k;
    if (!ours.has(wallet)) outside += k;
  }
  for (const wallet of new Set([...sim.keys(), ...[...chain.keys()].filter((x) => ours.has(x))])) {
    const a = sim.get(wallet) ?? 0, b = chain.get(wallet) ?? 0;
    if (a === b) continue;
    off.push({ wallet, sim: a, chain: b });
    if (b < a) missed += a - b; else extra += b - a;
  }
  return { ok: off.length === 0, users, confirmed, outside, missed, extra, off };
}

/** 12L, check 4: what the chain collected should be what the simulated users paid plus
 *  what wallets the simulator doesn't run paid. Returns the amount nobody accounts for
 *  (0 = fine; negative = the chain has less than was paid). */
export function giftsUnexplained(chain: bigint, simUsers: bigint, outside: bigint): bigint {
  return chain - simUsers - outside;
}

/** The chain's acceleration price (ziran-mining maturation.rs, from its genesis record):
 *  the first costs `base` lamports, each one after `num / den` times the one before. */
export interface AccelerationPrice { base: bigint; num: bigint; den: bigint; max: number }

/** 40A (dev, 2026-10-14): 0.1 SOL, then 1.5x each time, at most 7 - used when a chain's
 *  genesis record can't be read. */
export const ACCELERATION_PRICE: AccelerationPrice = { base: BigInt(100_000_000), num: BigInt(3), den: BigInt(2), max: 7 };

/** What a wallet's next acceleration costs after `done` of them: base x num^done / den^done,
 *  in one division, exactly as the chain works it out. */
export function accelerationCost(done: number, p: AccelerationPrice = ACCELERATION_PRICE): bigint {
  const k = BigInt(Math.min(done, p.max));
  return (p.base * p.num ** k) / p.den ** k;
}

/** What `n` accelerations cost in all. */
export function accelerationsCost(n: number, p: AccelerationPrice = ACCELERATION_PRICE): bigint {
  let total = BigInt(0);
  for (let k = 0; k < Math.min(n, p.max); k++) total += accelerationCost(k, p);
  return total;
}

/** A new user (PPPPPPP): type by the scenario's mix, whether and when they drift away. */
export function planUser(s: Scenario, seed: Rng, id: number, arrivalDay: number, forcedType?: UserType): PlannedUser {
  const r = seed.fork(`user-${id}`);
  const drawn = r.weighted(s.mix);
  const type = forcedType ?? drawn;
  const quits = !forcedType && r.chance(s.churn.share); // an arbitrageur stays
  const counts = s.types.hopingToLose.fixedCounts ?? [1];
  // Their own generators, so adding these habits didn't change who arrives or when they quit.
  const miner = SELLING_TYPES.includes(type);
  const habit = s.selling && miner
    ? r.fork("sell").weighted({ hold: s.selling.hold, half: s.selling.half, all: s.selling.all, cover: s.selling.cover ?? 0 })
    : "hold";
  const hb = s.types[type].holderBuys;
  // (12U: a splitter stays, and holds everything, so its comparison with a heavy user is clean.)
  const quitDay = quits && type !== "splitter" ? arrivalDay + 1 + Math.floor(r.next() * s.churn.withinDays) : null;
  const between = (g: Rng, [lo, hi]: [number, number]) => lo + g.next() * (hi - lo);
  // 12O: a share of the miners also buy; 12Q: a type with `buyEveryDays` (holders) keeps buying.
  const rb = r.fork("buys");
  const every = s.types[type].buyEveryDays ?? (miner && s.minerBuys && rb.chance(s.minerBuys.share) ? s.minerBuys.everyDays : null);
  // 12R: a share of the miners pair ZIRAN with SOL; some of those take it out again later.
  const rp = r.fork("pairs");
  const pairs = !!(miner && s.minerPairs && rp.chance(s.minerPairs.share));
  const withdraws = pairs && rp.chance(s.minerPairs!.withdrawShare);
  return {
    sellShare: habit === "all" ? 1 : habit === "half" ? 0.5 : 0,
    coversCosts: habit === "cover",
    holderBuys: hb ? r.fork("holder").int(hb[0], hb[1]) : 0,
    buyEveryDays: every ? between(rb, every) : 0,
    pairs,
    withdrawAfterWindows: withdraws ? Math.max(1, Math.round(between(rp, s.minerPairs!.withdrawAfterDays) * WINDOWS_PER_DAY)) : null,
    // 12S: "hoping to lose" users keep a fixed number of transactions a window, so they don't.
    sellsOut: !!(quitDay !== null && type !== "hopingToLose" && s.leaving && r.fork("leaving").chance(s.leaving.sellOutShare)),
    id,
    type,
    arrivalDay,
    quitDay,
    // Spread evenly over the counts (by id), so every group in the BBBBB study fills up.
    fixedCount: type === "hopingToLose" ? counts[id % counts.length] : null,
    group: type === "splitter" ? id : null,
    groupIndex: 0,
    // 46A: its own generator, so adding bots didn't change anyone else's habits.
    perDay: type === "bot" && s.types.bot.perDay ? Math.round(between(r.fork("bot"), s.types.bot.perDay)) : 0,
  };
}

/** 12T: a splitter's further wallets (`index` 1, 2, ...): the same person as `lead`, so
 *  the same arrival, no habits of their own, and they stay as long as it does. */
export function planFollower(lead: PlannedUser, id: number, index: number): PlannedUser {
  return { ...lead, id, group: lead.group ?? lead.id, groupIndex: index, fixedCount: null, holderBuys: 0 };
}

/** One person can be several wallets (a splitter): the wallets beyond its first. */
export const isExtraWallet = (u: { id: number; group: number | null }) => u.group !== null && u.group !== u.id;

/** 12T: a splitter's transactions in a window, wallet by wallet: the person decides on a
 *  number as a heavy user would, and spreads it as evenly as it goes over its wallets -
 *  which wallets get the odd ones moves round from window to window. */
export function splitAttempts(total: number, wallets: number, index: number, window: number): number {
  const w = Math.max(1, wallets);
  const pos = (((index + window) % w) + w) % w;
  return Math.floor(total / w) + (pos < total % w ? 1 : 0);
}

/** A user's selling habit, by name (12M: the readout groups by it). */
export function habitOf(u: { type: UserType; sellShare: number; coversCosts: boolean }): "hold" | "half" | "all" | "cover" | "-" {
  if (!SELLING_TYPES.includes(u.type)) return "-";
  return u.coversCosts ? "cover" : u.sellShare === 1 ? "all" : u.sellShare > 0 ? "half" : "hold";
}

/** 12O, 12Q: whether a user who buys on a schedule buys in `window`: on average once
 *  every `buyEveryDays` days, decided from the seed. */
export function buysInWindow(seed: Rng, u: { id: number; buyEveryDays: number }, window: number): boolean {
  if (!(u.buyEveryDays > 0)) return false;
  return seed.fork(`buy-u${u.id}-w${window}`).chance(Math.min(1, 1 / (u.buyEveryDays * WINDOWS_PER_DAY)));
}

/** 12Q: how many times its usual size a purchase is: `times` when the price is `drop` or
 *  more below its average over about the last day, otherwise 1. */
export function dipTimes(price: number, dayAverage: number | null, dip?: { drop: number; times: number }): number {
  if (!dip || !(price > 0) || !dayAverage || !(dayAverage > 0)) return 1;
  return price <= dayAverage * (1 - dip.drop) ? dip.times : 1;
}

/** 12G: how much ZIRAN to sell into a pool to receive `quoteOut` of its quote token, after
 *  the fee (the swap, turned around). Infinity if the pool doesn't hold that much. */
export function ziranToRaise(quoteOut: number, p: PoolView, feeBps: number): number {
  if (!(quoteOut > 0)) return 0;
  if (!(p.ziran > 0 && p.quote > 0) || quoteOut >= p.quote) return Infinity;
  return (quoteOut * p.ziran) / (p.quote - quoteOut) / (1 - feeBps / 10_000);
}

/** 12S: the share of what it holds a leaving user sells in window `k` (0-7) of its last
 *  day: an eighth of the day-start holdings each window, everything by the last. */
export const sellOutFraction = (k: number) => 1 / Math.max(1, WINDOWS_PER_DAY - (((k % WINDOWS_PER_DAY) + WINDOWS_PER_DAY) % WINDOWS_PER_DAY));

/** 12R: what a small provider adds to ZIRAN/SOL: half of the ZIRAN it holds free (not set
 *  aside to sell) and the SOL that matches it at the pool's price - less of both if it
 *  hasn't that much SOL. Whole tokens. */
export function pairAmounts(ziranFree: number, solSpendable: number, pool: PoolView): { ziran: number; sol: number } {
  if (!(ziranFree > 0 && solSpendable > 0 && pool.ziran > 0 && pool.quote > 0)) return { ziran: 0, sol: 0 };
  let ziran = ziranFree / 2;
  let sol = (ziran * pool.quote) / pool.ziran;
  if (sol > solSpendable) {
    ziran *= solSpendable / sol;
    sol = solSpendable;
  }
  return { ziran, sol };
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
  const [lo, hi] = t.attempts ?? [1, 1];
  // 12T: a splitter's wallets share one decision a window (from the group, not the wallet).
  if (u.group !== null) return splitAttempts(seed.fork(`g${u.group}-w${window}`).int(lo, hi), t.wallets ?? 1, u.groupIndex, window);
  const r = seed.fork(`u${u.id}-w${window}`);
  if (t.dayOffChance && seed.fork(`u${u.id}-d${day}`).chance(t.dayOffChance)) return 0;
  if (u.fixedCount !== null) return u.fixedCount;
  // 46A: a bot keeps its own steady pace - its day's transactions spread evenly over the
  // day's windows, the odd fraction going one way or the other by chance.
  if (u.perDay > 0) {
    const x = (u.perDay / WINDOWS_PER_DAY) * load;
    return Math.floor(x) + (r.chance(x - Math.floor(x)) ? 1 : 0);
  }
  if (!r.chance(t.activeShare ?? 1)) return 0;
  let n = r.int(lo, hi);
  // 12W: the daily rhythm - busy windows and quiet ones, the day's total unchanged on average.
  if (s.rhythm && s.rhythm.types.includes(u.type)) {
    const x = n * rhythmTimes(s, window);
    n = Math.floor(x) + (seed.fork(`rh${u.id}-w${window}`).chance(x - Math.floor(x)) ? 1 : 0);
  }
  return load === 1 ? n : Math.max(lo, Math.round(n * load));
}

/** 46H: the bots' counts for one window held to `ceiling` all together: if they ask for
 *  more, each is scaled down in proportion, rounded down, and the transactions left over
 *  go one each to the largest remainders (ties to the earlier bot) - so the total is
 *  exactly the ceiling. Without a ceiling, or under it, the counts are unchanged. */
export function holdBots(counts: number[], ceiling: number | undefined): { counts: number[]; wanted: number; held: boolean } {
  const wanted = counts.reduce((x, y) => x + y, 0);
  if (ceiling === undefined || wanted <= ceiling) return { counts: [...counts], wanted, held: false };
  const exact = counts.map((n) => (n * ceiling) / wanted);
  const out = exact.map(Math.floor);
  let left = ceiling - out.reduce((x, y) => x + y, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]]++;
  return { counts: out, wanted, held: true };
}

/** 12W: how many times its usual activity a rhythm type has in `window` (1 without a rhythm). */
export const rhythmTimes = (s: Scenario, window: number) => s.rhythm?.byWindow[((window % WINDOWS_PER_DAY) + WINDOWS_PER_DAY) % WINDOWS_PER_DAY] ?? 1;

/** Whether a user is still around on `day`. */
export const present = (u: PlannedUser, day: number) => day >= u.arrivalDay && (u.quitDay === null || day < u.quitDay);

// ---- the market (piece 3: realistic users, decisions RRRRRRRR-WWWWWWWW) ---------------

/** A pool as the planner sees it: reserves in whole tokens, and the quote token's dollar
 *  price (SOL's Pyth price for ZIRAN/SOL, 1 for ZIRAN/USDC). */
export interface PoolView {
  ziran: number;
  quote: number;
  quoteUsd: number;
}

/** ZIRAN's dollar price in a pool. */
export const poolPriceUsd = (p: PoolView) => (p.quote * p.quoteUsd) / p.ziran;

/** How far apart two prices are: the dearer over the cheaper, minus 1 (0.86 = 86%). */
export const priceGap = (x: number, y: number) => Math.max(x, y) / Math.min(x, y) - 1;

/** The AMM's swap, exactly (programs/ziran-amm/src/math.rs `swap_out`): the fee is rounded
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
  /** Which pool ZIRAN is cheaper in (bought there, sold in the other). */
  buyIn: "a" | "b";
  /** Paid into the cheaper pool, in whole units of its quote token. */
  quoteIn: number;
  /** ZIRAN expected out of it. */
  ziran: number;
  /** Expected back from the dearer pool, in whole units of ITS quote token. */
  quoteOut: number;
  /** In dollars. */
  usdIn: number;
  usdOut: number;
  /** The gap before trading. */
  gap: number;
}

/** RRRRRRRR: the arbitrage trade between two pools, or null if the gap isn't worth it.
 *  Buys ZIRAN in the cheaper pool and sells it in the dearer one, sized for the most
 *  dollar profit after both fees (which is what closes the gap to about the two fees) -
 *  never more than `maxUsd` (what the trader has of the cheaper pool's quote token).
 *  Trades only when the gap is more than both fees plus `minGap`. */
export function planArb(a: PoolView, b: PoolView, feeBps: number, minGap: number, maxUsd: { a: number; b: number }, feeBpsB: number = feeBps): ArbPlan | null {
  if (!(a.ziran > 0 && a.quote > 0 && b.ziran > 0 && b.quote > 0)) return null;
  const pa = poolPriceUsd(a);
  const pb = poolPriceUsd(b);
  const gap = priceGap(pa, pb);
  // 47E: each pool's own fee (the protocol's pools 0.30%, the outside pool 0.25%).
  if (gap <= (feeBps + feeBpsB) / 10_000 + minGap) return null;
  const buyIn = pa < pb ? "a" : "b";
  const [cheap, dear] = buyIn === "a" ? [a, b] : [b, a];
  const [feeCheap, feeDear] = buyIn === "a" ? [feeBps, feeBpsB] : [feeBpsB, feeBps];
  const profit = (usd: number) => {
    const ziran = outF(usd / cheap.quoteUsd, cheap.quote, cheap.ziran, feeCheap);
    return outF(ziran, dear.ziran, dear.quote, feeDear) * dear.quoteUsd - usd;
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
  const ziran = outF(quoteIn, cheap.quote, cheap.ziran, feeCheap);
  const quoteOut = outF(ziran, dear.ziran, dear.quote, feeDear);
  return { buyIn, quoteIn, ziran, quoteOut, usdIn, usdOut: quoteOut * dear.quoteUsd, gap };
}

/** 47E: the arbitrage worth making among several pools: every pair compared, the one that
 *  leaves the most dollars (each pool with its own fee; `maxUsd` what the trader can spend
 *  in each). Null if no pair is worth it. */
export function bestArb<K extends string>(pools: { key: K; view: PoolView; feeBps: number; maxUsd: number }[], minGap: number): (ArbPlan & { cheap: K; dear: K }) | null {
  let best: (ArbPlan & { cheap: K; dear: K }) | null = null;
  for (let i = 0; i < pools.length; i++) {
    for (let j = i + 1; j < pools.length; j++) {
      const [a, b] = [pools[i], pools[j]];
      const p = planArb(a.view, b.view, a.feeBps, minGap, { a: a.maxUsd, b: b.maxUsd }, b.feeBps);
      if (!p) continue;
      const [cheap, dear] = p.buyIn === "a" ? [a.key, b.key] : [b.key, a.key];
      if (!best || p.usdOut - p.usdIn > best.usdOut - best.usdIn) best = { ...p, cheap, dear };
    }
  }
  return best;
}

/** 47C: how many outside providers the protocol's ZIRAN/SOL pool size calls for (one for
 *  each size in `lpAtSol` it has reached). */
export const outsideProvidersDue = (lpAtSol: number[], poolSol: number | null) => (poolSol === null ? 0 : lpAtSol.filter((x) => poolSol >= x).length);

/** 47D: how many outside traders `arrived` of the scenario's own arrivals call for - at
 *  least one once any provider is in. */
export const outsideTradersDue = (share: number, arrived: number, providers: number) => (providers > 0 ? Math.max(1, Math.ceil(share * arrived)) : 0);

/** 47D: an outside trader's chance of buying: its bias, leaned against the price as the
 *  other traders lean (UUUUUUUU), within 10%-90%. */
export const outsideBuyChance = (bias: number, price: number, recentAverage: number) => Math.min(0.9, Math.max(0.1, buyChance(price, recentAverage) + (bias - 0.5)));

/** UUUUUUUU: the chance a trader's next swap is a buy. Even when the price sits at its
 *  recent average; leaning to buying after a dip and to selling after a rise (10% above
 *  the average: 30% buy), never surer than 90/10 either way. */
export function buyChance(price: number, recentAverage: number): number {
  if (!(price > 0 && recentAverage > 0)) return 0.5;
  return Math.min(0.9, Math.max(0.1, 0.5 - 2 * (price / recentAverage - 1)));
}

/** SSSSSSSS: which pool a seller gets more dollars from for `ziran` ZIRAN ("a", "b"). */
export function betterSale(ziran: number, a: PoolView | null, b: PoolView | null, feeBps: number): "a" | "b" | null {
  const usd = (p: PoolView | null) => (p && p.ziran > 0 && p.quote > 0 ? outF(ziran, p.ziran, p.quote, feeBps) * p.quoteUsd : -1);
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

/** 22G: whether the chain would take another acceleration now (no cooldown before the first). */
export function accelerationAllowed(count: number, lastAt: number, now: number, cooldownSecs: number): boolean {
  return count === 0 || now >= lastAt + cooldownSecs;
}

/** The chain's maturation rule (ziran-mining maturation.rs), from its genesis record. */
export interface MaturationRule { start: bigint; one: bigint; periodSecs: number; bonus: bigint; max: number }

/** 27C: a wallet's maturation at `now` (rule.one = 100%), rounded down as the chain does. */
export function maturationAt(rule: MaturationRule, blessedAt: number, now: number, accelerations: number): bigint {
  const elapsed = BigInt(Math.min(Math.max(now - blessedAt, 0), rule.periodSecs));
  const natural = ((rule.one - rule.start) * elapsed) / BigInt(rule.periodSecs);
  const bonus = rule.bonus * BigInt(Math.min(accelerations, rule.max));
  const m = rule.start + natural + bonus;
  return m < rule.one ? m : rule.one;
}

/** 27C: whether an acceleration would buy anything - the chain refuses one at 100%. */
export function worthAccelerating(rule: MaturationRule, blessedAt: number, now: number, accelerations: number): boolean {
  return maturationAt(rule, blessedAt, now, accelerations) < rule.one;
}
