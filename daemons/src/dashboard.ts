// The results view's server (step 6a, decisions IIIIIII-MMMMMMM).
//
// It holds no keys (its "wallet" is a throwaway that never signs) and its views only
// read - the chain, the keepers' watcher status files, and the alert log in $ZIRAN_HOME.
// Since step 6b-ii-a it is no longer read-only: on a practice chain it also passes on
// transactions a browser has already signed, and asks the practice chain's faucet for
// practice SOL (two POST routes, at the end of this list; relay.ts has the rules).
// It also sends phone alerts about proposals (step 6c, proposalwatch.ts): when one opens
// for voting, and before it closes.
// It serves the page (app/dist) and three JSON views:
//   GET /api/state    - everything as of now: protocol, current window, supply,
//                       pools, treasury, keepers, indexers, proposals, watchers
//   GET /api/history  - every settled window (one row each) and snapshots over time,
//                       for the charts (KKKKKKK: kept in its own SQLite file, so the
//                       charts cover the whole run), and trading volume per window
//                       (FFFFFFFF/GGGGGGGG: from the pools' own fee totals)
//   GET /api/alerts   - the latest alerts the daemons sent (newest first)
//   GET /api/network, /api/download, /download/<file>
//                     - for setting up an operator from the download: the node; the
//                       package, its size and checksum. (Indexers record their own
//                       address on the chain - 13A; the site keeps no list.)
//   GET /api/report   - the newest readout of the run (deploy/report.sh), plain text
//   GET /api/costs    - what a keeper and an indexer cost to run: lookups and transactions
//                       measured from the daemons' own counters, and projected (costs.ts)
// and the app's views (step 6b-i, appviews.ts): /api/chapters, /api/app, /api/wallet and
// /api/wallets - the same kind of read, for the app's pages.
//
// The practice wallet's way to the chain (step 6b-ii-a; PPPPPPPPP, RRRRRRRRR, SSSSSSSSS):
//   GET  /api/practice      - whether this is a practice chain, and what the browser needs
//                             to build a transaction (program addresses, a recent blockhash)
//   POST /api/send          - passes on one signed transaction, if it is one of the actions
//                             built so far (blessing, swapping, adding and removing
//                             liquidity, acceleration, voting, making a proposal, sending SOL, an
//                             operator's owner leaving and withdrawing),
//                             signed by one wallet, for that wallet
//   POST /api/practice-sol  - 5 SOL from the practice chain's own faucet, for a wallet
//                             holding less than 5
// Every other path refuses anything but GET. Practice SOL answers "not here" anywhere but a
// practice chain; /api/send is open on a practice chain and, since 51C (2026-10-18), on
// devnet, where the browser's own wallet signed what it passes on.
//
// On the internet (52A-52E, publicsite.ts): the page is hosted elsewhere and reads this
// server at its own address, which only the listed page addresses may do from a browser
// (ZIRAN_SITE_ORIGINS); requests through the Cloudflare Tunnel are "public" - the owner's own
// views refuse them, each visitor is held to a few reads a second, and nothing going out
// carries the node's address or key.
//
// On devnet (51A, 51F) this same server is the site's reader: it watches the chain for
// everyone and keeps the history, so the page needs no node of its own and the node's key
// stays here. It reads less often there (every 30 s, views shared for longer), and counts
// its own lookups (GET /api/site), since a public node charges for them.
//
//   daemons/src/dashboard.ts [--port 8780] [--host 0.0.0.0]
// As a service: ziran-dashboard.service. Listens on the home network (IIIIIII); the page
// shows nothing secret. What can change something is the two POST routes above, and only
// with a transaction its wallet signed, or with the practice chain's own play money.

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { readableAt } from "./reports";
import { IDL_DIR, NATIVE_MINT, TEST_AS_DEVNET, OPS_SHARE_PCT, opsSplit, chainClock, connect, dataDir, errorCode, homeDir, indexerAddresses, keeperSeasoned, keeperStoodDown, listedKeepers, nodeAddressFor, pdas, rpcUrl } from "./chain";
import {
  Action, FAUCET_CAP_LAMPORTS, FAUCET_LAMPORTS, Limiter, MAX_BODY_BYTES, actionNames, actionsFrom, checkTransaction, faucetDecision,
  plainRefusal, networkOf, sendsOpenOn, signingOn, programsIn, type Network,
} from "./relay";
import { PYTH_SOL_USD } from "./cranks";
import { Alerter, type AlertRecord } from "./alerts";
import { Mine, alertsDue, myWallet, standing } from "./proposalwatch";
import { Store } from "./store";
import { alertTables, readAlerts, takeOperatorAlerts } from "./sitealerts";
import { AppViews, chaptersView, paceOf } from "./appviews";
import { readMarketView } from "./marketview";
import { Reading, SIZES, Stretch, measure, project } from "./costs";
import { Meter, MeterFile, checkReading, costsDir, creditsOf } from "./meter";
import { PassReads } from "./passreads";
import { VISITOR_READS_PER_MIN, VISITOR_SENDS_PER_MIN, corsHeaders, homeOnly, originAllowed, preflight, publicRpc, redact, siteOrigins, visitorOf } from "./publicsite";
import { payoutDayAddress, payoutUsd, payoutsOfDay, pnl } from "./pnl";
import { measuredFrom, plan } from "./operator";
import { SIM_WINDOW_SECS, payPresence, presentIn, timingFor, uptimePercent } from "./timing";
import { rewardFor } from "./watcher";

const ROOT = path.join(__dirname, "..", "..");
/** 51F: on a public network, how often the lists that take a whole-program search are found
 *  again (64E: every 30 minutes; was 5). */
const LIST_EVERY_MS = 30 * 60_000;
/** 64E: on a public network, the reading cycle runs every 30 seconds while someone has looked
 *  at the site in the last 5 minutes; with nobody looking, every 10 minutes - and at the
 *  window's close and the next one's opening, so the history misses nothing. */
const VISITED_WITHIN_MS = 5 * 60_000;
const NOBODY_LOOKING_MS = 10 * 60_000;

/** 64E: how long the site's reading cycle waits on a public network (pure: tests/node-use.ts). */
export function siteCycleMs(sinceVisitMs: number, nowSecs: number, windowOpen: boolean, closesAt: number | null, nextOpensAt: number | null): number {
  if (sinceVisitMs < VISITED_WITHIN_MS) return 30_000;
  const next = windowOpen ? closesAt : nextOpensAt;
  const untilNext = next !== null && next > nowSecs ? (next - nowSecs) * 1000 + 5_000 : Infinity;
  return Math.max(30_000, Math.min(NOBODY_LOOKING_MS, untilNext));
}
const DIST = path.join(ROOT, "app", "dist");
/** The operator download (deploy/package.sh builds it here): the package and its manifest. */
const DOWNLOAD = path.join(ROOT, "download");
const TEXT = [...JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8")).full_text as string];

/** The download's manifest (written by deploy/package.sh), if a package has been built. */
export function downloadManifest(): { file: string; bytes: number; sha256: string; version: string; builtAt: string } | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(DOWNLOAD, "manifest.json"), "utf8"));
    return typeof m?.file === "string" && typeof m?.sha256 === "string" ? m : null;
  } catch {
    return null;
  }
}

const n = (x: any) => (x === null || x === undefined ? 0 : typeof x === "number" ? x : Number(x.toString()));
const s = (x: any) => (x === null || x === undefined ? "0" : x.toString()); // big numbers stay exact as text
const variant = (e: any) => (e && typeof e === "object" ? Object.keys(e)[0] : String(e));
const short = (k: PublicKey | string) => {
  const t = typeof k === "string" ? k : k.toBase58();
  return `${t.slice(0, 4)}…${t.slice(-4)}`;
};

export { uptimePercent };

/** Trading volume from the pools' fee totals (decision GGGGGGGG). Every swap pays
 *  fee = ceil(amount in x fee rate), in the token it pays in, and the pool keeps the running
 *  total by token; so between two snapshots, volume in = fee growth / fee rate. Each step
 *  uses the fee rate of the later snapshot (a governance change mid-step reads slightly off),
 *  and the rounding up adds at most 1/fee-rate base units per swap (334 at 0.30%). Volumes
 *  are base units; a window's volume is the growth between the snapshot taken as it closed
 *  and the one as the window before it closed. */
