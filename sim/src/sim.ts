// The simulator (step 5f-ii-a, decisions NNNNNNN-EEEEEEEE): simulated users - real
// wallets doing real transactions on a practice chain (OOOOOOO) - arriving and
// behaving as the scenario says (sim/scenarios/*.json). The keepers and the indexer see
// them exactly as they'd see people.
//
//   sim/src/sim.ts --scenario grassroots [--seed N]
// As a service: ziran-sim@grassroots.service (started by deploy/sim-start.sh).
//
// What it keeps (EEEEEEEE), in $ZIRAN_HOME/sim/sim.sqlite: the seed, every user (type,
// arrival, drift-away day, key - practice chain only), each window's attempts per user,
// every reward a user received, every action. A restart resumes the same run (same
// seed, same users). $ZIRAN_HOME/sim/status.json is a summary for the results view.
//
// User-level checks (TTTTTTT), on top of the keepers' watcher; a break is logged, kept,
// and sent as an alert:
//   1. a reward only ever goes to a user who made at least one successful transaction
//      in that window;
//   2. nobody is paid twice for one window;
//   3. no window takes more blessings than it has slots;
//   4. every blessing gift and acceleration payment the users made arrived (the
//      protocol's totals equal what the users paid, plus what wallets the simulator
//      doesn't run paid - 12L).
//   5. every user transaction that counts by the protocol's rule became a confirmed
//      fact (5f-ii-a follow-up); a miss records why (indexer, keeper votes, chain).
//      Facts of wallets the simulator doesn't run are left out of the count (12L).
//
// Practice chains only: users are funded from the practice chain's own wallet, and
// their keys sit in the simulator's database.

import * as anchor from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { execSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Alerter } from "../../daemons/src/alerts";
import { reportingDeadline } from "../../daemons/src/deadlines";
import { holdVote, myWallet, standing } from "../../daemons/src/proposalwatch";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, chainClock, connect, errorCode, homeDir, indexerAddresses, listedKeepers, loadKeypair, pdas } from "../../daemons/src/chain";
import { readIndexer, readTallies } from "../../daemons/src/reports";
import { tallyOf } from "../../daemons/src/tally";
import { sendAndConfirmTransaction } from "../../daemons/src/send";
import { Store } from "../../daemons/src/store";
import { timingFor } from "../../daemons/src/timing";
import { MAX_ATTEMPTS_PER_WINDOW } from "../../daemons/src/chain";
import { PYTH_SOL_USD } from "../../daemons/src/cranks";
import {
  Arrivals, PlannedUser, PoolView, STALL_WINDOWS, WINDOWS_PER_DAY, WindowResult, accelerationAllowed, accelerationCost, accelerationsCost, ACCELERATION_PRICE, AccelerationPrice, MaturationRule, worthAccelerating, admit, attemptsInWindow, betterSale,
  bestArb, buyChance, buysInWindow, dipTimes, outsideBuyChance, outsideProvidersDue, outsideTradersDue, factsVerdict, tallyVerdict, giftsUnexplained, habitOf, holdArrivals, holdBots, isExtraWallet, loadFactor, median, pairAmounts,
  planArb, planFollower, planUser, poolPriceUsd, present, priceGap, SELLING_TYPES, sellOutFraction, stalledFor, stressTarget, stressVerdict, swapOutExact, ziranToRaise,
} from "./plan";
import { Rng, randomSeed } from "./rng";
import { Scenario, UserType, loadScenario } from "./scenario";

const BLESSING_LAMPORTS = BigInt(100_000_000); // 0.1 SOL - ziran-mining's BLESSING_COST_LAMPORTS
const TX_FEE = BigInt(5000); // lamports a user pays per transaction
const ATTEMPT_LAMPORTS = BigInt(1000); // what a mining attempt's transfer sends away
const FIRST_WINDOW_SLOTS = 81; // chapter 1: 82 - chapter blessing slots a window
const AMM_FEE_BOUNDS = [10, 50] as const; // ziran-governance bounds(PARAM_AMM_FEE_BPS)
const MAX_IN_FLIGHT = 12; // stress runs set their own (maxInFlight)
/** 49A: a bot's own attempts at once (beside everyone else's MAX_IN_FLIGHT). */
const BOT_IN_FLIGHT = 8;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const u64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

interface User extends PlannedUser {
  kp: Keypair;
  blessedWindow: number | null;
  blessedSlot: number | null;
  accelerations: number;
  lastAccelAt: number;
  ziran: bigint; // ZIRAN balance last seen (base units)
  busy: boolean; // an action is in flight (one at a time per user, so balances stay explainable)
  lpDone: boolean;
  /** SSSSSSSS: ZIRAN (base units) from rewards this user means to sell and hasn't yet. */
  toSell: bigint;
  /** 12G: lamports this user has spent (blessing gift, accelerations, fees) and has earned
   *  back by selling - a "cover my costs" seller sells until the second reaches the first. */
  spent: bigint;
  recovered: bigint;
  /** 12R: the window this user added its liquidity in (null = hasn't), and whether it has taken it out. */
  lpWindow: number | null;
  lpOut: boolean;
}

interface Due {
  at: number; // chain time
  user: number;
  /** "swap"/"bigswap": a trader's or whale's swap; "buy": a holder's purchase; "sell": a
   *  miner selling rewards; "arb": an arbitrageur comparing the two pools. */
  kind: "bless" | "attempt" | "accelerate" | "swap" | "bigswap" | "buy" | "sell" | "arb" | "liquidity" | "pair" | "withdraw" | "vote" | "propose" | "oswap" | "oliquidity";
  window: number;
  /** 12S, a "sell": a leaving user sells this share of everything it holds. */
  fraction?: number;
  /** Set when the action updated the user's ZIRAN from its own transaction (no re-read needed). */
  exact?: boolean;
}

/** Which of the protocol's pools: ZIRAN/SOL or ZIRAN/USDC. */
type Q = "sol" | "usdc";
/** 47: any pool a user trades in - the protocol's two, or the outside DEX's ZIRAN/SOL ("out"). */
type PK = Q | "out";
/** ziran-outside-dex's swap fee: 0.25%, all to that pool's own providers (47A). */
const OUTSIDE_FEE_BPS = 25;
/** Users the arrival curve doesn't count: they come by their own settings. */
const OFF_CURVE: readonly UserType[] = ["arbitrageur", "outsideLp", "outsideTrader"];
const offCurve = (u: { type: UserType; id: number; group: number | null }) => OFF_CURVE.includes(u.type) || isExtraWallet(u);
const UNIT: Record<Q, number> = { sol: 1e9, usdc: 1e6 };

interface PoolState {
  /** Which pool; `q` is its quote token. */
  k: PK;
  q: Q;
  /** Its swap fee (the protocol's governed fee, or the outside DEX's 0.25%). */
  feeBps: number;
  /** The outside pool only: whether ZIRAN is its "x" side (the lower address). */
  ziranIsX?: boolean;
  pool: PublicKey;
  quoteMint: PublicKey;
  ziran: bigint;
  quote: bigint;
  view: PoolView;
}

/** The two pools (null = not open yet), SOL's dollar price (null = unreadable) and the swap fee. */
interface Market {
  sol: PoolState | null;
  usdc: PoolState | null;
  /** 47: the outside DEX's ZIRAN/SOL (null = none, or empty). */
  out: PoolState | null;
  solUsd: number | null;
  feeBps: number;
}

