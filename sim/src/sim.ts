// The simulator (step 5f-ii-a, decisions NNNNNNN-EEEEEEEE): simulated users - real
// wallets doing real transactions on a practice chain (OOOOOOO) - arriving and
// behaving as the scenario says (sim/scenarios/*.json). The keepers and the indexer see
// them exactly as they'd see people.
//
//   sim/src/sim.ts --scenario grassroots [--seed N]
// As a service: tao-sim@grassroots.service (started by deploy/sim-start.sh).
//
// What it keeps (EEEEEEEE), in $TAO_HOME/sim/sim.sqlite: the seed, every user (type,
// arrival, drift-away day, key - practice chain only), each window's attempts per user,
// every reward a user received, every action. A restart resumes the same run (same
// seed, same users). $TAO_HOME/sim/status.json is a summary for the results view.
//
// User-level checks (TTTTTTT), on top of the keepers' watcher; a break is logged, kept,
// and sent as an alert:
//   1. a reward only ever goes to a user who made at least one successful transaction
//      in that window;
//   2. nobody is paid twice for one window;
//   3. no window takes more blessings than it has slots;
//   4. every blessing gift and acceleration payment the users made arrived (the
//      protocol's totals equal what the users paid).
//   5. every user transaction that counts by the protocol's rule became a confirmed
//      fact (5f-ii-a follow-up); a miss records why (indexer, keeper votes, chain).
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
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { execSync } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Alerter } from "../../daemons/src/alerts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, chainClock, connect, errorCode, homeDir, listedKeepers, loadKeypair, pdas } from "../../daemons/src/chain";
import { Store } from "../../daemons/src/store";
import { timingFor } from "../../daemons/src/timing";
import { Arrivals, PlannedUser, STALL_WINDOWS, WindowResult, attemptsInWindow, loadFactor, planUser, present, stalledFor, stressTarget, stressVerdict } from "./plan";
import { Rng, randomSeed } from "./rng";
import { Scenario, loadScenario } from "./scenario";

const BLESSING_LAMPORTS = BigInt(100_000_000); // 0.1 SOL - tao-mining's BLESSING_COST_LAMPORTS
const ACCEL_BASE = BigInt(10_000_000); // 0.01 SOL, doubling - ACCELERATION_BASE_COST_LAMPORTS
const MAX_ACCELERATIONS = 8;
const WINDOWS_PER_DAY = 8;
const AMM_FEE_BOUNDS = [10, 50] as const; // tao-governance bounds(PARAM_AMM_FEE_BPS)
const MAX_IN_FLIGHT = 12; // stress runs set their own (maxInFlight)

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
  tao: bigint; // TAO balance last seen (base units)
  busy: boolean; // an action is in flight (one at a time per user, so balances stay explainable)
  lpDone: boolean;
}

