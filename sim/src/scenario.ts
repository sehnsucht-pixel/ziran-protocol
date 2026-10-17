// A simulation run's settings (decisions PPPPPPP, QQQQQQQ, BBBBBBBB-CCCCCCCC): the mix of
// user types, how each behaves, and how users arrive. One JSON file per scenario in
// sim/scenarios/. A "day" is a protocol day: 8 windows (24 h in production, 2.4 h at
// 10x, 8 minutes on test timing).

import * as fs from "fs";
import * as path from "path";

export const USER_TYPES = ["casual", "regular", "heavy", "hopingToLose", "accelerator", "trader", "whale", "voter", "holder", "arbitrageur", "splitter", "bot", "outsideLp", "outsideTrader"] as const;
export type UserType = (typeof USER_TYPES)[number];

export interface TypeSettings {
  blesses: boolean;
  /** Share of windows the user is active in (once blessed). */
  activeShare?: number;
  /** Transactions in an active window: [least, most]. */
  attempts?: [number, number];
  /** "Hoping to lose" (BBBBB): each user keeps one of these counts every window. */
  fixedCounts?: number[];
  /** Chance a whole day is skipped (quiet stretches). */
  dayOffChance?: number;
  accelerates?: boolean;
  votes?: boolean;
  proposeChancePerDay?: number;
  swapsPerDay?: [number, number];
  /** TTTTTTTT: each swap's size as a share of the pool it trades in: [least, most] of the
   *  pool's quote side for a buy, of its ZIRAN side for a sell. (Fixed SOL amounts put 252
   *  SOL into a pool fed by 40 SOL of blessings on the tower's stress run.) */
  swapPoolShare?: [number, number];
  bigSwapChancePerDay?: number;
  /** A whale's liquidity deposit, in SOL worth - its buy leg is capped at the top of
   *  `swapPoolShare` of the pool's SOL (TTTTTTTT). */
  liquiditySol?: number;
  /** VVVVVVVV: a holder buys ZIRAN this many times ([least, most]) soon after arriving, then holds
   *  - or, with `buyEveryDays`, keeps buying on its own schedule (12Q). */
  holderBuys?: [number, number];
  /** 12Q: after its first purchases the user buys again about every this many days:
   *  [least, most], each user keeping its own interval. Left out: it doesn't. */
  buyEveryDays?: [number, number];
  /** 12Q: a purchase is `times` as big when the price is `drop` or more below its average
   *  over about the last day. */
  dipBuy?: { drop: number; times: number };
  /** RRRRRRRR: how often an arbitrageur compares the two pools, and the gap (beyond the
   *  two swap fees) it needs before trading. */
  checksPerWindow?: number;
  minGap?: number;
  /** 12T: a "splitter" is one person running this many blessed wallets, spreading its
   *  `attempts` a window across them as evenly as they go. (Each wallet is funded `fundSol`.) */
  wallets?: number;
  /** 46A/46H: a bot keeps its own steady rate of transactions a day, drawn once on
   *  arrival from [least, most] (spread over the day's 8 windows). */
  perDay?: [number, number];
  /** 49A, the quick check only: a bot sends within this first share of each window. At test
   *  speed a burst in a window's last seconds outruns the keepers' 6-second grace; left out
   *  (grassroots), a bot's transactions are spread over the whole window like anyone's. */
  firstShareOfWindow?: number;
  /** 47D: an outside trader's chance of buying, before it leans against the price (0.5 = neutral). */
  buyBias?: number;
  /** SOL given on arrival (and topped up when low). */
  fundSol: number;
  /** Stand-in USDC given on arrival (and topped up when low): lets the type trade ZIRAN/USDC. */
  fundUsdc?: number;
}

/** SSSSSSSS: what mining users do with their rewards - each gets one habit on arrival,
 *  by these weights: hold everything, sell about half of each reward, or sell all of it. */
export interface SellingSettings {
  hold: number; half: number; all: number;
  /** 12G: "cover my costs" - sells only enough to earn back the blessing gift, any
   *  accelerations and fees, then holds. Left out: nobody. */
  cover?: number;
}

/** 12O: some miners also buy. `share` of the mining users buy a little about every
 *  `everyDays` days ([least, most], each keeping its own interval), on top of whatever
 *  they do with rewards; each purchase is `poolShare` of the pool's SOL. */
export interface MinerBuysSettings { share: number; everyDays: [number, number]; poolShare: [number, number] }

/** 12R: small liquidity providers. `share` of the mining users pair half of the ZIRAN they
 *  hold with SOL in ZIRAN/SOL, once the SOL side is worth `minSol`; `withdrawShare` of those
 *  take it all out again `withdrawAfterDays` days later ([least, most]). */
export interface MinerPairsSettings { share: number; minSol: number; withdrawShare: number; withdrawAfterDays: [number, number] }

/** A stress run (RRRRRRR; 5f-ii-b decisions A-E): users arrive by the window, filling
 *  every blessing slot, and the load steps up each window until misses show where the
 *  ceiling is. Labeled "stress test, not a forecast". */
export interface StressSettings {
  /** New users per window (81 = every chapter-1 blessing slot). */
  usersPerWindow: number;
  /** Stop adding users here. */
  cap: number;
  /** Each window's transactions per user are (1 + loadStep) times the previous window's. */
  loadStep: number;
  /** Stop after this many windows with users mining, ceiling found or not. */
  maxWindows: number;
  /** Stop once more than this share of the users' transactions went unconfirmed... */
  stopMissShare: number;
  /** ...in this many windows in a row. */
  stopAfterWindows: number;
  /** How many user transactions the simulator keeps going at once. */
  maxInFlight: number;
}