export class Simulator {
  private readonly conn: Connection;
  private readonly p: any;
  private readonly a: ReturnType<typeof pdas>;
  private readonly store: Store;
  private readonly rng: Rng;
  private readonly arrivals: Arrivals;
  private readonly alerts: Alerter;
  private readonly users: User[] = [];
  private readonly due: Due[] = [];
  private inFlight = 0;
  /** When each in-flight action started (chain time), so a window is counted only after
   *  every action that could have landed in it has been recorded. */
  private readonly flights = new Map<number, number>();
  private flightId = 0;
  private stopped = false;
  private plannedWindow = -1;
  private lastSettledSeen = -1;
  /** The window whose rewards are being paid (or were paid last): a window is marked
   *  settled only after its LAST payout, so payouts happen while it's "distributing". */
  private payWindow = -1;
  private readonly closesAt = new Map<number, { closesAt: number; margin: number }>();
  private paidByUsers = { blessing: BigInt(0), acceleration: BigInt(0) };
  /** 12L: what wallets the simulator doesn't run have paid (the dev's own practice
   *  wallets bless and accelerate like anyone), counted from the chain's blessing records. */
  private paidByOthers = { blessing: BigInt(0), acceleration: BigInt(0), wallets: 0 };
  private othersReadAt = 0;
  /** A gift mismatch must be seen twice running, with the same numbers, before it alerts. */
  private giftsSeen: { key: string; at: number; times: number } | null = null;
  /** The simulated users' wallet addresses. */
  private readonly pubkeys = new Set<string>();
  /** 12A: the blessing slots of the newest window seen (before the first: chapter 1's,
   *  which the first window always has), whether arrivals are on hold, and the latest
   *  figures for the summary. */
  private slots = FIRST_WINDOW_SLOTS;
  private held = false;
  private arrivalsNow = { target: 0, waiting: 0 };
  private readonly dir = path.join(homeDir(), "sim");
  /** KKKKKKKK: how many windows had closed when last seen, and when that last changed. */
  private closedSeen = -1;
  private progressAt: number | null = null;
  private counts = { attemptsSent: 0, attemptsOk: 0, late: 0, blessings: 0, accelerations: 0, swaps: 0, liquidity: 0, pairs: 0, withdrawals: 0, votes: 0, proposals: 0, refused: 0, arbChecks: 0, arbs: 0, outsideSwaps: 0, outsideDeposits: 0 };
  /** The treasury's (stand-in) USDC mint, and whether this simulator's wallet can mint it
   *  (on a practice chain it's the mint's authority) - how users get USDC to trade with. */
  private usdcMint: PublicKey | null = null;
  private canMintUsdc = false;
  /** 22G: the chain's cooldown between accelerations (its genesis record), so a user waits it out as the app shows it. */
  private accelCooldownSecs = 3 * 86_400;
  /** 27C: the chain's maturation rule (its genesis record), so a fully matured user doesn't pay to accelerate. */
  private maturationRule: MaturationRule | null = null;
  /** 40A/40B: the chain's acceleration price (its genesis record): base, step and most allowed. */
  private accelPrice: AccelerationPrice = ACCELERATION_PRICE;
  /** Each pool's price (quote per ZIRAN), averaged over about the last window (UUUUUUUU). */
  private readonly avg: Record<PK, number | null> = { sol: null, usdc: null, out: null };
  /** 12Q: the same, averaged over about the last day (a "dip" is measured against it). */
  private readonly dayAvg: Record<PK, number | null> = { sol: null, usdc: null, out: null };
  private avgAt = 0;
  private gapAt = 0;
  /** When each arbitrageur next looks at the pools (chain time). */
  private readonly nextArbAt = new Map<number, number>();
  private lastMarket: Market | null = null;
  /** 49A: makes each of a bot's attempts a different transaction. */
  private botSeq = 0;
  /** A bot's attempts in flight (49A). */
  private readonly botFlights = new Map<number, number>();
  /** 47F: the protocol's own share of each of its pools' liquidity (its LP units over all), read each tick. */
  private polShare: Record<Q, number | null> = { sol: null, usdc: null };
  private violations = 0;
  /** Per window still voting: its confirmed facts and the slot they last grew. */
  private readonly confirmTrack = new Map<number, { n: number; slot: number }>();
  /** Per window: the machine's highest load and memory in use. */
  private readonly machine = new Map<number, { load1: number | null; memMb: number | null }>();
  private readonly code = (() => {
    try {
      return execSync("git rev-parse --short HEAD", { cwd: path.join(__dirname, "..", ".."), stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch {
      return "unknown";
    }
  })();

  constructor(readonly scenario: Scenario, private readonly payer: Keypair, seedArg?: number) {
    const { conn, programs } = connect(payer);
    this.conn = conn;
    this.p = programs;
    this.a = pdas(programs);
    fs.mkdirSync(this.dir, { recursive: true });
    this.store = new Store(path.join(this.dir, "sim.sqlite"));
    this.store.exec(`
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, type TEXT, arrival_day INTEGER, quit_day INTEGER,
        fixed_count INTEGER, pubkey TEXT, secret TEXT, blessed_window INTEGER, blessed_slot INTEGER, accelerations INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS attempts (user INTEGER, window INTEGER, sent INTEGER, ok INTEGER, PRIMARY KEY (user, window));
      -- Every transaction a user paid for, with the slot it landed in.
      CREATE TABLE IF NOT EXISTS txs (user INTEGER, kind TEXT, sig TEXT, slot INTEGER);
      -- Per closed window, by the protocol's own rule (EEEEE; the indexer's): the user's
      -- successful transactions that landed after its blessing, strictly inside the
      -- window's open slots. "deliberate" = the mining attempts among them.
      CREATE TABLE IF NOT EXISTS window_tx (user INTEGER, window INTEGER, counted INTEGER, deliberate INTEGER, PRIMARY KEY (user, window));
      CREATE TABLE IF NOT EXISTS income (user INTEGER, window INTEGER, ziran TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS sim_actions (at INTEGER, user INTEGER, kind TEXT, ok INTEGER, detail TEXT);
      CREATE TABLE IF NOT EXISTS violations (at INTEGER, rule INTEGER, detail TEXT);
      -- Check 5's evidence: each user transaction a window's confirmed facts don't cover,
      -- recorded as soon as the window's voting closes (while the chain still has it).
      CREATE TABLE IF NOT EXISTS missed_facts (window INTEGER, user INTEGER, sig TEXT, slot INTEGER, indexer TEXT, votes TEXT, on_chain TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS missed_tallies (window INTEGER, user INTEGER, wallet TEXT, sim INTEGER, chain INTEGER, indexer TEXT, votes TEXT, differ TEXT, at INTEGER);
      -- Each start or restart of the simulator: when, from which window, which code.
      CREATE TABLE IF NOT EXISTS starts (at INTEGER, window INTEGER, code TEXT);
      -- How many actions were planned for each window.
      CREATE TABLE IF NOT EXISTS window_plan (window INTEGER PRIMARY KEY, planned INTEGER, users INTEGER, load REAL);
      CREATE TABLE IF NOT EXISTS bot_windows (window INTEGER PRIMARY KEY, bots INTEGER, wanted INTEGER, planned INTEGER, held INTEGER);
      -- 47B: each outside provider's deposit into the outside pool (after buying its ZIRAN in the protocol's pools).
      CREATE TABLE IF NOT EXISTS outside_lp (at INTEGER, user INTEGER, window INTEGER, ziran TEXT, sol TEXT, lp TEXT, first INTEGER, sig TEXT);
      -- Per window, once its voting has closed (5f-ii-b, decision D): what the users did,
      -- what got confirmed, how quickly the indexer reported it, how close the keepers
      -- came to the deadline, what the keepers spent, and how busy the machine was.
      CREATE TABLE IF NOT EXISTS window_stats (window INTEGER PRIMARY KEY, users INTEGER, planned INTEGER, sent INTEGER,
        late INTEGER, counted INTEGER, confirmed INTEGER, lag_p50 REAL, lag_p95 REAL, lag_max REAL, margin_secs REAL,
        keeper_sol REAL, load1 REAL, mem_mb INTEGER, at INTEGER);
      -- Every swap a user made (decision HHHHHHHH): which way, the SOL and ZIRAN that moved
      -- (base units, from the swap transaction's own token balance changes), and the window.
      -- "sol" is the quote token that moved: lamports in ZIRAN/SOL, USDC units in ZIRAN/USDC ("pool").
      CREATE TABLE IF NOT EXISTS trades (at INTEGER, user INTEGER, window INTEGER, sell INTEGER, sol TEXT, ziran TEXT, sig TEXT);
      -- Every arbitrage round trip (RRRRRRRR): ZIRAN bought in the cheaper pool and sold in the
      -- dearer one in one transaction; dollars in and out, and the gap it traded against.
      CREATE TABLE IF NOT EXISTS arbs (at INTEGER, user INTEGER, window INTEGER, buy_pool TEXT, usd_in REAL, usd_out REAL, gap REAL, sig TEXT);
      -- 12R: liquidity a small provider added (out = 0) or anyone took out (out = 1), with the ZIRAN that moved.
      CREATE TABLE IF NOT EXISTS lp_moves (at INTEGER, user INTEGER, window INTEGER, out INTEGER, ziran TEXT, sig TEXT);
      -- How far apart the two pools' dollar prices were, sampled through the run.
      CREATE TABLE IF NOT EXISTS gaps (at INTEGER, window INTEGER, sol_usd REAL, usdc_usd REAL, gap REAL);`);
    // Columns added after a run started (the store keeps its tables across updates).
    for (const col of ["txs ADD COLUMN at REAL", "trades ADD COLUMN pool TEXT DEFAULT 'sol'", "users ADD COLUMN sell_share REAL DEFAULT 0",
      "users ADD COLUMN holder_buys INTEGER DEFAULT 0", "users ADD COLUMN to_sell TEXT DEFAULT '0'", "window_stats ADD COLUMN outside INTEGER DEFAULT 0",
      "users ADD COLUMN covers_costs INTEGER DEFAULT 0", "users ADD COLUMN buy_every REAL DEFAULT 0", "users ADD COLUMN pairs INTEGER DEFAULT 0",
      "users ADD COLUMN withdraw_after INTEGER", "users ADD COLUMN sells_out INTEGER DEFAULT 0", "users ADD COLUMN spent TEXT DEFAULT '0'",
      "users ADD COLUMN recovered TEXT DEFAULT '0'", "users ADD COLUMN lp_window INTEGER", "users ADD COLUMN lp_out INTEGER DEFAULT 0",
      "users ADD COLUMN grp INTEGER", "users ADD COLUMN grp_index INTEGER DEFAULT 0", "users ADD COLUMN per_day REAL DEFAULT 0",
      "gaps ADD COLUMN out_usd REAL", "window_tx ADD COLUMN over_cap INTEGER DEFAULT 0", "gaps ADD COLUMN out_gap REAL", "arbs ADD COLUMN sell_pool TEXT"]) {
      try { this.store.exec(`ALTER TABLE ${col}`); } catch { /* already there */ }
    }
    // Resume a run (same seed, same users), or start one.
    const stored = this.store.get("seed");
    const seed = stored !== undefined ? Number(stored) : seedArg ?? randomSeed();
    if (stored === undefined) {
      this.store.set("seed", seed);
      this.store.set("scenario", scenario.name);
    } else if (this.store.get("scenario") !== scenario.name) {
      throw new Error(`this chain's simulation is "${this.store.get("scenario")}", not "${scenario.name}" - start a fresh chain (sim-start.sh)`);
    }
    this.rng = new Rng(seed);
    this.arrivals = new Arrivals(scenario, this.rng);
    this.alerts = new Alerter("sim", (m) => this.log(m));
    for (const r of this.store.all("SELECT * FROM users ORDER BY id")) {
      this.users.push({
        id: r.id, type: r.type, arrivalDay: r.arrival_day, quitDay: r.quit_day, fixedCount: r.fixed_count,
        kp: Keypair.fromSecretKey(Buffer.from(r.secret, "base64")), blessedWindow: r.blessed_window, blessedSlot: r.blessed_slot,
        accelerations: r.accelerations ?? 0, lastAccelAt: 0, ziran: BigInt(0), busy: false, lpDone: false,
        sellShare: r.sell_share ?? 0, holderBuys: r.holder_buys ?? 0, toSell: BigInt(r.to_sell ?? "0"),
        coversCosts: !!r.covers_costs, buyEveryDays: r.buy_every ?? 0, pairs: !!r.pairs, withdrawAfterWindows: r.withdraw_after ?? null,
        sellsOut: !!r.sells_out, spent: BigInt(r.spent ?? "0"), recovered: BigInt(r.recovered ?? "0"), lpWindow: r.lp_window ?? null, lpOut: !!r.lp_out,
        group: r.grp ?? null, groupIndex: r.grp_index ?? 0, perDay: r.per_day ?? 0,
      });
      this.pubkeys.add(r.pubkey);
    }
    this.held = this.store.get("arrivalsHeld") === "1";
    for (const x of this.store.all("SELECT kind, COUNT(*) n FROM sim_actions WHERE ok = 1 GROUP BY kind")) {
      if (x.kind === "bless") this.paidByUsers.blessing = BLESSING_LAMPORTS * BigInt(x.n);
    }
    this.violations = Number(this.store.all("SELECT COUNT(*) n FROM violations")[0].n); // a restart keeps the count
    this.log(`scenario "${scenario.name}" (${scenario.label}), seed ${seed}${stored !== undefined ? `, resumed with ${this.users.length} users` : ""}`);
  }

  log(msg: string) {
    console.log(`${new Date().toISOString()} [sim] ${msg}`);
  }

  stop() {
    this.stopped = true;
  }

  get seed() {
    return this.rng.seed;
  }

  // ---- the loop -------------------------------------------------------------------

  async run() {
    const cfg0: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const windowSecs = cfg0.windowDurationSecs.toNumber();
    const pollMs = Math.min(timingFor(windowSecs).pollMs, 3000);
    // Stand-in USDC (13Q, 20D): nobody can hand it out any more. It is bought, with SOL, at
    // the practice exchange - by this wallet, for its users (the outside world's money, as
    // far as the protocol can tell).
    this.usdcMint = ((await this.p.treasury.account.treasury.fetch(this.a.treasury)) as any).usdcMint;
    let exchange: any = null;
    try { exchange = await this.p.exchange.account.exchange.fetchNullable(this.a.exchange); } catch { /* none on this chain */ }
    this.canMintUsdc = !!exchange && exchange.usdcMint.equals(this.usdcMint!);
    const genesis: any = await this.p.mining.account.genesisRecord.fetchNullable(this.a.genesis);
    if (genesis) {
      this.accelCooldownSecs = Number(genesis.accelerationCooldownSecs);
      this.maturationRule = {
        start: BigInt(genesis.maturationStart.toString()), one: BigInt(genesis.maturationOne.toString()),
        periodSecs: Number(genesis.maturationPeriodSecs), bonus: BigInt(genesis.accelerationBonus.toString()), max: Number(genesis.maxAccelerations),
      };
      this.accelPrice = {
        base: BigInt(genesis.accelerationBaseCostLamports.toString()), num: BigInt(genesis.accelerationCostStepNumerator.toString()),
        den: BigInt(genesis.accelerationCostStepDenominator.toString()), max: Number(genesis.maxAccelerations),
      };
    }
    // After the genesis record: what users already paid is priced by the chain's own rule.
    await this.restoreAccelerationTotals();
    if (!this.canMintUsdc) this.log("this chain has no practice exchange selling its USDC: users get none, so nobody trades ZIRAN/USDC and there is no arbitrage");
    // Decision D (5f-ii-a follow-up): note each start with the code it runs, so a long
    // run's report can show when a fix went in.
    this.store.run("INSERT INTO starts VALUES (?,?,?)", Math.floor(Date.now() / 1000), Number(cfg0.nextWindowIndex) - 1, this.code);
    this.log(`running code ${this.code}`);
    while (!this.stopped) {
      try {
        await this.tick(windowSecs);
      } catch (e: any) {
        this.log(`tick failed: ${errorCode(e)}`);
      }
      await sleep(pollMs);
    }
    while (this.inFlight > 0) await sleep(200);
    this.writeStatus(0);
    this.store.close();
    this.log("stopped");
  }

  private async tick(windowSecs: number) {
    const { now, slot } = await chainClock(this.conn);
    this.sampleMachine();
    // A stress run that has stopped (its ceiling found) stays stopped, even after a restart.
    if (this.store.get("finished")) {
      this.writeStatus(now);
      return;
    }
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const next = cfg.nextWindowIndex.toNumber();
    const day = Math.floor(Math.max(0, next - 1) / WINDOWS_PER_DAY);

    // KKKKKKKK: a stress run stops when the chain stops moving (no window closed for 3
    // window-lengths), with what it measured until then.
    if (this.scenario.stress && next > 0) {
      const closed = cfg.windowOpen ? next - 1 : next;
      if (closed !== this.closedSeen) {
        this.closedSeen = closed;
        this.progressAt = now;
      }
      const idle = stalledFor(this.progressAt, now, windowSecs);
      if (idle !== null) {
        const rows: WindowResult[] = this.store.all("SELECT window, counted, confirmed FROM window_stats ORDER BY window");
        this.finish(`the chain stopped moving: no window has closed for ${Math.round(idle / 60)} minutes (more than ${STALL_WINDOWS} window-lengths) - keepers out of SOL or offline?`, stressVerdict(this.scenario, rows).ceiling);
        return;
      }
    }

    // 1. Arrivals (QQQQQQQ). Arbitrageurs (RRRRRRRR) come on top of the scenario's
    //    arrivals: one from the start, a second once enough users are around.
    const newcomers: User[] = [];
    const isArb = (u: User) => u.type === "arbitrageur";
    // People the arrival curve doesn't count: arbitrageurs, and a splitter's wallets beyond its first.
    const isExtra = (u: User) => offCurve(u);
    if (this.scenario.arbitrage && this.canMintUsdc) {
      const ordinary = this.users.filter((u) => !isExtra(u)).length;
      const want = 1 + (ordinary >= this.scenario.arbitrage.secondAtUsers ? 1 : 0);
      while (this.users.filter(isArb).length < want) newcomers.push(this.addUser(this.users.length, day, "arbitrageur"));
    }
    // 47C/47D: outside providers, one for each size of the protocol's ZIRAN/SOL pool reached,
    // and outside traders once a provider is in (or all of them at the start: `fromStart`).
    const o = this.scenario.outside;
    if (o) {
      const count = (t: UserType) => this.users.filter((u) => u.type === t).length;
      const poolSol = this.lastMarket?.sol ? this.lastMarket.sol.view.quote : null;
      const lps = o.fromStart ? o.lpAtSol.length : outsideProvidersDue(o.lpAtSol, poolSol);
      while (count("outsideLp") < lps) newcomers.push(this.addUser(this.users.length, day, "outsideLp"));
      const arrivedSoFar = this.users.filter((u) => !offCurve(u)).length;
      const traders = outsideTradersDue(o.traderShare, o.fromStart ? Math.max(arrivedSoFar, this.scenario.arrivals.startUsers) : arrivedSoFar, count("outsideLp"));
      while (count("outsideTrader") < traders) newcomers.push(this.addUser(this.users.length, day, "outsideTrader"));
    }
    // A window that has just opened: its blessing slots are what limits arrivals (12A).
    let opened: any = null;
    if (cfg.windowOpen && next - 1 > this.plannedWindow) {
      opened = await this.p.mining.account.miningWindow.fetch(this.a.window(next - 1));
      this.slots = Number(opened.blessingSlots);
    }
    const arbs = this.users.filter(isExtra).length;
    const a = this.scenario.arrivals;
    const waiting = this.users.filter((u) => this.scenario.types[u.type].blesses && u.blessedWindow === null && present(u, day)).length;
    // 12C: by the window, not the day. 12A: no limit on users - newcomers come in while
    // the line of those waiting to bless is shorter than `waitingWindows` windows of
    // slots; the rest are still owed and come when it moves. Held: nobody new.
    // (Stress runs keep their own rule: a set number per window, straight in.)
    let target = (this.scenario.stress ? stressTarget(this.scenario, cfg.windowOpen ? next - 1 : -1) : this.arrivals.targetByWindow(Math.max(0, next - 1))) + arbs;
    const limited = !this.scenario.stress && a.waitingWindows !== undefined;
    this.arrivalsNow = { target: target - arbs, waiting };
    // Newcomers who bless join the line as they come in; the others (traders, holders) don't.
    for (let line = waiting; this.users.length < target && !(this.held && !this.scenario.stress); ) {
      if (limited && admit(target, this.users.length, line, this.slots, a.waitingWindows!) === 0) break;
      const u = this.addUser(this.users.length, day);
      newcomers.push(u);
      if (this.scenario.types[u.type].blesses) line++;
      // 12T: a splitter is one arrival and several wallets - the others come in with it.
      for (let k = 1; u.group !== null && k < (this.scenario.types[u.type].wallets ?? 1); k++) {
        newcomers.push(this.addUser(this.users.length, day, undefined, { lead: u, index: k }));
        target++;
        line++;
      }
    }
    if (newcomers.length) await this.fund(newcomers);
    await this.watchMarket(now, next - 1, windowSecs);
    // Arbitrageurs look at the two pools around the clock, `checksPerWindow` times per
    // window-length - not only while a window is open (pairing and sales move the prices
    // between windows too).
    for (const u of this.users) {
      const every = this.scenario.types[u.type].checksPerWindow;
      if (!every || !present(u, day)) continue;
      if (now >= (this.nextArbAt.get(u.id) ?? 0)) {
        this.nextArbAt.set(u.id, now + Math.max(1, Math.floor(windowSecs / every)));
        if (!this.due.some((d) => d.user === u.id && d.kind === "arb")) this.due.push({ at: now, user: u.id, kind: "arb", window: Math.max(0, next - 1) });
      }
    }

    // 2. A newly opened window: plan everyone's actions in it.
    if (opened) this.planWindow(next - 1, day, opened.openedAt.toNumber(), opened.closesAt.toNumber(), windowSecs, cfg);

    // 3. Settled windows: rewards and checks.
    const settled = Number(cfg.windowsSettled);
    if (settled - 1 > this.lastSettledSeen) await this.onSettled(settled - 1);
    // (Which window is being paid is read in trackIncome, right before the balances.)
    // Closed windows: count each user's transactions in them (before crediting rewards).
    let counted = Number(this.store.get("countedUpTo") ?? "-1");
    while (counted + 1 < next) {
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(counted + 1));
      if (!w || "open" in w.status) break;
      const oldest = Math.min(Infinity, ...this.flights.values());
      if (oldest <= w.closedAt.toNumber()) break; // an action started while it was open is still going
      this.countWindow(counted + 1, w.openedAtSlot.toNumber(), w.closedAtSlot.toNumber());
      counted++;
    }
    await this.checkFacts(slot);
    await this.trackIncome(now);

    // 4. Do what's due (a user with an action still going waits; others go ahead).
    this.due.sort((x, y) => x.at - y.at);
    for (let k = 0; k < this.due.length && this.inFlight < (this.scenario.stress?.maxInFlight ?? MAX_IN_FLIGHT); ) {
      const d = this.due[k];
      if (d.at > now) break;
      const u = this.users[d.user];
      // 49A: a bot's attempts go out side by side, as a script sends them (on the 60-second
      // test build one at a time can't reach the cap); everything else, one at a time.
      // Up to BOT_IN_FLIGHT of a bot's at once, and not counted against everyone else's
      // MAX_IN_FLIGHT - a bot's burst mustn't hold back other users' transactions.
      const parallel = d.kind === "attempt" && u.perDay > 0;
      if ((u.busy && !parallel) || (parallel && (this.botFlights.get(u.id) ?? 0) >= BOT_IN_FLIGHT)) {
        k++;
        continue;
      }
      this.due.splice(k, 1);
      // An attempt that would land after its window closes wouldn't count: skip it and
      // note it, so the attempt counts (and the BBBBB study) stay true.
      const c = this.closesAt.get(d.window);
      if (d.kind === "attempt" && c && now > c.closesAt - Math.ceil(c.margin / 2)) {
        this.store.run("INSERT INTO sim_actions VALUES (?,?,?,?,?)", now, u.id, "attempt", 0, `too late for window ${d.window} - skipped`);
        this.counts.late++;
        continue;
      }
      // A miner's sale is a transaction too (it counts in the window it lands in): one that
      // would land in the window's last seconds waits for the next window instead.
      if (d.kind === "sell" && c && now > c.closesAt - Math.ceil(c.margin / 2)) continue;
      if (!parallel) u.busy = true;
      if (parallel) this.botFlights.set(u.id, (this.botFlights.get(u.id) ?? 0) + 1);
      else this.inFlight++;
      const fid = this.flightId++;
      this.flights.set(fid, now);
      this.act(d, u, cfg, now).finally(async () => {
        // A swap or a liquidity add moves the user's own ZIRAN. Re-read it before the user is
        // free again - also when the action failed partway (a whale's buy can land and its
        // deposit fail) - so the reward tracker never takes the user's own ZIRAN for a reward.
        // (When the action read its own transaction's ZIRAN change, `u.ziran` moved by exactly
        // that - so a reward landing meanwhile still shows up as a rise; no re-read then.)
        if (u.blessedWindow !== null && !d.exact && ["swap", "bigswap", "buy", "sell", "liquidity", "pair", "withdraw"].includes(d.kind)) {
          try { u.ziran = await this.ziranOf(u); } catch { /* the next action re-reads it */ }
        }
        if (!parallel) u.busy = false;
        if (parallel) this.botFlights.set(u.id, (this.botFlights.get(u.id) ?? 1) - 1);
        else this.inFlight--;
        this.flights.delete(fid);
      });
    }
    await this.checkGifts(cfg);
    this.writeStatus(now);
  }

  private addUser(id: number, day: number, forcedType?: UserType, follower?: { lead: User; index: number }): User {
    const plan = follower ? planFollower(follower.lead, id, follower.index) : planUser(this.scenario, this.rng, id, day, forcedType);
    const kp = Keypair.fromSeed(Uint8Array.from(Buffer.concat([u64(this.rng.seed), u64(id), Buffer.alloc(16)]))); // replayable too
    const u: User = {
      ...plan, kp, blessedWindow: null, blessedSlot: null, accelerations: 0, lastAccelAt: 0, ziran: BigInt(0), busy: false, lpDone: false, toSell: BigInt(0),
      spent: BigInt(0), recovered: BigInt(0), lpWindow: null, lpOut: false,
    };
    this.store.run(
      `INSERT OR REPLACE INTO users (id, type, arrival_day, quit_day, fixed_count, pubkey, secret, sell_share, holder_buys, to_sell,
         covers_costs, buy_every, pairs, withdraw_after, sells_out, grp, grp_index, per_day) VALUES (?,?,?,?,?,?,?,?,?,'0',?,?,?,?,?,?,?,?)`,
      id, u.type, u.arrivalDay, u.quitDay, u.fixedCount, kp.publicKey.toBase58(), Buffer.from(kp.secretKey).toString("base64"), u.sellShare, u.holderBuys,
      u.coversCosts ? 1 : 0, u.buyEveryDays, u.pairs ? 1 : 0, u.withdrawAfterWindows, u.sellsOut ? 1 : 0, u.group, u.groupIndex, u.perDay
    );
    this.users.push(u);
    this.pubkeys.add(kp.publicKey.toBase58());
    const habit = u.coversCosts ? ", sells to cover its costs, then holds" : u.sellShare === 1 ? ", sells every reward" : u.sellShare > 0 ? `, sells ${u.sellShare * 100}% of each reward` : "";
    const buys = u.buyEveryDays > 0 ? `, buys about every ${u.buyEveryDays.toFixed(1)} days` : "";
    const lp = u.pairs ? `, pairs ZIRAN with SOL${u.withdrawAfterWindows !== null ? ` (out again after ${u.withdrawAfterWindows} windows)` : ""}` : "";
    if (follower) {
      if (follower.index === 1) this.log(`user ${follower.lead.id} is a splitter: wallets ${follower.lead.id}-${follower.lead.id + (this.scenario.types.splitter.wallets ?? 1) - 1} are one person`);
      return u;
    }
    this.log(`user ${id} arrived on day ${day}: ${u.type}${u.fixedCount ? ` (keeps ${u.fixedCount} attempts a window)` : ""}${u.perDay ? ` (about ${u.perDay} transactions a day)` : ""}${habit}${u.holderBuys ? ` (buys ${u.holderBuys} time(s) on arriving)` : ""}${buys}${lp}${u.quitDay !== null ? `, drifts away on day ${u.quitDay}${u.sellsOut ? ", selling out on its last day" : ""}` : ""}`);
    return u;
  }

  /** Gives newcomers their SOL (DDDDDDDD) and opens their ZIRAN (and wrapped SOL) accounts. */
  private async fund(users: User[]) {
    for (let i = 0; i < users.length; i += 6) {
      const tx = new Transaction();
      for (const u of users.slice(i, i + 6)) {
        tx.add(SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: u.kp.publicKey, lamports: this.scenario.types[u.type].fundSol * LAMPORTS_PER_SOL }));
      }
      await sendAndConfirmTransaction(this.conn, tx, [this.payer], { commitment: "confirmed" });
    }
    for (const u of users) {
      const t = this.scenario.types[u.type];
      if (t.swapPoolShare || t.liquiditySol || t.checksPerWindow) {
        await sendAndConfirmTransaction(this.conn, new Transaction().add(
          ataIx(u.kp.publicKey, u.kp.publicKey, NATIVE_MINT),
          ataIx(u.kp.publicKey, u.kp.publicKey, this.a.ziranMint),
        ), [u.kp], { commitment: "confirmed" });
      }
      if (t.fundUsdc) await this.giveUsdc(u, t.fundUsdc);
    }
  }