export function tradingFrom(snapshots: any[], windows: any[]) {
  const keys = ["sol_fees_q", "sol_fees_t", "usdc_fees_q", "usdc_fees_t"] as const;
  const cum: { at: number; v: bigint[]; row: any }[] = [];
  let prev: any = null;
  let v = [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
  for (const r of snapshots) {
    if (r.fee_bps === null || r.fee_bps === undefined || r.sol_fees_q === null || r.sol_fees_q === undefined) continue; // older rows
    const bps = BigInt(r.fee_bps);
    v = v.map((x, k) => x + ((BigInt(r[keys[k]]) - (prev ? BigInt(prev[keys[k]]) : BigInt(0))) * BigInt(10_000)) / bps);
    cum.push({ at: r.at, v, row: r });
    prev = r;
  }
  const at = (t: number) => {
    let best: (typeof cum)[number] | null = null;
    for (const c of cum) if (c.at <= t) best = c; else break;
    return best;
  };
  const units = (x: bigint, d: number) => Number(x) / 10 ** d;
  const perWindow = [];
  let before = [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
  for (const w of windows) {
    if (!w.closed_at) continue;
    const c = at(w.closed_at);
    if (!c) continue;
    const d = c.v.map((x, k) => x - before[k]);
    before = c.v;
    const solUsd = c.row.sol_usd ?? null;
    const usd = solUsd === null ? null
      : units(d[0], 9) * solUsd + units(d[1], 9) * (c.row.sol_price ?? 0) * solUsd + units(d[2], 6) + units(d[3], 9) * (c.row.usdc_price ?? 0);
    perWindow.push({ idx: w.idx, solIn: units(d[0], 9), solPoolZiranIn: units(d[1], 9), usdcIn: units(d[2], 6), usdcPoolZiranIn: units(d[3], 9), usd });
  }
  const last = cum.length ? cum[cum.length - 1].v : [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
  return {
    // Totals in base units (exact text): ZIRAN/SOL buys (SOL in) and sells (ZIRAN in), ZIRAN/USDC the same.
    totals: { solPoolQuoteIn: last[0].toString(), solPoolZiranIn: last[1].toString(), usdcPoolQuoteIn: last[2].toString(), usdcPoolZiranIn: last[3].toString() },
    since: cum.length ? cum[0].at : null,
    windows: perWindow,
  };
}

/** Backing per ZIRAN (the app's Asset Backing page; ziran-amm's `quote_backing`, decision V):
 *  the treasury's SOL and USDC reserves plus the SOL and USDC side of the protocol's own
 *  pool positions, over all ZIRAN in existence. ZIRAN held anywhere counts for nothing. SOL is
 *  valued as the program values it - by the two pools' own prices - or, until ZIRAN/USDC
 *  opens, by the Pyth price the treasury uses (`source` says which). Dollars; display only. */
/**
 * Where every ZIRAN in existence is (in base units): the places the protocol holds it,
 * named, and whatever is left - which is in people's wallets. The parts always add up
 * to the supply; if the protocol's own places ever held more than the supply, `wallets`
 * would come out negative, and that is shown, not hidden.
 */
export function whereZiranIs(supply: bigint, held: { pools: { name: string; ziran: bigint }[]; waitingRoom: bigint; usdcQueue: bigint; operatorPools: bigint; burnVault: bigint }) {
  const inPools = held.pools.reduce((x, p) => x + p.ziran, BigInt(0));
  const protocol = inPools + held.waitingRoom + held.usdcQueue + held.operatorPools + held.burnVault;
  return {
    pools: held.pools.map((p) => ({ name: p.name, ziran: p.ziran.toString() })),
    waitingRoom: held.waitingRoom.toString(), usdcQueue: held.usdcQueue.toString(),
    operatorPools: held.operatorPools.toString(), burnVault: held.burnVault.toString(),
    wallets: (supply - protocol).toString(),
  };
}

export function backingOf(pools: any[], treasury: any, supply: bigint, pythSolUsd: number | null) {
  if (!treasury) return null;
  const sol = pools.find((x) => x.name === "ZIRAN/SOL");
  const usdc = pools.find((x) => x.name === "ZIRAN/USDC");
  const share = (p: any) => (p && BigInt(p.lpSupply) > BigInt(0) ? (BigInt(p.quoteReserve) * BigInt(p.protocolLp)) / BigInt(p.lpSupply) : BigInt(0));
  const lpSol = share(sol), lpUsdc = share(usdc);
  const implied = sol?.price && usdc?.price ? usdc.price / sol.price : null; // dollars per SOL, by the pools
  const solPrice = implied ?? pythSolUsd;
  const reserveSol = BigInt(treasury.solReserve), reserveUsdc = BigInt(treasury.usdcReserve);
  const solSide = Number(lpSol + reserveSol) / 1e9, usdcSide = Number(lpUsdc + reserveUsdc) / 1e6;
  const totalUsd = solPrice === null ? null : usdcSide + solSide * solPrice;
  const ziranSupply = Number(supply) / 1e9;
  return {
    solPriceUsd: solPrice, source: implied !== null ? "pools" : pythSolUsd !== null ? "pyth" : null,
    protocolLpSol: lpSol.toString(), protocolLpUsdc: lpUsdc.toString(), reserveSol: reserveSol.toString(), reserveUsdc: reserveUsdc.toString(),
    reservesUsd: solPrice === null ? null : Number(reserveUsdc) / 1e6 + (Number(reserveSol) / 1e9) * solPrice,
    liquidityUsd: solPrice === null ? null : Number(lpUsdc) / 1e6 + (Number(lpSol) / 1e9) * solPrice,
    totalUsd, perZiranUsd: totalUsd === null || ziranSupply <= 0 ? null : totalUsd / ziranSupply,
  };
}

export class Dashboard {
  private readonly conn: Connection;
  private readonly p: any;
  private readonly a: ReturnType<typeof pdas>;
  private readonly store: Store;
  private server?: http.Server;
  private stopped = false;
  private lastSnapshotAt = 0;
  private names = new Map<string, string>();
  readonly views: AppViews;
  // The practice wallet's routes (relay.ts).
  private readonly actions: Action[];
  /** Phone alerts about proposals (proposalwatch.ts; 10P, 10T): the one thing this server
   *  sends anywhere on its own. */
  private readonly alerter = new Alerter("results", (m) => this.log(m));
  private readonly mine = myWallet();
  private genesisHash: string | null = null;
  private usdcMint: string | null = null;
  /** 51F: this server's own lookups of the chain (not written to a file - it isn't an operator). */
  private readonly meter: Meter;
  private readonly startedAt = Date.now();
  /** 51F: the reading cycle's accounts in one batch (public networks only). */
  private readonly passReads: PassReads;
  /** 51F: lists that take a whole-program search, found again every 5 minutes on a public
   *  network; in between, the same records are read in one batch. */
  private readonly lists = new Map<string, { at: number; keys: PublicKey[] }>();
  /** A wallet: 20 transactions a minute. Everyone together: 300 a minute. (Until 6b-ii-d a
   *  wallet was also held to one a second, counted from when the last one was sent; a person
   *  acting straight after a transaction landed - bless, then accelerate - ran into it.) */
  private readonly sendLimit = new Limiter(20, 0);
  private readonly allSends = new Limiter(300, 0);
  /** Practice SOL: one press every 5 seconds a wallet, 60 a minute for everyone. */
  private readonly faucetLimit = new Limiter(6, 5000);
  private readonly allFaucet = new Limiter(60, 0);
  /** 52E: from the internet, one visitor (by address): reads and transactions a minute. */
  private readonly visitorReads = new Limiter(VISITOR_READS_PER_MIN, 0);
  private readonly visitorSends = new Limiter(VISITOR_SENDS_PER_MIN, 0);
  /** 52A: the hosted page's addresses, which may read this server from the browser. */
  private readonly origins = siteOrigins(process.env.ZIRAN_SITE_ORIGINS);

  constructor(private readonly port: number, private readonly host: string) {
    const { conn, programs } = connect(Keypair.generate()); // never signs anything
    this.meter = new Meter("site", "indexer", undefined, null).watch(conn);
    this.passReads = new PassReads(conn);
    this.conn = conn;
    this.p = programs;
    this.a = pdas(programs);
    this.store = new Store(path.join(dataDir(), "dashboard.sqlite"));
    this.store.exec(`
      CREATE TABLE IF NOT EXISTS windows (
        idx INTEGER PRIMARY KEY, chapter INTEGER, character TEXT, ceremonial INTEGER,
        participants INTEGER, hash_winners INTEGER, facts INTEGER, blessings INTEGER, blessing_slots INTEGER,
        minted TEXT, expected TEXT, lottery_winner INTEGER, opened_at INTEGER, closed_at INTEGER);
      CREATE TABLE IF NOT EXISTS snapshots (
        at INTEGER PRIMARY KEY, supply TEXT, minted TEXT, burned TEXT, sol_price REAL, usdc_price REAL,
        pending_sol TEXT, blessed INTEGER, windows_settled INTEGER);`);
    // Trading (FFFFFFFF/GGGGGGGG): each snapshot also keeps both pools' fee totals (base
    // units, per token), the fee rate then, and SOL's dollar price. Added after the first
    // runs, so older snapshots have them empty (the store keeps its tables across updates).
    // backing: the protocol's assets per ZIRAN, in dollars (the app's Asset Backing page).
    for (const col of ["sol_fees_q TEXT", "sol_fees_t TEXT", "usdc_fees_q TEXT", "usdc_fees_t TEXT", "fee_bps INTEGER", "sol_usd REAL", "backing REAL"]) {
      try { this.store.exec(`ALTER TABLE snapshots ADD COLUMN ${col}`); } catch { /* already there */ }
    }
    // 70D: whether a window was counted one wallet at a time (66). For those, `facts` holds the
    // attempts its wallets' tallies counted, filled in when its books are closed (appviews.ts).
    try { this.store.exec("ALTER TABLE windows ADD COLUMN tallies INTEGER"); } catch { /* already there */ }
    // 71F: in a tally window, wallets an indexer listed that were left without a confirmed tally.
    try { this.store.exec("ALTER TABLE windows ADD COLUMN missed INTEGER"); } catch { /* already there */ }
    this.store.exec("CREATE TABLE IF NOT EXISTS sent_alerts (key TEXT PRIMARY KEY, at INTEGER)");
    // 23L: operators' alerts, taken with their signed readings - each one once.
    alertTables(this.store);
    // What each operator costs to run (costs.ts): readings of every daemon's own counter,
    // taken about once a minute, and the transactions that landed from each signing key.
    this.store.exec(`CREATE TABLE IF NOT EXISTS cost_samples (at_real INTEGER PRIMARY KEY, at_chain INTEGER, body TEXT);
      CREATE TABLE IF NOT EXISTS cost_landed (name TEXT PRIMARY KEY, last_sig TEXT, landed INTEGER)`);
    // 46G: what operators are paid - each payout read from its transaction's log once its day
    // has been paid (pnl.ts), with the prices when it was read, to set against what they cost.
    this.store.exec(`CREATE TABLE IF NOT EXISTS operator_pay (role INTEGER, day INTEGER, operator TEXT, sol TEXT, usdc TEXT, ziran TEXT, refund TEXT,
        sol_usd REAL, ziran_usd REAL, PRIMARY KEY (role, day, operator));
      CREATE TABLE IF NOT EXISTS pay_days (role INTEGER, day INTEGER, at_chain INTEGER, PRIMARY KEY (role, day))`);
    if (process.env.ZIRAN_MY_WALLET && !this.mine) this.log("ZIRAN_MY_WALLET is set but isn't a Solana address - ignored");
    this.views = new AppViews(this.conn, this.p, this.a, this.store, (m) => this.log(m));
    const idl = (name: string) => JSON.parse(fs.readFileSync(path.join(IDL_DIR, `${name}.json`), "utf8"));
    this.actions = actionsFrom({ mining: idl("ziran_mining"), amm: idl("ziran_amm"), governance: idl("ziran_governance"), keeper: idl("ziran_keeper"), indexer: idl("ziran_indexer") });
  }

  private lastCostSampleAt = 0;
  private lastPaySampleAt = 0;

  /** 46G: reads the payouts of each payout day once it has been paid in full (or can no
   *  longer be: a day nobody opened during its roll call), for both roles, about once a
   *  minute - every day from the oldest not read yet (two weeks back the first time). */
  private async samplePay(state: any) {
    const real = Math.floor(Date.now() / 1000);
    if (real - this.lastPaySampleAt < (state.build.windowSecs <= 120 ? 10 : 60)) return;
    this.lastPaySampleAt = real;
    const t = timingFor(state.build.windowSecs);
    const dayLen = 8 * t.heartbeatPeriodSecs;
    const today = Math.floor(state.now / dayLen);
    const prices = { solUsd: state.solUsd ?? null, ziranUsd: (state.pools ?? []).find((x: any) => x.name === "ZIRAN/SOL")?.priceUsd ?? null };
    for (const role of [0, 1]) {
      // From the oldest day not read yet (two weeks back when this site first looks).
      const key = `payFrom:${role}`;
      let from = Number(this.store.get(key) ?? Math.max(0, today - 14));
      const done = new Set((this.store.all("SELECT day FROM pay_days WHERE role = ? AND day >= ?", role, from) as any[]).map((r) => r.day));
      while (done.has(from)) from++;
      this.store.set(key, from);
      for (let d = from; d < today; d++) {
        if (done.has(d) || state.now < (d + 1) * dayLen + t.rollCallSecs) continue;
        const rec: any = await this.p.treasury.account.payoutDay.fetchNullable(payoutDayAddress(this.p.treasury.programId, role, d));
        if (rec && n(rec.entriesSettled) < n(rec.entries)) continue; // not paid in full yet
        for (const x of await payoutsOfDay(this.conn, this.p.treasury.programId, role, d)) {
          this.store.run("INSERT OR IGNORE INTO operator_pay VALUES (?,?,?,?,?,?,?,?,?)", role, d, x.operator, x.sol.toString(), x.usdc.toString(), x.ziran.toString(), x.refund.toString(), prices.solUsd, prices.ziranUsd);
        }
        this.store.run("INSERT OR IGNORE INTO pay_days VALUES (?,?,?)", role, d, state.now);
      }
    }
  }

  /** 46G/46I: what an operator of each role is paid a day (its last 7 payout days that paid
   *  anyone) against what it costs a day at this run's size (`atThisSize`, per production day). */
  private pnlOf(state: any, atThisSize: any) {
    const names = new Map<string, string>([...state.keepers, ...state.indexers].map((o: any) => [o.address, o.name]));
    // 75C: whether each one is short of the stake requirement now, and whether its pay has stopped for it.
    const standing = new Map<string, any>([...state.keepers, ...state.indexers].map((o: any) => [o.address, o]));
    const dayLen = 8 * timingFor(state.build.windowSecs).heartbeatPeriodSecs;
    const out: any = { days: 7 };
    const operators: any[] = [];
    for (const [role, key] of [[0, "keeper"], [1, "indexer"]] as const) {
      const days = (this.store.all("SELECT DISTINCT day FROM operator_pay WHERE role = ? ORDER BY day DESC LIMIT 7", role) as any[]).map((r) => r.day);
      const rows: any[] = days.length ? this.store.all(`SELECT * FROM operator_pay WHERE role = ? AND day >= ?`, role, Math.min(...days)) : [];
      const usd = (r: any) => payoutUsd({ sol: BigInt(r.sol), usdc: BigInt(r.usdc), ziran: BigInt(r.ziran), refund: BigInt(r.refund) }, { solUsd: r.sol_usd, ziranUsd: r.ziran_usd });
      const vals = rows.map(usd);
      const known = vals.filter((v): v is number => v !== null);
      // Per operator-day: an operator paid on 5 of the 7 days counts 5 times.
      const payUsd = rows.length && known.length === rows.length ? known.reduce((x, y) => x + y, 0) / rows.length : null;
      const cost = atThisSize?.[key];
      out[key] = {
        operatorDays: rows.length, daysPaid: days.length,
        sol: rows.reduce((x, r) => x + Number(BigInt(r.sol) + BigInt(r.refund)) / 1e9, 0) / Math.max(1, rows.length),
        usdc: rows.reduce((x, r) => x + Number(r.usdc) / 1e6, 0) / Math.max(1, rows.length),
        ziran: rows.reduce((x, r) => x + Number(r.ziran) / 1e9, 0) / Math.max(1, rows.length),
        ...(cost ? pnl(payUsd, cost.credits ?? cost.lookups, cost.feesSol, state.solUsd ?? null) : { payUsd, plan: null, netUsd: null }),
      };
      const by = new Map<string, { days: number; usd: number; unknown: boolean }>();
      rows.forEach((r, k) => {
        const b = by.get(r.operator) ?? { days: 0, usd: 0, unknown: false };
        b.days++;
        if (vals[k] === null) b.unknown = true; else b.usd += vals[k]!;
        by.set(r.operator, b);
      });
      // Everything recorded for each operator (base units), for checking against what it holds.
      const totals = new Map<string, { sol: bigint; usdc: bigint; ziran: bigint; refund: bigint; days: number; last: number }>();
      for (const r of this.store.all("SELECT * FROM operator_pay WHERE role = ?", role) as any[]) {
        const t = totals.get(r.operator) ?? { sol: BigInt(0), usdc: BigInt(0), ziran: BigInt(0), refund: BigInt(0), days: 0, last: -1 };
        t.last = Math.max(t.last, Number(r.day));
        t.sol += BigInt(r.sol); t.usdc += BigInt(r.usdc); t.ziran += BigInt(r.ziran); t.refund += BigInt(r.refund); t.days++;
        totals.set(r.operator, t);
      }
      for (const [address, t] of totals) {
        const b = by.get(address);
        operators.push({
          role: key, address, name: names.get(address) ?? null, days: b?.days ?? 0, payUsd: !b || b.unknown ? null : b.usd / b.days,
          // 75C: the payout day it was last paid for, how long ago that day ended, and its stake now.
          lastPaidDay: t.last, lastPaidAgo: t.last >= 0 ? Math.max(0, state.now - (t.last + 1) * dayLen) : null,
          stakeShort: !!standing.get(address)?.underfundedSince || false,
          payStopped: !!standing.get(address)?.payStopsAt && state.now >= standing.get(address).payStopsAt,
          total: { days: t.days, sol: t.sol.toString(), usdc: t.usdc.toString(), ziran: t.ziran.toString(), refund: t.refund.toString() },
        });
      }
    }
    out.operators = operators;
    return out;
  }

  /** 21A: the latest counters each operator sent, by signing address. */
  private readonly postedReadings = new Map<string, { reading: MeterFile; receivedAt: number }>();
  private readonly readingLimit = new Limiter(12, 4000);

  /** An operator's own counters, signed with its operator key (meter.ts). Taken only from
   *  a key registered as a keeper or an indexer on the chain; the newest one is kept. */
  private async costReading(body: any): Promise<[number, object]> {
    const now = Math.floor(Date.now() / 1000);
    const checked = checkReading(body, now);
    if ("why" in checked) return [400, { error: `Not taken: ${checked.why}.` }];
    if (!this.readingLimit.allow(checked.by, Date.now())) return [429, { error: "Too many at once." }];
    const state = JSON.parse(await this.stateJson());
    const known = [...state.keepers, ...state.indexers].find((o: any) => o.address === checked.by);
    if (!known) return [403, { error: "Not taken: that key isn't a registered keeper or indexer on this chain." }];
    if (known.kind !== checked.reading.role) return [400, { error: `Not taken: that key is registered as ${known.kind === "indexer" ? "an indexer" : "a keeper"}.` }];
    this.postedReadings.set(checked.by, { reading: checked.reading, receivedAt: now });
    this.takeOperatorAlerts(checked.by, known.name ?? checked.reading.name, checked.alerts);
    return [200, { ok: true }];
  }

  /** 23L: an operator's alerts, from its signed reading, go into this site's own alert
   *  history (what /api/alerts and the readout show), named by operator, each one once. */
  takeOperatorAlerts(by: string, name: string, alerts: AlertRecord[]) {
    takeOperatorAlerts(this.store, path.join(homeDir(), "alerts.jsonl"), by, name, alerts);
  }

  /** The transactions that have landed from a signing key so far: counted from the chain
   *  itself, a page at a time, from where the last count stopped. */
  private async landedFrom(name: string, address: string): Promise<number> {
    const row = this.store.all("SELECT last_sig, landed FROM cost_landed WHERE name = ?", name)[0];
    let landed = row?.landed ?? 0;
    const until: string | undefined = row?.last_sig ?? undefined;
    let newest: string | undefined, before: string | undefined;
    for (let page = 0; page < 20; page++) {
      const sigs = await this.conn.getSignaturesForAddress(new PublicKey(address), { until, before, limit: 1000 }, "confirmed");
      if (!sigs.length) break;
      newest ??= sigs[0].signature;
      landed += sigs.length;
      if (sigs.length < 1000) break;
      before = sigs[sigs.length - 1].signature;
    }
    if (newest) this.store.run("INSERT INTO cost_landed (name, last_sig, landed) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET last_sig = excluded.last_sig, landed = excluded.landed", name, newest, landed);
    return landed;
  }

  /** One reading of every operator's counter (its meter file) with its landed transactions,
   *  about once a minute (every 10 seconds on the 60-second test build). */
  private async sampleCosts(state: any) {
    const every = this.slow ? 300 : state.build.windowSecs <= 120 ? 10 : 60;
    const real = Math.floor(Date.now() / 1000);
    if (real - this.lastCostSampleAt < every) return;
    this.lastCostSampleAt = real;
    const readings: Reading[] = [];
    for (const o of [...state.keepers, ...state.indexers] as any[]) {
      // Its counters: sent to this site by the operator itself, signed (21A) - wherever it
      // runs - or read from this machine's own folder (the daemons a test starts beside
      // the site). Under the name the site knows it by, so readings line up over time.
      let file: MeterFile | undefined;
      const sent = this.postedReadings.get(o.address);
      if (sent && real - sent.receivedAt <= 300) file = sent.reading;
      else {
        try {
          file = JSON.parse(fs.readFileSync(path.join(costsDir(), `${o.name}.json`), "utf8"));
        } catch {
          continue; // an operator that doesn't report here, or hasn't yet
        }
      }
      const { hours: _hours, ...totals } = file!;
      readings.push({ ...totals, name: o.name, landed: await this.landedFrom(o.name, o.address) });
    }
    if (!readings.length) return;
    this.store.run("INSERT OR REPLACE INTO cost_samples VALUES (?, ?, ?)", real, state.now, JSON.stringify(readings));
    this.store.run("DELETE FROM cost_samples WHERE at_real < ?", real - 3 * 86_400);
  }

  /** What an operator of each role costs to run: measured over the last day of chain time
   *  (or as much as there is), and projected to more blessed wallets (costs.ts). */
  costs(state: any) {
    const latest = this.store.all("SELECT * FROM cost_samples ORDER BY at_real DESC LIMIT 1")[0];
    const pace = paceOf(state.build.windowSecs);
    // From the earliest reading in the last day of chain time that has every operator the
    // latest one has (an operator that joined since is measured from when it joined).
    const names = (row: any) => new Set((JSON.parse(row.body) as Reading[]).map((r) => r.name));
    const now = latest ? [...names(latest)] : [];
    const first = latest ? this.store.all("SELECT * FROM cost_samples WHERE at_chain >= ? ORDER BY at_real", latest.at_chain - 86_400 / pace).find((row: any) => { const had = names(row); return now.every((x) => had.has(x)); }) : null;
    // Each role's share of all the fees the protocol's own liquidity earns.
    const ops = opsSplit(this.p.amm);
    const split = { keeperPct: (OPS_SHARE_PCT * ops.keeperPct) / 100, indexerPct: (OPS_SHARE_PCT * ops.indexerPct) / 100 };
    if (!latest || !first || latest.at_real - first.at_real < 30) return { ready: false, why: "Not measured yet: the figures need the daemons' counters read twice, a little apart.", split };
    const [from, to] = [JSON.parse(first.body) as Reading[], JSON.parse(latest.body) as Reading[]];
    const t = timingFor(state.build.windowSecs);
    const facts = this.store.all("SELECT COALESCE(SUM(facts), 0) n FROM windows WHERE closed_at > ? AND closed_at <= ?", first.at_chain, latest.at_chain)[0].n as number;
    const stretch: Stretch = {
      realSecs: latest.at_real - first.at_real, chainSecs: latest.at_chain - first.at_chain, pollMs: t.pollMs, quietMs: t.quietMs, indexerPassSecs: t.indexerPassSecs,
      windowSecs: state.build.windowSecs, pace, wallets: state.protocol.blessedWallets, facts, rotation: state.protocol.rotationSize,
    };
    const keeper = measure("keeper", from, to), indexer = measure("indexer", from, to);
    return {
      ready: true, split, stretch, measured: { keeper, indexer },
      // Each operator's own totals at the latest reading (since its counter began).
      at: latest.at_chain,
      operators: to.map((r) => ({ name: r.name, role: r.role, since: r.since, lookups: Object.values(r.lookups).reduce((x, y) => x + y, 0), sent: r.sent, landed: r.landed })),
      atThisSize: project(keeper, indexer, stretch, stretch.wallets),
      projections: SIZES.map((w) => project(keeper, indexer, stretch, w)),
      // 46G: pay against cost, per operator per day, at this run's size.
      pnl: this.pnlOf(state, project(keeper, indexer, stretch, stretch.wallets)),
    };
  }

  /** A phone alert when a proposal opens, and a reminder in its last tenth unless the
   *  operator's wallet (ZIRAN_MY_WALLET) has voted. Each goes out once, ever: the keys sent
   *  are kept in this server's own database, so a restart doesn't repeat them. */
  private async watchProposals(state: any) {
    const open = ((state.proposals ?? []) as any[]).filter((x) => x.status === "voting" && state.now < x.votingEndsAt);
    if (!open.length) return;
    const g = this.p.governance;
    const stand = new Map<number, Mine>();
    if (this.mine) {
      const me = new PublicKey(this.mine);
      const blessing: any = await this.p.mining.account.blessingRecord.fetchNullable(this.a.blessing(me));
      const id64 = (i: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(i)); return b; };
      const receipts: any[] = await g.account.voteRecord.fetchMultiple(open.map((x) => PublicKey.findProgramAddressSync([Buffer.from("vote"), id64(x.id), me.toBuffer()], g.programId)[0]));
      open.forEach((x, i) => stand.set(x.id, standing(this.mine, blessing ? n(blessing.blessedAtSlot) : null, x.createdSlot, !!receipts[i])));
    }
    const sent = (key: string) => this.store.all("SELECT 1 FROM sent_alerts WHERE key = ?", key).length > 0;
    for (const al of alertsDue(open, state.now, sent, (id) => stand.get(id) ?? "none")) {
      this.store.run("INSERT OR IGNORE INTO sent_alerts VALUES (?, ?)", al.key, state.now);
      await this.alerter.send(al.key, al.title, al.message, al.priority);
      this.log(`proposal alert: ${al.title} - ${al.message}`);
    }
  }

  /** Which network the chain is: read once (a chain's first block never changes). Until it
   *  has been read the answer is null, so the POST routes stay shut. */
  private async net(): Promise<Network | null> {
    if (!this.genesisHash) {
      try {
        this.genesisHash = await this.conn.getGenesisHash();
        const n = networkOf(this.genesisHash, TEST_AS_DEVNET);
        this.log(n === "practice" ? "this is a practice chain: the practice wallet's routes are open"
          : n === "devnet" ? `this is devnet${TEST_AS_DEVNET ? " (a practice chain treated as devnet - ZIRAN_TEST_AS_DEVNET, tests only)" : ""}: real wallets sign, the server passes their transactions on; no practice wallet or practice SOL`
          : `this is ${n}: the page only reads; nothing is passed on`);
      } catch {
        return null;
      }
    }
    return networkOf(this.genesisHash, TEST_AS_DEVNET);
  }

  /** Whether the chain is a practice chain (the practice wallet and practice SOL). */
  private async practice(): Promise<boolean> {
    return (await this.net()) === "practice";
  }

  /** 51F: on a public network the site reads the chain less often and shares its views for
   *  longer - a public node charges by the lookup. */
  private slow = false;
  /** 64E: when someone last asked the site for anything (an operator's cost counters aside). */
  private lastVisitAt = 0;
  /** 64E: wakes the reading cycle early (a visitor after a quiet stretch). */
  private wake: (() => void) | null = null;

  /** What the browser needs to build a transaction itself. */
  private async practiceView(light = false) {
    const network = await this.net();
    const practice = network === "practice";
    // Whether this browser can act here at all (practice wallet, or a real wallet on devnet).
    // `light` (51F): the page's regular check - what it builds with only comes when it builds.
    const acts = sendsOpenOn(network);
    const build = acts && !light;
    // The stand-in USDC's address, which the browser needs for the ZIRAN/USDC pool (it never changes).
    if (!this.usdcMint) this.usdcMint = ((await this.p.treasury.account.treasury.fetchNullable(this.a.treasury)) as any)?.usdcMint?.toBase58() ?? null;
    return {
      practice,
      network,
      /** 51D: "practice" (the practice wallet), "wallet" (the browser's own wallet), or null (read only). */
      signing: signingOn(network),
      actions: acts ? actionNames(this.actions) : [],
      programs: {
        mining: this.p.mining.programId.toBase58(), treasury: this.p.treasury.programId.toBase58(), amm: this.p.amm.programId.toBase58(), governance: this.p.governance.programId.toBase58(),
        keeper: this.p.keeper.programId.toBase58(), indexer: this.p.indexer.programId.toBase58(),
      },
      // The keeper last in the keeper list, which moves into a leaving keeper's place (read
      // fresh for each transaction the browser builds).
      lastKeeper: build ? ((await listedKeepers(this.conn, this.p, this.a.keeperList)).pop()?.toBase58() ?? null) : null,
      usdcMint: this.usdcMint,
      // The number the next proposal must take (read fresh for each transaction the browser builds).
      nextProposalId: build ? JSON.parse(await this.stateJson()).governance?.nextProposalId ?? null : null,
      blockhash: build ? (await this.conn.getLatestBlockhash("confirmed")).blockhash : null,
      faucet: { lamports: String(FAUCET_LAMPORTS), capLamports: String(FAUCET_CAP_LAMPORTS) },
      // 51E: devnet SOL comes from a public faucet, not from this site - QuickNode's since
      // 55A (2026-10-24): Solana's own now wants a GitHub sign-in that testers may not have.
      faucetUrl: network === "devnet" ? "https://faucet.quicknode.com/solana/devnet" : null,
    };
  }

  /** What a newcomer's machine needs to know about this network: the node this site
   *  itself uses. (`indexers` is what the chain says - each indexer's own recorded
   *  address, 13A; the site keeps no list of its own.) */
  private async network(askedHost?: string, isPublic = false) {
    let indexers: string[] = [];
    try { indexers = (await indexerAddresses(this.p)).map((x) => x.url); } catch { /* shown empty */ }
    // The node as the asker's machine reaches it (14F): this site's own node address is
    // local when both live on one machine, which would point a newcomer at itself.
    // 52D: from the internet, only a node the owner chose to publish - never this server's
    // own, which holds the provider's key. Null: bring your own node.
    const rpc = isPublic ? publicRpc(process.env.ZIRAN_PUBLIC_RPC) : nodeAddressFor(rpcUrl(), askedHost, process.env.ZIRAN_PUBLIC_RPC || undefined);
    return { rpc, practice: await this.practice(), network: await this.net(), genesisHash: this.genesisHash, indexers };
  }

  /** Whether each indexer can be read where it says it is (13C): asked from this site's
   *  own machine about every 30 seconds - its /health must answer with the indexer's own
   *  signing address. Keepers elsewhere may see differently; this is the site's view. */
  private readonly readable = new Map<string, { ok: boolean; why: string; at: number }>();
  private lastProbeAt = 0;
  private async probeIndexers() {
    // Every 30 seconds; every 5 minutes on a public network (51F).
    if (Date.now() - this.lastProbeAt < (this.slow ? 300_000 : 30_000)) return;
    this.lastProbeAt = Date.now();
    const all: any[] = await this.listOf("indexers", this.p.indexer.account.indexerOperator);
    const seen = new Set<string>();
    await Promise.all(all.map(async (x) => {
      const signing = (x.account.authority as PublicKey).toBase58();
      seen.add(signing);
      const url = String(x.account.endpoint ?? "").replace(/\/+$/, "");
      const { ok, why } = "active" in x.account.status ? await readableAt(url, signing) : { ok: false, why: "it has left" };
      this.readable.set(signing, { ok, why, at: Math.floor(Date.now() / 1000) });
    }));
    for (const k of [...this.readable.keys()]) if (!seen.has(k)) this.readable.delete(k);
  }

  /** Passes one signed transaction on to the chain and waits for it to land.
   *  Returns the HTTP status and the answer. */
  private async relay(body: any): Promise<[number, object]> {
    if (!sendsOpenOn(await this.net())) return [403, { error: "This route exists only on a practice chain and on devnet." }];
    if (typeof body?.tx !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(body.tx)) return [400, { error: "Nothing to send." }];
    const raw = Buffer.from(body.tx, "base64");
    const c = checkTransaction(raw, this.actions);
    if (!c.ok) {
      // A wallet may add steps of its own; the log says whose, so they can be looked at.
      const extra = programsIn(raw, this.actions.map((x) => x.program));
      this.log(`not passed on: ${c.why}${extra.length ? ` (steps for ${extra.join(", ")})` : ""}`);
      return [400, { error: `Not passed on: ${c.why}.` }];
    }
    if (!this.allSends.allow("all", Date.now()) || !this.sendLimit.allow(c.wallet, Date.now())) return [429, { error: "Too many at once. Wait a moment and try again." }];
    let signature: string;
    try {
      // The chain tries the transaction first (a simulation) and refuses it here, at no
      // cost to the wallet, if a program would refuse it.
      signature = await this.conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 3 });
    } catch (e: any) {
      const code = errorCode(e);
      this.log(`${c.action} from ${short(c.wallet)} refused by the chain: ${code}`);
      return [400, { error: plainRefusal(code), code }];
    }
    // Up to 40 seconds for it to land.
    for (let i = 0; i < 80; i++) {
      const st = (await this.conn.getSignatureStatuses([signature])).value[0];
      if (st?.err) {
        this.log(`${c.action} from ${short(c.wallet)} failed on the chain: ${JSON.stringify(st.err)}`);
        return [400, { error: "The chain took the transaction but it failed. Its fee was paid; nothing else changed.", signature }];
      }
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        this.log(`${c.action} from ${short(c.wallet)} passed on: ${signature}`);
        // The next read shows the result at once, not a remembered view from before it.
        this.cached = null;
        this.views.forget(c.wallet);
        // 51F: lists the site knows this changed are found again at once.
        if (c.action === "propose") this.lists.delete("proposals");
        if (c.action.startsWith("leave as") || c.action.startsWith("withdraw")) { this.lists.delete("keepers"); this.lists.delete("indexers"); }
        return [200, { ok: true, action: c.action, wallet: c.wallet, signature, slot: st.slot }];
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return [504, { error: "Sent, but the chain hasn't confirmed it yet. Check the wallet in a moment before trying again.", signature }];
  }

  /** Practice SOL from the practice chain's own faucet. The server gives nothing of its own. */
  private async practiceSol(body: any): Promise<[number, object]> {
    if (!(await this.practice())) return [403, { error: "This route exists only on a practice chain." }];
    let wallet: PublicKey;
    try {
      if (typeof body?.address !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.address)) throw new Error("no");
      wallet = new PublicKey(body.address);
    } catch {
      return [400, { error: "That isn't a Solana address." }];
    }
    const d = faucetDecision(await this.conn.getBalance(wallet, "confirmed"));
    if ("why" in d) return [400, { error: `No practice SOL: ${d.why}.` }];
    if (!this.allFaucet.allow("all", Date.now()) || !this.faucetLimit.allow(wallet.toBase58(), Date.now())) return [429, { error: "Too many at once. Wait a moment and try again." }];
    try {
      const signature = await this.conn.requestAirdrop(wallet, d.give);
      for (let i = 0; i < 60; i++) {
        const st = (await this.conn.getSignatureStatuses([signature])).value[0];
        if (st && !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
          this.log(`practice SOL: ${d.give / 1e9} SOL to ${short(wallet)}`);
          return [200, { ok: true, lamports: String(d.give), signature }];
        }
        if (st?.err) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return [502, { error: "The practice chain's faucet didn't deliver. Try again." }];
    } catch (e: any) {
      return [502, { error: `The practice chain's faucet isn't answering: ${errorCode(e)}` }];
    }
  }

  log(msg: string) {
    console.log(`${new Date().toISOString()} [dashboard] ${msg}`);
  }

  stop() {
    this.stopped = true;
    this.server?.close();
  }

  /** Names from the local setup (keeper-1 ...), where there is one; otherwise short addresses. */
  private namesReadAt = -1;
  private nameOf(k: PublicKey): string {
    // Read again whenever the file changes: an operator that joins on this machine
    // could add its name to it.
    const file = path.join(homeDir(), "setup.json");
    let changed = 0;
    try { changed = fs.statSync(file).mtimeMs; } catch { /* no local setup */ }
    if (changed !== this.namesReadAt) {
      this.namesReadAt = changed;
      try {
        const setup = JSON.parse(fs.readFileSync(file, "utf8"));
        for (const x of [...(setup.keepers ?? []), ...(setup.indexers ?? []), ...(setup.indexer ? [setup.indexer] : [])]) {
          if (x?.signing && x?.name) this.names.set(x.signing, x.name);
        }
      } catch {
        /* no local setup: short addresses */
      }
    }
    return this.names.get(k.toBase58()) ?? short(k);
  }

  /** SOL's dollar price from the Pyth account the treasury uses (display only; null if it
   *  can't be read). PriceUpdateV2: a fully verified message starts at byte 41; the price
   *  is 32 bytes in, the exponent 48 bytes in. */
  private async solUsd(): Promise<number | null> {
    const d = (await this.conn.getAccountInfo(PYTH_SOL_USD, "confirmed"))?.data;
    if (!d || d.length < 93 || d[40] !== 1) return null;
    const price = Number(d.readBigInt64LE(73));
    const expo = d.readInt32LE(89);
    return price > 0 && expo <= 0 && expo >= -18 ? price * 10 ** expo : null;
  }

  private async tokenAmount(account: PublicKey): Promise<bigint> {
    const info = await this.conn.getAccountInfo(account, "confirmed");
    return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
  }

  async state() {
    const a = this.a;
    const p = this.p;
    const { slot, now } = await chainClock(this.conn);
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const genesis: any = await p.mining.account.genesisRecord.fetchNullable(a.genesis);
    const tr: any = await p.treasury.account.treasury.fetchNullable(a.treasury);
    const ammCfg: any = await p.amm.account.ammConfig.fetchNullable(a.ammConfig);
    const windowSecs = n(cfg.windowDurationSecs);
    const periodSecs = timingFor(windowSecs).heartbeatPeriodSecs; // HEARTBEAT_PERIOD_SECS for this build
    const nowPeriod = Math.floor(now / periodSecs);

    // The window in progress (or the last one opened).
    const next = n(cfg.nextWindowIndex);
    let current: any = null;
    if (next > 0) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(next - 1));
      if (w) {
        const status = variant(w.status);
        const revealed = status !== "open";
        const ci = n(w.targetCharacterIndex);
        current = {
          index: next - 1, status, chapter: n(w.chapter), ceremonial: !!w.ceremonial,
          openedAt: n(w.openedAt), closesAt: n(w.closesAt), closedAt: n(w.closedAt),
          participants: n(w.participants), blessingSlots: n(w.blessingSlots), blessingsUsed: n(w.blessingsUsed),
          factsConfirmed: n(w.factsConfirmed), hashWinners: n(w.hashWinners),
          // 70A: a window counted one wallet at a time keeps no attempt total of its own (its
          // facts_confirmed stays 0); its wallets' confirmed tallies, as copied, are added up.
          tallies: !!w.tallies,
          attemptsCounted: w.tallies ? this.views.attemptsCounted(next - 1) : n(w.factsConfirmed),
          // The character stays hidden until the window closes and reveals it.
          character: revealed ? TEXT[ci] ?? "" : "?", characterIndex: revealed ? ci : null,
        };
      }
    }

    // Supply and burns.
    const mintInfo = await this.conn.getAccountInfo(a.ziranMint, "confirmed");
    const supply = mintInfo ? mintInfo.data.readBigUInt64LE(36) : BigInt(0);
    const burns = tr
      ? { chapters: s(tr.ziranBurnedChapters), protocol: s(tr.protocolZiranBurned), claims: s(tr.ziranBurnedByClaims) }
      : { chapters: "0", protocol: "0", claims: "0" };

    // Pools.
    const solUsd = await this.solUsd();
    const feeBps = n(ammCfg?.feeBps);
    const pools: any[] = [];
    for (const [name, quote, quoteDecimals] of [["ZIRAN/SOL", NATIVE_MINT, 9], ["ZIRAN/USDC", tr?.usdcMint, 6]] as const) {
      if (!quote) continue;
      const pool: any = await p.amm.account.pool.fetchNullable(a.pool(quote));
      if (!pool) continue;
      const ziranR = n(pool.ziranReserve) / 1e9;
      const quoteR = n(pool.quoteReserve) / 10 ** quoteDecimals;
      const price = pool.open && ziranR > 0 ? quoteR / ziranR : null;
      pools.push({
        name, open: !!pool.open, ziranReserve: s(pool.ziranReserve), quoteReserve: s(pool.quoteReserve), quoteDecimals,
        price, lpSupply: s(pool.lpSupply),
        // The protocol's own share of the pool (its LP units; the rest belongs to other providers).
        protocolLp: s(await this.tokenAmount(pool.protocolLp)),
        // ZIRAN's dollar price in this pool (ZIRAN/SOL through SOL's Pyth price).
        priceUsd: price === null ? null : name === "ZIRAN/SOL" ? (solUsd === null ? null : price * solUsd) : price,
        // Every swap fee ever charged, by the token paid in: quote = buys, ZIRAN = sells.
        feesQuote: s(pool.quoteFeesTotal), feesZiran: s(pool.ziranFeesTotal),
        // The protocol's operations share (decision AA), in the quote token: paid out + still owed.
        opsQuote: (BigInt(s(pool.opsSettledQuote)) + BigInt(s(pool.opsOwedQuote))).toString(),
      });
    }

    // Treasury.
    const treasury = tr
      ? {
          pendingSol: s(Math.max(0, (await this.conn.getBalance(a.pendingSol, "confirmed")) - n(tr.pendingSolRentFloor))),
          solReserve: s(await this.tokenAmount(a.solReserve)), // wrapped SOL, held as a token account
          usdcReserve: s(await this.tokenAmount(a.usdcReserve)),
          waitingRoomZiran: s(await this.tokenAmount(tr.ziranAccount)),
          settlementsRecorded: n(tr.settlementsRecorded), settlementsPaired: n(tr.settlementsPaired),
          conversionsDone: n(tr.conversionsDone), keeperRequiredStake: s(tr.keeperRequiredStake),
          indexerRequiredStake: s(tr.indexerRequiredStake), chaptersEnded: n(tr.chaptersEnded), chaptersBurned: n(tr.chaptersBurned),
          // The settings governance can change (the app's Keepers and Governance pages).
          keeperStakeRateBps: n(tr.keeperStakeRateBps), indexerStakeRateBps: n(tr.indexerStakeRateBps),
          keeperUptimeBps: n(tr.keeperUptimeBps), indexerUptimeBps: n(tr.indexerUptimeBps),
          keeperRefundLamports: n(tr.keeperRefundLamports),
          // The deposit float (MMMMMMMM): pays the rent of keepers' records, refunded on close.
          float: await (async () => {
            const book: any = await p.treasury.account.floatBook.fetchNullable(a.floatBook);
            if (!book) return null;
            // 52G: where to give to it, and how far it goes - in windows as busy as the
            // busiest so far (the rent of every record opened in one window).
            const busiest = Math.max(n(book.maxWindowSum), n(book.currentSum));
            return {
              address: a.depositFloat.toBase58(),
              balance: s(await this.conn.getBalance(a.depositFloat, "confirmed")), toppedUp: s(book.toppedUp),
              reimbursed: s(book.reimbursed), shortfalls: n(book.shortfalls), busiestWindow: busiest,
            };
          })(),
        }
      : null;

    const backing = backingOf(pools, treasury, supply, solUsd);

    // Where every ZIRAN is (dev, 2026-10-11: the page showed the two pools and the waiting
    // room, which don't add up to what was minted - the ZIRAN queued for the USDC pool and
    // what miners hold were nowhere on it).
    const where = whereZiranIs(supply, {
      pools: pools.map((x: any) => ({ name: x.name as string, ziran: BigInt(x.ziranReserve) })),
      waitingRoom: tr ? await this.tokenAmount(tr.ziranAccount) : BigInt(0),
      usdcQueue: await this.tokenAmount(a.usdcQueueZiran),
      operatorPools: (await this.tokenAmount(a.opPool("keeper_pool", a.ziranMint))) + (await this.tokenAmount(a.opPool("indexer_pool", a.ziranMint))),
      burnVault: await this.tokenAmount(a.burnVault),
    });

    // Keepers and indexers: on-chain uptime, fee balance, and each keeper's watcher.
    const onDuty = new Set<string>();
    if (next > 0) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(next - 1));
      if (w) {
        const list = w.rotationDrawn ? w.rotation.slice(0, n(w.rotationLen)) : w.inheritedRotation.slice(0, n(w.inheritedLen));
        list.forEach((k: PublicKey) => onDuty.add(k.toBase58()));
      }
    }
    const operator = async (acct: any, kind: "keeper" | "indexer") => {
      const o = acct.account;
      const name = this.nameOf(o.authority);
      let watcher: any = null;
      if (kind === "keeper") {
        const f = path.join(homeDir(), "status", `${name}.json`);
        if (fs.existsSync(f)) {
          const st = JSON.parse(fs.readFileSync(f, "utf8"));
          watcher = { ok: st.ok, problems: st.problems, checkedAt: st.checkedAt, windowsCheckedUpTo: st.windowsCheckedUpTo };
        }
      }
      // An indexer's uptime for pay (13M): periods with its heartbeat AND reached by a
      // majority of the keepers on duty. Its heartbeats alone are given beside it.
      const beats = BigInt(o.presenceBits.toString());
      const paid = kind === "indexer" ? payPresence(beats, n(o.lastHeartbeatPeriod), BigInt(o.reachedBits.toString()), n(o.lastReachedPeriod)) : { bits: beats, last: n(o.lastHeartbeatPeriod) };
      return {
        name, kind, address: o.authority.toBase58(), status: variant(o.status), stake: s(o.stakeLamports),
        uptime: uptimePercent(paid.bits, paid.last, n(o.registeredPeriod), nowPeriod),
        heartbeatAgo: (nowPeriod - n(o.lastHeartbeatPeriod)) * periodSecs,
        balance: s(await this.conn.getBalance(o.authority, "confirmed")),
        // Its owner: the only wallet that can take it off duty and take the stake out. And,
        // once it has left, when the stake can be withdrawn.
        owner: o.withdrawAuthority.toBase58(), unlocksAt: n(o.unstakeUnlocksAt),
        // 75A/75B: when its stake fell below the requirement (0: it hasn't), and when its pay
        // stops unless it is topped up (the program's 14-day grace, per build).
        underfundedSince: n(o.underfundedSince),
        payStopsAt: n(o.underfundedSince) > 0 ? n(o.underfundedSince) + timingFor(windowSecs).stakeGraceSecs : 0,
        onDuty: onDuty.has(o.authority.toBase58()), watcher,
        // A keeper (28B): whether it is on the duty list - a founding keeper, or one that
        // has served its seasoning - and, if not, how long until its 14 days are up (0:
        // they are, and it joins once its uptime is at 90%).
        ...(kind === "keeper" ? {
          seasoned: keeperSeasoned(o),
          // 30B: taken off the duty list after a day without heartbeats; back on with its next one.
          stoodDown: keeperStoodDown(o),
          seasonsIn: keeperSeasoned(o) || keeperStoodDown(o) ? 0 : Math.max(0, n(o.registeredAt) + timingFor(windowSecs).seasoningSecs - now),
        } : {}),
        // An indexer: where keepers read it (its own record on the chain), and whether it
        // answers there when this site asks (13C). Null until first asked.
        ...(kind === "indexer" ? {
          endpoint: String(o.endpoint ?? ""), readable: this.readable.get(o.authority.toBase58()) ?? null,
          heartbeatUptime: uptimePercent(beats, n(o.lastHeartbeatPeriod), n(o.registeredPeriod), nowPeriod),
          // Whether a majority of the keepers on duty reached it in the period under way
          // and in the one before, how many have marked it so far this period, and its strikes (13K-13M).
          reachedNow: presentIn(BigInt(o.reachedBits.toString()), n(o.lastReachedPeriod), nowPeriod),
          reachedBefore: presentIn(BigInt(o.reachedBits.toString()), n(o.lastReachedPeriod), nowPeriod - 1),
          marksNow: n(o.marksPeriod) === nowPeriod ? (o.marks as any[]).length : 0,
          strikes: n(o.strikeCount),
        } : {}),
      };
    };
    const keepers = await Promise.all((await this.listOf("keepers", p.keeper.account.keeperOperator)).map((x: any) => operator(x, "keeper")));
    const indexers = await Promise.all((await this.listOf("indexers", p.indexer.account.indexerOperator)).map((x: any) => operator(x, "indexer")));
    const byName = (x: any, y: any) => x.name.localeCompare(y.name, undefined, { numeric: true });

    // Governance: the next proposal's number, and which settings have an open proposal.
    const govAddress = PublicKey.findProgramAddressSync([Buffer.from("governance")], p.governance.programId)[0];
    const gov: any = await p.governance.account.governanceConfig.fetchNullable(govAddress);
    const proposals = (await this.listOf("proposals", p.governance.account.proposal))
      .map((x: any) => {
        const pr = x.account;
        return {
          id: n(pr.id), param: variant(pr.param), value: s(pr.value), status: variant(pr.status),
          votesFor: s(pr.votesFor), votesAgainst: s(pr.votesAgainst), voters: n(pr.voters), eligible: n(pr.eligibleWallets),
          votingEndsAt: n(pr.votingEndsAt), executableAt: n(pr.executableAt), proposer: short(pr.proposer),
          createdSlot: n(pr.createdSlot), // only wallets blessed before this slot may vote on it
          createdAt: n(pr.createdAt),
        };
      })
      .sort((x: any, y: any) => y.id - x.id);

    return {
      now, slot, servedAt: Math.floor(Date.now() / 1000),
      build: {
        testTiming: !!genesis?.testTimingBuild, windowSecs, meditationSecs: n(cfg.meditationDurationSecs),
        // 56A: a build that isn't mainnet's but keeps production's 3-hour windows is devnet's (41B).
        speed: !genesis?.testTimingBuild ? "production" : windowSecs === SIM_WINDOW_SECS ? "sim-10x" : windowSecs === SIM_WINDOW_SECS * 10 ? "devnet" : "test",
      },
      protocol: {
        phase: variant(cfg.phase), paused: !!cfg.paused, pauseSignals: n(cfg.pauseSignals), ammPaused: !!ammCfg?.paused,
        woundDown: n(cfg.woundDownAt) > 0, windowOpen: !!cfg.windowOpen, nextWindowIndex: next,
        nextWindowEarliestAt: n(cfg.nextWindowEarliestAt), genesisStartsAt: n(cfg.genesisStartsAt),
        windowsSettled: n(cfg.windowsSettled), charactersRevealed: n(cfg.charactersRevealed), totalCharacters: TEXT.length,
        blessedWallets: n(cfg.blessedWalletCount), rotationSize: n(cfg.rotationSize),
        // How the operations share of the protocol's fees is split (from the exchange program itself).
        opsSharePct: OPS_SHARE_PCT, opsSplit: opsSplit(p.amm),
        blessingSol: s(cfg.blessingLamportsCollected), accelerationSol: s(cfg.accelerationLamportsCollected),
      },
      current,
      supply: { supply: s(supply), minted: s(cfg.ziranMinted), cap: "100000000000000000", burns, where },
      pools, treasury, feeBps, solUsd, backing,
      keepers: keepers.sort(byName), indexers: indexers.sort(byName),
      proposals,
      governance: gov ? { nextProposalId: n(gov.nextProposalId), openByParam: (gov.openByParam as any[]).map(n) } : null,
      sim: this.simStatus(),
    };
  }

  /** A simulation's summary (5f-ii), when one is running on this chain: which run, and its
   *  trades by user type (HHHHHHHH). Null when there's no simulation. */
  private simStatus() {
    const f = path.join(homeDir(), "sim", "status.json");
    if (!fs.existsSync(f)) return null;
    try {
      const st = JSON.parse(fs.readFileSync(f, "utf8"));
      return { scenario: st.scenario, label: st.label, note: st.note, seed: st.seed, updatedAt: st.updatedAt, window: st.window, users: st.users, trades: st.trades ?? null, market: st.market ?? null, bots: st.bots ?? null };
    } catch {
      return null; // mid-write: the next reading has it
    }
  }

  private lastWindowSeen = "";

  /** Records newly settled windows (they never change) and, now and then, a snapshot. */
  async record(state: any) {
    const have = this.store.all("SELECT MAX(idx) m FROM windows")[0]?.m;
    let i = have === null || have === undefined ? 0 : have + 1;
    const next = state.protocol.nextWindowIndex;
    while (i < next) {
      const idx = Array.from({ length: Math.min(100, next - i) }, (_, k) => i + k);
      const infos = await this.conn.getMultipleAccountsInfo(idx.map((k) => this.a.window(k)), "confirmed");
      let stop = false;
      for (let k = 0; k < idx.length; k++) {
        const info = infos[k];
        if (!info) {
          // Skipped by the test-only fast-forward: nothing to show.
          this.store.run("INSERT OR IGNORE INTO windows (idx) VALUES (?)", idx[k]);
          continue;
        }
        const w: any = this.p.mining.coder.accounts.decode("miningWindow", info.data);
        if (variant(w.status) !== "settled") {
          stop = true;
          break;
        }
        const ci = n(w.targetCharacterIndex);
        this.store.run(
          `INSERT OR REPLACE INTO windows (idx, chapter, character, ceremonial, participants, hash_winners, facts, blessings, blessing_slots,
            minted, expected, lottery_winner, opened_at, closed_at, tallies) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          idx[k], n(w.chapter), TEXT[ci] ?? "", w.ceremonial ? 1 : 0, n(w.participants), n(w.hashWinners), n(w.factsConfirmed),
          n(w.blessingsUsed), n(w.blessingSlots), s(w.minted), w.ceremonial ? "0" : rewardFor(ci).toString(),
          n(w.lotteryWinnerIndex), n(w.openedAt), n(w.closedAt), w.tallies ? 1 : 0
        );
      }
      if (stop) break;
      i = idx[idx.length - 1] + 1;
    }
    // A snapshot every sixth of a window (10 s in test builds, 30 min in production), and one
    // as soon as a window closes or opens, so trading volume splits cleanly by window.
    const every = Math.max(10, Math.floor(state.build.windowSecs / 6));
    const seen = state.current ? `${state.current.index}:${state.current.status === "open" ? "open" : "closed"}` : "";
    if (state.now - this.lastSnapshotAt >= every || seen !== this.lastWindowSeen) {
      this.lastSnapshotAt = state.now;
      this.lastWindowSeen = seen;
      const b = state.supply.burns;
      const burned = BigInt(b.chapters) + BigInt(b.protocol) + BigInt(b.claims);
      const pool = (name: string) => state.pools.find((x: any) => x.name === name);
      this.store.run(
        `INSERT OR REPLACE INTO snapshots (at, supply, minted, burned, sol_price, usdc_price, pending_sol, blessed, windows_settled,
           sol_fees_q, sol_fees_t, usdc_fees_q, usdc_fees_t, fee_bps, sol_usd, backing) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        state.now, state.supply.supply, state.supply.minted, burned.toString(), pool("ZIRAN/SOL")?.price ?? null, pool("ZIRAN/USDC")?.price ?? null,
        state.treasury?.pendingSol ?? "0", state.protocol.blessedWallets, state.protocol.windowsSettled,
        pool("ZIRAN/SOL")?.feesQuote ?? "0", pool("ZIRAN/SOL")?.feesZiran ?? "0", pool("ZIRAN/USDC")?.feesQuote ?? "0", pool("ZIRAN/USDC")?.feesZiran ?? "0",
        state.feeBps || null, state.solUsd, state.backing?.perZiranUsd ?? null
      );
    }
  }

  history() {
    const windows = this.store.all("SELECT * FROM windows WHERE chapter IS NOT NULL ORDER BY idx");
    const snapshots = this.store.all("SELECT * FROM snapshots ORDER BY at");
    return { windows, snapshots, trading: tradingFrom(snapshots, windows) };
  }

  alerts(limit = 200) {
    return readAlerts(this.store, path.join(homeDir(), "alerts.jsonl"), limit);
  }

  private cached: { at: number; body: string } | null = null;

  /** 51F: what this server's own reading costs - lookups and a node provider's credits
   *  (a whole-program search costs 10), per hour since it started, and the month at that rate. */
  private async siteCost() {
    const hours = Math.max((Date.now() - this.startedAt) / 3_600_000, 1 / 60);
    let lookups = 0, credits = 0, searches = 0;
    for (const [m, k] of Object.entries(this.meter.lookups)) {
      lookups += k; credits += k * creditsOf(m);
      if (m === "getProgramAccounts") searches += k;
    }
    return {
      network: await this.net(), slow: this.slow, minutes: Math.round(hours * 60),
      lookups, credits, searches, byMethod: { ...this.meter.lookups }, byPart: { ...this.partCredits },
      creditsPerHour: Math.round(credits / hours), creditsPerMonth: Math.round((credits / hours) * 24 * 30),
    };
  }

  /** 51F: credits by what spent them (the reading cycle's parts, and the views pages ask for). */
  private readonly partCredits: Record<string, number> = {};
  private creditsNow(): number {
    let c = 0;
    for (const [m, k] of Object.entries(this.meter.lookups)) c += k * creditsOf(m);
    return c;
  }
  /** Runs `f`, counting the credits it spends under `part`. (Parts that overlap in time -
   *  a page's view read during the cycle - may be counted under either; the total is exact.) */
  private async part<T>(name: string, f: () => Promise<T>): Promise<T> {
    const before = this.creditsNow();
    try {
      return await f();
    } finally {
      this.partCredits[name] = (this.partCredits[name] ?? 0) + this.creditsNow() - before;
    }
  }

  /** Every record of one kind (`client`: an Anchor account client), with its address. On a
   *  practice chain: a whole-program search each time. On a public network (51F): the search
   *  every 5 minutes (or when the site knows the list changed), the records themselves read
   *  fresh in between, a hundred to a request. */
  private async listOf(key: string, client: any): Promise<{ publicKey: PublicKey; account: any }[]> {
    if (!this.slow) return client.all();
    const l = this.lists.get(key);
    if (!l || Date.now() - l.at > LIST_EVERY_MS) {
      const all = await client.all();
      this.lists.set(key, { at: Date.now(), keys: all.map((x: any) => x.publicKey) });
      return all;
    }
    const out: { publicKey: PublicKey; account: any }[] = [];
    for (let i = 0; i < l.keys.length; i += 100) {
      const chunk = l.keys.slice(i, i + 100);
      const accts = await client.fetchMultiple(chunk);
      chunk.forEach((k, j) => { if (accts[j]) out.push({ publicKey: k, account: accts[j] }); });
    }
    return out;
  }

  private lastCostLogAt = 0;
  /** Once an hour, the site's own reading cost in the log. */
  private logSiteCost() {
    if (Date.now() - this.lastCostLogAt < 3_600_000) return;
    if (this.lastCostLogAt > 0) {
      void this.siteCost().then((c) => this.log(`the site's own reading: ${c.creditsPerHour} credits an hour (about ${c.creditsPerMonth.toLocaleString("en-US")} a month at this rate)`));
    }
    this.lastCostLogAt = Date.now();
  }

  /** 52H: pay against costs for the Keepers page - the same figures as the Results page's
   *  table, from every operator that reports its costs here (21A). Shared for 30 seconds. */
  private pnlCached: { at: number; body: string } | null = null;
  private async operatorPnlJson(): Promise<string> {
    if (this.pnlCached && Date.now() - this.pnlCached.at < 30_000) return this.pnlCached.body;
    const c: any = this.costs(JSON.parse(await this.stateJson()));
    const body = JSON.stringify(c.ready
      ? { ready: true, pnl: c.pnl, reporting: { keepers: c.operators.filter((o: any) => o.role === "keeper").length, indexers: c.operators.filter((o: any) => o.role === "indexer").length } }
      : { ready: false, why: c.why, pnl: null, reporting: { keepers: 0, indexers: 0 } });
    this.pnlCached = { at: Date.now(), body };
    return body;
  }

  /** 63D: the outside-market card, worked out at most every 30 seconds whoever is looking.
   *  ZIRAN_MARKET_DIR names the market's records (the tower's devnet site); none, no card. */
  private marketCached: { at: number; body: string } | null = null;
  private async outsideMarketJson(): Promise<string> {
    if (this.marketCached && Date.now() - this.marketCached.at < 30_000) return this.marketCached.body;
    const view = await this.part("page: outside market", () => readMarketView(process.env.ZIRAN_MARKET_DIR, this.conn, this.p, this.a))
      .catch((e: any) => ({ ready: false, why: `couldn't read the outside market: ${String(e?.message ?? e).slice(0, 200)}` }));
    this.marketCached = { at: Date.now(), body: JSON.stringify(view) };
    return this.marketCached.body;
  }

  private async stateJson(): Promise<string> {
    // Many open pages share one read of the chain per second. On a public network (51F) they
    // share the reading cycle's (every 30 s), and read for themselves only if it is late.
    if (this.cached && Date.now() - this.cached.at < (this.slow ? 45_000 : 1000)) return this.cached.body;
    const st = await this.part("page: the state", () => this.readState());
    this.cached = { at: Date.now(), body: JSON.stringify(st) };
    return this.cached.body;
  }

  /** One reading of the state: on a public network, its accounts in one batch (51F). */
  private async readState() {
    return this.slow ? this.passReads.run(() => this.state()) : this.state();
  }

  private serve() {
    const types: Record<string, string> = {
      ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
      ".svg": "image/svg+xml", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
    };
    this.server = http.createServer(async (req, res) => {
      // 52A/52D/52E (publicsite.ts): who is asking - the internet (through the tunnel) or home.
      const visitor = visitorOf(req.headers, req.socket.remoteAddress);
      const origin = req.headers.origin;
      const cors = corsHeaders(origin, this.origins);
      const send = (code: number, body: string | Buffer, type = "application/json") => {
        // Nothing going out to the internet carries the node's address or its key.
        const out = visitor.public && typeof body === "string" ? redact(body, [rpcUrl()]) : body;
        res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors });
        res.end(out);
      };
      const url = new URL(req.url ?? "/", "http://x");
      // 64E: someone is looking - the reading cycle goes back to every 30 seconds, at once.
      if (url.pathname !== "/api/cost-reading" && req.method !== "OPTIONS") {
        const quiet = Date.now() - this.lastVisitAt >= VISITED_WITHIN_MS;
        this.lastVisitAt = Date.now();
        if (quiet) this.wake?.();
      }
      if (req.method === "OPTIONS") {
        const p = preflight(origin, this.origins);
        res.writeHead(p.code, p.headers);
        return res.end();
      }
      if (visitor.public && homeOnly(url.pathname)) return send(403, JSON.stringify({ error: "This view is only on the site's home network." }));
      if (visitor.public && url.pathname.startsWith("/api/") && url.pathname !== "/api/cost-reading") {
        const limit = url.pathname === "/api/send" ? this.visitorSends : this.visitorReads;
        if (!limit.allow(visitor.address, Date.now())) return send(429, JSON.stringify({ error: "Too many at once. Wait a moment and try again." }));
      }
      // The routes that take a POST: the practice wallet's two (relay.ts), and an operator's
      // signed cost counters (21A). Nothing else does.
      const post = url.pathname === "/api/send" ? (b: any) => this.relay(b) : url.pathname === "/api/practice-sol" ? (b: any) => this.practiceSol(b)
        : url.pathname === "/api/cost-reading" ? (b: any) => this.costReading(b) : null;
      if (post) {
        if (req.method !== "POST") return send(405, JSON.stringify({ error: "this route takes a POST" }));
        if (!originAllowed(origin, req.headers.host, this.origins)) return send(403, JSON.stringify({ error: "not from this page" }));
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, JSON.stringify({ error: "send JSON" }));
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += (chunk as Buffer).length;
          if (size > MAX_BODY_BYTES) return send(413, JSON.stringify({ error: "too large" }));
          chunks.push(chunk as Buffer);
        }
        let body: any;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return send(400, JSON.stringify({ error: "send JSON" }));
        }
        try {
          const [code, answer] = await post(body);
          return send(code, JSON.stringify(answer));
        } catch (e: any) {
          return send(502, JSON.stringify({ error: `can't reach the chain right now: ${errorCode(e)}` }));
        }
      }
      if (req.method !== "GET" && req.method !== "HEAD") return send(405, JSON.stringify({ error: "read-only" }));
      try {
        if (url.pathname === "/api/practice") return send(200, JSON.stringify(await this.part("page: what the browser builds with", () => this.practiceView(url.searchParams.get("light") === "1"))));
        if (url.pathname === "/api/site") return send(200, JSON.stringify(await this.siteCost()));
        if (url.pathname === "/api/state") return send(200, await this.stateJson());
        if (url.pathname === "/api/history") return send(200, JSON.stringify(this.history()));
        // 52H: is operating paying? Open to everyone (the cost table itself stays home-only).
        if (url.pathname === "/api/operator-pnl") return send(200, await this.operatorPnlJson());
        // 63A-63G: trading outside the protocol (the devnet shakedown's market). Open to everyone.
        if (url.pathname === "/api/outside-market") return send(200, await this.outsideMarketJson());
        if (url.pathname === "/api/alerts") return send(200, JSON.stringify(this.alerts()));
        if (url.pathname === "/api/costs") return send(200, JSON.stringify(this.costs(JSON.parse(await this.stateJson()))));
        // The app's views (appviews.ts).
        if (url.pathname === "/api/chapters") return send(200, JSON.stringify(chaptersView(JSON.parse(await this.stateJson()).protocol.charactersRevealed)));
        if (url.pathname === "/api/app") return send(200, JSON.stringify(await this.part("page: app view", async () => this.views.app(JSON.parse(await this.stateJson())))));
        if (url.pathname === "/api/wallets") return send(200, JSON.stringify(await this.part("page: wallet list", () => this.views.wallets())));
        if (url.pathname === "/api/wallet") {
          const st = JSON.parse(await this.stateJson());
          const read = () => this.views.wallet(url.searchParams.get("address") ?? "", st);
          // On a public network its accounts are read in one batch (51F).
          const w = await this.part("page: a wallet", () => (this.slow ? this.passReads.run(read) : read()));
          return w ? send(200, JSON.stringify(w)) : send(400, JSON.stringify({ error: "that isn't a Solana address" }));
        }
        // For someone setting up an operator from the download (operator kit).
        if (url.pathname === "/api/network") return send(200, JSON.stringify(await this.network(req.headers.host, visitor.public)));
        if (url.pathname === "/api/operator-plan") {
          const role = url.searchParams.get("role");
          if (role !== "keeper" && role !== "indexer") return send(400, JSON.stringify({ error: "role is keeper or indexer" }));
          // What becoming an operator takes right now (operator.ts): the stake from the chain,
          // the running and working money sized from this site's own measured costs.
          const costs = this.costs(JSON.parse(await this.stateJson()));
          return send(200, JSON.stringify(await plan({ conn: this.conn, p: this.p, a: this.a }, role, measuredFrom(costs, role))));
        }
        if (url.pathname === "/api/download") return send(200, JSON.stringify(downloadManifest() ?? { ready: false }));
        if (url.pathname.startsWith("/download/")) {
          const m = downloadManifest();
          const file = path.join(DOWNLOAD, path.basename(url.pathname));
          if (!m || (path.basename(file) !== m.file && path.basename(file) !== "install.sh") || !fs.existsSync(file)) return send(404, "No such download.", "text/plain");
          res.writeHead(200, { "Content-Type": file.endsWith(".sh") ? "text/plain; charset=utf-8" : "application/gzip", "Content-Length": fs.statSync(file).size, "Content-Disposition": `attachment; filename="${path.basename(file)}"`, "X-Content-Type-Options": "nosniff" });
          if (req.method === "HEAD") return res.end();
          return void fs.createReadStream(file).pipe(res);
        }
        // The newest readout of the run (deploy/report.sh writes it), as plain text.
        if (url.pathname === "/api/report") {
          const file = path.join(homeDir(), "reports", "latest.txt");
          if (!fs.existsSync(file)) return send(404, "No readout has been made yet. On this machine: sudo /opt/ziran/ziran-protocol/deploy/report.sh", "text/plain; charset=utf-8");
          return send(200, fs.readFileSync(file), "text/plain; charset=utf-8");
        }
        if (url.pathname.startsWith("/api/")) return send(404, JSON.stringify({ error: "no such view" }));
        // The page: files from app/dist only (never outside it); anything else gets the page itself.
        let file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
        if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
          file = path.join(DIST, "index.html");
        }
        if (!fs.existsSync(file)) return send(503, "The page isn't built yet (deploy/update.sh builds it).", "text/plain");
        return send(200, fs.readFileSync(file), types[path.extname(file)] ?? "application/octet-stream");
      } catch (e: any) {
        return send(502, JSON.stringify({ error: `can't read the chain right now: ${errorCode(e)}` }));
      }
    });
    this.server.listen(this.port, this.host);
    this.log(`serving the app on http://${this.host}:${this.port} (its views only read; the practice wallet's two routes open on a practice chain only)`);
  }

  async run() {
    this.serve();
    // Every 5 seconds; every 2 in the 60-second test build, where a wallet's window record
    // can be finished and closed within a few seconds (the app's views copy them, appviews.ts).
    let everyMs = 5000;
    while (!this.stopped) {
      try {
        const n = await this.net();
        this.slow = n !== null && n !== "practice";
        this.views.slow = this.slow;
        const state = await this.part("cycle: the state", () => this.readState());
        // On a public network the pages share this reading (51F).
        if (this.slow) this.cached = { at: Date.now(), body: JSON.stringify(state) };
        everyMs = this.slow
          ? siteCycleMs(Date.now() - this.lastVisitAt, state.now, state.protocol.windowOpen, state.current?.closesAt ?? null, state.protocol.nextWindowEarliestAt || null)
          : state.build.windowSecs <= 120 ? 2000 : 5000;
        this.logSiteCost();
        await this.part("cycle: windows and snapshots", () => this.record(state));
        await this.part("cycle: the app's records", () => this.views.record(state));
        await this.part("cycle: proposal alerts", () => this.watchProposals(state));
        await this.part("cycle: indexers reachable", () => this.probeIndexers());
        await this.part("cycle: operator costs", () => this.sampleCosts(state));
        await this.part("cycle: operator pay", () => this.samplePay(state));
      } catch (e: any) {
        this.log(`recording failed: ${errorCode(e)}`);
      }
      await new Promise<void>((r) => { const t = setTimeout(r, everyMs); this.wake = () => { clearTimeout(t); r(); }; });
      this.wake = null;
    }
    this.store.close();
  }
}

export { LAMPORTS_PER_SOL, anchor };

if (require.main === module) {
  const arg = (k: string) => {
    const i = process.argv.indexOf(`--${k}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const d = new Dashboard(Number(arg("port") ?? process.env.ZIRAN_DASHBOARD_PORT ?? 8780), arg("host") ?? process.env.ZIRAN_DASHBOARD_HOST ?? "0.0.0.0");
  process.on("SIGTERM", () => d.stop());
  process.on("SIGINT", () => d.stop());
  d.run().then(() => process.exit(0));
}