export interface Scenario {
  name: string;
  label: string;
  forecastNote: string;
  arrivals: {
    startUsers: number; dailyGrowth: number; spikeChance: number; spikeExtra: [number, number];
    /** The most users ever. Left out (12A, grassroots): no limit - the blessing slots are. */
    cap?: number;
    /** 12C: a "word got out" jump's newcomers land inside this many windows: [least, most]. Left out: 1 or 2. */
    spikeWindows?: [number, number];
    /** 12A: newcomers are let in while those waiting to bless number less than this many
     *  windows' worth of blessing slots. Left out: everyone the curve owes comes at once. */
    waitingWindows?: number;
    /** 12A: hold arrivals when more than `missShare` of the users' transactions go
     *  unconfirmed in `windows` windows in a row; let go after `resumeAfter` clean ones. */
    hold?: { missShare: number; windows: number; resumeAfter: number };
  };
  churn: { share: number; withinDays: number };
  mix: Record<UserType, number>;
  types: Record<UserType, TypeSettings>;
  /** Left out: every miner holds. */
  selling?: SellingSettings;
  /** 12G: a "cover my costs" seller waits until this much SOL is owed before selling (no dust sales). Left out: 0.01. */
  coverMinSol?: number;
  /** Left out: no miner buys. */
  minerBuys?: MinerBuysSettings;
  /** Left out: no miner provides liquidity. */
  minerPairs?: MinerPairsSettings;
  /** 12W: a daily rhythm. A user of one of `types` makes `byWindow[k]` times its usual
   *  transactions in the k-th window of a day (8 numbers; they should average 1, so a
   *  day's total stays the same). Left out: every window alike. */
  rhythm?: { byWindow: number[]; types: UserType[] };
  /** 12E/12S: this share of the users who drift away sell what they hold over their last
   *  day ("hoping to lose" users never do: their transactions per window are fixed). Left out: none. */
  leaving?: { sellOutShare: number };
  /** RRRRRRRR: arbitrageurs aren't part of the mix - one is there from day one, and a
   *  second joins once this many users have arrived. Left out: no arbitrage. */
  arbitrage?: { secondAtUsers: number };
  stress?: StressSettings;
  /** 46H: a safety on the tower - the most bot transactions planned in one window, all bots
   *  together. Above it every bot's count is scaled down to fit, and the window is recorded
   *  as held to the ceiling (status.json `bots`, the results page). Left out: no ceiling. */
  bots?: { ceilingPerWindow: number };
  /** 46C-46F, 47B-47D: a market the protocol doesn't own (the practice-only outside DEX).
   *  Outside providers come one at a time as the protocol's ZIRAN/SOL pool reaches each of
   *  `lpAtSol` (SOL in it), each bringing `lpShare` ([least, most]) of that pool's size -
   *  buying its ZIRAN in the protocol's pools first; outside traders number `traderShare`
   *  of the scenario's arrivals (at least one once a provider is in). `fromStart`: all of
   *  them arrive with the first users (the providers still wait for their pool size).
   *  Neither type is part of the mix. Left out: no outside market. */
  outside?: { lpAtSol: number[]; lpShare: [number, number]; traderShare: number; fromStart?: boolean };
}

export const SCENARIO_DIR = path.join(__dirname, "..", "scenarios");

export function loadScenario(name: string): Scenario {
  const file = path.join(SCENARIO_DIR, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`no scenario "${name}" (looked for ${file})`);
  const s = JSON.parse(fs.readFileSync(file, "utf8")) as Scenario;
  for (const t of USER_TYPES) {
    if (!(t in s.mix) || !(t in s.types)) throw new Error(`scenario "${name}" is missing user type "${t}"`);
  }
  if (s.mix.outsideLp !== 0 || s.mix.outsideTrader !== 0) throw new Error(`scenario "${name}": outside providers and traders arrive by the "outside" setting, not the mix (set both to 0)`);
  if (s.outside && !(s.outside.lpAtSol.length > 0 && s.outside.lpShare[0] > 0 && s.outside.lpShare[1] >= s.outside.lpShare[0])) throw new Error(`scenario "${name}": outside.lpAtSol needs at least one size, and lpShare [least, most] above 0`);
  if (s.mix.arbitrageur !== 0) throw new Error(`scenario "${name}": arbitrageurs arrive by the "arbitrage" setting, not the mix (set mix.arbitrageur to 0)`);
  if (s.rhythm && s.rhythm.byWindow.length !== 8) throw new Error(`scenario "${name}": rhythm.byWindow needs 8 numbers, one per window of a day`);
  if (s.mix.splitter > 0 && !((s.types.splitter.wallets ?? 0) >= 2)) throw new Error(`scenario "${name}": a splitter needs "wallets" (2 or more)`);
  if (s.mix.bot > 0 && !(s.types.bot.perDay && s.types.bot.perDay[0] > 0 && s.types.bot.perDay[1] >= s.types.bot.perDay[0])) throw new Error(`scenario "${name}": a bot needs "perDay" ([least, most], above 0)`);
  if (s.bots && !(s.bots.ceilingPerWindow > 0)) throw new Error(`scenario "${name}": bots.ceilingPerWindow must be above 0`);
  if (s.arrivals.cap !== undefined && s.arrivals.cap < s.arrivals.startUsers) throw new Error(`scenario "${name}": cap below startUsers`);
  return s;
}