  /** Stand-in USDC for a user, bought at the practice exchange with this wallet's SOL
   *  (the outside world, as far as the protocol can tell). Nothing on a chain without one. */
  private async giveUsdc(u: User, usdc: number) {
    if (!this.canMintUsdc || !this.usdcMint) return;
    const buy = await this.p.exchange.methods.buy(new anchor.BN(Math.floor(usdc * UNIT.usdc))).accounts({
      payer: this.payer.publicKey, exchange: this.a.exchange, usdcMint: this.usdcMint, solVault: this.a.exchangeSolVault,
      toUsdc: this.quoteAcct(u, "usdc"), pythSolUsd: PYTH_SOL_USD, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
    await sendAndConfirmTransaction(this.conn, new Transaction().add(ataIx(this.payer.publicKey, u.kp.publicKey, this.usdcMint), buy), [this.payer], { commitment: "confirmed" });
  }

  private async topUp(u: User) {
    const t = this.scenario.types[u.type];
    // SOL counts wrapped or not (a sale's SOL stays wrapped, and buys spend that first).
    const wrapped = t.swapPoolShare || u.sellShare > 0 || u.coversCosts || u.buyEveryDays > 0 || u.pairs || u.sellsOut ? Number(await this.tokenBal(this.quoteAcct(u, "sol"))) : 0;
    const bal = (await this.conn.getBalance(u.kp.publicKey, "confirmed")) + wrapped;
    // Low, or (for buyers) below a tenth of their starting SOL: top up to keep them playing.
    if (bal < Math.max(0.5, t.fundSol / 10) * LAMPORTS_PER_SOL) {
      await sendAndConfirmTransaction(this.conn, new Transaction().add(
        SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: u.kp.publicKey, lamports: t.fundSol * LAMPORTS_PER_SOL })
      ), [this.payer], { commitment: "confirmed" });
    }
    if (t.fundUsdc && this.canMintUsdc && Number(await this.tokenBal(this.quoteAcct(u, "usdc"))) < (t.fundUsdc / 10) * UNIT.usdc) await this.giveUsdc(u, t.fundUsdc);
  }

  // ---- the market (piece 3) ---------------------------------------------------------

  private quoteAcct(u: User, q: Q) {
    return anchor.utils.token.associatedAddress({ mint: q === "sol" ? NATIVE_MINT : this.usdcMint!, owner: u.kp.publicKey });
  }

  private async tokenBal(acct: PublicKey): Promise<bigint> {
    const info = await this.conn.getAccountInfo(acct, "confirmed");
    return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
  }

  /** What a user can spend on a buy: its USDC, or its SOL - wrapped, plus unwrapped beyond
   *  half a SOL kept for fees. */
  private async quoteSpendable(u: User, q: Q): Promise<bigint> {
    const held = await this.tokenBal(this.quoteAcct(u, q));
    if (q === "usdc") return held;
    const native = (await this.conn.getBalance(u.kp.publicKey, "confirmed")) - 0.5 * LAMPORTS_PER_SOL;
    return held + BigInt(Math.max(0, Math.floor(native)));
  }

  /** SOL's dollar price from the Pyth account the treasury uses (as the results view reads it). */
  private async solUsd(): Promise<number | null> {
    const d = (await this.conn.getAccountInfo(PYTH_SOL_USD, "confirmed"))?.data;
    if (!d || d.length < 93 || d[40] !== 1) return null;
    const price = Number(d.readBigInt64LE(73));
    const expo = d.readInt32LE(89);
    return price > 0 && expo <= 0 && expo >= -18 ? price * 10 ** expo : null;
  }

  private async market(): Promise<Market> {
    const feeBps = (await this.p.amm.account.ammConfig.fetch(this.a.ammConfig)).feeBps as number;
    const solUsd = await this.solUsd();
    const one = async (q: Q): Promise<PoolState | null> => {
      const quoteMint = q === "sol" ? NATIVE_MINT : this.usdcMint;
      if (!quoteMint) return null;
      const pool = this.a.pool(quoteMint);
      const pl: any = await this.p.amm.account.pool.fetchNullable(pool);
      if (!pl?.open) return null;
      const ziran = BigInt(pl.ziranReserve.toString());
      const quote = BigInt(pl.quoteReserve.toString());
      if (ziran === BigInt(0) || quote === BigInt(0)) return null;
      return { k: q, q, feeBps, pool, quoteMint, ziran, quote, view: { ziran: Number(ziran) / 1e9, quote: Number(quote) / UNIT[q], quoteUsd: q === "sol" ? solUsd ?? NaN : 1 } };
    };
    // 47: the outside pool, read from its two vaults (only where the scenario has one).
    const outside = async (): Promise<PoolState | null> => {
      if (!this.scenario.outside) return null;
      const [x, y] = this.outsideMints();
      const pool = this.a.outsidePool(x, y);
      const pl: any = await this.p.outside.account.pool.fetchNullable(pool);
      if (!pl) return null;
      const [rx, ry] = [await this.tokenBal(pl.vaultX), await this.tokenBal(pl.vaultY)];
      const ziranIsX = x.equals(this.a.ziranMint);
      const [ziran, quote] = ziranIsX ? [rx, ry] : [ry, rx];
      if (ziran === BigInt(0) || quote === BigInt(0)) return null;
      return { k: "out", q: "sol", feeBps: OUTSIDE_FEE_BPS, ziranIsX, pool, quoteMint: NATIVE_MINT, ziran, quote, view: { ziran: Number(ziran) / 1e9, quote: Number(quote) / UNIT.sol, quoteUsd: solUsd ?? NaN } };
    };
    return { sol: await one("sol"), usdc: await one("usdc"), out: await outside(), solUsd, feeBps };
  }