interface Due {
  at: number; // chain time
  user: number;
  kind: "bless" | "attempt" | "accelerate" | "swap" | "bigswap" | "liquidity" | "vote" | "propose";
  window: number;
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
  private readonly dir = path.join(homeDir(), "sim");
  /** KKKKKKKK: how many windows had closed when last seen, and when that last changed. */
  private closedSeen = -1;
  private progressAt: number | null = null;
  private counts = { attemptsSent: 0, attemptsOk: 0, late: 0, blessings: 0, accelerations: 0, swaps: 0, liquidity: 0, votes: 0, proposals: 0, refused: 0 };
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
      CREATE TABLE IF NOT EXISTS income (user INTEGER, window INTEGER, tao TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS sim_actions (at INTEGER, user INTEGER, kind TEXT, ok INTEGER, detail TEXT);
      CREATE TABLE IF NOT EXISTS violations (at INTEGER, rule INTEGER, detail TEXT);
      -- Check 5's evidence: each user transaction a window's confirmed facts don't cover,
      -- recorded as soon as the window's voting closes (while the chain still has it).
      CREATE TABLE IF NOT EXISTS missed_facts (window INTEGER, user INTEGER, sig TEXT, slot INTEGER, indexer TEXT, votes TEXT, on_chain TEXT, at INTEGER);
      -- Each start or restart of the simulator: when, from which window, which code.
      CREATE TABLE IF NOT EXISTS starts (at INTEGER, window INTEGER, code TEXT);
      -- How many actions were planned for each window.
      CREATE TABLE IF NOT EXISTS window_plan (window INTEGER PRIMARY KEY, planned INTEGER, users INTEGER, load REAL);
      -- Per window, once its voting has closed (5f-ii-b, decision D): what the users did,
      -- what got confirmed, how quickly the indexer reported it, how close the keepers
      -- came to the deadline, what the keepers spent, and how busy the machine was.
      CREATE TABLE IF NOT EXISTS window_stats (window INTEGER PRIMARY KEY, users INTEGER, planned INTEGER, sent INTEGER,
        late INTEGER, counted INTEGER, confirmed INTEGER, lag_p50 REAL, lag_p95 REAL, lag_max REAL, margin_secs REAL,
        keeper_sol REAL, load1 REAL, mem_mb INTEGER, at INTEGER);
      -- Every swap a user made (decision HHHHHHHH): which way, the SOL and TAO that moved
      -- (base units, from the swap transaction's own token balance changes), and the window.
      CREATE TABLE IF NOT EXISTS trades (at INTEGER, user INTEGER, window INTEGER, sell INTEGER, sol TEXT, tao TEXT, sig TEXT);`);
    // Columns added after a run started (the store keeps its tables across updates).
    try { this.store.exec("ALTER TABLE txs ADD COLUMN at REAL"); } catch { /* already there */ }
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
        accelerations: r.accelerations ?? 0, lastAccelAt: 0, tao: BigInt(0), busy: false, lpDone: false,
      });
    }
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
    await this.restoreAccelerationTotals();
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

    // 1. Arrivals (QQQQQQQ).
    const target = this.scenario.stress ? stressTarget(this.scenario, cfg.windowOpen ? next - 1 : -1) : this.arrivals.targetBy(day);
    const newcomers: User[] = [];
    while (this.users.length < target) newcomers.push(this.addUser(this.users.length, day));
    if (newcomers.length) await this.fund(newcomers);

    // 2. A newly opened window: plan everyone's actions in it.
    if (cfg.windowOpen && next - 1 > this.plannedWindow) {
      const w: any = await this.p.mining.account.miningWindow.fetch(this.a.window(next - 1));
      this.planWindow(next - 1, day, w.openedAt.toNumber(), w.closesAt.toNumber(), windowSecs, cfg);
    }

    // 3. Settled windows: rewards and checks.
    const settled = Number(cfg.windowsSettled);
    if (settled - 1 > this.lastSettledSeen) await this.onSettled(settled - 1);
    this.payWindow = Math.max(this.payWindow, settled - 1);
    for (let k = settled; k < next; k++) {
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(k));
      if (w && "distributing" in w.status) this.payWindow = Math.max(this.payWindow, k);
    }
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
      if (u.busy) {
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
      u.busy = true;
      this.inFlight++;
      const fid = this.flightId++;
      this.flights.set(fid, now);
      this.act(d, u, cfg, now).finally(async () => {
        // A swap or a liquidity add moves the user's own TAO. Re-read it before the user is
        // free again - also when the action failed partway (a whale's buy can land and its
        // deposit fail) - so the reward tracker never takes the user's own TAO for a reward.
        if (d.kind === "swap" || d.kind === "bigswap" || d.kind === "liquidity") {
          try { u.tao = await this.taoOf(u); } catch { /* the next action re-reads it */ }
        }
        u.busy = false;
        this.inFlight--;
        this.flights.delete(fid);
      });
    }
    await this.checkGifts(cfg);
    this.writeStatus(now);
  }

  private addUser(id: number, day: number): User {
    const plan = planUser(this.scenario, this.rng, id, day);
    const kp = Keypair.fromSeed(Uint8Array.from(Buffer.concat([u64(this.rng.seed), u64(id), Buffer.alloc(16)]))); // replayable too
    const u: User = { ...plan, kp, blessedWindow: null, blessedSlot: null, accelerations: 0, lastAccelAt: 0, tao: BigInt(0), busy: false, lpDone: false };
    this.store.run(
      "INSERT OR REPLACE INTO users (id, type, arrival_day, quit_day, fixed_count, pubkey, secret) VALUES (?,?,?,?,?,?,?)",
      id, u.type, u.arrivalDay, u.quitDay, u.fixedCount, kp.publicKey.toBase58(), Buffer.from(kp.secretKey).toString("base64")
    );
    this.users.push(u);
    this.log(`user ${id} arrived on day ${day}: ${u.type}${u.fixedCount ? ` (keeps ${u.fixedCount} attempts a window)` : ""}${u.quitDay !== null ? `, drifts away on day ${u.quitDay}` : ""}`);
    return u;
  }

  /** Gives newcomers their SOL (DDDDDDDD) and opens their TAO (and wrapped SOL) accounts. */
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
      if (t.swapSol || t.liquiditySol) {
        await sendAndConfirmTransaction(this.conn, new Transaction().add(
          ataIx(u.kp.publicKey, u.kp.publicKey, NATIVE_MINT),
          ataIx(u.kp.publicKey, u.kp.publicKey, this.a.taoMint),
        ), [u.kp], { commitment: "confirmed" });
      }
    }
  }

  private async topUp(u: User) {
    const bal = await this.conn.getBalance(u.kp.publicKey, "confirmed");
    // Low, or (for buyers) below a tenth of their starting SOL: top up to keep them playing.
    if (bal < Math.max(0.5, this.scenario.types[u.type].fundSol / 10) * LAMPORTS_PER_SOL) {
      await sendAndConfirmTransaction(this.conn, new Transaction().add(
        SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: u.kp.publicKey, lamports: this.scenario.types[u.type].fundSol * LAMPORTS_PER_SOL })
      ), [this.payer], { commitment: "confirmed" });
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
        for (let k = 0; k < n; k++) this.due.push({ at: when(), user: u.id, kind: "attempt", window: i });
        planned += n;
        if (t.accelerates && u.accelerations < MAX_ACCELERATIONS) this.due.push({ at: when(), user: u.id, kind: "accelerate", window: i });
        if (t.votes) {
          this.due.push({ at: when(), user: u.id, kind: "vote", window: i });
          if (firstOfDay && r.chance(t.proposeChancePerDay ?? 0)) this.due.push({ at: when(), user: u.id, kind: "propose", window: i });
        }
      }
      if (t.swapsPerDay) {
        const perWindow = (t.swapsPerDay[0] + r.next() * (t.swapsPerDay[1] - t.swapsPerDay[0])) / WINDOWS_PER_DAY;
        const n = Math.floor(perWindow) + (r.chance(perWindow % 1) ? 1 : 0);
        for (let k = 0; k < n; k++) this.due.push({ at: when(), user: u.id, kind: "swap", window: i });
      }
      if (t.liquiditySol && !u.lpDone) this.due.push({ at: when(), user: u.id, kind: "liquidity", window: i });
      if (t.bigSwapChancePerDay && r.chance(t.bigSwapChancePerDay / WINDOWS_PER_DAY)) this.due.push({ at: when(), user: u.id, kind: "bigswap", window: i });
    }
    void cfg;
    const around = this.users.filter((u) => present(u, day)).length;
    this.store.run("INSERT OR REPLACE INTO window_plan VALUES (?,?,?,?)", i, planned, around, load);
    this.log(`window ${i} (day ${day}): ${around} users around, ${planned} blessings/attempts planned${load !== 1 ? ` (load x${load.toFixed(2)})` : ""}`);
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
            pendingSol: this.a.pendingSol, taoMint: this.a.taoMint, walletTao: this.a.taoAccountOf(u.kp.publicKey),
            tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
          }).instruction());
          u.blessedWindow = d.window;
          u.blessedSlot = await this.landed(u, "bless", blessSig);
          this.paidByUsers.blessing += BLESSING_LAMPORTS;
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
          const sig = await sendAndConfirmTransaction(this.conn, new Transaction().add(
            SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: this.payer.publicKey, lamports: 1000 })
          ), [u.kp], { commitment: "confirmed" });
          await this.landed(u, "attempt", sig);
          this.store.run("UPDATE attempts SET ok = ok + 1 WHERE user = ? AND window = ?", u.id, d.window);
          this.counts.attemptsOk++;
          return;
        }
        case "accelerate": {
          const rec: any = await this.p.mining.account.blessingRecord.fetch(this.a.blessing(u.kp.publicKey));
          const count = Number(rec.accelerations);
          const cost = ACCEL_BASE * (BigInt(1) << BigInt(count));
          const accelSig = await this.userSends(u, await this.p.mining.methods.accelerate().accounts({
            wallet: u.kp.publicKey, config: this.a.config, blessingRecord: this.a.blessing(u.kp.publicKey),
            pendingSol: this.a.pendingSol, systemProgram: SystemProgram.programId,
          }).instruction());
          await this.landed(u, "accelerate", accelSig);
          u.accelerations = count + 1;
          this.paidByUsers.acceleration += cost;
          this.store.run("UPDATE users SET accelerations = ? WHERE id = ?", u.accelerations, u.id);
          this.counts.accelerations++;
          record(true, `acceleration ${u.accelerations} (${Number(cost) / LAMPORTS_PER_SOL} SOL)`);
          return;
        }
        case "swap":
        case "bigswap": {
          const t = this.scenario.types[u.type];
          const [lo, hi] = t.swapSol ?? [0.1, 1];
          const r = this.rng.fork(`swap-${u.id}-${now}-${this.counts.swaps}`);
          const tao = await this.taoOf(u);
          const sell = tao > BigInt(0) && r.chance(0.5);
          const sol = lo + r.next() * (hi - lo);
          if (!(await this.poolOpen())) {
            record(false, "TAO/SOL pool not open yet");
            return;
          }
          const spendable = (await this.conn.getBalance(u.kp.publicKey, "confirmed")) - 0.5 * LAMPORTS_PER_SOL;
          const buy = Math.floor(Math.min(sol * LAMPORTS_PER_SOL, spendable));
          if (!sell && buy <= 0) {
            record(false, "not enough SOL to buy - waits for a top-up");
            return;
          }
          await this.tradedSwap(u, sell ? tao / BigInt(2) : BigInt(buy), sell, d.window, now);
          u.tao = await this.taoOf(u);
          this.counts.swaps++;
          record(true, sell ? `sold ${tao / BigInt(2)} TAO units` : `bought with ${(buy / LAMPORTS_PER_SOL).toFixed(3)} SOL`);
          return;
        }
        case "liquidity": {
          if (!(await this.poolOpen())) {
            record(false, "TAO/SOL pool not open yet");
            return;
          }
          await this.addLiquidity(u);
          u.lpDone = true;
          u.tao = await this.taoOf(u);
          this.counts.liquidity++;
          record(true, `added liquidity (${this.scenario.types[u.type].liquiditySol} SOL worth)`);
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
    return slot ?? -1;
  }

  /** Once window `k` has closed: each user's transactions in it, by the protocol's rule. */
  private countWindow(k: number, openedAtSlot: number, closedAtSlot: number) {
    const rows = this.store.all(
      `SELECT t.user, COUNT(*) counted, SUM(t.kind = 'attempt') deliberate FROM txs t JOIN users u ON u.id = t.user
       WHERE t.kind != 'bless' AND u.blessed_slot IS NOT NULL AND t.slot > u.blessed_slot AND t.slot > ? AND t.slot < ?
       GROUP BY t.user`, openedAtSlot, closedAtSlot);
    for (const r of rows) this.store.run("INSERT OR REPLACE INTO window_tx VALUES (?,?,?,?)", r.user, k, r.counted, r.deliberate);
    this.store.set("countedUpTo", k);
  }

  private async poolOpen() {
    const pool: any = await this.p.amm.account.pool.fetchNullable(this.a.pool(NATIVE_MINT));
    return !!pool?.open;
  }

  private wsolOf(u: User) {
    return anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: u.kp.publicKey });
  }

  private async taoOf(u: User): Promise<bigint> {
    const info = await this.conn.getAccountInfo(this.a.taoAccountOf(u.kp.publicKey), "confirmed");
    return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
  }

  /** A swap, recorded with what actually moved: a buy's SOL in and TAO received, a sell's
   *  TAO in and SOL received (sells leave their SOL wrapped in the user's account). Read from
   *  the swap transaction's own token balance changes, so nothing else landing at the same
   *  time (a reward payout, another action) can blur it. */
  private async tradedSwap(u: User, amount: bigint, sell: boolean, window: number, now: number): Promise<string> {
    const sig = await this.swap(u, amount, sell);
    await this.landed(u, "swap", sig);
    const moved = await this.tokenChanges(sig, [this.a.taoAccountOf(u.kp.publicKey), this.wsolOf(u)]);
    if (!moved) {
      // The swap landed but its record couldn't be read in time: keep it, amounts unknown.
      this.log(`swap ${sig} by user ${u.id}: couldn't read its amounts - recorded without them`);
      this.store.run("INSERT INTO trades VALUES (?,?,?,?,?,?,?)", now, u.id, window, sell ? 1 : 0, null, null, sig);
      return sig;
    }
    const [taoDelta, wsolDelta] = moved;
    const taoMoved = sell ? -taoDelta : taoDelta;
    const solMoved = sell ? wsolDelta : amount;
    this.store.run("INSERT INTO trades VALUES (?,?,?,?,?,?,?)", now, u.id, window, sell ? 1 : 0, solMoved.toString(), taoMoved.toString(), sig);
    return sig;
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

  /** Swaps on TAO/SOL: `amount` of TAO (sell) or lamports (buy, wrapped first). */
  private async swap(u: User, amount: bigint, sell: boolean): Promise<string> {
    const pool = this.a.pool(NATIVE_MINT);
    const wsol = this.wsolOf(u);
    const tx = new Transaction();
    if (!sell) {
      tx.add(SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: wsol, lamports: Number(amount) }));
      tx.add(syncNative(wsol));
    }
    tx.add(await this.p.amm.methods.swap(new anchor.BN(amount.toString()), new anchor.BN(0), sell).accounts({
      user: u.kp.publicKey, config: this.a.ammConfig, pool, taoVault: this.a.poolAcct("tao_vault", pool),
      quoteVault: this.a.poolAcct("quote_vault", pool), lpMint: this.a.poolAcct("lp_mint", pool), protocolLp: this.a.poolAcct("protocol_lp", pool),
      userSource: sell ? this.a.taoAccountOf(u.kp.publicKey) : wsol, userDestination: sell ? wsol : this.a.taoAccountOf(u.kp.publicKey),
      tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction());
    return sendAndConfirmTransaction(this.conn, tx, [u.kp], { commitment: "confirmed" });
  }

  /** A whale joins the TAO/SOL pool as an outside LP (buys half its TAO first). */
  private async addLiquidity(u: User) {
    const half = BigInt(Math.floor((this.scenario.types[u.type].liquiditySol! / 2) * LAMPORTS_PER_SOL));
    await this.tradedSwap(u, half, false, Math.max(0, this.plannedWindow), Math.floor(Date.now() / 1000));
    const pool = this.a.pool(NATIVE_MINT);
    const pl: any = await this.p.amm.account.pool.fetch(pool);
    const tao = await this.taoOf(u);
    const taoR = BigInt(pl.taoReserve.toString());
    const solR = BigInt(pl.quoteReserve.toString());
    const lpSupply = BigInt(pl.lpSupply.toString());
    // LP for the smaller side, less 2% for rounding; both sides capped at what we have.
    const byTao = (tao * lpSupply) / taoR;
    const bySol = (half * lpSupply) / solR;
    const lp = ((byTao < bySol ? byTao : bySol) * BigInt(98)) / BigInt(100);
    const wsol = this.wsolOf(u);
    const lpMint = this.a.poolAcct("lp_mint", pool);
    const userLp = anchor.utils.token.associatedAddress({ mint: lpMint, owner: u.kp.publicKey });
    const tx = new Transaction().add(
      ataIx(u.kp.publicKey, u.kp.publicKey, lpMint),
      SystemProgram.transfer({ fromPubkey: u.kp.publicKey, toPubkey: wsol, lamports: Number(half) }),
      syncNative(wsol),
      await this.p.amm.methods.addLiquidity(new anchor.BN(lp.toString()), new anchor.BN(tao.toString()), new anchor.BN(half.toString())).accounts({
        user: u.kp.publicKey, config: this.a.ammConfig, pool, taoVault: this.a.poolAcct("tao_vault", pool),
        quoteVault: this.a.poolAcct("quote_vault", pool), lpMint, userTao: this.a.taoAccountOf(u.kp.publicKey),
        userQuote: wsol, userLp, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction()
    );
    await this.landed(u, "liquidity", await sendAndConfirmTransaction(this.conn, tx, [u.kp], { commitment: "confirmed" }));
  }

  private gov(...seeds: Buffer[]) {
    return PublicKey.findProgramAddressSync(seeds, this.p.governance.programId)[0];
  }

  /** Votes on every open proposal it hasn't voted on (70% for). */
  private async vote(u: User, now: number, record: (ok: boolean, d?: string) => void) {
    for (const x of await this.p.governance.account.proposal.all()) {
      const pr: any = x.account;
      if (pr.votingEndsAt.toNumber() <= now || !("voting" in pr.status)) continue;
      const id = pr.id.toNumber();
      const voteRecord = this.gov(Buffer.from("vote"), u64(id), u.kp.publicKey.toBuffer());
      if (await this.conn.getAccountInfo(voteRecord, "confirmed")) continue;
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

  /** Rewards: any rise in a blessed user's TAO that isn't its own doing is a reward for
   *  the window being paid (payouts run one window at a time, 18 minutes apart at 10x). */
  private async trackIncome(now: number) {
    // Wait until the window being paid has been counted (check 1 needs its numbers).
    if (Number(this.store.get("countedUpTo") ?? "-1") < this.payWindow) return;
    const blessed = this.users.filter((u) => u.blessedWindow !== null && !u.busy);
    for (let i = 0; i < blessed.length; i += 100) {
      const batch = blessed.slice(i, i + 100);
      const infos = await this.conn.getMultipleAccountsInfo(batch.map((u) => this.a.taoAccountOf(u.kp.publicKey)), "confirmed");
      batch.forEach((u, k) => {
        if (u.busy) return; // an action started meanwhile
        const info = infos[k];
        const bal = info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
        if (bal > u.tao) {
          const win = this.payWindow;
          const gained = bal - u.tao;
          const got = this.store.all("SELECT counted FROM window_tx WHERE user = ? AND window = ?", u.id, win)[0]?.counted ?? 0;
          if (got < 1) this.violation(1, `user ${u.id} received ${gained} TAO units for window ${win} without a successful transaction in it`);
          const before = this.store.all("SELECT COUNT(*) n FROM income WHERE user = ? AND window = ?", u.id, win)[0].n;
          if (before > 0) this.violation(2, `user ${u.id} was paid a second time for window ${win}`);
          this.store.run("INSERT INTO income VALUES (?,?,?,?)", u.id, win, gained.toString(), now);
        }
        u.tao = bal;
      });
    }
  }

  private async restoreAccelerationTotals() {
    // On resume: what the users paid for accelerations (0.01 SOL doubling per user).
    let total = BigInt(0);
    for (const u of this.users) for (let k = 0; k < u.accelerations; k++) total += ACCEL_BASE * (BigInt(1) << BigInt(k));
    this.paidByUsers.acceleration = total;
    for (const u of this.users) if (u.blessedWindow !== null) u.tao = await this.taoOf(u);
  }

  /** Check 4: the protocol's blessing and acceleration totals equal what the users paid
   *  (only simulated users bless on a simulation chain). Checked when nothing is in flight. */
  private async checkGifts(cfg: any) {
    if (this.inFlight > 0) return;
    const blessing = BigInt(cfg.blessingLamportsCollected.toString());
    const accel = BigInt(cfg.accelerationLamportsCollected.toString());
    if (blessing !== this.paidByUsers.blessing) this.violation(4, `blessing gifts: the protocol recorded ${blessing} lamports, the users paid ${this.paidByUsers.blessing}`);
    if (accel !== this.paidByUsers.acceleration) this.violation(4, `accelerations: the protocol recorded ${accel} lamports, the users paid ${this.paidByUsers.acceleration}`);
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
        const n = Number(w.factsConfirmed);
        if (!t || n !== t.n) this.confirmTrack.set(i, { n, slot });
        break;
      }
      const users = Number(this.store.all("SELECT COALESCE(SUM(counted), 0) n FROM window_tx WHERE window = ?", i)[0].n);
      const facts = Number(w.factsConfirmed);
      const listed = await this.indexerList(i);
      await this.recordWindowStats(i, w, users, facts, listed);
      if (facts !== users) {
        const missed = await this.explainMissedFacts(i, w, listed);
        this.violation(5, `window ${i}: users made ${users} transactions that count, ${facts} facts were confirmed` +
          (missed.length ? `; ${missed.join("; ")}` : ""));
      }
      k = i;
      this.store.set("factsCheckedUpTo", k);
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

  /** The indexer's list for window `i` (signature and when it found each), or null if
   *  it doesn't answer (three tries: it may be restarting). */
  private async indexerList(i: number): Promise<Map<string, number | null> | null> {
    const file = path.join(homeDir(), "indexers.json");
    const urls: string[] = process.env.TAO_INDEXERS ? process.env.TAO_INDEXERS.split(",") : fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
    if (!urls.length) return null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`${urls[0].replace(/\/$/, "")}/facts?window=${i}`, { signal: AbortSignal.timeout(3000) });
        return new Map(((await res.json()) as any[]).map((c) => [c.signature, c.found_at ?? null]));
      } catch {
        await sleep(2000);
      }
    }
    return null;
  }

  /** Decision D: one row per window once its voting has closed. */
  private async recordWindowStats(i: number, w: any, counted: number, confirmed: number, listed: Map<string, number | null> | null) {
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
        const found = listed.get(t.sig);
        if (found != null) lags.push(Math.max(0, found - t.at));
      }
    }
    lags.sort((x, y) => x - y);
    const pct = (q: number) => (lags.length ? lags[Math.min(lags.length - 1, Math.floor(q * lags.length))] : null);
    // How long before the reporting deadline the last fact was confirmed (about 0.4 s a slot).
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const t = this.confirmTrack.get(i);
    const margin = t ? (w.closedAtSlot.toNumber() + cfg.reportingGraceSlots.toNumber() - t.slot) * 0.4 : null;
    this.confirmTrack.delete(i);
    // What the keepers spent (their signing keys' balances) since the previous row.
    const keys = await listedKeepers(this.conn, this.p, this.a.keeperList);
    const infos = keys.length ? await this.conn.getMultipleAccountsInfo(keys, "confirmed") : [];
    const total = infos.reduce((sum, x) => sum + (x?.lamports ?? 0), 0);
    const prev = this.store.get("keeperLamports");
    this.store.set("keeperLamports", total);
    const spent = prev === undefined ? null : Math.max(0, Number(prev) - total) / LAMPORTS_PER_SOL;
    const m = this.machine.get(i) ?? { load1: null, memMb: null };
    this.store.run("INSERT OR REPLACE INTO window_stats VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      i, plan?.users ?? null, plan?.planned ?? null, sent, late, counted, confirmed, pct(0.5), pct(0.95), lags.length ? lags[lags.length - 1] : null,
      margin, spent, m.load1, m.memMb, Math.floor(Date.now() / 1000));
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

  private async explainMissedFacts(i: number, w: any, listed: Map<string, number | null> | null): Promise<string[]> {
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
      const hash = createHash("sha256").update(Buffer.from(anchor.utils.bytes.bs58.decode(t.sig))).digest();
      const fact: any = await this.p.mining.account.miningFact.fetchNullable(this.a.fact(i, hash));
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

  /** Swaps by user type (HHHHHHHH): counts, and SOL and TAO each way, in whole units. */
  private tradesByType() {
    const out: Record<string, { swaps: number; buys: number; sells: number; solSpent: number; taoBought: number; taoSold: number; solReceived: number }> = {};
    for (const r of this.store.all("SELECT u.type type, t.sell sell, t.sol sol, t.tao tao FROM trades t JOIN users u ON u.id = t.user") as any[]) {
      const b = (out[r.type] ??= { swaps: 0, buys: 0, sells: 0, solSpent: 0, taoBought: 0, taoSold: 0, solReceived: 0 });
      b.swaps++;
      if (r.sol === null || r.tao === null) continue; // amounts unknown (see tradedSwap)
      const sol = Number(BigInt(r.sol)) / LAMPORTS_PER_SOL;
      const tao = Number(BigInt(r.tao)) / 1e9;
      if (r.sell) { b.sells++; b.taoSold += tao; b.solReceived += sol; } else { b.buys++; b.solSpent += sol; b.taoBought += tao; }
    }
    return out;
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
      violationsByRule: Object.fromEntries(this.store.all("SELECT rule, COUNT(*) n FROM violations GROUP BY rule").map((r: any) => [r.rule, r.n])),
      lastWindow: this.store.all("SELECT * FROM window_stats ORDER BY window DESC LIMIT 1")[0] ?? null,
      trades: this.tradesByType(),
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
  const payer = loadKeypair(process.env.TAO_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const seed = arg("seed") !== undefined ? Number(arg("seed")) : process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined;
  const sim = new Simulator(scenario, payer, seed);
  process.on("SIGTERM", () => sim.stop());
  process.on("SIGINT", () => sim.stop());
  sim.run().then(() => process.exit(0));
}