  /** 47A: the outside pool's two tokens, ZIRAN and wrapped SOL, the lower address first. */
  private outsideMints(): [PublicKey, PublicKey] {
    const [a, b] = [this.a.ziranMint as PublicKey, NATIVE_MINT];
    return Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a];
  }

  /** Each tick: keeps each pool's recent average price (traders lean against moves away
   *  from it, UUUUUUUU) and samples how far apart the two pools' dollar prices are. */
  private async watchMarket(now: number, window: number, windowSecs: number) {
    const m = await this.market();
    this.lastMarket = m;
    for (const ps of [m.sol, m.usdc]) {
      if (!ps) continue;
      const pl: any = await this.p.amm.account.pool.fetch(ps.pool);
      const supply = Number(pl.lpSupply.toString());
      this.polShare[ps.q] = supply > 0 ? Number(await this.tokenBal(this.a.poolAcct("protocol_lp", ps.pool))) / supply : null;
    }
    const step = this.avgAt ? Math.min(1, Math.max(0, now - this.avgAt) / windowSecs) : 1;
    this.avgAt = now;
    for (const ps of [m.sol, m.usdc, m.out]) {
      if (!ps) continue;
      const price = ps.view.quote / ps.view.ziran;
      const avg = this.avg[ps.k];
      this.avg[ps.k] = avg === null ? price : avg + (price - avg) * step;
      const slow = this.dayAvg[ps.k];
      this.dayAvg[ps.k] = slow === null ? price : slow + (price - slow) * (step / WINDOWS_PER_DAY);
    }
    if (m.sol && m.usdc && m.solUsd !== null && now - this.gapAt >= Math.max(1, Math.floor(windowSecs / 60))) {
      this.gapAt = now;
      const [x, y] = [poolPriceUsd(m.sol.view), poolPriceUsd(m.usdc.view)];
      // 47F: and the outside pool's price, with its gap to the protocol's ZIRAN/SOL.
      const o = m.out ? poolPriceUsd(m.out.view) : null;
      this.store.run("INSERT INTO gaps (at, window, sol_usd, usdc_usd, gap, out_usd, out_gap) VALUES (?,?,?,?,?,?,?)", now, window, x, y, priceGap(x, y), o, o === null ? null : priceGap(o, x));
    }
  }

  /** Spreads each present user's actions for window `i` across its open time. */
  private planWindow(i: number, day: number, openedAt: number, closesAt: number, windowSecs: number, cfg: any) {
    this.plannedWindow = i;
    // Everything lands while the window is still open, clear of its last seconds: on test
    // timing the keepers get only 15 slots (~6 s) after the close to confirm a late transaction.
    const margin = Math.max(10, Math.floor(windowSecs / 50));
    this.closesAt.set(i, { closesAt, margin });
    const r = this.rng.fork(`plan-${i}`);
    const when = () => openedAt + 1 + Math.floor(r.next() * Math.max(1, closesAt - margin - openedAt - 1));
    const firstOfDay = i % WINDOWS_PER_DAY === 0;
    let planned = 0;
    // Stress runs: the load steps up from the first window anyone mines in.
    if (this.store.get("firstWindow") === undefined && this.users.some((u) => u.blessedWindow !== null)) this.store.set("firstWindow", i);
    const load = loadFactor(this.scenario, i, Number(this.store.get("firstWindow") ?? i));
    const bots: [User, number][] = [];
    for (const u of this.users) {
      if (!present(u, day)) continue;
      const t = this.scenario.types[u.type];
      if (t.blesses && u.blessedWindow === null) {
        this.due.push({ at: when(), user: u.id, kind: "bless", window: i });
        planned++;
        continue;
      }
      if (u.blessedWindow !== null && u.blessedWindow < i) {
        const n = attemptsInWindow(this.scenario, this.rng, u, i, day, load);
        if (u.perDay > 0) bots.push([u, n]); // 46H: placed below, once all the bots' counts are known
        else {
          for (let k = 0; k < n; k++) this.due.push({ at: when(), user: u.id, kind: "attempt", window: i });
          planned += n;
        }
        if (t.accelerates && u.accelerations < this.accelPrice.max) this.due.push({ at: when(), user: u.id, kind: "accelerate", window: i });
        if (t.votes) {
          this.due.push({ at: when(), user: u.id, kind: "vote", window: i });
          if (firstOfDay && r.chance(t.proposeChancePerDay ?? 0)) this.due.push({ at: when(), user: u.id, kind: "propose", window: i });
        }
      }
      // A holder's first purchases, one a window until it has made them all (VVVVVVVV);
      // after that, and for miners who also buy, purchases on the user's own schedule (12O, 12Q).
      const mining = t.blesses && u.blessedWindow !== null && u.blessedWindow < i;
      if (u.holderBuys > 0 && Number(this.store.all("SELECT COUNT(*) n FROM trades WHERE user = ?", u.id)[0].n) < u.holderBuys) {
        this.due.push({ at: when(), user: u.id, kind: "buy", window: i });
      } else if ((mining || !t.blesses) && buysInWindow(this.rng, u, i)) {
        this.due.push({ at: when(), user: u.id, kind: "buy", window: i });
      }
      const lastDay = u.sellsOut && u.quitDay !== null && day === u.quitDay - 1;
      if (lastDay) {
        // 12S: on its last day a leaving user takes any liquidity out, and sells an eighth
        // of what it holds each window - everything by the last.
        if (u.lpWindow !== null && !u.lpOut) this.due.push({ at: when(), user: u.id, kind: "withdraw", window: i });
        this.due.push({ at: when(), user: u.id, kind: "sell", window: i, fraction: sellOutFraction(i) });
      } else {
        // A miner with rewards it means to sell sells them some time this window (SSSSSSSS).
        if (u.toSell > BigInt(0)) this.due.push({ at: when(), user: u.id, kind: "sell", window: i });
        // 12R: a small provider adds its liquidity once the SOL side is worth it; some take it out later.
        const pool = this.lastMarket?.sol?.view;
        if (mining && u.pairs && u.lpWindow === null && pool && this.scenario.minerPairs) {
          const free = Number(u.ziran > u.toSell ? u.ziran - u.toSell : BigInt(0)) / 1e9;
          if (((free / 2) * pool.quote) / pool.ziran >= this.scenario.minerPairs.minSol) this.due.push({ at: when(), user: u.id, kind: "pair", window: i });
        }
        if (u.lpWindow !== null && !u.lpOut && u.withdrawAfterWindows !== null && i >= u.lpWindow + u.withdrawAfterWindows) {
          this.due.push({ at: when(), user: u.id, kind: "withdraw", window: i });
        }
      }
      if (t.swapsPerDay) {
        const perWindow = (t.swapsPerDay[0] + r.next() * (t.swapsPerDay[1] - t.swapsPerDay[0])) / WINDOWS_PER_DAY;
        const n = Math.floor(perWindow) + (r.chance(perWindow % 1) ? 1 : 0);
        // 47D: an outside trader trades only in the outside pool.
        for (let k = 0; k < n; k++) this.due.push({ at: when(), user: u.id, kind: u.type === "outsideTrader" ? "oswap" : "swap", window: i });
      }
      // 47B/47C: an outside provider makes its deposit once the protocol's pool is its size.
      if (u.type === "outsideLp" && u.lpWindow === null) this.due.push({ at: when(), user: u.id, kind: "oliquidity", window: i });
      if (t.liquiditySol && !u.lpDone && u.lpWindow === null && !lastDay) this.due.push({ at: when(), user: u.id, kind: "liquidity", window: i });
      if (t.bigSwapChancePerDay && r.chance(t.bigSwapChancePerDay / WINDOWS_PER_DAY)) this.due.push({ at: when(), user: u.id, kind: "bigswap", window: i });
    }
    // 46H: the bots' transactions, held to the scenario's ceiling for the window all together.
    if (bots.length) {
      const held = holdBots(bots.map(([, n]) => n), this.scenario.bots?.ceilingPerWindow);
      const share = this.scenario.types.bot.firstShareOfWindow;
      const botWhen = share ? () => openedAt + 1 + Math.floor(r.next() * Math.max(1, (closesAt - margin - openedAt - 1) * share)) : when;
      bots.forEach(([u], k) => { for (let j = 0; j < held.counts[k]; j++) this.due.push({ at: botWhen(), user: u.id, kind: "attempt", window: i }); });
      const placed = held.counts.reduce((x, y) => x + y, 0);
      planned += placed;
      this.store.run("INSERT OR REPLACE INTO bot_windows VALUES (?,?,?,?,?)", i, bots.length, held.wanted, placed, held.held ? 1 : 0);
      if (held.held) this.log(`window ${i}: ${bots.length} bots wanted ${held.wanted} transactions - held to the ceiling of ${placed} (46H)`);
    }
    void cfg;
    const around = this.users.filter((u) => present(u, day) && !offCurve(u)).length; // the scenario's own arrivals
    this.store.run("INSERT OR REPLACE INTO window_plan VALUES (?,?,?,?)", i, planned, around, load);
    const line = this.users.filter((u) => this.scenario.types[u.type].blesses && u.blessedWindow === null && present(u, day)).length;
    const owed = Math.max(0, this.arrivalsNow.target - this.users.filter((u) => !offCurve(u)).length);
    this.log(`window ${i} (day ${day}): ${around} users around, ${planned} blessings/attempts planned${load !== 1 ? ` (load x${load.toFixed(2)})` : ""}` +
      (this.scenario.stress ? "" : `; ${line} waiting to bless, ${this.slots} slots${owed > 0 ? `, ${owed} more on their way` : ""}${this.held ? " - NEW USERS ON HOLD" : ""}`));
  }

  // ---- actions ----------------------------------------------------------------------

  private async act(d: Due, u: User, cfg: any, now: number) {
    const record = (ok: boolean, detail = "") => this.store.run("INSERT INTO sim_actions VALUES (?,?,?,?,?)", now, u.id, d.kind, ok ? 1 : 0, detail);
    try {
      await this.topUp(u);
      switch (d.kind) {
        case "bless": {
          const w: any = await this.p.mining.account.miningWindow.fetch(this.a.window(d.window));
          if (!("open" in w.status) || w.blessingsUsed >= w.blessingSlots) {
            record(false, "no open window or no blessing slots left - tries again next window");
            return;
          }
          const blessSig = await this.userSends(u, await this.p.mining.methods.blessWallet().accounts({
            wallet: u.kp.publicKey, config: this.a.config, window: this.a.window(d.window), blessingRecord: this.a.blessing(u.kp.publicKey),
            pendingSol: this.a.pendingSol, ziranMint: this.a.ziranMint, walletZiran: this.a.ziranAccountOf(u.kp.publicKey),
            tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
          }).instruction());
          u.blessedWindow = d.window;
          u.blessedSlot = await this.landed(u, "bless", blessSig);
          this.paidByUsers.blessing += BLESSING_LAMPORTS;
          this.spend(u, BLESSING_LAMPORTS);
          // Accelerators start right away, while maturation still has room to speed up.
          if (this.scenario.types[u.type].accelerates) this.due.push({ at: now + 1, user: u.id, kind: "accelerate", window: d.window });
          this.store.run("UPDATE users SET blessed_window = ?, blessed_slot = ? WHERE id = ?", d.window, u.blessedSlot, u.id);
          this.counts.blessings++;
          record(true, `window ${d.window}`);
          return;
        }
        case "attempt": {
          // A mining attempt: any successful transaction the blessed wallet pays for.
          this.store.run("INSERT INTO attempts (user, window, sent, ok) VALUES (?, ?, 1, 0) ON CONFLICT(user, window) DO UPDATE SET sent = sent + 1", u.id, d.window);
          this.counts.attemptsSent++;
          // (A bot's attempts can go out together: each a different amount, so no two are the same transaction.)
          const lamports = u.perDay > 0 ? 1000 + (this.botSeq++ % 1000) : 1000;
          const sig = await sendAndConfirmTransaction(this.conn, new Transaction().add(
            SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: this.payer.publicKey, lamports })
          ), [u.kp], { commitment: "confirmed" });
          await this.landed(u, "attempt", sig);
          this.store.run("UPDATE attempts SET ok = ok + 1 WHERE user = ? AND window = ?", u.id, d.window);
          this.counts.attemptsOk++;
          return;
        }
        case "accelerate": {
          const rec: any = await this.p.mining.account.blessingRecord.fetch(this.a.blessing(u.kp.publicKey));
          const count = Number(rec.accelerations);
          // 22G: on cooldown, a user waits (the app shows the button as "On cooldown"), rather than send what the chain will refuse.
          if (!accelerationAllowed(count, Number(rec.lastAccelerationAt), now, this.accelCooldownSecs)) return;
          // 27C: at 100% there is nothing to buy - the chain would refuse it (AlreadyFullyMatured).
          if (this.maturationRule && !worthAccelerating(this.maturationRule, Number(rec.blessedAt), now, count)) return;
          const cost = accelerationCost(count, this.accelPrice);
          const accelSig = await this.userSends(u, await this.p.mining.methods.accelerate().accounts({
            wallet: u.kp.publicKey, config: this.a.config, blessingRecord: this.a.blessing(u.kp.publicKey),
            pendingSol: this.a.pendingSol, systemProgram: SystemProgram.programId,
          }).instruction());
          await this.landed(u, "accelerate", accelSig);
          u.accelerations = count + 1;
          this.paidByUsers.acceleration += cost;
          this.spend(u, cost);
          this.store.run("UPDATE users SET accelerations = ? WHERE id = ?", u.accelerations, u.id);
          this.counts.accelerations++;
          record(true, `acceleration ${u.accelerations} (${Number(cost) / LAMPORTS_PER_SOL} SOL)`);
          return;
        }
        case "swap":
        case "bigswap":
        case "buy":
        case "sell": {
          const t = this.scenario.types[u.type];
          const m = await this.market();
          const r = this.rng.fork(`swap-${u.id}-${now}-${this.counts.swaps}`);
          const ziran = await this.ziranOf(u);
          let ps: PoolState | null;
          let sell: boolean;
          let amount: bigint;
          let dip = 1;
          if (d.kind === "sell") {
            // A miner sells what it set aside from its rewards, in whichever pool pays more
            // dollars for it (SSSSSSSS; without a SOL price they can't be compared: ZIRAN/SOL).
            // 12S: a leaving user sells a share of everything it holds instead.
            if (d.fraction !== undefined) amount = d.fraction >= 1 ? ziran : (ziran * BigInt(Math.round(d.fraction * 1e6))) / BigInt(1e6);
            else amount = u.toSell < ziran ? u.toSell : ziran;
            if (amount <= BigInt(0)) {
              if (d.fraction === undefined) record(false, "nothing to sell");
              return;
            }
            const best = m.solUsd === null ? null : betterSale(Number(amount) / 1e9, m.sol?.view ?? null, m.usdc?.view ?? null, m.feeBps);
            ps = best === "a" ? m.sol : best === "b" ? m.usdc : m.sol ?? m.usdc;
            sell = true;
            if (!ps) {
              record(false, "no pool open yet - sells later");
              return;
            }
            // 12G: a "cover my costs" seller sells only what brings back what it has spent
            // and not yet earned back - and nothing once that's under the least worth a sale.
            if (u.coversCosts && d.fraction === undefined) {
              const need = u.spent - u.recovered;
              if (need < this.coverMin || (ps.q === "usdc" && m.solUsd === null)) {
                if (need < this.coverMin) this.setAside(u, BigInt(0));
                return;
              }
              const needQuote = (Number(need) / LAMPORTS_PER_SOL) * (ps.q === "sol" ? 1 : m.solUsd!);
              const enough = ziranToRaise(needQuote, ps.view, m.feeBps);
              if (Number.isFinite(enough) && BigInt(Math.ceil(enough * 1e9)) < amount) amount = BigInt(Math.ceil(enough * 1e9));
            }
          } else {
            // Holders buy with SOL; traders and whales use any open pool they hold the quote token for.
            const usable = [m.sol, t.fundUsdc && d.kind !== "buy" ? m.usdc : null].filter((x): x is PoolState => x !== null);
            if (!usable.length) {
              record(false, "no pool open yet");
              return;
            }
            ps = r.pick(usable);
            // TTTTTTTT: sized as a share of the pool, not a fixed amount. 12O: a miner's own
            // purchase is small; 12Q: a holder's is bigger after a dip.
            const minerBuy = d.kind === "buy" && SELLING_TYPES.includes(u.type) ? this.scenario.minerBuys : undefined;
            const [lo, hi] = minerBuy ? minerBuy.poolShare : t.swapPoolShare ?? [0.005, 0.03];
            dip = d.kind === "buy" ? dipTimes(ps.view.quote / ps.view.ziran, this.dayAvg[ps.k], t.dipBuy) : 1;
            const share = (lo + r.next() * (hi - lo)) * dip;
            const have = await this.quoteSpendable(u, ps.q);
            // UUUUUUUU: leaning to buy after a dip, to sell after a rise.
            sell = d.kind !== "buy" && !r.chance(buyChance(ps.view.quote / ps.view.ziran, this.avg[ps.k] ?? 0));
            if (sell && ziran === BigInt(0)) sell = false;
            if (!sell && have <= BigInt(0)) {
              if (ziran === BigInt(0) || d.kind === "buy") {
                record(false, "nothing to buy with - waits for a top-up");
                return;
              }
              sell = true;
            }
            const sized = BigInt(Math.floor(Number(sell ? ps.ziran : ps.quote) * share));
            const most = sell ? ziran : have;
            amount = sized < most ? sized : most;
            if (amount <= BigInt(0)) {
              record(false, "too small to trade");
              return;
            }
          }
          const moved = await this.tradedSwap(u, ps, amount, sell, d.window, now);
          const delta = moved ? moved.ziranDelta : null;
          if (d.kind === "sell" && d.fraction === undefined) {
            if (u.coversCosts) {
              // What the sale brought back, in lamports (a ZIRAN/USDC sale at SOL's price now).
              const got = moved ? moved.quote : swapOutExact(amount, ps.ziran, ps.quote, m.feeBps)[0];
              u.recovered += ps.q === "sol" ? got : BigInt(Math.floor((Number(got) / UNIT.usdc / m.solUsd!) * LAMPORTS_PER_SOL));
              this.store.run("UPDATE users SET recovered = ? WHERE id = ?", u.recovered.toString(), u.id);
              this.setAside(u, u.recovered >= u.spent || u.toSell <= amount ? BigInt(0) : u.toSell - amount);
            } else {
              this.setAside(u, u.toSell - amount);
            }
          }
          if (u.blessedWindow !== null && delta !== null) {
            u.ziran += delta;
            d.exact = true;
          }
          this.counts.swaps++;
          const name = `ZIRAN/${ps.q.toUpperCase()}`;
          record(true, sell
            ? `sold ${Number(amount) / 1e9} ZIRAN in ${name}${d.fraction !== undefined ? " (selling out before leaving)" : u.coversCosts ? " (covering its costs)" : ""}`
            : `bought with ${Number(amount) / UNIT[ps.q]} ${ps.q.toUpperCase()} in ${name}${dip > 1 ? ` (the dip: ${dip}x its usual size)` : ""}`);
          return;
        }
        case "arb": {
          // RRRRRRRR, 47E: compare every pair of open pools (the protocol's two and the outside
          // one); when the widest gap beats both pools' fees plus a margin, buy ZIRAN in the
          // cheaper and sell it in the dearer - one transaction, which fails as a whole unless
          // the sale brings back at least the dollars paid in.
          const t = this.scenario.types[u.type];
          const m = await this.market();
          this.counts.arbChecks++;
          if (m.solUsd === null) return;
          const pools = [m.sol, m.usdc, m.out].filter((x): x is PoolState => x !== null);
          if (pools.length < 2) return;
          const solHave = (Number(await this.quoteSpendable(u, "sol")) / UNIT.sol) * m.solUsd;
          const usdcHave = Number(await this.quoteSpendable(u, "usdc")) / UNIT.usdc;
          const plan = bestArb(pools.map((ps) => ({ key: ps.k, view: ps.view, feeBps: ps.feeBps, maxUsd: ps.q === "sol" ? solHave : usdcHave })), t.minGap ?? 0.004);
          if (!plan) return;
          const cheap = pools.find((x) => x.k === plan.cheap)!, dear = pools.find((x) => x.k === plan.dear)!;
          const quoteIn = BigInt(Math.floor(plan.quoteIn * UNIT[cheap.q]));
          if (quoteIn <= BigInt(0)) return;
          const [ziranOut] = swapOutExact(quoteIn, cheap.quote, cheap.ziran, cheap.feeBps);
          const ziranSell = (ziranOut * BigInt(999)) / BigInt(1000); // a hair less than expected, in case the pool moved
          const usdIn = (Number(quoteIn) / UNIT[cheap.q]) * cheap.view.quoteUsd;
          const minOut = BigInt(Math.ceil((usdIn / dear.view.quoteUsd) * UNIT[dear.q]));
          if (ziranSell <= BigInt(0)) return;
          // (A SOL buy wraps whatever its wrapped SOL is short of: counted, to read the sale's SOL back.)
          const heldBefore = cheap.q === "sol" ? await this.tokenBal(this.quoteAcct(u, "sol")) : BigInt(0);
          const wrap = cheap.q === "sol" && heldBefore < quoteIn ? quoteIn - heldBefore : BigInt(0);
          const tx = new Transaction().add(...(await this.swapIxs(u, cheap, quoteIn, false, BigInt(0), false)), ...(await this.swapIxs(u, dear, ziranSell, true, minOut, false)));
          const sig = await sendAndConfirmTransaction(this.conn, tx, [u.kp], { commitment: "confirmed" });
          await this.landed(u, "arb", sig);
          const moved = await this.tokenChanges(sig, [this.a.ziranAccountOf(u.kp.publicKey), this.quoteAcct(u, dear.q)]);
          // Both legs in SOL (ZIRAN/SOL against the outside pool): the wrapped SOL moved by what
          // was wrapped, less what went in, plus what came back.
          const quoteBack = moved ? moved[1] + (cheap.q === dear.q ? quoteIn - wrap : BigInt(0)) : null;
          const ins = "INSERT INTO trades (at, user, window, sell, sol, ziran, sig, pool) VALUES (?,?,?,?,?,?,?,?)";
          this.store.run(ins, now, u.id, d.window, 0, quoteIn.toString(), moved ? (moved[0] + ziranSell).toString() : null, sig, cheap.k);
          this.store.run(ins, now, u.id, d.window, 1, quoteBack === null ? null : quoteBack.toString(), ziranSell.toString(), sig, dear.k);
          const usdOut = quoteBack !== null ? (Number(quoteBack) / UNIT[dear.q]) * dear.view.quoteUsd : plan.usdOut;
          this.store.run("INSERT INTO arbs (at, user, window, buy_pool, usd_in, usd_out, gap, sig, sell_pool) VALUES (?,?,?,?,?,?,?,?,?)", now, u.id, d.window, cheap.k, usdIn, usdOut, plan.gap, sig, dear.k);
          this.counts.arbs++;
          const label = (ps: PoolState) => (ps.k === "out" ? "the outside ZIRAN/SOL" : `ZIRAN/${ps.q.toUpperCase()}`);
          record(true, `pools ${(plan.gap * 100).toFixed(1)}% apart: bought in ${label(cheap)} for $${usdIn.toFixed(2)}, sold in ${label(dear)} for $${usdOut.toFixed(2)}`);
          return;
        }
        case "oswap": {
          // 47D: an outside trader, in the outside pool only - leaning against the price as
          // the other traders do, shifted by its buy bias; it buys first if it holds no ZIRAN.
          const t = this.scenario.types[u.type];
          const ps = (await this.market()).out;
          if (!ps) {
            record(false, "no outside pool yet");
            return;
          }
          const r = this.rng.fork(`oswap-${u.id}-${now}-${this.counts.swaps}`);
          const ziran = await this.ziranOf(u);
          const have = await this.quoteSpendable(u, "sol");
          let buy = r.chance(outsideBuyChance(t.buyBias ?? 0.5, ps.view.quote / ps.view.ziran, this.avg.out ?? 0));
          if (!buy && ziran === BigInt(0)) buy = true;
          if (buy && have <= BigInt(0)) {
            if (ziran === BigInt(0)) {
              record(false, "nothing to trade with - waits for a top-up");
              return;
            }
            buy = false;
          }
          const [lo, hi] = t.swapPoolShare ?? [0.005, 0.03];
          const share = lo + r.next() * (hi - lo);
          const sized = BigInt(Math.floor(Number(buy ? ps.quote : ps.ziran) * share));
          const most = buy ? have : ziran;
          const amount = sized < most ? sized : most;
          if (amount <= BigInt(0)) {
            record(false, "too small to trade");
            return;
          }
          await this.tradedSwap(u, ps, amount, !buy, d.window, now);
          this.counts.swaps++;
          this.counts.outsideSwaps++;
          record(true, buy ? `bought with ${Number(amount) / UNIT.sol} SOL in the outside ZIRAN/SOL` : `sold ${Number(amount) / 1e9} ZIRAN in the outside ZIRAN/SOL`);
          return;
        }
        case "oliquidity": {
          await this.outsideDeposit(u, d.window, now, record);
          return;
        }
        case "liquidity": {
          const ps = (await this.market()).sol;
          if (!ps) {
            record(false, "ZIRAN/SOL pool not open yet");
            return;
          }
          const { delta, sol } = await this.addLiquidity(u, ps, d.window, now);
          u.lpDone = true;
          u.lpWindow = d.window; // (kept, so a restart doesn't add it again and a leaving whale can take it out)
          this.store.run("UPDATE users SET lp_window = ? WHERE id = ?", d.window, u.id);
          if (u.blessedWindow !== null && delta !== null) {
            u.ziran += delta;
            d.exact = true;
          }
          this.counts.liquidity++;
          record(true, `added liquidity (${sol.toFixed(3)} SOL worth)`);
          return;
        }
        case "pair": {
          // 12R: a small provider pairs half of the ZIRAN it holds free with SOL in ZIRAN/SOL.
          const cfgP = this.scenario.minerPairs;
          const ps = (await this.market()).sol;
          if (!ps || !cfgP) return;
          const ziran = await this.ziranOf(u);
          const free = ziran > u.toSell ? ziran - u.toSell : BigInt(0);
          const spendable = await this.quoteSpendable(u, "sol");
          const want = pairAmounts(Number(free) / 1e9, Number(spendable) / LAMPORTS_PER_SOL, ps.view);
          if (want.sol < cfgP.minSol) return; // not worth it yet (or too little SOL): tries again another window
          const pl: any = await this.p.amm.account.pool.fetch(ps.pool);
          const [ziranR, solR, lpSupply] = [BigInt(pl.ziranReserve.toString()), BigInt(pl.quoteReserve.toString()), BigInt(pl.lpSupply.toString())];
          const maxZiran = BigInt(Math.floor(want.ziran * 1e9));
          const maxSol = BigInt(Math.floor(want.sol * LAMPORTS_PER_SOL));
          const byZiran = (maxZiran * lpSupply) / ziranR;
          const bySol = (maxSol * lpSupply) / solR;
          const lp = ((byZiran < bySol ? byZiran : bySol) * BigInt(98)) / BigInt(100); // less 2% for rounding and a moving pool
          if (lp <= BigInt(0)) return;
          const wsol = this.quoteAcct(u, "sol");
          const lpMint = this.a.poolAcct("lp_mint", ps.pool);
          const tx = new Transaction().add(ataIx(u.kp.publicKey, u.kp.publicKey, NATIVE_MINT), ataIx(u.kp.publicKey, u.kp.publicKey, lpMint));
          const held = await this.tokenBal(wsol);
          if (held < maxSol) tx.add(SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: wsol, lamports: Number(maxSol - held) }), syncNative(wsol));
          tx.add(await this.p.amm.methods.addLiquidity(new anchor.BN(lp.toString()), new anchor.BN(maxZiran.toString()), new anchor.BN(maxSol.toString())).accounts({
            user: u.kp.publicKey, config: this.a.ammConfig, pool: ps.pool, ziranVault: this.a.poolAcct("ziran_vault", ps.pool),
            quoteVault: this.a.poolAcct("quote_vault", ps.pool), lpMint, userZiran: this.a.ziranAccountOf(u.kp.publicKey),
            userQuote: wsol, userLp: anchor.utils.token.associatedAddress({ mint: lpMint, owner: u.kp.publicKey }), tokenProgram: TOKEN_PROGRAM_ID,
          }).instruction());
          const sig = await sendAndConfirmTransaction(this.conn, tx, [u.kp], { commitment: "confirmed" });
          await this.landed(u, "pair", sig);
          const deposited = await this.tokenChanges(sig, [this.a.ziranAccountOf(u.kp.publicKey), wsol]);
          if (deposited) {
            u.ziran += deposited[0];
            d.exact = true;
          }
          u.lpWindow = d.window;
          this.store.run("UPDATE users SET lp_window = ? WHERE id = ?", d.window, u.id);
          this.store.run("INSERT INTO lp_moves VALUES (?,?,?,?,?,?)", now, u.id, d.window, 0, deposited ? (-deposited[0]).toString() : null, sig);
          this.counts.pairs++;
          record(true, `paired ${deposited ? Number(-deposited[0]) / 1e9 : want.ziran} ZIRAN with about ${want.sol.toFixed(4)} SOL in ZIRAN/SOL`);
          return;
        }
        case "withdraw": {
          // 12R, 12S: takes all of its liquidity out of ZIRAN/SOL (the SOL stays wrapped).
          const ps = (await this.market()).sol;
          if (!ps) return;
          const lpMint = this.a.poolAcct("lp_mint", ps.pool);
          const userLp = anchor.utils.token.associatedAddress({ mint: lpMint, owner: u.kp.publicKey });
          const lp = await this.tokenBal(userLp);
          const out = () => {
            u.lpOut = true;
            this.store.run("UPDATE users SET lp_out = 1 WHERE id = ?", u.id);
          };
          if (lp <= BigInt(0)) {
            out();
            return;
          }
          const wsol = this.quoteAcct(u, "sol");
          const sig = await sendAndConfirmTransaction(this.conn, new Transaction().add(
            ataIx(u.kp.publicKey, u.kp.publicKey, NATIVE_MINT), ataIx(u.kp.publicKey, u.kp.publicKey, this.a.ziranMint),
            await this.p.amm.methods.removeLiquidity(new anchor.BN(lp.toString()), new anchor.BN(0), new anchor.BN(0)).accounts({
              user: u.kp.publicKey, pool: ps.pool, ziranVault: this.a.poolAcct("ziran_vault", ps.pool), quoteVault: this.a.poolAcct("quote_vault", ps.pool),
              lpMint, userLp, userZiran: this.a.ziranAccountOf(u.kp.publicKey), userQuote: wsol, tokenProgram: TOKEN_PROGRAM_ID,
            }).instruction(),
          ), [u.kp], { commitment: "confirmed" });
          await this.landed(u, "withdraw", sig);
          const back = await this.tokenChanges(sig, [this.a.ziranAccountOf(u.kp.publicKey), wsol]);
          if (u.blessedWindow !== null && back) {
            u.ziran += back[0];
            d.exact = true;
          }
          out();
          this.store.run("INSERT INTO lp_moves VALUES (?,?,?,?,?,?)", now, u.id, d.window, 1, back ? back[0].toString() : null, sig);
          this.counts.withdrawals++;
          record(true, `took its liquidity out of ZIRAN/SOL${back ? `: ${Number(back[0]) / 1e9} ZIRAN and ${Number(back[1]) / LAMPORTS_PER_SOL} SOL back` : ""}`);
          return;
        }
        case "vote":
          await this.vote(u, now, record);
          return;
        case "propose":
          await this.propose(u, record);
          return;
      }
    } catch (e: any) {
      this.counts.refused++;
      record(false, errorCode(e));
      // A transaction that was refused, or ran and failed, moved none of the user's ZIRAN: no
      // need to read its balance again - and reading it again would take in any reward that
      // landed meanwhile without booking it. (Found in piece 3: a pairing failed while its
      // window was being paid, and that user's reward was never counted.) A whale's
      // deposit is two transactions, so its first may have landed: that one is re-read.
      const msg = String(e?.message ?? e);
      if (d.kind !== "liquidity" && (e?.name === "SendTransactionError" || !!e?.error?.errorCode || /resulted in an error|imulation failed|custom program error/.test(msg))) d.exact = true;
    }
  }

  /** Sends one instruction with the USER as fee payer, as a real user's wallet would -
   *  a transaction only counts as a mining attempt if the blessed wallet paid for it
   *  (EEEEE). (Anchor's .rpc() would make the simulator's own wallet pay.) */
  private userSends(u: User, ix: TransactionInstruction): Promise<string> {
    return sendAndConfirmTransaction(this.conn, new Transaction().add(ix), [u.kp], { commitment: "confirmed" });
  }

  /** Records a transaction the user paid for, with the slot it landed in. */
  private async landed(u: User, kind: string, sig: string): Promise<number> {
    let slot: number | null = null;
    for (let k = 0; k < 20 && slot === null; k++) {
      slot = (await this.conn.getSignatureStatuses([sig])).value[0]?.slot ?? null;
      if (slot === null) await sleep(250);
    }
    this.store.run("INSERT INTO txs (user, kind, sig, slot, at) VALUES (?,?,?,?,?)", u.id, kind, sig, slot ?? -1, Date.now() / 1000);
    this.spend(u, TX_FEE + (kind === "attempt" ? ATTEMPT_LAMPORTS : BigInt(0)));
    return slot ?? -1;
  }

  /** 12G: what a user has spent so far - its gift, accelerations and fees (kept across a
   *  restart for the users whose selling depends on it). */
  private spend(u: User, lamports: bigint) {
    u.spent += lamports;
    // (Kept too for heavy users and splitters: 12V compares what each has spent.)
    if (u.coversCosts || u.type === "heavy" || u.type === "splitter") this.store.run("UPDATE users SET spent = ? WHERE id = ?", u.spent.toString(), u.id);
  }

  /** The ZIRAN a user means to sell and hasn't yet. */
  private setAside(u: User, ziran: bigint) {
    u.toSell = ziran > BigInt(0) ? ziran : BigInt(0);
    this.store.run("UPDATE users SET to_sell = ? WHERE id = ?", u.toSell.toString(), u.id);
  }

  /** 12G: the least a "cover my costs" seller bothers to sell for, in lamports. */
  private get coverMin(): bigint {
    return BigInt(Math.round((this.scenario.coverMinSol ?? 0.01) * LAMPORTS_PER_SOL));
  }

  /** Once window `k` has closed: each user's transactions in it, by the protocol's rule -
   *  49A: at most MAX_ATTEMPTS_PER_WINDOW of them count (the rest are `over_cap`). */
  private countWindow(k: number, openedAtSlot: number, closedAtSlot: number) {
    const rows = this.store.all(
      `SELECT t.user, MIN(COUNT(*), ${MAX_ATTEMPTS_PER_WINDOW}) counted, MAX(COUNT(*) - ${MAX_ATTEMPTS_PER_WINDOW}, 0) over_cap, SUM(t.kind = 'attempt') deliberate FROM txs t JOIN users u ON u.id = t.user
       WHERE t.kind != 'bless' AND u.blessed_slot IS NOT NULL AND t.slot > u.blessed_slot AND t.slot > ? AND t.slot < ?
       GROUP BY t.user`, openedAtSlot, closedAtSlot);
    for (const r of rows) this.store.run("INSERT OR REPLACE INTO window_tx (user, window, counted, deliberate, over_cap) VALUES (?,?,?,?,?)", r.user, k, r.counted, r.deliberate, r.over_cap);
    this.store.set("countedUpTo", k);
  }

  private async ziranOf(u: User): Promise<bigint> {
    const info = await this.conn.getAccountInfo(this.a.ziranAccountOf(u.kp.publicKey), "confirmed");
    return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
  }

  /** A swap, recorded with what actually moved: a buy's quote token in and ZIRAN received,
   *  a sell's ZIRAN in and quote token received (a sale's SOL stays wrapped in the user's
   *  account). Read from the swap transaction's own token balance changes, so nothing else
   *  landing at the same time (a reward payout, another action) can blur it. Returns the
   *  change in the user's ZIRAN, or null if the transaction's record couldn't be read. */
  private async tradedSwap(u: User, ps: PoolState, amount: bigint, sell: boolean, window: number, now: number): Promise<{ ziranDelta: bigint; quote: bigint } | null> {
    const sig = await sendAndConfirmTransaction(this.conn, new Transaction().add(...(await this.swapIxs(u, ps, amount, sell))), [u.kp], { commitment: "confirmed" });
    await this.landed(u, "swap", sig);
    const moved = await this.tokenChanges(sig, [this.a.ziranAccountOf(u.kp.publicKey), this.quoteAcct(u, ps.q)]);
    const ins = "INSERT INTO trades (at, user, window, sell, sol, ziran, sig, pool) VALUES (?,?,?,?,?,?,?,?)";
    if (!moved) {
      // The swap landed but its record couldn't be read in time: keep it, amounts unknown.
      this.log(`swap ${sig} by user ${u.id}: couldn't read its amounts - recorded without them`);
      this.store.run(ins, now, u.id, window, sell ? 1 : 0, null, null, sig, ps.k);
      return null;
    }
    const [ziranDelta, quoteDelta] = moved;
    const ziranMoved = sell ? -ziranDelta : ziranDelta;
    const quoteMoved = sell ? quoteDelta : amount;
    this.store.run(ins, now, u.id, window, sell ? 1 : 0, quoteMoved.toString(), ziranMoved.toString(), sig, ps.k);
    return { ziranDelta, quote: quoteMoved };
  }

  /** How much each token account's balance changed in one transaction (post - pre), or
   *  null if the transaction's record can't be read within about 30 seconds. Never throws:
   *  measuring must not break the action it measures. */
  private async tokenChanges(sig: string, accounts: PublicKey[]): Promise<bigint[] | null> {
    let tx: any = null;
    for (let k = 0; k < 60 && !tx?.meta; k++) {
      try {
        tx = await this.conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      } catch {
        tx = null;
      }
      if (!tx?.meta) await sleep(500);
    }
    if (!tx?.meta) return null;
    const keys = tx.transaction.message.getAccountKeys().staticAccountKeys.map((k: PublicKey) => k.toBase58());
    const bal = (list: any[], i: number) => BigInt(list.find((b: any) => b.accountIndex === i)?.uiTokenAmount.amount ?? "0");
    return accounts.map((acc) => {
      const i = keys.indexOf(acc.toBase58());
      return i < 0 ? BigInt(0) : bal(tx.meta.postTokenBalances ?? [], i) - bal(tx.meta.preTokenBalances ?? [], i);
    });
  }

  /** The instructions for one swap in a pool: `amount` of ZIRAN (sell) or of the quote token
   *  (buy). A SOL buy spends the user's wrapped SOL first and wraps only what's missing. */
  private async swapIxs(u: User, ps: PoolState, amount: bigint, sell: boolean, minOut = BigInt(0), openAccounts = true): Promise<TransactionInstruction[]> {
    const quote = this.quoteAcct(u, ps.q);
    const ziranAcct = this.a.ziranAccountOf(u.kp.publicKey);
    const ixs: TransactionInstruction[] = openAccounts ? [ataIx(u.kp.publicKey, u.kp.publicKey, ps.quoteMint), ataIx(u.kp.publicKey, u.kp.publicKey, this.a.ziranMint)] : [];
    if (!sell && ps.q === "sol") {
      const held = await this.tokenBal(quote);
      if (held < amount) {
        ixs.push(SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: quote, lamports: Number(amount - held) }));
        ixs.push(syncNative(quote));
      }
    }
    if (ps.k === "out") {
      // 47A: the outside DEX - ZIRAN in when selling; its sides by address order.
      const xToY = sell ? !!ps.ziranIsX : !ps.ziranIsX;
      const [userX, userY] = ps.ziranIsX ? [ziranAcct, quote] : [quote, ziranAcct];
      ixs.push(await this.p.outside.methods.swap(new anchor.BN(amount.toString()), new anchor.BN(minOut.toString()), xToY).accounts({
        user: u.kp.publicKey, pool: ps.pool, vaultX: this.a.outsideAcct("vault_x", ps.pool), vaultY: this.a.outsideAcct("vault_y", ps.pool),
        userX, userY, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction());
      return ixs;
    }
    ixs.push(await this.p.amm.methods.swap(new anchor.BN(amount.toString()), new anchor.BN(minOut.toString()), sell).accounts({
      user: u.kp.publicKey, config: this.a.ammConfig, pool: ps.pool, ziranVault: this.a.poolAcct("ziran_vault", ps.pool),
      quoteVault: this.a.poolAcct("quote_vault", ps.pool), lpMint: this.a.poolAcct("lp_mint", ps.pool), protocolLp: this.a.poolAcct("protocol_lp", ps.pool),
      userSource: sell ? ziranAcct : quote, userDestination: sell ? quote : ziranAcct,
      tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction());
    return ixs;
  }

  /** 47B/47C: an outside provider's one deposit. Once the protocol's ZIRAN/SOL pool holds its
   *  size (`lpAtSol`, by its place among the providers), it brings `lpShare` of that pool's
   *  SOL twice over - money from outside, sent by the simulator's wallet: half buys ZIRAN in
   *  the protocol's ZIRAN/SOL pool (a real purchase, recorded as a trade), and that ZIRAN with
   *  the SOL that matches it goes into the outside pool - which the first provider makes, at
   *  the protocol pool's price after its purchase; later ones add at the outside pool's own. */
  private async outsideDeposit(u: User, window: number, now: number, record: (ok: boolean, detail?: string) => void) {
    const o = this.scenario.outside!;
    if (u.lpWindow !== null) return; // deposited already (one deposit each)
    const m = await this.market();
    if (!m.sol) return; // the protocol's pool isn't open yet
    const place = this.users.filter((x) => x.type === "outsideLp" && x.id < u.id).length;
    const size = o.lpAtSol[Math.min(place, o.lpAtSol.length - 1)];
    if (m.sol.view.quote < size) return; // waits for the protocol's pool to grow
    const r = this.rng.fork(`olp-${u.id}`);
    const side = BigInt(Math.floor(Number(m.sol.quote) * (o.lpShare[0] + r.next() * (o.lpShare[1] - o.lpShare[0]))));
    if (side <= BigInt(0)) return;
    // The outside money: both halves, plus room for fees and accounts.
    await sendAndConfirmTransaction(this.conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: u.kp.publicKey, lamports: Number(side * BigInt(2)) + LAMPORTS_PER_SOL / 2 })
    ), [this.payer], { commitment: "confirmed" });
    await this.tradedSwap(u, m.sol, side, false, window, now);
    this.counts.swaps++;
    const ziran = await this.ziranOf(u);
    if (ziran <= BigInt(0)) {
      record(false, "its purchase brought no ZIRAN");
      return;
    }
    const [x, y] = this.outsideMints();
    const pool = this.a.outsidePool(x, y);
    const [vaultX, vaultY, lpMint] = [this.a.outsideAcct("vault_x", pool), this.a.outsideAcct("vault_y", pool), this.a.outsideAcct("lp_mint", pool)];
    const ziranIsX = x.equals(this.a.ziranMint);
    const wsol = this.quoteAcct(u, "sol");
    const tx = new Transaction();
    const exists = !!(await this.p.outside.account.pool.fetchNullable(pool));
    if (!exists) {
      tx.add(await this.p.outside.methods.createPool().accounts({
        payer: u.kp.publicKey, mintX: x, mintY: y, pool, vaultX, vaultY, lpMint, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      }).instruction());
    }
    // How much SOL goes with its ZIRAN: at the protocol pool's price now (a new pool), or the outside pool's own.
    const after = await this.market();
    const ref = exists && after.out ? after.out : after.sol!;
    let sol = (ziran * ref.quote) / ref.ziran;
    if (sol > side) sol = side;
    const ziranIn = exists ? ziran : (sol * ref.ziran) / ref.quote;
    tx.add(ataIx(u.kp.publicKey, u.kp.publicKey, NATIVE_MINT), ataIx(u.kp.publicKey, u.kp.publicKey, lpMint));
    const held = await this.tokenBal(wsol);
    if (held < sol) tx.add(SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: wsol, lamports: Number(sol - held) }), syncNative(wsol));
    const [maxX, maxY] = ziranIsX ? [ziranIn, sol] : [sol, ziranIn];
    const [userX, userY] = ziranIsX ? [this.a.ziranAccountOf(u.kp.publicKey), wsol] : [wsol, this.a.ziranAccountOf(u.kp.publicKey)];
    tx.add(await this.p.outside.methods.addLiquidity(new anchor.BN(maxX.toString()), new anchor.BN(maxY.toString()), new anchor.BN(1)).accounts({
      user: u.kp.publicKey, pool, vaultX, vaultY, lpMint, userX, userY, userLp: anchor.utils.token.associatedAddress({ mint: lpMint, owner: u.kp.publicKey }), tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction());
    const sig = await sendAndConfirmTransaction(this.conn, tx, [u.kp], { commitment: "confirmed" });
    await this.landed(u, "oliquidity", sig);
    // What went in, read from the pool's own vaults (the SOL was wrapped in the same transaction).
    const moved = await this.tokenChanges(sig, [ziranIsX ? vaultX : vaultY, ziranIsX ? vaultY : vaultX, anchor.utils.token.associatedAddress({ mint: lpMint, owner: u.kp.publicKey })]);
    u.lpDone = true;
    u.lpWindow = window;
    this.store.run("UPDATE users SET lp_window = ? WHERE id = ?", window, u.id);
    this.store.run("INSERT INTO outside_lp VALUES (?,?,?,?,?,?,?,?)", now, u.id, window, moved ? moved[0].toString() : null, moved ? moved[1].toString() : null, moved ? moved[2].toString() : null, exists ? 0 : 1, sig);
    this.counts.outsideDeposits++;
    record(true, `${exists ? "added to" : "made"} the outside ZIRAN/SOL pool: ${Number(ziranIn) / 1e9} ZIRAN with ${Number(sol) / UNIT.sol} SOL (its ZIRAN bought in the protocol's ZIRAN/SOL first)`);
  }

  /** A whale joins the ZIRAN/SOL pool as an outside LP: buys ZIRAN with half, deposits it with
   *  the other half. TTTTTTTT: the buy is capped at the top of the whale's swap share of
   *  the pool's SOL, so a small pool isn't swamped. Returns the change in the whale's ZIRAN
   *  (null if a transaction's record couldn't be read) and the SOL worth added. */
  private async addLiquidity(u: User, ps: PoolState, window: number, now: number): Promise<{ delta: bigint | null; sol: number }> {
    const t = this.scenario.types[u.type];
    const wanted = BigInt(Math.floor((t.liquiditySol! / 2) * LAMPORTS_PER_SOL));
    const cap = BigInt(Math.floor(Number(ps.quote) * (t.swapPoolShare?.[1] ?? 0.15)));
    const half = wanted < cap ? wanted : cap;
    const bought = await this.tradedSwap(u, ps, half, false, window, now);
    const pool = ps.pool;
    const pl: any = await this.p.amm.account.pool.fetch(pool);
    const ziran = await this.ziranOf(u);
    const ziranR = BigInt(pl.ziranReserve.toString());
    const solR = BigInt(pl.quoteReserve.toString());
    const lpSupply = BigInt(pl.lpSupply.toString());
    // LP for the smaller side, less 2% for rounding; both sides capped at what we have.
    const byZiran = (ziran * lpSupply) / ziranR;
    const bySol = (half * lpSupply) / solR;
    const lp = ((byZiran < bySol ? byZiran : bySol) * BigInt(98)) / BigInt(100);
    const wsol = this.quoteAcct(u, "sol");
    const lpMint = this.a.poolAcct("lp_mint", pool);
    const userLp = anchor.utils.token.associatedAddress({ mint: lpMint, owner: u.kp.publicKey });
    const tx = new Transaction().add(
      ataIx(u.kp.publicKey, u.kp.publicKey, lpMint),
      SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: wsol, lamports: Number(half) }),
      syncNative(wsol),
      await this.p.amm.methods.addLiquidity(new anchor.BN(lp.toString()), new anchor.BN(ziran.toString()), new anchor.BN(half.toString())).accounts({
        user: u.kp.publicKey, config: this.a.ammConfig, pool, ziranVault: this.a.poolAcct("ziran_vault", pool),
        quoteVault: this.a.poolAcct("quote_vault", pool), lpMint, userZiran: this.a.ziranAccountOf(u.kp.publicKey),
        userQuote: wsol, userLp, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction()
    );
    const sig = await sendAndConfirmTransaction(this.conn, tx, [u.kp], { commitment: "confirmed" });
    await this.landed(u, "liquidity", sig);
    const deposited = await this.tokenChanges(sig, [this.a.ziranAccountOf(u.kp.publicKey)]);
    return { delta: bought !== null && deposited ? bought.ziranDelta + deposited[0] : null, sol: (Number(half) * 2) / LAMPORTS_PER_SOL };
  }

  private gov(...seeds: Buffer[]) {
    return PublicKey.findProgramAddressSync(seeds, this.p.governance.programId)[0];
  }

  /** Votes on every open proposal it hasn't voted on (70% for). */
  /** Proposals the simulated voters are holding their votes on (said once each in the log). */
  private readonly heldVotes = new Set<number>();

  private async vote(u: User, now: number, record: (ok: boolean, d?: string) => void) {
    for (const x of await this.p.governance.account.proposal.all()) {
      const pr: any = x.account;
      if (pr.votingEndsAt.toNumber() <= now || !("voting" in pr.status)) continue;
      const id = pr.id.toNumber();
      const voteRecord = this.gov(Buffer.from("vote"), u64(id), u.kp.publicKey.toBuffer());
      if (await this.conn.getAccountInfo(voteRecord, "confirmed")) continue;
      // The person running the simulation votes first (10P): while their wallet
      // (ZIRAN_MY_WALLET) could still vote on this proposal and hasn't, simulated voters hold
      // theirs - until the last tenth of the voting period, when they vote regardless.
      const mine = myWallet();
      if (mine) {
        const me = new PublicKey(mine);
        const blessing: any = await this.p.mining.account.blessingRecord.fetchNullable(this.a.blessing(me));
        const receipt = await this.conn.getAccountInfo(this.gov(Buffer.from("vote"), u64(id), me.toBuffer()), "confirmed");
        const stand = standing(mine, blessing ? Number(blessing.blessedAtSlot.toString()) : null, Number(pr.createdSlot.toString()), !!receipt);
        if (holdVote({ createdAt: pr.createdAt.toNumber(), votingEndsAt: pr.votingEndsAt.toNumber() }, now, stand)) {
          if (!this.heldVotes.has(id)) {
            this.heldVotes.add(id);
            this.log(`proposal ${id}: simulated voters hold their votes until the operator's wallet has voted, or the last tenth of the voting period`);
          }
          continue;
        }
      }
      const yes = this.rng.fork(`vote-${u.id}-${id}`).chance(0.7);
      const voteSig = await this.userSends(u, await this.p.governance.methods.castVote(new anchor.BN(id), yes).accounts({
        voter: u.kp.publicKey, blessingRecord: this.a.blessing(u.kp.publicKey), proposal: x.publicKey, voteRecord, systemProgram: SystemProgram.programId,
      }).instruction());
      await this.landed(u, "vote", voteSig);
      this.counts.votes++;
      record(true, `voted ${yes ? "for" : "against"} proposal ${id}`);
    }
  }

  /** Proposes a small AMM fee change (Claude's call: the only kind simulated voters propose). */
  private async propose(u: User, record: (ok: boolean, d?: string) => void) {
    const fee = (await this.p.amm.account.ammConfig.fetch(this.a.ammConfig)).feeBps as number;
    const r = this.rng.fork(`propose-${u.id}-${fee}`);
    const value = Math.min(AMM_FEE_BOUNDS[1], Math.max(AMM_FEE_BOUNDS[0], fee + (r.chance(0.5) ? 5 : -5)));
    if (value === fee) return;
    const govConfig = this.gov(Buffer.from("governance"));
    const id = (await this.p.governance.account.governanceConfig.fetch(govConfig)).nextProposalId.toNumber();
    const proposeSig = await this.userSends(u, await this.p.governance.methods.createProposal(new anchor.BN(id), 0, new anchor.BN(value)).accounts({
      proposer: u.kp.publicKey, blessingRecord: this.a.blessing(u.kp.publicKey), miningConfig: this.a.config, config: govConfig,
      proposal: this.gov(Buffer.from("proposal"), u64(id)), proposerState: this.gov(Buffer.from("proposer"), u.kp.publicKey.toBuffer()),
      systemProgram: SystemProgram.programId,
    }).instruction());
    await this.landed(u, "propose", proposeSig);
    this.counts.proposals++;
    // Voters respond to a new proposal soon after it appears (not only on their next turn).
    const { now } = await chainClock(this.conn);
    const rv = this.rng.fork(`respond-${id}`);
    for (const v of this.users) {
      if (this.scenario.types[v.type].votes && v.blessedWindow !== null) {
        this.due.push({ at: now + 1 + rv.int(0, 8), user: v.id, kind: "vote", window: this.plannedWindow });
      }
    }
    record(true, `proposed AMM fee ${fee} -> ${value} bps (proposal ${id})`);
  }

  // ---- rewards and checks (TTTTTTT) --------------------------------------------------

  private async onSettled(i: number) {
    for (let k = this.lastSettledSeen + 1; k <= i; k++) {
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(k));
      if (w && w.blessingsUsed > w.blessingSlots) {
        this.violation(3, `window ${k} took ${w.blessingsUsed} blessings with only ${w.blessingSlots} slots`);
      }
    }
    this.lastSettledSeen = i;
  }

  /** Rewards: any rise in a blessed user's ZIRAN that isn't its own doing is a reward for
   *  the window being paid (payouts run one window at a time, 18 minutes apart at 10x). */
  private async trackIncome(now: number) {
    const blessed = this.users.filter((u) => u.blessedWindow !== null && !u.busy);
    for (let i = 0; i < blessed.length; i += 100) {
      const batch = blessed.slice(i, i + 100);
      // Which window is being paid, read right before the balances: read once at the top
      // of a long tick, a window could start paying before the balances were looked at,
      // and its rewards were booked to the window before it (a false check-1 alarm).
      await this.refreshPayWindow();
      // Wait until the window being paid has been counted (check 1 needs its numbers).
      if (Number(this.store.get("countedUpTo") ?? "-1") < this.payWindow) return;
      const infos = await this.conn.getMultipleAccountsInfo(batch.map((u) => this.a.ziranAccountOf(u.kp.publicKey)), "confirmed");
      batch.forEach((u, k) => {
        if (u.busy) return; // an action started meanwhile
        const info = infos[k];
        const bal = info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
        if (bal > u.ziran) {
          const win = this.payWindow;
          const gained = bal - u.ziran;
          const got = this.store.all("SELECT counted FROM window_tx WHERE user = ? AND window = ?", u.id, win)[0]?.counted ?? 0;
          if (got < 1) this.violation(1, `user ${u.id} received ${gained} ZIRAN units for window ${win} without a successful transaction in it`);
          const before = this.store.all("SELECT COUNT(*) n FROM income WHERE user = ? AND window = ?", u.id, win)[0].n;
          if (before > 0) this.violation(2, `user ${u.id} was paid a second time for window ${win}`);
          this.store.run("INSERT INTO income VALUES (?,?,?,?)", u.id, win, gained.toString(), now);
          // SSSSSSSS: this user's habit - set aside its share of the reward to sell.
          if (u.sellShare > 0) {
            u.toSell += u.sellShare === 1 ? gained : (gained * BigInt(Math.round(u.sellShare * 1000))) / BigInt(1000);
            this.store.run("UPDATE users SET to_sell = ? WHERE id = ?", u.toSell.toString(), u.id);
          } else if (u.coversCosts && u.spent - u.recovered >= this.coverMin) {
            // 12G: still owed its costs - the reward is there to sell from; the sale takes only what's needed.
            this.setAside(u, u.toSell + gained);
          }
        }
        u.ziran = bal;
      });
    }
  }

  /** The window whose rewards are being paid now (or were paid last), from the chain. */
  private async refreshPayWindow() {
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const settled = Number(cfg.windowsSettled);
    this.payWindow = Math.max(this.payWindow, settled - 1);
    for (let k = settled; k < cfg.nextWindowIndex.toNumber(); k++) {
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(k));
      if (w && "distributing" in w.status) this.payWindow = Math.max(this.payWindow, k);
    }
  }

  private async restoreAccelerationTotals() {
    // On resume: what the users paid for accelerations (the chain's price, 40A).
    let total = BigInt(0);
    for (const u of this.users) total += accelerationsCost(u.accelerations, this.accelPrice);
    this.paidByUsers.acceleration = total;
    for (const u of this.users) if (u.blessedWindow !== null) u.ziran = await this.ziranOf(u);
  }

  /** Check 4: the protocol's blessing and acceleration totals equal what the simulated users
   *  paid plus what wallets the simulator doesn't run paid (12L: the dev's own practice
   *  wallets bless and accelerate too, and the protocol is right to take their gifts).
   *  Checked when nothing is in flight. When the totals differ, the others' share is
   *  counted again from the chain's blessing records - always with a count taken AFTER
   *  the difference first showed (at most one count a minute, so the verdict can wait up to
   *  a minute) - and what's still unexplained then alerts once it has been seen twice
   *  running. (Found in piece 3's first run: a count from before a practice wallet's
   *  acceleration, less than a minute old, was trusted, and the acceleration alerted.) */
  private async checkGifts(cfg: any) {
    if (this.inFlight > 0) return;
    const gap = (c: any) => ({
      blessing: giftsUnexplained(BigInt(c.blessingLamportsCollected.toString()), this.paidByUsers.blessing, this.paidByOthers.blessing),
      accel: giftsUnexplained(BigInt(c.accelerationLamportsCollected.toString()), this.paidByUsers.acceleration, this.paidByOthers.acceleration),
    });
    const keyOf = (c: any) => `${c.blessingLamportsCollected}/${c.accelerationLamportsCollected}/${this.paidByUsers.blessing}/${this.paidByUsers.acceleration}`;
    let g = gap(cfg);
    if (g.blessing === BigInt(0) && g.accel === BigInt(0)) {
      this.giftsSeen = null;
      return;
    }
    // A difference with these totals: when was it first seen?
    if (this.giftsSeen?.key !== keyOf(cfg)) this.giftsSeen = { key: keyOf(cfg), at: Date.now(), times: 0 };
    if (this.othersReadAt < this.giftsSeen.at) {
      if (Date.now() - this.othersReadAt < 60_000) return; // the next count is due within the minute: no verdict before it
      const others = { blessing: BigInt(0), acceleration: BigInt(0), wallets: 0 };
      for (const r of await this.p.mining.account.blessingRecord.all()) {
        const rec: any = r.account;
        if (this.pubkeys.has(rec.wallet.toBase58())) continue;
        others.wallets++;
        others.blessing += BLESSING_LAMPORTS;
        others.acceleration += accelerationsCost(Number(rec.accelerations), this.accelPrice);
      }
      if (others.wallets !== this.paidByOthers.wallets) this.log(`${others.wallets} blessed wallet(s) the simulator doesn't run: their gifts and accelerations are left out of check 4, their facts out of check 5`);
      this.paidByOthers = others;
      this.othersReadAt = Date.now();
      // Read the totals again, after the records: one of those wallets may have paid in between.
      cfg = await this.p.mining.account.protocolConfig.fetch(this.a.config);
      if (this.inFlight > 0) return;
      g = gap(cfg);
      if (g.blessing === BigInt(0) && g.accel === BigInt(0)) {
        this.giftsSeen = null;
        return;
      }
      // Still unexplained, against a count taken just now: it must show once more to alert.
      this.giftsSeen = { key: keyOf(cfg), at: Date.now(), times: 0 };
      this.othersReadAt = Date.now();
      return;
    }
    if (++this.giftsSeen.times < 2) return;
    const blessing = BigInt(cfg.blessingLamportsCollected.toString());
    const accel = BigInt(cfg.accelerationLamportsCollected.toString());
    const others = (x: bigint) => (this.paidByOthers.wallets ? `, wallets the simulator doesn't run paid ${x}` : "");
    if (g.blessing !== BigInt(0)) this.violation(4, `blessing gifts: the protocol recorded ${blessing} lamports, the users paid ${this.paidByUsers.blessing}${others(this.paidByOthers.blessing)}`);
    if (g.accel !== BigInt(0)) this.violation(4, `accelerations: the protocol recorded ${accel} lamports, the users paid ${this.paidByUsers.acceleration}${others(this.paidByOthers.acceleration)}`);
  }

  /** Check 5 (5f-ii-a follow-up, decision B): once a window's voting has closed, every
   *  user transaction that counts by the protocol's rule must be a confirmed fact (only
   *  simulated users bless on a simulation chain, so the numbers must match exactly). A
   *  miss records each uncovered transaction's evidence right away - did the indexer
   *  report it, how many keepers voted, is it still on the chain - and alerts. */
  private async checkFacts(slot: number) {
    let k = Number(this.store.get("factsCheckedUpTo") ?? "-1");
    const counted = Number(this.store.get("countedUpTo") ?? "-1");
    while (k + 1 <= counted) {
      const i = k + 1;
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(i));
      if (!w) break;
      if ("open" in w.status || "closed" in w.status) {
        // Voting still open: note when its confirmed facts last grew (how close the
        // keepers come to the deadline, decision D).
        const t = this.confirmTrack.get(i);
        // (70G: a tally window's facts_confirmed stays 0 - its wallets joining is what grows.)
        const n = Number(w.tallies ? w.participants : w.factsConfirmed);
        if (!t || n !== t.n) this.confirmTrack.set(i, { n, slot });
        break;
      }
      if (w.tallies) {
        // 70F: counted one wallet at a time - checked wallet by wallet.
        await this.checkTallies(i, w);
        k = i;
        this.store.set("factsCheckedUpTo", k);
        this.judgeHold(i);
        if (this.scenario.stress) {
          const v = stressVerdict(this.scenario, this.store.all("SELECT window, counted, confirmed FROM window_stats ORDER BY window"));
          if (v.stop) {
            this.finish(v.reason, v.ceiling);
            return;
          }
        }
        continue;
      }
      const users = Number(this.store.all("SELECT COALESCE(SUM(counted), 0) n FROM window_tx WHERE window = ?", i)[0].n);
      const facts = Number(w.factsConfirmed);
      const listed = await this.indexerList(i);
      // 12L: facts of wallets the simulator doesn't run are theirs, not a miscount.
      const outside = await this.outsideFacts(i, w, listed);
      const v = factsVerdict(users, facts, outside);
      await this.recordWindowStats(i, w, users, facts, listed, outside ?? 0);
      if (v.unsure) this.log(`window ${i}: ${facts} facts for ${users} user transactions - the extra ones couldn't be traced to wallets the simulator doesn't run (the indexer didn't answer, or the window had settled); not counted as a failed check`);
      if (!v.ok) {
        const missed = v.missed > 0 ? await this.explainMissedFacts(i, w, listed) : [];
        this.violation(5, `window ${i}: users made ${users} transactions that count, ${facts - (outside ?? 0)} facts were confirmed for them` +
          (outside ? ` (${outside} more belong to wallets the simulator doesn't run)` : "") + (missed.length ? `; ${missed.join("; ")}` : ""));
      }
      k = i;
      this.store.set("factsCheckedUpTo", k);
      this.judgeHold(i);
      if (this.scenario.stress) {
        const rows: WindowResult[] = this.store.all("SELECT window, counted, confirmed FROM window_stats ORDER BY window");
        const v = stressVerdict(this.scenario, rows);
        if (v.stop) {
          this.finish(v.reason, v.ceiling);
          return;
        }
      }
    }
  }

  /** 70F: check 5 for a window counted one wallet at a time. Each simulated user's
   *  transactions that count must equal its confirmed tally - the attempts its payout record
   *  holds, read while the window's records exist (from its votes closing until it is paid). */
  private async checkTallies(i: number, w: any) {
    const sim = new Map<string, number>((this.store.all(
      "SELECT u.pubkey, t.counted FROM window_tx t JOIN users u ON u.id = t.user WHERE t.window = ? AND t.counted > 0", i) as any[]).map((r) => [r.pubkey, Number(r.counted)]));
    const users = [...sim.values()].reduce((x, y) => x + y, 0);
    const listed = await this.indexerList(i);
    if ("settled" in w.status) {
      // Paid out already (a look back after a pause): the payout records are closed, so the
      // wallets can't be told apart any more. Not counted as a failed check; the row records
      // the users' count as confirmed, unchecked.
      this.log(`window ${i}: counted one wallet at a time and already paid out - its wallets' tallies can't be checked any more (${users} user transactions)`);
      await this.recordWindowStats(i, w, users, users, listed, 0);
      return;
    }
    const wbuf = Buffer.alloc(8);
    wbuf.writeBigUInt64LE(BigInt(i));
    // Participation: 8 (tag) + 32 (wallet) + 8 (window) ...
    const parts = await this.p.mining.account.participation.all([{ memcmp: { offset: 40, bytes: anchor.utils.bytes.bs58.encode(wbuf) } }]);
    const chain = new Map<string, number>();
    for (const x of parts) if ((x.account as any).counted) chain.set((x.account as any).wallet.toBase58(), Number((x.account as any).attempts));
    const v = tallyVerdict(sim, chain, this.pubkeys);
    await this.recordWindowStats(i, w, users, v.confirmed, listed, v.outside);
    if (!v.ok) {
      const why = await this.explainMissedTallies(i, w, v.off);
      this.violation(5, `window ${i}: users made ${users} transactions that count, ${v.confirmed - v.outside} were confirmed in their wallets' tallies` +
        (v.outside ? ` (${v.outside} more belong to wallets the simulator doesn't run)` : "") + `; ${v.off.length} wallet(s) off: ${why.join("; ")}`);
    }
  }

  /** 70F: for each wallet whose tally doesn't match, what the simulator counted, what the
   *  chain confirmed, the tally versions and their votes, and how the indexer's list differs
   *  from the simulator's own first 50 (by slot, then signature). */
  private async explainMissedTallies(i: number, w: any, off: { wallet: string; sim: number; chain: number }[]): Promise<string[]> {
    const out: string[] = [];
    const wbuf = Buffer.alloc(8);
    wbuf.writeBigUInt64LE(BigInt(i));
    let urls: { url: string; signing: string }[] = [];
    try { urls = await indexerAddresses(this.p); } catch { /* none readable */ }
    for (const o of off.slice(0, 20)) {
      const user = this.store.all("SELECT id FROM users WHERE pubkey = ?", o.wallet)[0]?.id ?? null;
      const versions = await this.p.mining.account.walletTally.all([
        { memcmp: { offset: 9, bytes: anchor.utils.bytes.bs58.encode(wbuf) } }, { memcmp: { offset: 17, bytes: o.wallet } }]);
      const votes = versions.length ? versions.map((x: any) => `${x.account.attempts} attempts: ${x.account.votes.length} vote(s)${x.account.consensusFinalized ? ", confirmed" : ""}`).join(" / ") : "no tally voted on";
      let indexer = "unknown (no indexer answered)";
      let differ = "";
      for (const u of urls) {
        try {
          const t = (await readTallies(u.url, u.signing, i, o.wallet)).tallies.find((x) => x.wallet === o.wallet);
          if (!t) { indexer = "no tally for it"; break; }
          indexer = `${t.attempts} attempts`;
          const mine = tallyOf((this.store.all(
            `SELECT t.sig, t.slot FROM txs t JOIN users u ON u.id = t.user WHERE u.pubkey = ? AND t.kind != 'bless' AND t.slot > u.blessed_slot AND t.slot > ? AND t.slot < ?`,
            o.wallet, w.openedAtSlot.toNumber(), w.closedAtSlot.toNumber()) as any[])
            .map((r) => ({ signature: Buffer.from(anchor.utils.bytes.bs58.decode(r.sig)), slot: Number(r.slot) }))).counted
            .map((a) => anchor.utils.bytes.bs58.encode(a.signature));
          const theirs = t.entries.map((e) => e[0]);
          const onlyMine = mine.filter((x) => !theirs.includes(x)), onlyTheirs = theirs.filter((x) => !mine.includes(x));
          differ = `${onlyMine.length} of the simulator's not in the indexer's list${onlyMine.length ? ` (${onlyMine.slice(0, 3).map((x) => x.slice(0, 12)).join(", ")})` : ""}, ` +
            `${onlyTheirs.length} of the indexer's not the simulator's${onlyTheirs.length ? ` (${onlyTheirs.slice(0, 3).map((x) => x.slice(0, 12)).join(", ")})` : ""}`;
          break;
        } catch { /* the next one */ }
      }
      this.store.run("INSERT INTO missed_tallies VALUES (?,?,?,?,?,?,?,?,?)", i, user, o.wallet, o.sim, o.chain, indexer, votes, differ, Math.floor(Date.now() / 1000));
      out.push(`user ${user ?? "?"} (${o.wallet.slice(0, 8)}): simulator ${o.sim}, confirmed ${o.chain}; indexer ${indexer}; ${votes}${differ ? `; ${differ}` : ""}`);
    }
    if (off.length > 20) out.push(`and ${off.length - 20} more (all in missed_tallies)`);
    return out;
  }

  /** The indexer's list for window `i` (signature and when it found each), or null if
   *  it doesn't answer (three tries: it may be restarting). */
  private async indexerList(i: number): Promise<Map<string, { found: number | null; wallet: string; slot: number }> | null> {
    // The indexers' own addresses, from the chain (13A); the first that answers is used.
    let urls: { url: string; signing: string }[] = [];
    try { urls = await indexerAddresses(this.p); } catch { /* none readable */ }
    if (!urls.length) return null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        for (const url of urls) {
          try {
            const { facts } = await readIndexer(url.url, url.signing, i);
            return new Map(facts.map((c) => [c.signature, { found: c.found_at ?? null, wallet: c.wallet, slot: c.slot }]));
          } catch { /* try the next one */ }
        }
        throw new Error("none answered");
      } catch {
        await sleep(2000);
      }
    }
    return null;
  }

  /** 12L: how many of window `i`'s confirmed facts belong to wallets the simulator doesn't
   *  run: the indexer lists every blessed wallet's transactions, and each listed one from
   *  such a wallet is looked up on the chain. Null = can't be told (the indexer didn't
   *  answer; or the window has settled, when the chain has closed those records). */
  private async outsideFacts(i: number, w: any, listed: Map<string, { found: number | null; wallet: string; slot: number }> | null): Promise<number | null> {
    if (!listed) return null;
    const theirs = [...listed.entries()].filter(([, c]) => !this.pubkeys.has(c.wallet));
    if (!theirs.length) return 0;
    if ("settled" in w.status) return null;
    let n = 0;
    for (let k = 0; k < theirs.length; k += 100) {
      const keys = theirs.slice(k, k + 100).map(([sig, c]) => this.a.fact(i, Buffer.from(anchor.utils.bytes.bs58.decode(sig)), new PublicKey(c.wallet), c.slot));
      for (const f of await this.p.mining.account.miningFact.fetchMultiple(keys)) if ((f as any)?.consensusFinalized) n++;
    }
    return n;
  }

  /** 12A (the safety): after each checked window, hold arrivals if the simulated users'
   *  transactions have stopped being confirmed, and let them go again once it's clean. */
  private judgeHold(i: number) {
    const h = this.scenario.arrivals.hold;
    if (!h || this.scenario.stress) return;
    const rows = (this.store.all("SELECT counted, confirmed, COALESCE(outside, 0) outside FROM window_stats WHERE counted > 0 ORDER BY window DESC LIMIT ?", Math.max(h.windows, h.resumeAfter)) as any[])
      .reverse().map((r) => ({ counted: Number(r.counted), missed: Math.max(0, Number(r.counted) - (Number(r.confirmed) - Number(r.outside))) }));
    const held = holdArrivals(rows, h, this.held);
    if (held === this.held) return;
    this.held = held;
    this.store.set("arrivalsHeld", held ? "1" : "0");
    const users = this.users.filter((u) => !offCurve(u)).length;
    if (held) {
      const text = `after window ${i}: more than ${h.missShare * 100}% of the users' transactions went unconfirmed in ${h.windows} windows in a row. No new users until ${h.resumeAfter} windows in a row miss nothing. ${users} users so far - about where this machine stops keeping up.`;
      this.log(`NEW USERS ON HOLD ${text}`);
      void this.alerts.send("sim-arrivals-held", "simulation: new users on hold", text, "high");
    } else {
      const text = `after window ${i}: ${h.resumeAfter} windows in a row missed nothing. New users are arriving again (${users} so far).`;
      this.log(`new users arriving again ${text}`);
      void this.alerts.send("sim-arrivals-resumed", "simulation: new users arriving again", text);
    }
  }

  /** Decision D: one row per window once its voting has closed. */
  private async recordWindowStats(i: number, w: any, counted: number, confirmed: number, listed: Map<string, { found: number | null; wallet: string; slot: number }> | null, outside: number) {
    const plan = this.store.all("SELECT planned, users FROM window_plan WHERE window = ?", i)[0];
    const sent = Number(this.store.all("SELECT COALESCE(SUM(sent), 0) n FROM attempts WHERE window = ?", i)[0].n);
    const late = Number(this.store.all("SELECT COUNT(*) n FROM sim_actions WHERE detail = ?", `too late for window ${i} - skipped`)[0].n);
    // Indexer lag: from a transaction landing to the indexer listing it.
    const lags: number[] = [];
    if (listed) {
      const txs = this.store.all(
        `SELECT t.sig, t.at FROM txs t JOIN users u ON u.id = t.user
         WHERE t.kind != 'bless' AND t.at IS NOT NULL AND u.blessed_slot IS NOT NULL AND t.slot > u.blessed_slot AND t.slot > ? AND t.slot < ?`,
        w.openedAtSlot.toNumber(), w.closedAtSlot.toNumber());
      for (const t of txs) {
        const found = listed.get(t.sig)?.found;
        if (found != null) lags.push(Math.max(0, found - t.at));
      }
    }
    lags.sort((x, y) => x - y);
    const pct = (q: number) => (lags.length ? lags[Math.min(lags.length - 1, Math.floor(q * lags.length))] : null);
    // How long before the reporting deadline the last fact was confirmed (about 0.4 s a slot).
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const t = this.confirmTrack.get(i);
    const margin = t ? (reportingDeadline(w, cfg) - t.slot) * 0.4 : null;
    this.confirmTrack.delete(i);
    // What the keepers spent (their signing keys' balances) since the previous row.
    const keys = await listedKeepers(this.conn, this.p, this.a.keeperList);
    const infos = keys.length ? await this.conn.getMultipleAccountsInfo(keys, "confirmed") : [];
    const total = infos.reduce((sum, x) => sum + (x?.lamports ?? 0), 0);
    const prev = this.store.get("keeperLamports");
    this.store.set("keeperLamports", total);
    const spent = prev === undefined ? null : Math.max(0, Number(prev) - total) / LAMPORTS_PER_SOL;
    const m = this.machine.get(i) ?? { load1: null, memMb: null };
    this.store.run(`INSERT OR REPLACE INTO window_stats (window, users, planned, sent, late, counted, confirmed, lag_p50, lag_p95, lag_max, margin_secs,
      keeper_sol, load1, mem_mb, at, outside) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      i, plan?.users ?? null, plan?.planned ?? null, sent, late, counted, confirmed, pct(0.5), pct(0.95), lags.length ? lags[lags.length - 1] : null,
      margin, spent, m.load1, m.memMb, Math.floor(Date.now() / 1000), outside);
  }

  /** The machine's load (1-minute average) and memory in use, the most seen per window. */
  private sampleMachine() {
    const i = this.plannedWindow;
    if (i < 0) return;
    const cur = this.machine.get(i) ?? { load1: 0, memMb: 0 };
    cur.load1 = Math.max(cur.load1 ?? 0, os.loadavg()[0]);
    cur.memMb = Math.max(cur.memMb ?? 0, Math.round((os.totalmem() - os.freemem()) / 1e6));
    this.machine.set(i, cur);
  }

  /** A stress run found its ceiling (or ran its length): stop the users, write the summary. */
  private finish(reason: string, ceiling: number) {
    this.store.set("finished", reason);
    this.store.set("ceiling", ceiling);
    this.due.length = 0;
    const rows = this.store.all("SELECT * FROM window_stats ORDER BY window");
    const summary = {
      scenario: this.scenario.name, label: this.scenario.label, note: this.scenario.forecastNote, seed: this.seed, code: this.code,
      stoppedBecause: reason, ceiling, settings: this.scenario.stress, windows: rows,
    };
    fs.writeFileSync(path.join(this.dir, "stress-summary.json"), JSON.stringify(summary, null, 2));
    this.log(`STRESS RUN FINISHED: ${reason}. Busiest window with nothing missed: ${ceiling} transactions. Summary: ${path.join(this.dir, "stress-summary.json")}`);
    for (const r of rows) {
      this.log(`  window ${r.window}: ${r.users} users, ${r.counted} txs counted, ${r.confirmed} confirmed, indexer lag p50 ${r.lag_p50?.toFixed?.(0) ?? "-"} s / p95 ${r.lag_p95?.toFixed?.(0) ?? "-"} s, margin ${r.margin_secs?.toFixed?.(0) ?? "-"} s, keepers spent ${r.keeper_sol?.toFixed?.(4) ?? "-"} SOL, load ${r.load1?.toFixed?.(1) ?? "-"}`);
    }
    void this.alerts.send("sim-stress-done", "stress run finished", `${reason}. Busiest window with nothing missed: ${ceiling} transactions.`);
  }

  private async explainMissedFacts(i: number, w: any, listed: Map<string, { found: number | null; wallet: string; slot: number }> | null): Promise<string[]> {
    // Once a window settles, the chain closes its per-transaction records, so which one
    // was missed can't be told any more (a look back after an update hits this).
    if ("settled" in w.status) {
      return ["which transaction can't be told: the chain closes the per-transaction records once a window settles"];
    }
    const txs = this.store.all(
      `SELECT t.user, u.pubkey, t.sig, t.slot FROM txs t JOIN users u ON u.id = t.user
       WHERE t.kind != 'bless' AND u.blessed_slot IS NOT NULL AND t.slot > u.blessed_slot AND t.slot > ? AND t.slot < ?`,
      w.openedAtSlot.toNumber(), w.closedAtSlot.toNumber());
    const out: string[] = [];
    for (const t of txs) {
      const fact: any = await this.p.mining.account.miningFact.fetchNullable(this.a.fact(i, Buffer.from(anchor.utils.bytes.bs58.decode(t.sig)), new PublicKey(t.pubkey), t.slot));
      if (fact?.consensusFinalized) continue;
      const votes = fact ? `${fact.votes.length} vote(s), not confirmed` : "no votes";
      const indexer = listed === null ? "unknown (the indexer didn't answer)" : listed.has(t.sig) ? "reported" : "never reported";
      const tx = await this.conn.getTransaction(t.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const onChain = !tx ? "not retrievable" : `${tx.meta?.err ? "failed" : "succeeded"}, fee payer ${tx.transaction.message.staticAccountKeys[0].toBase58() === t.pubkey ? "the user" : "someone else"}`;
      this.store.run("INSERT INTO missed_facts VALUES (?,?,?,?,?,?,?,?)", i, t.user, t.sig, t.slot, indexer, votes, onChain, Math.floor(Date.now() / 1000));
      out.push(`not covered: user ${t.user} ${t.sig.slice(0, 12)} (slot ${t.slot}): indexer ${indexer}, ${votes}, on chain ${onChain}`);
    }
    return out.length > 20 ? [...out.slice(0, 20), `and ${out.length - 20} more (all in missed_facts)`] : out;
  }

  private violation(rule: number, detail: string) {
    const seen = this.store.all("SELECT COUNT(*) n FROM violations WHERE rule = ? AND detail = ?", rule, detail)[0].n;
    if (seen > 0) return;
    this.violations++;
    this.store.run("INSERT INTO violations VALUES (?,?,?)", Math.floor(Date.now() / 1000), rule, detail);
    this.log(`ALERT: user-level check ${rule} broken: ${detail}`);
    void this.alerts.send(`sim-rule-${rule}`, "simulation check failed", `check ${rule}: ${detail}`, "high");
  }

  private stressCeiling(): number {
    return stressVerdict(this.scenario, this.store.all("SELECT window, counted, confirmed FROM window_stats ORDER BY window")).ceiling;
  }

  /** Swaps by user type (HHHHHHHH): counts, and what moved each way in whole tokens - SOL
   *  for trades in ZIRAN/SOL, USDC for trades in ZIRAN/USDC. */
  private tradesByType() {
    const out: Record<string, { swaps: number; buys: number; sells: number; solSpent: number; ziranBought: number; ziranSold: number; solReceived: number; usdcSpent: number; usdcReceived: number }> = {};
    for (const r of this.store.all("SELECT u.type type, t.sell sell, t.sol sol, t.ziran ziran, t.pool pool FROM trades t JOIN users u ON u.id = t.user") as any[]) {
      const b = (out[r.type] ??= { swaps: 0, buys: 0, sells: 0, solSpent: 0, ziranBought: 0, ziranSold: 0, solReceived: 0, usdcSpent: 0, usdcReceived: 0 });
      b.swaps++;
      if (r.sol === null || r.ziran === null) continue; // amounts unknown (see tradedSwap)
      const usdc = r.pool === "usdc";
      const quote = Number(BigInt(r.sol)) / (usdc ? UNIT.usdc : UNIT.sol);
      const ziran = Number(BigInt(r.ziran)) / 1e9;
      if (r.sell) {
        b.sells++;
        b.ziranSold += ziran;
        if (usdc) b.usdcReceived += quote;
        else b.solReceived += quote;
      } else {
        b.buys++;
        b.ziranBought += ziran;
        if (usdc) b.usdcSpent += quote;
        else b.solSpent += quote;
      }
    }
    return out;
  }

  /** 12M: ZIRAN mined against ZIRAN sold - by user type, and for the mining users by selling
   *  habit: how many users, what they were paid in rewards, what they sold and bought, what
   *  they put into liquidity and took out, and what they hold now (whole ZIRAN). Worked out
   *  at most once a minute (and at the end): it reads every reward and trade. */
  private minedCache: { at: number; value: any } | null = null;
  private minedSummary(fresh: boolean) {
    if (!fresh && this.minedCache && Date.now() - this.minedCache.at < 60_000) return this.minedCache.value;
    const sum = (sql: string) => new Map<number, number>((this.store.all(sql) as any[]).map((r) => [r.user, Number(r.ziran) / 1e9]));
    const mined = sum("SELECT user, SUM(CAST(ziran AS REAL)) ziran FROM income GROUP BY user");
    const sold = sum("SELECT user, SUM(CAST(ziran AS REAL)) ziran FROM trades WHERE sell = 1 AND ziran IS NOT NULL GROUP BY user");
    const bought = sum("SELECT user, SUM(CAST(ziran AS REAL)) ziran FROM trades WHERE sell = 0 AND ziran IS NOT NULL GROUP BY user");
    const paired = sum("SELECT user, SUM(CAST(ziran AS REAL)) ziran FROM lp_moves WHERE out = 0 AND ziran IS NOT NULL GROUP BY user");
    const row = () => ({ users: 0, alsoBuy: 0, pair: 0, leftSellingOut: 0, mined: 0, sold: 0, bought: 0, paired: 0, holding: 0, soldOfMined: null as number | null });
    const byType: Record<string, ReturnType<typeof row>> = {};
    const byHabit: Record<string, ReturnType<typeof row>> = {};
    for (const u of this.users) {
      if (u.type === "arbitrageur") continue; // its round trips aren't mining or selling
      const groups = [(byType[u.type] ??= row())];
      const habit = habitOf(u);
      if (habit !== "-") groups.push((byHabit[habit] ??= row()));
      for (const g of groups) {
        g.users++;
        if (u.buyEveryDays > 0) g.alsoBuy++;
        if (u.pairs) g.pair++;
        if (u.sellsOut) g.leftSellingOut++;
        g.mined += mined.get(u.id) ?? 0;
        g.sold += sold.get(u.id) ?? 0;
        g.bought += bought.get(u.id) ?? 0;
        g.paired += paired.get(u.id) ?? 0;
        // (A blessed user's ZIRAN is followed for its rewards; for the others it's what they bought less what they sold.)
        g.holding += u.blessedWindow !== null ? Number(u.ziran) / 1e9 : Math.max(0, (bought.get(u.id) ?? 0) - (sold.get(u.id) ?? 0));
      }
    }
    for (const g of [...Object.values(byType), ...Object.values(byHabit)]) g.soldOfMined = g.mined > 0 ? g.sold / g.mined : null;
    // 12V: does splitting pay? One person with one busy wallet (heavy) beside one person
    // spreading the same kind of activity over several wallets (splitter): transactions
    // that counted, ZIRAN in rewards, SOL spent (gifts, accelerations, fees), and the two rates.
    const counted = new Map<number, number>((this.store.all(
      "SELECT t.user user, SUM(t.counted) n FROM window_tx t JOIN users u ON u.id = t.user WHERE u.type IN ('heavy', 'splitter') GROUP BY t.user") as any[]).map((r) => [r.user, Number(r.n)]));
    const side = (type: UserType) => {
      const wallets = this.users.filter((u) => u.type === type);
      const b = { people: wallets.filter((u) => !isExtraWallet(u)).length, wallets: wallets.length, blessedWallets: wallets.filter((u) => u.blessedWindow !== null).length,
        transactions: 0, mined: 0, spentSol: 0, minedPerTransaction: null as number | null, minedPerSolSpent: null as number | null, minedPerPerson: null as number | null };
      for (const u of wallets) {
        b.transactions += counted.get(u.id) ?? 0;
        b.mined += mined.get(u.id) ?? 0;
        b.spentSol += Number(u.spent) / LAMPORTS_PER_SOL;
      }
      b.minedPerTransaction = b.transactions > 0 ? b.mined / b.transactions : null;
      b.minedPerSolSpent = b.spentSol > 0 ? b.mined / b.spentSol : null;
      b.minedPerPerson = b.people > 0 ? b.mined / b.people : null;
      return b;
    };
    const value = { byType, byHabit, splitting: { heavy: side("heavy"), splitter: side("splitter") } };
    this.minedCache = { at: Date.now(), value };
    return value;
  }

  /** The two pools' dollar prices and how far apart they've been, and what arbitrage took:
   *  its dollars out minus dollars in, which comes out of the pools' liquidity (RRRRRRRR). */
  private marketSummary() {
    const m = this.lastMarket;
    const x = m?.sol && m.solUsd !== null ? poolPriceUsd(m.sol.view) : null;
    const y = m?.usdc ? poolPriceUsd(m.usdc.view) : null;
    const gaps = (this.store.all("SELECT gap FROM gaps ORDER BY at") as any[]).map((r) => r.gap as number);
    const a = this.store.all("SELECT COUNT(*) n, COALESCE(SUM(usd_in), 0) usd_in, COALESCE(SUM(usd_out), 0) usd_out FROM arbs")[0] as any;
    return {
      solPoolUsd: x, usdcPoolUsd: y, gapNow: x !== null && y !== null ? priceGap(x, y) : null,
      gapMedian: gaps.length ? median(gaps) : null, gapRecent: gaps.length ? median(gaps.slice(-60)) : null, gapSamples: gaps.length,
      arbitrage: { roundTrips: Number(a.n), usdIn: a.usd_in, profitUsd: a.usd_out - a.usd_in, ...this.arbFees(m) },
      outside: this.outsideSummary(m),
    };
  }

  /** 47F: the fees the protocol's pools earned from arbitrage, beside those from everyone's
   *  trades: in dollars at today's prices, what the protocol's own liquidity earned of them
   *  (its share of each pool now), and the operators' part - during Genesis 20% of what the
   *  protocol's liquidity earns in SOL or USDC (keepers 16%, indexers 4%), nothing of its
   *  ZIRAN-side fees (those go back into the pool). */
  private arbFees(m: Market | null) {
    if (!m || m.solUsd === null) return { feesUsd: null, allFeesUsd: null, protocolOwnedUsd: null, operatorsUsd: null, withOutside: 0 };
    const fee = (x: bigint) => (x * BigInt(m.feeBps) + BigInt(9_999)) / BigInt(10_000);
    const ziranUsd = m.sol ? poolPriceUsd(m.sol.view) : null;
    const sum = (rows: any[]) => {
      let usd = 0, pol = 0, ops = 0;
      for (const t of rows) {
        if (t.sol === null || t.ziran === null) continue;
        const q = t.pool as Q;
        const share = this.polShare[q] ?? 0;
        if (!t.sell) {
          const f = (Number(fee(BigInt(t.sol))) / UNIT[q]) * (q === "sol" ? m.solUsd! : 1);
          usd += f; pol += f * share; ops += f * share * 0.2;
        } else if (ziranUsd !== null) {
          const f = (Number(fee(BigInt(t.ziran))) / 1e9) * ziranUsd;
          usd += f; pol += f * share;
        }
      }
      return { usd, pol, ops };
    };
    const arb = sum(this.store.all("SELECT t.* FROM trades t JOIN users u ON u.id = t.user WHERE u.type = 'arbitrageur' AND t.pool IN ('sol', 'usdc')"));
    const all = sum(this.store.all("SELECT * FROM trades WHERE pool IN ('sol', 'usdc')"));
    const withOutside = Number((this.store.all("SELECT COUNT(*) n FROM arbs WHERE buy_pool = 'out' OR sell_pool = 'out'")[0] as any).n);
    return { feesUsd: arb.usd, allFeesUsd: all.usd, protocolOwnedUsd: arb.pol, operatorsUsd: arb.ops, withOutside };
  }

  /** 47F: the outside pool - its price and gap to the protocol's ZIRAN/SOL, its providers, and its trading. */
  private outsideSummary(m: Market | null) {
    if (!this.scenario.outside) return null;
    const o = m?.out ?? null;
    const price = o && m!.solUsd !== null ? poolPriceUsd(o.view) : null;
    const sol = m?.sol && m.solUsd !== null ? poolPriceUsd(m.sol.view) : null;
    const gaps = (this.store.all("SELECT out_gap g FROM gaps WHERE out_gap IS NOT NULL ORDER BY at") as any[]).map((r) => r.g as number);
    const dep = this.store.all("SELECT COUNT(*) n, COALESCE(SUM(first), 0) made FROM outside_lp")[0] as any;
    const tr = this.store.all("SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN sell = 0 THEN 1 ELSE 0 END), 0) buys FROM trades t JOIN users u ON u.id = t.user WHERE t.pool = 'out' AND u.type = 'outsideTrader'")[0] as any;
    const vol = this.store.all("SELECT COALESCE(SUM(CAST(sol AS REAL)), 0) v FROM trades WHERE pool = 'out' AND sell = 0 AND sol IS NOT NULL")[0] as any;
    return {
      open: !!o, priceUsd: price, gapNow: price !== null && sol !== null ? priceGap(price, sol) : null,
      gapMedian: gaps.length ? median(gaps) : null, gapSamples: gaps.length,
      providers: Number(dep.n), traders: this.users.filter((u) => u.type === "outsideTrader").length,
      traderSwaps: Number(tr.n), traderBuys: Number(tr.buys),
      reserves: o ? { ziran: o.view.ziran, sol: o.view.quote } : null,
      solBoughtWith: Number(vol.v) / UNIT.sol,
    };
  }

  /** 46A/46H: the bots - how many, their rates, what they planned, and the windows held to the ceiling. */
  private botSummary(day: number) {
    const bots = this.users.filter((u) => u.perDay > 0);
    if (!bots.length && !this.scenario.mix.bot) return null;
    const rates = bots.map((u) => u.perDay);
    const one = (sql: string) => this.store.all(sql)[0] as any;
    const all = one("SELECT COUNT(*) windows, COALESCE(SUM(wanted), 0) wanted, COALESCE(SUM(planned), 0) planned, COALESCE(SUM(held), 0) held FROM bot_windows");
    const last = one("SELECT * FROM bot_windows ORDER BY window DESC LIMIT 1") ?? null;
    // Their share of everything planned for mining (blessings and transactions, bots and everyone else), over the run.
    const plannedAll = Number(one("SELECT COALESCE(SUM(planned), 0) n FROM window_plan").n);
    return {
      arrived: bots.length, present: bots.filter((u) => present(u, day)).length,
      perDay: rates.length ? { least: Math.min(...rates), most: Math.max(...rates), median: median(rates) } : null,
      ceilingPerWindow: this.scenario.bots?.ceilingPerWindow ?? null,
      windows: Number(all.windows), wanted: Number(all.wanted), planned: Number(all.planned), windowsHeld: Number(all.held),
      shareOfPlanned: plannedAll > 0 ? Number(all.planned) / plannedAll : 0,
      // 49A/49D: transactions that landed beyond a wallet's 50 in a window (anyone's - mostly bots'): seen, not counted, not checked.
      overCap: Number(one("SELECT COALESCE(SUM(over_cap), 0) n FROM window_tx").n),
      cap: MAX_ATTEMPTS_PER_WINDOW,
      lastWindow: last,
    };
  }

  private writeStatus(now: number) {
    const byType: Record<string, { arrived: number; present: number; blessed: number }> = {};
    const cfgDay = Math.floor(Math.max(0, this.plannedWindow) / WINDOWS_PER_DAY);
    for (const u of this.users) {
      const b = (byType[u.type] ??= { arrived: 0, present: 0, blessed: 0 });
      b.arrived++;
      if (present(u, cfgDay)) b.present++;
      if (u.blessedWindow !== null) b.blessed++;
    }
    const status = {
      scenario: this.scenario.name, label: this.scenario.label, note: this.scenario.forecastNote, seed: this.seed,
      updatedAt: now, day: cfgDay, window: this.plannedWindow, users: this.users.length, byType, counts: this.counts,
      violations: this.violations, code: this.code,
      // 12A: who the arrival curve owes by now, who is waiting for a blessing slot, and
      // whether new users are on hold because the machine stopped keeping up.
      arrivals: {
        owedByNow: this.arrivalsNow.target, arrived: this.users.filter((u) => !offCurve(u)).length, waitingToBless: this.arrivalsNow.waiting,
        slotsPerWindow: this.slots, held: this.held, othersBlessed: this.paidByOthers.wallets,
      },
      violationsByRule: Object.fromEntries(this.store.all("SELECT rule, COUNT(*) n FROM violations GROUP BY rule").map((r: any) => [r.rule, r.n])),
      lastWindow: this.store.all("SELECT * FROM window_stats ORDER BY window DESC LIMIT 1")[0] ?? null,
      trades: this.tradesByType(),
      mined: this.minedSummary(now === 0),
      market: this.marketSummary(),
      bots: this.botSummary(cfgDay),
      ...(this.scenario.stress ? { stress: { finished: this.store.get("finished") ?? null, ceilingSoFar: this.stressCeiling() } } : {}),
    };
    const f = path.join(this.dir, "status.json");
    fs.writeFileSync(f + ".tmp", JSON.stringify(status, null, 2));
    fs.renameSync(f + ".tmp", f);
  }
}

function ataIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  const ata = anchor.utils.token.associatedAddress({ mint, owner });
  return new TransactionInstruction({
    programId: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  });
}

const syncNative = (acct: PublicKey) =>
  new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: acct, isSigner: false, isWritable: true }], data: Buffer.from([17]) });

if (require.main === module) {
  const scenario = loadScenario(arg("scenario") ?? "grassroots");
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const seed = arg("seed") !== undefined ? Number(arg("seed")) : process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined;
  const sim = new Simulator(scenario, payer, seed);
  process.on("SIGTERM", () => sim.stop());
  process.on("SIGINT", () => sim.stop());
  sim.run().then(() => process.exit(0));
}
