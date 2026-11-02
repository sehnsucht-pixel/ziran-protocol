// The keeper daemon (step 5a): one process per keeper signing key (decision OOOOO).
//
// Every few seconds (QQQQQ) it reads the chain and does whatever window work is due:
// heartbeats, opening and closing windows, drawing rotations, capturing each window's
// outcome roll, resolving confirmed facts, finalizing, drawing the lottery, paying
// out and closing facts for their rent.
//
// Who does a chore (decision PPPPP): each chore has one lead keeper - one of the
// window's on-duty keepers, picked by window number so the work spreads out. The
// other on-duty keepers step in if the chore is still undone `stepInSecs` after this
// daemon first saw it due; off-duty keepers only where the program allows them
// (after its 30-minute liveness fallback for opening/closing, any time for the
// permissionless chores) and only after waiting longer still.
//
// Facts (step 5b): the keeper reads candidate facts from every indexer it knows
// (XXXXX), checks each one against the chain itself (WWWWW) and votes only for those
// that hold up - and only while it's on the fact's committee and the window's
// reporting deadline hasn't passed. Votes run on their own loop (like heartbeats), so
// a busy stretch of other work can't make the keeper miss that deadline.
// Indexers: every active indexer's own address, read from the chain (13A, 14A) - no
// site and no file keeps a list. One indexer answering is enough to run (13E).
//
// Wallet tallies (66; piece 3: 69A-69H, dev 2026-10-30): in a window confirmed by
// wallet tallies the keeper votes nothing per transaction. Once the window has closed it
// reads each wallet's list from the indexers, checks it (tallywork.ts: 66C, 69B) and
// votes the wallet's tally, many wallets a transaction, until the reporting deadline.
// After it: the roll; the winners proven (66D, 69C - the keepers on duty in turn, any
// keeper once half the proof time is gone); finalize once the proof time is over; pay;
// and, a window's length on, the tallies closed for their deposits. A keeper on duty
// checks the confirmed tallies it didn't check itself and challenges false ones (69D);
// it accuses an indexer whose signed tally holds an invented entry (69E).
//
// Usage: npx ts-node daemons/src/keeper.ts --name keeper-1
//   Keys: $ZIRAN_HOME/keys/<name>.json (signing key only - the cold key never lives on
//   the machine that runs the daemon). ZIRAN_HOME defaults to ~/.ziran/localnet.

import { BatchedReads } from "./batchreads";
import { CATCH_UP_GAP, windowsThere } from "./catchup";
import { Meter, forFacts } from "./meter";
import { LOW_BALANCE_WARN_LAMPORTS, ensureRegistered, recordsForThisChain } from "./operator";
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SystemProgram,
  TOKEN_PROGRAM_ID,
  chainClock,
  choreMatcher,
  connect,
  dataDir,
  errorCode,
  IndexerAddress,
  addressesOf,
  keeperSeasoned,
  keeperStoodDown,
  WINDOW_RETENTION_WINDOWS,
  listedKeepers,
  logFilesEnabled,
  logsDir,
  signingKey,
  pdas,
  MAX_ATTEMPTS_PER_WINDOW,
  TEST_IGNORE_CAP,
} from "./chain";
import { Alerter } from "./alerts";
import { StakeWatch } from "./stakewatch";
import { LandingWatch, sendStats, setChoreCount } from "./send";
import { MOST, PAY_ALLOWANCE, PRECHECK_IN_FLIGHT, PRECHECK_MOST, TALLY_IN_FLIGHT, VOTE_ALLOWANCE, fitBatches, inFlight, reportsFirst } from "./batch";
import { CRANK_BENIGN, Cranks } from "./cranks";
import { Conduct } from "./conduct";
import { ChallengeCtx, Jury, Suspicions } from "./challenges";
import { SignedReport, SignedTally, readIndexer, readTallies } from "./reports";
import { TallySuspicions } from "./challenges";
import { MAX_COUNTED, Tally, WALLET_TALLY_TAG, WalletTallyRecord, decodeWalletTally, expectedHexAt, proof, tallySeed, winningEntry } from "./tally";
import { CachingTallyChain, TallyChain, Version, cachingChain, chainOf, chooseVersion, tallyFromList } from "./tallywork";
import { Store } from "./store";
import { OperatorBook } from "./operators";
import { Violation, Watcher } from "./watcher";
import { stalls } from "./stall";
import { proofGrace, reportingDeadline, reportingGrace } from "./deadlines";
import { SEASONING_UPTIME_PERCENT, Timing, heartbeatDone, nextLookMs, periodOf, timingFor, uptimePercent } from "./timing";

/** Errors that just mean someone else already did the chore (or it isn't due yet). */
/** ziran-mining's MIN_ACTIVE_KEEPERS (13G, 39M): with fewer keepers on the duty list no window opens. */
const MIN_ACTIVE_KEEPERS = 3;

/** One claim read from the indexers, and who signed it. */
interface Candidate { wallet: string; signature: string; slot: number; from: { indexer: string; report: SignedReport }[] }

/** The most one indexer's list for one window may weigh (a guard, not a limit anyone
 *  should meet: about 400,000 facts). */
const MOST_FACT_BYTES = 64 * 1024 * 1024;

/** What `verify` says when a report names something that may not be on the chain at all. */
/** ZIRAN_TEST_NO_CHALLENGES=1 (the false-facts check only): this keeper neither checks
 *  confirmed facts nor judges challenges - it plays one of the keepers in on a lie. */
const NO_CHALLENGES = process.env.ZIRAN_TEST_NO_CHALLENGES === "1";
/** verify(): the node has the transaction, but it isn't finalized yet (37G). */
const NOT_FINAL = "not final yet";
const INVENTION_LIKE = ["no such transaction", "landed at slot", "wallet didn't pay the fee"];

/** Answers that only mean "nothing to do right now": not worth a log line each try (13D). */
const QUIET = ["NothingToCollect", "NothingToConvert", "NothingToPair", "NoNewSettlement", "NothingToRoute", "NoChapterToBurn", "AlreadyRefreshed", "NoSettledPrice"];

const BENIGN = [
  "GenesisAlreadyStarted",
  "WindowAlreadyOpen", "already in use", "WindowNotOpen", "WindowStillOpen", "NextWindowNotYetDue",
  "RotationAlreadyDrawn", "RotationNotYetDue", "OutcomeRollAlreadyCaptured", "OutcomeRollNotYetDue",
  "OutcomeAlreadyResolved", "WindowNotClosed", "WindowAlreadyFinalized", "FinalizeNotYetDue",
  "OutcomesPending", "LotteryNotPending", "LotteryNotYetDue", "AlreadyPaid", "AccountNotInitialized",
  "WindowNotSettled", "NotOnDuty", "ProtocolPaused",
  "FactsTooRecent", "FactAlreadyFinalized", "DuplicateVote", "NotInRotation", "FactSubmissionClosed", "RotationNotDrawn", "NothingToClose",
  // 65D: a vote batch whose wallets are all at the cap - nothing to do; next round's read of
  // their payout records leaves them out.
  "AttemptCapReached",
  // 66: a tally confirmed (another version, or by others) or a win proven by another keeper.
  "TallyAlreadyConfirmed", "AlreadyWon", "ProofsPending",
  // A jury vote that arrives once the challenge is already decided.
  "ChallengeSettled",
  "lost a race on-chain",
];

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

export class KeeperDaemon {
  private stopped = false;
  private lastBalanceWarn = 0;
  private timing!: Timing;
  private readonly p;
  private readonly a;
  private readonly store: Store;
  private readonly logFile: string;
  private readonly conn: Connection;
  /** Counts this keeper's lookups and transactions, for the cost figures (meter.ts). */
  private readonly meter: Meter;
  /** 44B: each loop's reads, one batched request a round (batchreads.ts). */
  private readonly batch = new BatchedReads(2000);

  constructor(readonly name: string, readonly hot: Keypair) {
    const { conn, programs } = connect(hot);
    this.meter = new Meter(name, "keeper").watch(conn).start();
    this.batch.attach(conn);
    this.meter.loopOf = () => this.batch.currentLoop();
    this.conn = conn;
    this.p = programs;
    this.a = pdas(programs);
    // 45C: the operator books - read again by address, searched only when the registry says so.
    this.books = {
      keeper: new OperatorBook(programs, this.a, "keeper", () => this.timing.heartbeatPeriodSecs * 1000, () => this.indexersEveryMs()),
      indexer: new OperatorBook(programs, this.a, "indexer", () => this.timing.heartbeatPeriodSecs * 1000, () => this.indexersEveryMs()),
    };
    this.store = new Store(path.join(dataDir(), `${name}.sqlite`));
    this.store.exec(`CREATE TABLE IF NOT EXISTS votes (
      fact TEXT PRIMARY KEY, window INTEGER NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL)`);
    // 28C (37A): the fact records this keeper checked against the chain and found true -
    // so that, once a window's reporting is over, a confirmed fact it never checked
    // stands out without its reading anything.
    this.store.exec(`CREATE TABLE IF NOT EXISTS checked (fact TEXT PRIMARY KEY, window INTEGER NOT NULL)`);
    // 66: the wallet lists this keeper checked and voted, by window - what it proves
    // winners from (69C) without asking an indexer again.
    this.store.exec(`CREATE TABLE IF NOT EXISTS tally_lists (
      window INTEGER NOT NULL, wallet TEXT NOT NULL, root TEXT NOT NULL, entries TEXT NOT NULL, PRIMARY KEY (window, wallet, root))`);
    fs.mkdirSync(logsDir(), { recursive: true });
    this.logFile = path.join(logsDir(), `${name}.log`);
    this.conduct = new Conduct({
      conn, p: programs, a: this.a, hot, log: (t) => this.log(t),
      alert: (key, title, message) => void this.alerts.send(key, title, message, "high"),
      recheckSecs: () => this.timing.recheckSecs,
      judgingMaxSecs: () => this.timing.judgingMaxSecs,
      // A good answer counts toward a mark for half a minute - or one heartbeat period, if shorter.
      freshMs: () => Math.min(30_000, this.timing.heartbeatPeriodSecs * 1000),
      stepSecs: () => Math.min(this.timing.stepInSecs, 10),
      // 45F: ten quiet rounds (10 minutes in production), never under the two-look gap.
      searchEveryMs: () => Math.max(this.timing.recheckSecs * 1000, 10 * this.timing.quietMs),
      indexerUrl: (signing) => this.lastIndexers.find((x) => x.signing === signing)?.url ?? null,
    });
  }
  /** Marking indexers as reached, and judging their reports (13K-13M; conduct.ts). */
  private readonly conduct: Conduct;
  /** The indexers to read candidate facts from (13A, 14A): every active indexer's own
   *  recorded address, read from the chain about every 30 seconds. No site and no file
   *  holds a list. If the chain can't be read just now, the last list read is kept. */
  private lastIndexers: IndexerAddress[] = [];
  /** 45C: every keeper and indexer on the chain (operators.ts). */
  private readonly books: { keeper: OperatorBook; indexer: OperatorBook };
  /** How often the indexers' addresses are looked at: once per quiet interval (64A: 5
   *  minutes in production; was every 30 seconds) - or a quarter of a heartbeat period, if
   *  that is shorter - and never more often than the build's ordinary look. */
  private indexersEveryMs() {
    if (!this.timing) return 30_000;
    return Math.max(this.timing.pollMs, Math.min(this.timing.quietMs, 250 * this.timing.heartbeatPeriodSecs));
  }
  private indexersReadAt = 0;
  private indexersSaid = "";
  private async indexers(): Promise<IndexerAddress[]> {
    // (Every 30 seconds - or a quarter of a heartbeat period, if that is shorter: a new
    // indexer should be found, read and marked well inside the period it joins in.)
    if (Date.now() - this.indexersReadAt < this.indexersEveryMs()) return this.lastIndexers;
    this.indexersReadAt = Date.now();
    try {
      // 45C: from the operator book - read again at their addresses; the program is
      // searched only when the indexers' registry shows one joined or left.
      this.lastIndexers = addressesOf(await this.books.indexer.all());
      const now = this.lastIndexers.length
        ? `reading ${this.lastIndexers.length} indexer${this.lastIndexers.length === 1 ? "" : "s"}: ${this.lastIndexers.map((x) => `${x.signing.slice(0, 4)}..${x.signing.slice(-4)} at ${x.url}`).join(", ")}`
        : "no active indexer has recorded an address on the chain: nothing to read, so nothing to vote on";
      if (now !== this.indexersSaid) this.log(now);
      this.indexersSaid = now;
    } catch (e: any) {
      this.log(`couldn't read the indexers' addresses from the chain: ${errorCode(e)}`);
    }
    return this.lastIndexers;
  }
  /** Which indexers didn't answer when last asked, and why (13D: said once, not every second). */
  private readonly indexerDown = new Map<string, string>();
  private allDownSaid = false;
  private allDownSince = 0;
  private tooFewSaid = false;
  private idleSaid = false;
  /** What this keeper last said it is waiting for before Genesis (said once per reason). */
  private genesisWait = "";
  private oneLeftSaid = false;
  private readonly cranks = new Cranks();
  private watcher?: Watcher;
  /** The rules broken on the previous check (5d: two in a row before acting). */
  private prevRules = new Set<number>();
  /** Stall alarm (JJJJJJJJ): since when pairing has been waiting, as this keeper saw it. */
  private pairingWaitingSince: number | null = null;
  /** PPPPPPPP: the deposit float's shortfall count when last seen (null = not read yet). */
  private floatShortfallsSeen: number | null = null;
  private lastAlertAt = 0;
  private readonly alerts = new Alerter(this.name, (m) => this.log(m));
  /** 75B: says when this keeper's stake falls short of the requirement, and how long its pay lasts. */
  private readonly stakeWatch = new StakeWatch(this.name, () => this.timing, (m) => this.log(m), (k, t, m, p) => void this.alerts.send(k, t, m, p));
  private readonly landing = new LandingWatch();

  /** 27B: one alert when this operator's transactions stop landing, one when they land again. */
  private landingAlert() {
    const seen = this.landing.check();
    if (seen === "lost") {
      const detail = `${this.name}: its last ${sendStats.neverLandedInARow} transactions were sent and resent for a minute each and never landed - the node may be dropping them, or be down (${sendStats.landed} landed since it started)`;
      this.log(`ALERT: ${detail}`);
      void this.alerts.send("not-landing", "transactions not landing", detail, "high");
    } else if (seen === "back") {
      this.log("transactions are landing again");
      void this.alerts.send("landing-again", "transactions landing again", `${this.name}: transactions are landing again`);
    }
  }

  log(msg: string) {
    const line = `${new Date().toISOString()} [${this.name}] ${msg}`;
    console.log(line);
    if (logFilesEnabled()) fs.appendFileSync(this.logFile, line + "\n");
  }

  stop() {
    this.stopped = true;
  }

  async run() {
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    this.timing = timingFor(cfg.windowDurationSecs.toNumber());
    this.batch.ttlMs = this.timing.pollMs;
    this.batch.keepMs = 2 * this.timing.quietMs + 5000; // 64A
    this.log(`started: signing key ${this.hot.publicKey.toBase58()}, looking at the chain every ${this.timing.pollMs / 1000} s when something is due${this.timing.quietMs > this.timing.pollMs ? `, every ${this.timing.quietMs / 1000} s when nothing is` : ""}`);
    // 21A: its cost counters go to its site, signed, wherever this machine is.
    this.meter.reportTo(process.env.ZIRAN_SITE, this.hot, this.timing.pollMs <= 2000, this.alerts);
    // Heartbeats run on their own loop: a busy tick (many facts to vote, many payouts)
    // must never make the keeper miss a period and fall below the uptime threshold.
    const beats = this.heartbeatLoop();
    // Votes on facts run on their own loop too (5f-ii-a): a window's reporting deadline is
    // short (15 slots on test timing), and a tick busy paying out an older window must
    // never make the keeper miss it.
    const votes = this.voteLoop();
    while (!this.stopped) {
      this.acted = false;
      this.wakeIn = Infinity;
      try {
        await this.batch.round("main", () => this.tick());
      } catch (e: any) {
        this.log(`tick failed: ${errorCode(e)}`);
        this.acted = true; // something went wrong: look again soon
      }
      this.nodePlanCheck();
      await new Promise((r) => setTimeout(r, nextLookMs(this.timing, this.acted, this.wakeIn)));
    }
    await beats;
    await votes;
    this.meter.stop();
    this.store.close();
    this.log("stopped");
  }

  private async heartbeatLoop() {
    const a = this.a;
    while (!this.stopped) {
      await this.batch.round("heartbeat", async () => {
        try {
          const { now } = await this.clock();
          const op: any = await this.slow("op", () => this.p.keeper.account.keeperOperator.fetchNullable(a.keeperOperator(this.hot.publicKey)));
          const period = periodOf(now, this.timing);
          if (op && "active" in op.status) {
            await this.seasoning(op, now, period);
            try {
              await this.stakeWatch.look(now, op, async () => BigInt(((await this.p.keeper.account.keeperRegistry.fetch(a.keeperRegistry)) as any).requiredStakeLamports.toString()));
            } catch (e: any) { this.log(`stake check failed: ${errorCode(e)}`); }
            // Counted work (17A): this keeper's record, opened once. Until it exists its
            // transactions go out uncounted - nothing waits for it.
            if (!this.counted) {
              const at = a.keeperWork(this.hot.publicKey);
              this.counted = !!(await this.conn.getAccountInfo(at)) || await this.act("open work record", now, () =>
                this.p.mining.methods.openKeeperWork().accounts({ keeper: this.hot.publicKey, keeperOperator: a.keeperOperator(this.hot.publicKey), work: at, systemProgram: SystemProgram.programId }).rpc());
            }
            // Every chore counts (32B): the same for its chore tally in the treasury. Once
            // it exists, every chore transaction this keeper sends carries its count.
            if (!this.choresCounted) {
              const at = a.choreTally(this.hot.publicKey);
              this.choresCounted = !!(await this.conn.getAccountInfo(at)) || await this.act("open chore tally", now, () =>
                this.p.treasury.methods.openChoreTally().accounts({ keeper: this.hot.publicKey, keeperOperator: a.keeperOperator(this.hot.publicKey), tally: at, systemProgram: SystemProgram.programId }).rpc());
              if (this.choresCounted) {
                setChoreCount({
                  keeper: this.hot.publicKey, isChore: choreMatcher(this.p),
                  count: await this.p.treasury.methods.countChore().accounts({ keeper: this.hot.publicKey, tally: at, instructions: SYSVAR_INSTRUCTIONS_PUBKEY }).instruction(),
                });
              }
            }
            // Reached (13M): the indexers that answered properly, marked once a period -
            // with the heartbeat when it is due, alone otherwise (an indexer that joins or
            // comes back in the middle of a period isn't kept waiting for the next).
            // Whether there is anything to mark is worked out from what the main loop last
            // read (nothing asked of the node). Only then - about once a period - is the
            // newest window read afresh: a stale one would mark nothing.
            const cached = this.newestWindow;
            const list = await this.indexers();
            if (cached !== undefined) await this.conduct.ping(list, cached ?? 0);
            let mark: string[] = [];
            let newest: number | null = null;
            const want = cached !== undefined && this.mayMark() ? this.conduct.toMark(list, period) : [];
            if (want.length) {
              newest = await this.newestNow();
              let onDuty = true;
              if (newest !== null) {
                const w: any = await this.p.mining.account.miningWindow.fetchNullable(a.window(newest));
                const duty = w ? this.onDuty(w) : [];
                onDuty = !!w && (duty.length === 0 || duty.some((k) => k.equals(this.hot.publicKey)));
              }
              if (onDuty) mark = want;
            }
            const marks = mark.length ? [await this.conduct.markInstruction(mark, newest)] : [];
            // The marks took only if that window was still the newest when they landed
            // (otherwise the program marks nothing, and they are sent again).
            const took = async () => { if ((await this.newestNow()) === newest) this.conduct.marked(mark, period); };
            const beat = () => this.p.keeper.methods.heartbeat().accounts({ authority: this.hot.publicKey, operator: a.keeperOperator(this.hot.publicKey) });
            if (!heartbeatDone(op, period)) {
              // One transaction for both. If that can't go through for any reason, the
              // heartbeat goes alone: marking must never cost the keeper its own presence.
              let both = false;
              if (marks.length) {
                both = await this.act(`heartbeat:${period}+${mark.length} marks`, now, () => beat().postInstructions(marks).rpc());
                if (both) await took();
              }
              if (!both) await this.act(`heartbeat:${period}`, now, () => beat().rpc());
            } else if (marks.length) {
              if (await this.act(`marks:${period}:${mark.length}`, now, () => this.p.mining.provider.sendAndConfirm(new anchor.web3.Transaction().add(...marks)))) await took();
            }
          } else if (this.counted || this.choresCounted) {
            // No longer an active keeper (it left, or was slashed): the work record's deposit
            // comes back to this key. (A key whose daemon was stopped first gets it back
            // when the operator is removed from the machine.)
            const at = a.keeperWork(this.hot.publicKey);
            if (!(await this.conn.getAccountInfo(at)) || await this.act("close work record", now, () =>
              this.p.mining.methods.closeKeeperWork().accounts({ keeper: this.hot.publicKey, keeperOperator: a.keeperOperator(this.hot.publicKey), work: at }).rpc())) this.counted = false;
            // ... and the chore tally's.
            const tally = a.choreTally(this.hot.publicKey);
            setChoreCount(null);
            if (!(await this.conn.getAccountInfo(tally)) || await this.act("close chore tally", now, () =>
              this.p.treasury.methods.closeChoreTally().accounts({ keeper: this.hot.publicKey, keeperOperator: a.keeperOperator(this.hot.publicKey), tally }).rpc())) this.choresCounted = false;
          }
        } catch (e: any) {
          this.log(`heartbeat check failed: ${errorCode(e)}`);
        }
      });
      await new Promise((r) => setTimeout(r, Math.min(this.timing.pollMs, 1000 * this.timing.heartbeatPeriodSecs / 4)));
    }
  }

  /**
   * Retiring (33B): a window's record is closed, and its deposit returned to whoever
   * paid it (the treasury's float, or the keeper that opened the window when the float
   * couldn't), once 56 newer windows have opened, it is settled and its facts are
   * closed. Oldest first, a few a round; where it has got to is kept in this keeper's
   * own database. A window that isn't ready (still settling, facts open) is looked at
   * again next round - nothing newer is retired before it.
   */
  private async retireWindows(next: number, now: number, listed: PublicKey[]) {
    const a = this.a;
    let from = Number(this.store.get("lowestUnretired") ?? "0");
    // Far behind (57B): straight to the oldest window still there - the ones before it are
    // retired already (or never there), and needn't be read one by one, four a round.
    const lastReady = next - WINDOW_RETENTION_WINDOWS - 1;
    if (lastReady - from + 1 > CATCH_UP_GAP) {
      const there = await windowsThere(this.conn, (i) => a.window(i), from, lastReady, true);
      const first = there.size ? Math.min(...there) : lastReady + 1;
      if (first > from) {
        from = first;
        this.store.set("lowestUnretired", from);
      }
    }
    for (let done = 0; done < 4 && from + WINDOW_RETENTION_WINDOWS < next; done++) {
      const i = from;
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(a.window(i));
      if (w) {
        if (!("settled" in w.status) || Number(w.factsOpen) > 0 || Number(w.talliesOpen ?? 0) > 0) return;
        if (!this.myTurn(`retire:${i}`, now, i, listed, now)) return;
        const ok = await this.attempt(`retire:${i}`, now, () =>
          this.p.mining.methods.retireWindow(new anchor.BN(i)).accounts({ ...this.worker(), config: a.config, window: a.window(i), rentPayer: w.rentPayer }).rpc());
        if (ok === false) return;
      }
      // Retired (by this keeper or another), or never there (a test build's skipped windows).
      from = i + 1;
      this.store.set("lowestUnretired", from);
    }
  }

  /** Whether this keeper is on the duty list (28B). Until it is, it heartbeats and does
   *  the chores anyone may do, but isn't drawn, doesn't mark indexers and can't signal a
   *  pause. True until its registration has been read, so nothing is held back by mistake. */
  private seasoned = true;
  private seasoningSaid = "";
  /**
   * Seasoning (28B, 29B, 29C): a keeper that registered after Genesis started joins the
   * duty list 14 days later, if its uptime over the last 7 is at 90%. Anyone may put it
   * there; it does it for itself, as soon as the program would accept it.
   */
  private async seasoning(op: any, now: number, period: number) {
    this.seasoned = keeperSeasoned(op);
    // Stood down (30B): this keeper missed 8 heartbeat periods in a row - a day - and
    // was taken off the duty list. It goes back on with this period's heartbeat, in one
    // transaction; nothing is served again.
    if (keeperStoodDown(op)) {
      if (this.seasoningSaid !== "stood-down") this.log("STOOD DOWN: this keeper sent no heartbeat for 8 periods in a row and was taken off the duty list; going back on with this period's heartbeat");
      this.seasoningSaid = "stood-down";
      const k = this.hot.publicKey;
      const back = await this.p.keeper.methods.returnToDuty().accounts({
        payer: k, registry: this.a.keeperRegistry, keeperList: this.a.keeperList, operator: this.a.keeperOperator(k), systemProgram: SystemProgram.programId,
      }).instruction();
      if (await this.act(`return-to-duty:${period}`, now, () =>
        this.p.keeper.methods.heartbeat().accounts({ authority: k, operator: this.a.keeperOperator(k) }).postInstructions([back]).rpc())) {
        this.seasoned = true;
        this.seasoningSaid = "done";
        this.log("BACK ON DUTY: on the duty list again - this keeper can be drawn for duty from the next window");
        void this.alerts.send("stood-down", "back on duty after an absence", `${this.name} had been taken off the duty list after 8 heartbeat periods in a row with no heartbeat (it wasn't drawn for duty or paid in that time). It is on the list again.`);
      }
      return;
    }
    if (this.seasoned) {
      if (this.seasoningSaid && this.seasoningSaid !== "done") this.log("SEASONED: on the duty list - this keeper can now be drawn for duty and is paid for the days it works");
      this.seasoningSaid = "done";
      return;
    }
    const at = Number(op.registeredAt) + this.timing.seasoningSecs;
    const uptime = uptimePercent(BigInt(op.presenceBits.toString()), Number(op.lastHeartbeatPeriod), Number(op.registeredPeriod), period);
    const said = now < at ? `seasoning: this keeper joins the duty list ${new Date(at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC (14 days after it registered), if its uptime is at ${SEASONING_UPTIME_PERCENT}% then; until then it heartbeats and does the chores anyone may do, and isn't drawn for duty or paid`
      : uptime < SEASONING_UPTIME_PERCENT ? `seasoning: the 14 days are served, but uptime over the last 7 days is below ${SEASONING_UPTIME_PERCENT}% - it joins the duty list once it is back at ${SEASONING_UPTIME_PERCENT}%` : "";
    if (said) {
      if (said !== this.seasoningSaid) this.log(said);
      this.seasoningSaid = said;
      return;
    }
    this.seasoningSaid = "due";
    const k = this.hot.publicKey;
    if (await this.act("season", now, () =>
      this.p.keeper.methods.season().accounts({
        payer: k, registry: this.a.keeperRegistry, keeperList: this.a.keeperList, operator: this.a.keeperOperator(k), systemProgram: SystemProgram.programId,
      }).rpc())) {
      this.seasoned = true;
      this.seasoningSaid = "done";
      this.log("SEASONED: on the duty list - this keeper can now be drawn for duty and is paid for the days it works");
    }
  }

  /** The newest window and its keepers on duty, as the main loop last read them
   *  (undefined until it has; null = no window exists yet). */
  private newestWindow: number | null | undefined = undefined;
  private newestDuty: PublicKey[] = [];
  /** The newest window's number, read from the chain now (null: none exists yet). */
  private async newestNow(): Promise<number | null> {
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    return cfg.nextWindowIndex.toNumber() > 0 ? cfg.nextWindowIndex.toNumber() - 1 : null;
  }

  /** Whether this keeper may mark indexers now: on duty in the newest window - or, before
   *  any window's keepers are drawn, any seasoned keeper (ziran-mining `mark_indexers`). */
  private mayMark(): boolean {
    return this.seasoned && (this.newestWindow === null || this.newestDuty.length === 0 || this.newestDuty.some((k) => k.equals(this.hot.publicKey)));
  }

  private async voteLoop() {
    const a = this.a;
    while (!this.stopped) {
      // No indexer has recorded an address (yet): nothing to read. Looked at again each time.
      if ((await this.indexers()).length === 0) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      let urgent = false;
      await this.batch.round("votes", async () => {
        try {
          // (21B: the registration, the settings and the windows are read at most once per
          // quiet interval; what costs nothing - asking the indexers - is asked every time.)
          const { slot, now } = await this.clock();
          const op: any = await this.slow("op", () => this.p.keeper.account.keeperOperator.fetchNullable(a.keeperOperator(this.hot.publicKey)));
          if (op && "active" in op.status) {
            const cfg: any = await this.slow("cfg", () => this.p.mining.account.protocolConfig.fetch(a.config));
            const next = cfg.nextWindowIndex.toNumber();
            for (let i = Math.max(0, next - 3); i < next; i++) {
              const w: any = await this.slow(`window:${i}`, () => this.p.mining.account.miningWindow.fetchNullable(a.window(i)));
              // Until its keepers are drawn, who judges its facts is about to change: read it each time.
              if (w && !w.rotationDrawn) this.held.delete(`window:${i}`);
              if (!w) continue;
              const open = "open" in w.status;
              if (!open && !("closed" in w.status && slot <= reportingDeadline(w, cfg))) continue;
              // Its reporting deadline is coming (closed), or will be soon (closing within a few rounds).
              if (!open || w.closesAt.toNumber() - now <= Math.ceil((3 * this.timing.pollMs) / 1000)) urgent = true;

              // 66: a tally window takes no per-transaction votes - only, once closed, tallies.
              if (w.tallies) { if (!open) await this.voteOnTallies(i, w, now); else this.precheck(i, w); }
              else await this.voteOnFacts(i, w, now);
            }
          }
        } catch (e: any) {
          this.log(`fact voting failed: ${errorCode(e)}`);
        }
      });
      // 65A: a round a second only while a closed window's reporting deadline is coming;
      // while a window is open, at the ordinary pace (10 s in production) - a claim waits
      // for its transaction to be final (about 13 s) anyway, and each round with claims
      // waiting asks the node how far finality has got.
      await new Promise((r) => setTimeout(r, urgent ? Math.min(this.timing.pollMs, 1000) : this.timing.pollMs));
    }
  }

  /** Runs one chore, treating "someone else already did it" as success. */
  private async act(chore: string, now: number, fn: () => Promise<unknown>): Promise<boolean> {
    return (await this.attempt(chore, now, fn)) === true;
  }

  /** Like act, but tells "not needed / someone else did it" ("benign") from a failure. */
  private async attempt(chore: string, now: number, fn: () => Promise<unknown>): Promise<boolean | "benign"> {
    try {
      await fn();
      this.store.record(now, chore, true);
      this.log(`did ${chore}`);
      this.acted = true;
      this.readAfresh();
      return true;
    } catch (e: any) {
      const code = errorCode(e);
      const benign = [...BENIGN, ...CRANK_BENIGN].some((b) => code.includes(b) || String(e).includes(b));
      this.store.record(now, chore, false, code);
      // "Nothing to do right now" is the program's ordinary answer to a chore that is
      // tried every few seconds: left out of the log (13D), still kept in the record.
      if (!QUIET.includes(code)) this.log(`${chore}: ${benign ? "skipped" : "FAILED"} (${code})`);
      return benign ? "benign" : false;
    }
  }

  /**
   * Before Genesis (decisions 13N, 19B): nobody starts the protocol for the operators.
   * Any active keeper starts the Genesis countdown itself, once it sees the 3 active
   * keepers the program asks for AND at least one indexer that answers IT with properly
   * signed reports - an indexer that is staked but can't be read would start a Genesis
   * nobody could mine in. Keepers step in one at a time, in list order, so they don't
   * all pay for the same transaction.
   */
  private async startGenesisWhenReady(now: number, listed: PublicKey[]) {
    const a = this.a;
    const list = await this.indexers();
    const answering = this.conduct.answering(list);
    const wait = listed.length < MIN_ACTIVE_KEEPERS ? `${listed.length} of the ${MIN_ACTIVE_KEEPERS} keepers needed are active`
      : list.length === 0 ? "no indexer has joined and recorded its address yet"
      : answering === 0 ? `no indexer answers this keeper with signed reports yet (${list.map((x) => x.url).join(", ")})` : "";
    if (wait) {
      if (wait !== this.genesisWait) {
        this.genesisWait = wait;
        this.log(`Genesis not started yet: ${wait}`);
      }
      return;
    }
    if (!this.myTurn("genesis", now, 0, listed, now)) return;
    const started = await this.act("start Genesis", now, () =>
      this.p.mining.methods.startGenesis().accounts({
        ...this.keeperAccounts(), keeperRegistry: a.keeperRegistry, indexerRegistry: a.indexerRegistry, config: a.config,
        genesisMarker: a.genesisMarker, ziranKeeperProgram: this.p.keeper.programId,
      }).rpc());
    if (started) {
      const cfg: any = await this.p.mining.account.protocolConfig.fetch(a.config);
      this.log(`GENESIS STARTED by this keeper: ${listed.length} keepers active, ${answering} of ${list.length} indexer${list.length === 1 ? "" : "s"} answering; the first window can open in ${Math.max(0, cfg.genesisStartsAt.toNumber() - now)} seconds`);
      void this.alerts.send("genesis-started", "Genesis has started", `the countdown to the first window is running (${listed.length} keepers, ${answering} indexer${answering === 1 ? "" : "s"} answering)`);
    }
  }

  /**
   * Whether this keeper should do `chore` now. `onDuty` is the window's on-duty
   * group (the lead is picked from it by `index`); `offDutyAllowedAt` is when the
   * program lets anyone else do it (null: never).
   */
  private myTurn(chore: string, now: number, index: number, onDuty: PublicKey[], offDutyAllowedAt: number | null): boolean {
    const me = this.hot.publicKey;
    const seen = this.store.firstSeen(chore, now);
    const n = onDuty.length;
    const pos = onDuty.findIndex((k) => k.equals(me));
    const lead = n > 0 ? index % n : 0;
    if (pos === lead && n > 0) return true; // the lead
    // Back-ups step in one at a time, in rotation order after the lead, so they don't
    // all pile in together (Claude's call on the spacing). 64A: a back-up's turn is on the
    // schedule - the round wakes for it, rather than looking every few seconds until then.
    const turn = (at: number) => { if (now < at) this.due((at - now) * 1000); return now >= at; };
    if (pos >= 0) return turn(seen + ((pos - lead + n) % n) * this.timing.stepInSecs);
    if (offDutyAllowedAt === null) return false;
    return turn(Math.max(offDutyAllowedAt, seen + (n + 1) * this.timing.stepInSecs));
  }

  private onDuty(w: any): PublicKey[] {
    return w.rotationDrawn ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen);
  }

  private notice() {
    return { treasury: this.a.treasury, treasuryNotifier: this.a.treasuryNotifier, treasuryProgram: this.p.treasury.programId };
  }
  // --- looking at the chain only as often as there is reason to (decision 21B) -----------
  // A keeper used to read the same few records every second or so, all day, whether or
  // not anything was due: 719,000 of its 720,000 daily lookups. Now:
  //   - the slow-changing records (its own registration, the protocol's settings, a
  //     window) are read at most once per `quietMs` and shared by its three loops, and
  //     read afresh the moment this keeper has acted;
  //   - the chain's clock is read as seldom and carried forward by this machine's clock
  //     in between;
  //   - the main round runs `quietMs` apart when nothing is due, waking early for what it
  //     knows is coming (a window closing, the next one opening, a deadline passing).
  // On the test build `quietMs` equals `pollMs`, and nothing here changes anything.
  private readonly held = new Map<string, { at: number; value: any }>();
  /** Whether the main round acted this time, and how soon it knows something is due (ms). */
  private acted = false;
  private wakeIn = Infinity;

  private get holdMs() { return this.timing.quietMs > this.timing.pollMs ? this.timing.quietMs : 0; }
  /** A slow-changing record: as last read, if that was in this quiet interval; else read now.
   *  64A: the intervals are the same fixed stretches of the clock for every record (not each
   *  record's own age), so everything held runs out at once and is read again in the same
   *  round - in one batched request - rather than each on its own as it happens to age,
   *  which cost a request every few seconds. What the main round reads meanwhile is held to
   *  the end of the stretch. */
  private stretch(at: number) { return this.holdMs ? Math.floor(at / this.holdMs) : at; }
  private async slow<T>(key: string, read: () => Promise<T>): Promise<T> {
    const h = this.held.get(key);
    if (h && this.holdMs && this.stretch(h.at) === this.stretch(Date.now())) return h.value as T;
    return this.hold(key, await read());
  }
  private hold<T>(key: string, value: T): T {
    if (this.holdMs) this.held.set(key, { at: Date.now(), value });
    return value;
  }
  /** This keeper changed something: what it holds may be stale. */
  private readAfresh() { this.held.clear(); this.clockRead = null; }
  /** Something is due in `ms` (the main round wakes for it). */
  private due(ms: number) { if (Number.isFinite(ms)) this.wakeIn = Math.min(this.wakeIn, ms); }

  private clockRead: { at: number; slot: number; now: number } | null = null;
  /** The chain's slot and time: read from the node at most once per `quietMs`, and carried
   *  forward by this machine's clock in between (a slot is about 0.4 seconds). Good for
   *  deciding what to look at; anything that matters is checked by the programs themselves. */
  private async clock(): Promise<{ slot: number; now: number }> {
    const c = this.clockRead;
    if (c && this.holdMs && this.stretch(c.at) === this.stretch(Date.now())) {
      const gone = Date.now() - c.at;
      return { slot: c.slot + Math.floor(gone / 400), now: c.now + Math.floor(gone / 1000) };
    }
    const read = await chainClock(this.conn);
    if (this.holdMs) this.clockRead = { at: Date.now(), ...read };
    return read;
  }

  /** 21C: says, at most once an hour, that the node is refusing requests for being over
   *  its plan's limit. */
  private nodePlanCheck() {
    const n = this.meter.refusalAlertDue();
    if (n === null) return;
    this.log(`THE NODE IS REFUSING REQUESTS: ${n} refusals in the last 10 minutes for being over its limit. This operator needs a larger node plan (or its own node); it falls behind while refused. sudo ziran-operator status shows its lookups a day.`);
    void this.alerts.send("node-limit", "the node is refusing requests", `${n} requests refused in 10 minutes for being over the node plan's limit - this operator needs a larger plan`, "high");
  }

  private keeperAccounts() {
    return { keeper: this.hot.publicKey, keeperOperator: this.a.keeperOperator(this.hot.publicKey) };
  }

  /** Whether this keeper's work record exists on the chain (decision 17A). */
  // --- false facts (28C, 37A-37H; challenges.ts) ----------------------------------------
  private readonly suspicions = new Suspicions();
  private readonly jury = new Jury(() => this.timing.stepInSecs);
  private juryLookedAt = 0;
  private challengeCtx(): ChallengeCtx {
    return {
      conn: this.conn, p: this.p, a: this.a, me: this.hot, name: this.name, commitment: this.timing.vouchAt,
      recheckSecs: this.timing.recheckSecs, judgingMaxSecs: this.timing.judgingMaxSecs, log: (t) => this.log(t),
      tell: (key, title, message) => void this.alerts.send(key, title, message, "high"),
      act: (chore, fn) => this.attempt(chore, Math.floor(Date.now() / 1000), fn),
      tallyChain: this.tallyChain,
      tallyLists: (window, wallet) => this.tallyLists(window, wallet),
    };
  }
  private audited(i: number) {
    return this.store.get(`audited:${i}`) !== undefined;
  }
  /**
   * 37A: after window `i`'s reporting deadline, a keeper that was on duty for it checks
   * that every confirmed fact is one it checked itself. The window record says how many
   * were confirmed; only if that is more than this keeper knows does it read the
   * window's facts, and only the ones it never checked are looked up. Done once a window;
   * given up once the window's facts may be closed (nothing could be challenged then).
   */
  private async audit(i: number, w: any, slot: number, now: number, cfg: any) {
    if (NO_CHALLENGES || this.audited(i) || "open" in w.status) return;
    const done = (why: string) => this.store.set(`audited:${i}`, why);
    if (!this.onDuty(w).some((k) => k.equals(this.hot.publicKey))) return done("not on duty");
    const deadline = reportingDeadline(w, cfg);
    if (slot <= deadline) return this.due((deadline + 1 - slot) * 400);
    if (now >= w.closesAt.toNumber() + this.timing.factChallengeSecs) return done("too late");
    if (w.tallies) return this.auditTallies(i, w, now, done);
    const known = Number(this.store.all("SELECT COUNT(*) n FROM checked WHERE window = ?", i)[0]?.n ?? 0);
    if (w.factsConfirmed <= known) return done("all known");
    const strangers = (await this.facts(i, true)).filter((f: any) => f.account.consensusFinalized && !this.store.all("SELECT 1 FROM checked WHERE fact = ?", f.publicKey.toBase58()).length);
    let pending = 0;
    for (const f of strangers) {
      const r = await this.suspicions.consider(this.challengeCtx(), f.publicKey, f.account, now);
      if (r === "true") this.store.run("INSERT OR IGNORE INTO checked VALUES (?, ?)", f.publicKey.toBase58(), i);
      else if (r === "pending") pending++;
    }
    if (pending === 0) done(`${strangers.length} looked at`);
    else this.due(this.timing.recheckSecs * 1000);
  }
  /** 37C: only while the settings record counts an open challenge, at most once per quiet interval. */
  private async judge(cfg: any, now: number, listed: PublicKey[]) {
    if (NO_CHALLENGES || (!cfg.openChallenges && !this.jury.holdsReceipts()) || Date.now() - this.juryLookedAt < Math.max(this.timing.pollMs, Math.min(this.timing.quietMs, this.timing.recheckSecs * 1000))) return;
    this.juryLookedAt = Date.now();
    const seasoned = listed.some((k) => k.equals(this.hot.publicKey));
    await this.jury.tick(this.challengeCtx(), now, cfg.nextWindowIndex.toNumber() - 1, seasoned, listed);
    this.due(this.timing.recheckSecs * 1000);
  }
  /** Settled windows whose facts can't be closed yet (28C), and from when they can. */
  private readonly factsStandUntil = new Map<number, number>();
  private counted = false;
  /** Its chore tally in the treasury is open (32B). */
  private choresCounted = false;

  /** Passed with the steps anyone may run (decision 17A): signing as the worker has the
   *  transaction counted toward this keeper's fee refund. */
  private worker() {
    return this.counted ? { worker: this.hot.publicKey, work: this.a.keeperWork(this.hot.publicKey) } : { worker: null, work: null };
  }

  async tick() {
    const { slot, now } = await chainClock(this.conn);
    const a = this.a;
    const m = this.p.mining.methods;

    const op: any = this.hold("op", await this.p.keeper.account.keeperOperator.fetchNullable(a.keeperOperator(this.hot.publicKey)));
    if (!op || !("active" in op.status)) {
      if (!this.idleSaid) { this.idleSaid = true; this.log("not an active keeper - nothing to do"); }
      return;
    }
    this.idleSaid = false;

    // Low balance warning (RRRRR): the signing key pays its own transaction fees.
    const bal = await this.conn.getBalance(this.hot.publicKey);
    if (bal < LOW_BALANCE_WARN_LAMPORTS && now - this.lastBalanceWarn > 600) {
      this.lastBalanceWarn = now;
      this.log(`WARNING: signing key balance ${bal / LAMPORTS_PER_SOL} SOL - top it up`);
      void this.alerts.send("low-balance", "low balance", `signing key ${this.hot.publicKey.toBase58()} has ${bal / LAMPORTS_PER_SOL} SOL left for fees - top it up`);
    }
    // 27B: transactions that stop landing (and start again) are said once each.
    this.landingAlert();

    // (Heartbeats: see heartbeatLoop.)

    // --- the auto-pause watcher (step 5d) -------------------------------------------
    try {
      await this.batch.outside(() => this.watch(now)); // 44B: never from a batch
    } catch (e: any) {
      this.log(`watcher check failed: ${errorCode(e)}`);
    }
    try {
      await this.stallCheck(now);
    } catch (e: any) {
      this.log(`stall check failed: ${errorCode(e)}`);
    }

    const cfg: any = this.hold("cfg", await this.p.mining.account.protocolConfig.fetch(a.config));
    const running = ("genesis" in cfg.phase || "eternalJourney" in cfg.phase) && cfg.woundDownAt.toNumber() === 0;
    const next = cfg.nextWindowIndex.toNumber();
    const listed = await listedKeepers(this.conn, this.p, a.keeperList);
    // (21B) What this round knows is coming: the next window may open then.
    if (running && !cfg.paused && !cfg.windowOpen) this.due((cfg.nextWindowEarliestAt.toNumber() - now) * 1000);

    // --- indexers' false reports: accuse, judge, close (13K; conduct.ts) ---------
    if (next > 0) {
      try {
        const newest: any = this.hold(`window:${next - 1}`, await this.p.mining.account.miningWindow.fetch(a.window(next - 1)));
        this.newestDuty = this.onDuty(newest);
        this.newestWindow = next - 1;
        await this.conduct.tick(next - 1, this.newestDuty);
      } catch (e: any) {
        this.log(`looking into indexers' reports failed: ${errorCode(e)}`);
      }
    } else this.newestWindow = null;

    // --- challenges of false facts (28C, 37C-37F; challenges.ts) -----------------
    try {
      await this.judge(cfg, now, listed);
    } catch (e: any) {
      this.log(`judging challenges failed: ${errorCode(e)}`);
    }

    // --- before Genesis: the keepers start it themselves (13N, 19B) ---------------
    if ("preGenesis" in cfg.phase) await this.startGenesisWhenReady(now, listed);

    // --- the open window: rotation draw and close -------------------------------
    if (cfg.windowOpen) {
      const i = next - 1;
      // (64A: what the main round reads is held for the vote loop too - it is the freshest.)
      const w: any = this.hold(`window:${i}`, await this.p.mining.account.miningWindow.fetch(a.window(i)));
      const duty = this.onDuty(w);
      if (!w.rotationDrawn && slot > w.rotationTargetSlot.toNumber()) {
        const group = duty.length ? duty : listed;
        if (this.myTurn(`rotation:${i}`, now, i, group, now)) {
          await this.act(`rotation:${i}`, now, () =>
            m.drawRotation().accounts({ ...this.worker(), window: a.window(i), keeperList: a.keeperList, keeperRegistry: a.keeperRegistry, config: a.config }).rpc()
          );
        }
      }
      const closesAt = w.closesAt.toNumber();
      this.due((closesAt - now) * 1000); // (21B) the open window closes then
      if (now >= closesAt && this.myTurn(`close:${i}`, now, i, duty, closesAt + this.timing.livenessFallbackSecs)) {
        await this.act(`close:${i}`, now, () =>
          m.closeWindow().accounts({ ...this.keeperAccounts(), config: a.config, window: a.window(i), ...this.notice() }).rpc()
        );
      }
    } else if (running && !cfg.paused && now >= cfg.nextWindowEarliestAt.toNumber()) {
      // --- open the next window ---------------------------------------------------
      const due = cfg.nextWindowEarliestAt.toNumber();
      let duty: PublicKey[] = listed; // window 0: any active keeper
      if (next > 0) duty = this.onDuty(await this.p.mining.account.miningWindow.fetch(a.window(next - 1)));
      // The floor of 3 keepers (13G, 14D): the program opens no window below it. Said
      // once, with an alert - not tried and refused every few seconds.
      if (listed.length < MIN_ACTIVE_KEEPERS) {
        if (!this.tooFewSaid) {
          this.tooFewSaid = true;
          // 39M: the floor counts keepers on the duty list - one still seasoning doesn't count.
          this.log(`only ${listed.length} keeper${listed.length === 1 ? " is" : "s are"} on the duty list: no new window can open until there are ${MIN_ACTIVE_KEEPERS} (windows already open still settle and pay)`);
          void this.alerts.send("too-few-keepers", "mining is waiting for a keeper", `only ${listed.length} of the ${MIN_ACTIVE_KEEPERS} keepers needed are on the duty list - no new window opens until another has served its seasoning`, "urgent");
        }
      } else if (this.myTurn(`open:${next}`, now, next, duty, next === 0 ? now : due + this.timing.livenessFallbackSecs)) {
        this.tooFewSaid = false;
        await this.act(`open:${next}`, now, () =>
          m.openWindow().accounts({
            payer: this.hot.publicKey, ...this.keeperAccounts(), keeperRegistry: a.keeperRegistry, config: a.config,
            previousWindow: next > 0 ? a.window(next - 1) : null, window: a.window(next),
            // 33A: the treasury's deposit float pays for the window's record.
            treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook, treasuryProgram: this.p.treasury.programId,
            systemProgram: SystemProgram.programId,
          }).rpc()
        );
      }
    }

    // (Voting on facts, step 5b: see voteLoop.)

    // --- settling closed windows, oldest first ----------------------------------
    const lastClosed = cfg.windowOpen ? next - 2 : next - 1;
    let lowest = Number(this.store.get("lowestUnsettled") ?? "0");
    // Far behind (57B): which of them exist, asked 100 at a time; the ones that don't (retired,
    // or skipped by a test build) are settled as far as this goes, and aren't read one by one.
    const there = lastClosed - lowest + 1 > CATCH_UP_GAP ? await windowsThere(this.conn, (i) => this.a.window(i), lowest, lastClosed) : null;
    for (let i = lowest; i <= lastClosed; i++) {
      const settled = there && !there.has(i) ? true : await this.settle(i, slot, now, cfg, listed);
      if (settled && i === lowest) {
        lowest = i + 1;
        this.store.set("lowestUnsettled", lowest);
      }
    }

    // --- retiring long-settled windows (33B): their deposits go back to whoever paid them
    try {
      await this.retireWindows(next, now, listed);
    } catch (e: any) {
      this.log(`retiring old windows failed: ${errorCode(e)}`);
    }

    // --- treasury and AMM chores (step 5c-i): after the window work, never blocking it
    if (cfg.phase && !("preGenesis" in cfg.phase)) {
      const latest = next - 1;
      const w: any = latest >= 0 ? await this.p.mining.account.miningWindow.fetchNullable(a.window(latest)) : null;
      const duty = w && this.onDuty(w).length ? this.onDuty(w) : listed;
      await this.cranks.run({
        conn: this.conn, p: this.p, a, me: this.hot, timing: this.timing, now,
        myTurn: (chore, offset) => this.myTurn(chore, now, Math.max(0, latest) + offset, duty, now),
        act: (chore, fn) => this.attempt(chore, now, fn),
        log: (m) => this.log(m),
        books: this.books,
        store: { get: (k) => this.store.get(k), set: (k, v) => this.store.set(k, v) },
      });
    }
  }

  /** 65E: the lead of a window's chore works through its list from the start, a back-up
   *  from the end - so when both are at it they meet in the middle rather than trip over
   *  each other all the way down (each a refused send). */
  private inTurnOrder<T>(index: number, duty: PublicKey[], items: T[]): T[] {
    const n = duty.length;
    const pos = duty.findIndex((k) => k.equals(this.hot.publicKey));
    return n > 0 && pos === index % n ? items : [...items].reverse();
  }

  /** 65E: of a planned group, the records still there and still needing `due`, read again
   *  in one request (none where another keeper got there first). */
  private async stillDue(kind: any, group: { publicKey: PublicKey; account: any }[], due: (account: any) => boolean): Promise<{ publicKey: PublicKey; account: any }[]> {
    const now: any[] = await readMany(kind, group.map((g) => g.publicKey));
    return group.map((g, n) => ({ publicKey: g.publicKey, account: now[n] })).filter((g) => g.account && due(g.account));
  }

  /** 65C: pays a window's participants several to a transaction (as many as fit), each
   *  group read again just before sending and the ones already paid and closed left out
   *  (65E). A group that fails goes one by one, so one bad record can't hold up the rest. */
  private async pay(i: number, chore: string, records: { publicKey: PublicKey; account: any }[], now: number) {
    const a = this.a;
    const m = this.p.mining.methods;
    const ix = (pr: { publicKey: PublicKey; account: any }) => m.distributeReward().accounts({
      payer: this.hot.publicKey, config: a.config, window: a.window(i), participation: pr.publicKey,
      rentPayer: pr.account.rentPayer, wallet: pr.account.wallet, walletZiran: a.ziranAccountOf(pr.account.wallet), ziranMint: a.ziranMint,
      treasuryZiran: a.treasuryZiran, mintAuthority: a.mintAuthority, tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId, ...this.notice(), ...this.worker(),
    }).instruction();
    const build = async (group: { publicKey: PublicKey; account: any }[]) => [PAY_ALLOWANCE, ...(await Promise.all(group.map(ix)))];
    const send = (group: { publicKey: PublicKey; account: any }[]) =>
      this.act(`${chore}:${group[0].account.wallet.toBase58().slice(0, 8)}${group.length > 1 ? `+${group.length - 1}` : ""}`, now, async () =>
        this.p.mining.provider.sendAndConfirm!(new anchor.web3.Transaction().add(...(await build(group)))));
    for (const planned of await fitBatches(records, MOST.payments, this.hot.publicKey, build)) {
      const group = await this.stillDue(this.p.mining.account.participation, planned, () => true);
      if (!group.length) continue;
      if (!(await send(group)) && group.length > 1) for (const pr of group) await send([pr]);
    }
  }

  /** Does the next due step for window `i`; returns true once it is fully settled
   *  and its facts are closed. */
  private async settle(i: number, slot: number, now: number, cfg: any, listed: PublicKey[]): Promise<boolean> {
    const a = this.a;
    const m = this.p.mining.methods;
    // 28C: a settled window's facts stand until they can no longer be challenged. Until
    // then there is nothing to do for it, and nothing is read for it.
    const standUntil = this.factsStandUntil.get(i);
    if (standUntil !== undefined) {
      if (now < standUntil) {
        this.due((standUntil - now) * 1000);
        return false;
      }
      this.factsStandUntil.delete(i);
    }
    const w: any = this.hold(`window:${i}`, await this.p.mining.account.miningWindow.fetchNullable(a.window(i)));
    if (!w) return true; // retired already, or never there (a test build's skipped windows)
    const duty = this.onDuty(w).length ? this.onDuty(w) : listed;
    const status = Object.keys(w.status)[0];
    try {
      await this.audit(i, w, slot, now, cfg);
    } catch (e: any) {
      this.log(`checking window ${i}'s confirmed facts failed: ${errorCode(e)}`);
    }

    if (status === "closed" && w.tallies) return this.settleTallies(i, w, slot, now, cfg, duty);
    if (status === "closed") {
      // (21B) Slot-timed steps: the round wakes when their slot comes (about 0.4 s a slot).
      const inSlots = (target: number) => this.due((target + 1 - slot) * 400);
      inSlots(reportingDeadline(w, cfg));
      if (w.factsResolved < w.factsConfirmed) {
        if (!w.rollCaptured) {
          inSlots(w.rollTargetSlot.toNumber() + 32);
          if (slot > w.rollTargetSlot.toNumber() + 32 && this.myTurn(`roll:${i}`, now, i, duty, now)) {
            await this.act(`roll:${i}`, now, () => m.captureOutcomeRoll().accounts({ ...this.worker(), window: a.window(i) }).rpc());
          }
        } else if (this.myTurn(`resolve:${i}`, now, i, duty, now)) {
          // Many outcomes per transaction (ZZZZZZZZ); one already resolved by someone
          // else is skipped by the program.
          const due = this.inTurnOrder(i, duty, (await this.facts(i, slot > reportingDeadline(w, cfg))).filter((f: any) => f.account.consensusFinalized && !f.account.outcomeResolved));
          const build = (group: any[]) =>
            m.resolveOutcomes(new anchor.BN(i)).accounts({ ...this.worker(), window: a.window(i) }).remainingAccounts(group.flatMap((f) => [
              { pubkey: f.publicKey, isSigner: false, isWritable: true },
              { pubkey: a.participation(i, f.account.wallet), isSigner: false, isWritable: true },
            ]));
          const send = (group: any[]) => this.act(`resolve:${i}:${group[0].publicKey.toBase58().slice(0, 8)}+${group.length - 1}`, now, () => build(group).rpc());
          for (const planned of await fitBatches<any>(due, MOST.outcomes, this.hot.publicKey, async (g) => [await build(g).instruction()])) {
            // 65E: read again just before sending - another keeper may have resolved them meanwhile.
            const group = await this.stillDue(this.p.mining.account.miningFact, planned, (f) => f.consensusFinalized && !f.outcomeResolved);
            if (!group.length) continue;
            // A batch that fails is retried one fact at a time, so one bad fact can't hold up settling.
            if (!(await send(group)) && group.length > 1) for (const f of group) await send([f]);
          }
        }
      } else if (slot > reportingDeadline(w, cfg)) {
        if (this.myTurn(`finalize:${i}`, now, i, duty, now)) {
          await this.act(`finalize:${i}`, now, () =>
            m.finalizeWindow().accounts({
              ...this.keeperAccounts(), config: a.config, window: a.window(i), ziranMint: a.ziranMint,
              treasuryZiran: a.treasuryZiran, mintAuthority: a.mintAuthority, tokenProgram: TOKEN_PROGRAM_ID, ...this.notice(),
            }).rpc()
          );
        }
      }
      return false;
    }
    if (status === "finalized") {
      this.due((w.lotteryTargetSlot.toNumber() + 1 - slot) * 400);
      if (slot > w.lotteryTargetSlot.toNumber() && this.myTurn(`lottery:${i}`, now, i, duty, now)) {
        await this.act(`lottery:${i}`, now, () => m.drawLottery().accounts({ ...this.worker(), window: a.window(i) }).rpc());
      }
      return false;
    }
    if (status === "distributing") {
      if (this.myTurn(`distribute:${i}`, now, i, duty, now)) {
        // 45G: searched for once a window (none can be added after its reporting deadline);
        // after that read at their addresses, all in one request.
        await this.pay(i, `distribute:${i}`, this.inTurnOrder(i, duty, await this.parts(i)), now);
      }
      return false;
    }
    // Settled: payout records that never reached consensus are closed first, their
    // deposit back to whoever paid it (the window can't be retired before - the review,
    // item 16). Counted ones were closed as they were paid.
    if (w.participationsOpen > 0 && this.myTurn(`uncounted:${i}`, now, i, duty, now)) {
      await this.pay(i, `uncounted:${i}`, this.inTurnOrder(i, duty, await this.parts(i)), now);
    }
    // Settled: close its facts, refunding their rent to whoever paid it - once they may
    // be (28C: one window's length after the window's scheduled end).
    const mayClose = w.closesAt.toNumber() + this.timing.factChallengeSecs;
    if (now < mayClose) {
      // (Not parked while its audit is unfinished: that is looked at every round.)
      if (this.audited(i)) this.factsStandUntil.set(i, mayClose);
      this.due((mayClose - now) * 1000);
      return false;
    }
    if (w.tallies) return this.closeTallies(i, w, now, duty);
    // 45G: the window's own count says whether any of its facts are left; they are looked
    // up only when it is this keeper's turn to close them.
    if (w.factsOpen === 0) { this.forgetWindow(i); return true; }
    if (this.myTurn(`closefacts:${i}`, now, i, duty, now)) {
      const facts = this.inTurnOrder(i, duty, await this.facts(i, true));
      if (facts.length === 0) { this.forgetWindow(i); return true; }
      // Many closings per transaction (ZZZZZZZZ); one already closed is skipped by the program.
      const build = (group: any[]) =>
        m.closeFacts(new anchor.BN(i)).accounts({ ...this.worker(), window: a.window(i) }).remainingAccounts(group.flatMap((f) => [
          { pubkey: f.publicKey, isSigner: false, isWritable: true },
          { pubkey: f.account.rentPayer, isSigner: false, isWritable: true },
        ]));
      const send = (group: any[]) => this.act(`closefacts:${i}:${group[0].publicKey.toBase58().slice(0, 8)}+${group.length - 1}`, now, () => build(group).rpc());
      for (const planned of await fitBatches<any>(facts, MOST.closings, this.hot.publicKey, async (g) => [await build(g).instruction()])) {
        // 65E: read again just before sending - another keeper may have closed them meanwhile.
        const group = await this.stillDue(this.p.mining.account.miningFact, planned, () => true);
        if (!group.length) continue;
        if (!(await send(group)) && group.length > 1) for (const f of group) await send([f]);
      }
    }
    return false;
  }

  /**
   * Step 5d: checks the accounting rules (watcher.ts). A rule broken on two checks in
   * a row makes this keeper signal a pause - once per pause round; the program pauses
   * when 2/3 of keepers agree. Never resumes on its own (JJJJJJ).
   */
  private async watch(now: number) {
    if (!this.watcher) {
      // Starts from window 0 on every daemon start (Claude's call): a wrong settled
      // window must be reported on every check, and that memory isn't saved, so a
      // restart re-checks them all (at most ~53 batched reads for 5,288 windows).
      this.watcher = new Watcher(this.conn, this.p, this.a, this.name, (m) => this.log(m), -1);
    }
    const { problems } = await this.watcher.check(now);
    const rules = new Set(problems.map((p: Violation) => p.rule));
    const repeated = problems.filter((p) => this.prevRules.has(p.rule));
    this.prevRules = rules;
    if (problems.length === 0) return;
    if (now - this.lastAlertAt >= 60 || repeated.length > 0) {
      this.lastAlertAt = now;
      for (const p of problems) this.log(`ALERT: impossible state (rule ${p.rule}): ${p.detail}`);
      void this.alerts.send(`rule-${problems.map((p) => p.rule).join(",")}`, "impossible state", problems.map((p) => `rule ${p.rule}: ${p.detail}`).join("; "), "high");
    }
    if (repeated.length === 0) return; // wait for a second check to confirm it
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    if (cfg.paused) return;
    if (this.store.get("pauseSignalledEpoch") === String(cfg.pauseEpoch)) return;
    // 28E: only keepers on the duty list signal. One still seasoning has raised its
    // alert above; the program would refuse its signal.
    if (!this.seasoned) return;
    const k = this.hot.publicKey;
    const ok = await this.act(`signal-pause:${cfg.pauseEpoch}`, now, () =>
      this.p.mining.methods.signalPause().accounts({
        keeper: k, keeperOperator: this.a.keeperOperator(k), keeperRegistry: this.a.keeperRegistry, config: this.a.config,
        signal: PublicKey.findProgramAddressSync([Buffer.from("pause_signal"), k.toBuffer()], this.p.mining.programId)[0],
        ammConfig: this.a.ammConfig,
        ammPauser: PublicKey.findProgramAddressSync([Buffer.from("amm_pauser")], this.p.mining.programId)[0],
        ammProgram: this.p.amm.programId, systemProgram: SystemProgram.programId,
      }).rpc()
    );
    if (ok) {
      this.store.set("pauseSignalledEpoch", cfg.pauseEpoch);
      this.log(`ALERT: signalled a PAUSE (${repeated.map((p) => `rule ${p.rule}`).join(", ")} broken on two checks in a row). It will not resume on its own.`);
      await this.alerts.send(`pause-${cfg.pauseEpoch}`, "PAUSE signalled", `signalled a pause: ${repeated.map((p) => `rule ${p.rule}`).join(", ")} broken on two checks in a row. The protocol pauses at 2/3 of keepers and never resumes on its own - a person must investigate, then signal resume.`, "urgent");
    }
  }

  /**
   * Stall alarm (JJJJJJJJ): alerts when the clock stops - a window overdue to close or
   * open, a closed window not settling, or pairing waiting more than a window. Only
   * reads the chain (free), so it still works when this keeper is out of SOL. Never
   * signals a pause: a stall isn't a safety breach.
   */
  private async stallCheck(now: number) {
    const a = this.a;
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(a.config);
    const running = ("genesis" in cfg.phase || "eternalJourney" in cfg.phase) && cfg.woundDownAt.toNumber() === 0 && !cfg.paused;
    if (!running) return;
    const next = cfg.nextWindowIndex.toNumber();
    if (next === 0) return; // Genesis countdown: no window yet
    const newest: any = await this.p.mining.account.miningWindow.fetchNullable(a.window(next - 1));
    const settledCount = Number(cfg.windowsSettled);
    let unsettled: { index: number; closedAt: number } | null = null;
    if (settledCount < next) {
      const w: any = settledCount === next - 1 ? newest : await this.p.mining.account.miningWindow.fetchNullable(a.window(settledCount));
      if (w && !("open" in w.status) && !("settled" in w.status) && w.closedAt.toNumber() > 0) unsettled = { index: settledCount, closedAt: w.closedAt.toNumber() };
    }
    const t: any = await this.p.treasury.account.treasury.fetchNullable(a.treasury);
    if (t && t.settlementsRecorded > t.settlementsPaired) this.pairingWaitingSince ??= now;
    else this.pairingWaitingSince = null;
    const found = stalls({
      now, windowSecs: cfg.windowDurationSecs.toNumber(), windowOpen: !!cfg.windowOpen, newestIndex: next - 1,
      closesAt: newest ? newest.closesAt.toNumber() : 0,
      nextWindowEarliestAt: cfg.windowOpen ? 0 : cfg.nextWindowEarliestAt.toNumber(),
      unsettled, pairingWaitingSince: this.pairingWaitingSince,
    }, this.timing);
    for (const x of found) {
      this.log(`ALERT: stall: ${x.detail}`);
      void this.alerts.send(x.key, "protocol stalled", x.detail, "high");
    }
    // PPPPPPPP: the deposit float couldn't cover some records - keepers paid for them
    // (and get their refunds). Pairing tops the float up from blessing SOL.
    const book: any = await this.p.treasury.account.floatBook.fetchNullable(a.floatBook);
    if (book) {
      const n = Number(book.shortfalls);
      if (this.floatShortfallsSeen !== null && n > this.floatShortfallsSeen) {
        const have = (await this.conn.getBalance(a.depositFloat, "confirmed")) / 1e9;
        const detail = `the deposit float couldn't cover ${n - this.floatShortfallsSeen} record(s) (${n} so far): keepers paid their rent and get it back when they close. Float ${have.toFixed(3)} SOL; pairing tops it up from blessing SOL.`;
        this.log(`ALERT: ${detail}`);
        void this.alerts.send("float-short", "deposit float short", detail, "high");
      }
      this.floatShortfallsSeen = n;
    }
  }

  /** Candidate facts for window `i` from every indexer, merged by signature. */
  //
  // Merged by the whole claim (signature, wallet, slot), not by signature alone: a
  // lying indexer that reports a real transaction with a wrong slot must not be able
  // to crowd out the true version from an honest indexer.
  //
  // Only properly signed answers are read (15A): one that isn't signed by the indexer's
  // own key is no answer. Each claim remembers which indexers signed it, so a false one
  // can be held against them (13K).
  private async candidates(i: number, openedAtSlot: number): Promise<Candidate[]> {
    const merged = new Map<string, Candidate>();
    const list = await this.indexers();
    // All at once, so one that hangs costs its own 3 seconds and nobody else's.
    const answers = await Promise.all(list.map(async ({ url, signing }) => {
      const who = `indexer ${signing.slice(0, 4)}..${signing.slice(-4)} at ${url}`;
      try {
        const answer = await readIndexer(url, signing, i, 3000, MOST_FACT_BYTES);
        this.conduct.reached(signing);
        if (this.indexerDown.delete(url)) this.log(`${who} answers again`);
        return { signing, ...answer };
      } catch (e: any) {
        // Said when it stops answering or the reason changes - not on every try (13D).
        const why = String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e);
        if (this.indexerDown.get(url) !== why) this.log(`${who} doesn't answer (${why}) - still trying; nothing more is said until it answers or the reason changes`);
        this.indexerDown.set(url, why);
        return { signing, openedAtSlot: 0, facts: [] as SignedReport[] };
      }
    }));
    // Merged in the list's own order (not whoever answered first), so every keeper
    // builds the same list from the same answers.
    for (const answer of answers) {
      for (const c of answer.facts) {
        const key = `${c.signature}:${c.wallet}:${c.slot}`;
        const have = merged.get(key) ?? { wallet: c.wallet, signature: c.signature, slot: c.slot, from: [] };
        // Evidence only if the indexer signed it for the window as the chain has it.
        if (answer.openedAtSlot === openedAtSlot) have.from.push({ indexer: answer.signing, report: c });
        merged.set(key, have);
      }
    }
    for (const url of [...this.indexerDown.keys()]) if (!list.some((x) => x.url === url)) this.indexerDown.delete(url);
    if (list.length && this.indexerDown.size === list.length) {
      this.allDownSince ||= Date.now();
    } else this.allDownSince = 0;
    // A minute's grace: an indexer restarting isn't worth a phone alert.
    if (this.allDownSince && Date.now() - this.allDownSince > 60_000 && !this.allDownSaid) {
      this.allDownSaid = true;
      this.log(`NONE of the ${list.length} indexer(s) on the chain answers: nothing to vote on until one does`);
      void this.alerts.send("no-indexers", "no indexer answers", `${this.name} can't reach any of the ${list.length} indexer(s) recorded on the chain - no facts can be confirmed until one answers`);
    } else if (this.indexerDown.size < list.length) {
      // 13E (revised): one indexer is enough to run; say so once when it's down to one.
      const up = list.length - this.indexerDown.size;
      if (this.allDownSaid) this.allDownSaid = false;
      if (up === 1 && list.length > 1 && !this.oneLeftSaid) {
        this.oneLeftSaid = true;
        this.log(`only 1 of the ${list.length} indexers answers: the keepers are reading a single indexer`);
        void this.alerts.send("one-indexer", "down to one indexer", `${this.name} can reach only 1 of the ${list.length} indexers recorded on the chain`);
      } else if (up > 1) this.oneLeftSaid = false;
    }
    return [...merged.values()];
  }

  /**
   * Checks a candidate fact against the chain itself (WWWWW) - never trusting the
   * indexer that reported it. Returns null if it holds up, or why it doesn't.
   */
  private async verify(c: { wallet: string; signature: string; slot: number }, w: any, blessings?: Map<string, any>): Promise<string | null> {
    let wallet: PublicKey;
    try {
      wallet = new PublicKey(c.wallet);
    } catch {
      return "bad wallet address";
    }
    // 37G: on the production and 10x builds, only a finalized transaction is vouched
    // for. One the node knows but hasn't finalized yet is looked at again later - not
    // rejected, and not held against the indexer that reported it.
    const tx = await this.conn.getTransaction(c.signature, { commitment: this.timing.vouchAt, maxSupportedTransactionVersion: 0 });
    if (!tx) {
      if (this.timing.vouchAt === "finalized" && (await this.conn.getTransaction(c.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))) return NOT_FINAL;
      return "no such transaction";
    }
    if (tx.meta?.err) return "transaction failed";
    if (!tx.transaction.message.staticAccountKeys[0].equals(wallet)) return "wallet didn't pay the fee";
    if (tx.slot !== c.slot) return `landed at slot ${tx.slot}, not ${c.slot}`;
    const openedAt = w.openedAtSlot.toNumber();
    if (tx.slot <= openedAt) return "landed before the window opened";
    if (!("open" in w.status) && tx.slot >= w.closedAtSlot.toNumber()) return "landed after the window closed";
    const rec: any = blessings?.has(c.wallet) ? blessings.get(c.wallet) : await this.p.mining.account.blessingRecord.fetchNullable(this.a.blessing(wallet));
    if (!rec) return "wallet not blessed";
    if (rec.blessedAtSlot.toNumber() >= tx.slot) return "wallet blessed after the transaction";
    return null;
  }

  /**
   * Votes on window `i`'s candidate facts, many per transaction (batch voting,
   * XXXXXXXX-AAAAAAAAA). A fact with no record yet goes as a first report (signature and
   * slot); one that has a record gets an agreeing vote - after checking the record says
   * what this keeper itself saw on the chain (YYYYYYYY).
   */
  /** Claims this keeper can do nothing about for now, and until when it leaves them be. */
  private readonly notMine = new Map<string, number>();
  /**
   * 58A (dev 2026-10-25): claims this keeper has checked against the chain and found true,
   * by window. Until its vote lands (a batch beaten to it, a vote that failed and goes
   * again), a claim was checked again every round - its transaction read again each time.
   * What the chain says about a finalized transaction doesn't change, so it is read once.
   */
  private readonly checkedTrue = new Map<string, number>();
  private leave(claim: string) {
    if (!this.holdMs) return;
    if (this.notMine.size > 50_000) this.notMine.clear();
    this.notMine.set(claim, Date.now() + this.holdMs);
  }

  /** 65A: a vote round's records, read together - by fact address (null: no record yet), by
   *  wallet (its blessing, null if none), and each wallet's counted attempts in the window
   *  (65D). Claims already settled here, or left for now, aren't read. */
  private async preRead(i: number, claims: { wallet: string; signature: string; slot: number }[]) {
    const facts = new Map<string, any>();
    const blessings = new Map<string, any>();
    const attempts = new Map<string, number>();
    const factKeys: PublicKey[] = [];
    const wallets = new Set<string>();
    for (const c of claims) {
      const claim = `${c.signature}:${c.wallet}:${c.slot}`;
      if ((this.notMine.get(claim) ?? 0) > Date.now()) continue;
      if (this.store.all("SELECT 1 FROM votes WHERE fact = ?", claim).length) continue;
      try {
        const sig = Buffer.from(anchor.utils.bytes.bs58.decode(c.signature));
        if (sig.length !== 64) continue;
        factKeys.push(this.a.fact(i, sig, new PublicKey(c.wallet), c.slot));
        wallets.add(c.wallet);
      } catch { /* a bad claim: the vote loop rejects it on its own */ }
    }
    if (!factKeys.length) return { facts, blessings, attempts };
    const walletKeys = [...wallets].map((x) => new PublicKey(x));
    const [f, b, pr] = await Promise.all([
      readMany(this.p.mining.account.miningFact, factKeys),
      readMany(this.p.mining.account.blessingRecord, walletKeys.map((x) => this.a.blessing(x))),
      readMany(this.p.mining.account.participation, walletKeys.map((x) => this.a.participation(i, x))),
    ]);
    factKeys.forEach((k, n) => facts.set(k.toBase58(), f[n] ?? null));
    walletKeys.forEach((k, n) => {
      blessings.set(k.toBase58(), b[n] ?? null);
      if (pr[n]) attempts.set(k.toBase58(), Number(pr[n].attempts));
    });
    return { facts, blessings, attempts };
  }

  private async voteOnFacts(i: number, w: any, now: number) {
    const me = this.hot.publicKey;
    const a = this.a;
    interface Ballot { claim: string; label: string; wallet: PublicKey; fact: PublicKey; report: { txSignature: number[]; landingSlot: anchor.BN } | null }
    const ballots: Ballot[] = [];
    const openedAtSlot = w.openedAtSlot.toNumber();
    // 49A: a wallet's first 50 in a window count. Taken oldest first; once 50 of a wallet's
    // are known true here (voted on, or confirmed without this keeper, or in this round's
    // ballots), the rest aren't checked - the chain wouldn't count them anyway.
    const trueSoFar = new Map<string, number>();
    const knownTrue = (wallet: string) => {
      if (!trueSoFar.has(wallet)) {
        trueSoFar.set(wallet, Number((this.store.all("SELECT COUNT(*) n FROM votes WHERE window = ? AND fact LIKE ? AND result IN ('voted', 'confirmed without me')", i, `%:${wallet}:%`)[0] as any).n));
      }
      return trueSoFar.get(wallet)!;
    };
    const countTrue = (wallet: string) => trueSoFar.set(wallet, knownTrue(wallet) + 1);
    // 58A: where only finalized transactions are vouched for, a claim newer than the newest
    // finalized block isn't read yet - it would only come back "not final" (two reads, and
    // the same again each round until it was). Asked once a round, only if there's a claim.
    let finalized: number | null = null;
    const finalizedSlot = async () => (finalized ??= await this.conn.getSlot("finalized"));
    for (const [claim, window] of this.checkedTrue) if (window < i - 4) this.checkedTrue.delete(claim);
    const ordered = (await this.candidates(i, openedAtSlot)).sort((x, y) => x.slot - y.slot);
    // 65A (dev 2026-10-28): the records this round needs - each new claim's fact record, its
    // wallet's blessing and its wallet's payout record for the window - read all at once, a
    // hundred to a request, instead of two requests a claim as it came up. 65D: the payout
    // record carries the wallet's counted attempts, so a wallet already at the cap (counted
    // by other keepers' votes this keeper hasn't seen) is left out before any vote is built.
    const pre = await forFacts(() => this.preRead(i, ordered));
    for (const c of ordered) {
      const claim = `${c.signature}:${c.wallet}:${c.slot}`;
      if (this.store.all("SELECT 1 FROM votes WHERE fact = ?", claim).length) continue;
      // (65D: or the chain already counts the wallet's 50 - confirmed facts only, so exact. Not
      // added to this keeper's own tally: the two count some of the same facts.)
      if (!TEST_IGNORE_CAP && (knownTrue(c.wallet) >= MAX_ATTEMPTS_PER_WINDOW || (pre.attempts.get(c.wallet) ?? 0) >= MAX_ATTEMPTS_PER_WINDOW)) {
        this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", claim, i, "over the cap: not checked", now);
        continue;
      }
      // (21B) A claim this keeper could do nothing about a moment ago - it already voted,
      // or isn't one of its judges - isn't looked up again every second.
      if ((this.notMine.get(claim) ?? 0) > Date.now()) continue;
      let sig: Buffer;
      try {
        sig = Buffer.from(anchor.utils.bytes.bs58.decode(c.signature));
        if (sig.length !== 64) throw new Error("length");
      } catch {
        this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", claim, i, "rejected: bad signature", now);
        continue;
      }
      let factPda: PublicKey;
      try {
        factPda = a.fact(i, sig, new PublicKey(c.wallet), c.slot);
      } catch {
        this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", claim, i, "rejected: bad wallet address", now);
        continue;
      }
      const key = factPda.toBase58();
      const fact: any = pre.facts.has(key) ? pre.facts.get(key) : await forFacts(() => this.p.mining.account.miningFact.fetchNullable(factPda));
      if (fact?.consensusFinalized) {
        this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", claim, i, "confirmed without me", now);
        countTrue(c.wallet);
        continue;
      }
      if (fact?.votes.some((k: PublicKey) => k.equals(me))) { this.leave(claim); continue; }
      // The fact's committee is fixed at its first vote; a new fact goes to whoever
      // is on duty now. Off the committee: nothing to do (for now).
      const committee: PublicKey[] = fact
        ? "drawn" in fact.committee ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen)
        : this.onDuty(w);
      if (!committee.some((k) => k.equals(me))) { this.leave(claim); continue; }

      // The chain itself is the judge (WWWWW) - and an agreeing vote signs the record as
      // written, so the record must say exactly what the chain says.
      const known = this.checkedTrue.has(claim);
      // (A slot far past the newest finalized one - over 1,000 slots, minutes on any network -
      // is no transaction that will finalize soon: it's checked now, and refused.)
      if (!known && this.timing.vouchAt === "finalized") {
        const f = await finalizedSlot();
        if (c.slot > f && c.slot <= f + 1_000) continue; // looked at once it's final
      }
      const why = (known ? null : await forFacts(() => this.verify(c, w, pre.blessings))) ??
        (fact && (fact.wallet.toBase58() !== c.wallet || fact.landingSlot.toNumber() !== c.slot) ? "its on-chain record gives a different wallet or slot" : null);
      if (why === NOT_FINAL) continue; // looked at again next time round
      if (why) {
        this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", claim, i, `rejected: ${why}`, now);
        this.store.record(now, `reject:${i}:${c.signature.slice(0, 8)}`, true, why);
        this.log(`rejected fact ${c.signature.slice(0, 8)} for window ${i}: ${why}`);
        // Something that isn't on the chain at all, signed by an indexer: looked into
        // properly, and held against it if it holds up (13K, 15B, 15D; conduct.ts).
        if (INVENTION_LIKE.some((x) => why.startsWith(x))) for (const f of c.from) this.conduct.suspect(f.indexer, i, openedAtSlot, f.report);
        continue;
      }
      // Checked and true: remembered, so the audit after the window (28C) knows it - and
      // not read again before this keeper's vote lands (58A).
      this.store.run("INSERT OR IGNORE INTO checked VALUES (?, ?)", factPda.toBase58(), i);
      this.checkedTrue.set(claim, i);
      countTrue(c.wallet);
      ballots.push({
        claim, label: c.signature.slice(0, 8), wallet: new PublicKey(c.wallet), fact: factPda,
        report: fact ? null : { txSignature: Array.from(sig), landingSlot: new anchor.BN(c.slot) },
      });
    }
    if (!ballots.length) return;

    const build = (group: Ballot[]) => {
      const ordered = reportsFirst(group);
      return this.p.mining.methods
        .submitFacts(new anchor.BN(i), ordered.filter((b) => b.report).map((b) => b.report))
        .accounts({
          payer: me, ...this.keeperAccounts(), config: a.config, window: a.window(i),
          treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook, treasuryProgram: this.p.treasury.programId,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts(ordered.flatMap((b) => [b.fact, a.participation(i, b.wallet), a.blessing(b.wallet)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }))))
        // A full batch can need more than a transaction's default computing allowance
        // (200,000 units): 4 first reports measure about 85,000, but 8 votes that share
        // wallets failed their simulation without this. Asking for more costs nothing extra.
        .preInstructions([VOTE_ALLOWANCE]);
    };
    const send = async (group: Ballot[]) => {
      const ok = await this.attempt(`vote:${i}:${group[0].label}${group.length > 1 ? `+${group.length - 1}` : ""}`, now, () => build(group).rpc());
      if (ok === true) for (const b of group) this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", b.claim, i, "voted", now);
      return ok;
    };
    for (const group of await fitBatches(reportsFirst(ballots), MOST.votes, me, async (g) => [...(await build(g).transaction()).instructions])) {
      // One bad fact fails its whole batch (AAAAAAAAA skips only the harmless cases): send
      // the batch's facts one by one, so the rest still get this keeper's vote. (Not when
      // the batch was merely beaten to it by other keepers - nothing is left to vote on.)
      if ((await send(group)) === false && group.length > 1) for (const b of group) await send([b]);
    }
  }

  /**
   * 45G: a window's fact records. Facts (and the payout records their votes open) are made
   * only until the window's reporting deadline (ziran-mining submit_facts). After it the
   * set can only shrink, so it is searched for once (`fixed`) and from then on its records
   * are read again at their addresses - all in one request, and fresh each time. A record
   * since closed is simply not there.
   */
  private readonly fixedFacts = new Map<number, PublicKey[]>();
  private readonly fixedParts = new Map<number, PublicKey[]>();
  /** Whole-program searches for facts and payout records made (for the tests and the log). */
  readonly miningSearches = { facts: 0, parts: 0 };
  private async facts(i: number, fixed = false): Promise<{ publicKey: PublicKey; account: any }[]> {
    const known = this.fixedFacts.get(i);
    if (known) return this.reread(this.p.mining.account.miningFact, known);
    // MiningFact: 8-byte discriminator, `initialized` (1 byte), then window_index.
    const all = await this.p.mining.account.miningFact.all([
      { memcmp: { offset: 9, bytes: anchor.utils.bytes.bs58.encode(u64(i)) } },
    ]);
    this.miningSearches.facts++;
    if (fixed) this.fixedFacts.set(i, all.map((x: any) => x.publicKey));
    return all;
  }
  /** A window's payout records - only ever asked for once it is distributing or settled,
   *  long after its reporting deadline (45G). */
  private async parts(i: number): Promise<{ publicKey: PublicKey; account: any }[]> {
    const known = this.fixedParts.get(i);
    if (known) return this.reread(this.p.mining.account.participation, known);
    const all = await this.p.mining.account.participation.all([
      { memcmp: { offset: 40, bytes: anchor.utils.bytes.bs58.encode(u64(i)) } },
    ]);
    this.miningSearches.parts++;
    this.fixedParts.set(i, all.map((x: any) => x.publicKey));
    return all;
  }
  private async reread(kind: any, keys: PublicKey[]): Promise<{ publicKey: PublicKey; account: any }[]> {
    if (!keys.length) return [];
    const found: any[] = await kind.fetchMultiple(keys);
    return keys.map((publicKey, k) => ({ publicKey, account: found[k] })).filter((x) => x.account);
  }
  // --- wallet tallies (66; 69A-69H) -------------------------------------------------------

  private tallyChainMade?: CachingTallyChain;
  /** This keeper's own node, as the tally checks ask it (tallywork.ts). */
  private get tallyChain(): CachingTallyChain {
    return (this.tallyChainMade ??= cachingChain(chainOf(this.conn, this.timing.vouchAt)));
  }
  private readonly tallySuspicions = new TallySuspicions();
  private readonly saidOnce = new Set<string>();
  private logOnce(key: string, text: string) {
    if (this.saidOnce.has(key)) return;
    if (this.saidOnce.size > 5000) this.saidOnce.clear();
    this.saidOnce.add(key);
    this.log(text);
  }

  /** A tally window's signed answers from every indexer: read at most every half second
   *  while votes are due (`fresh`), once per ordinary look otherwise. */
  private readonly tallyAnswersHeld = new Map<number, { at: number; answers: { indexer: string; openedAtSlot: number; tallies: SignedTally[] }[] }>();
  private async tallyAnswers(i: number, fresh = true) {
    const held = this.tallyAnswersHeld.get(i);
    if (held && Date.now() - held.at < (fresh ? 500 : this.timing.pollMs)) return held;
    const list = await this.indexers();
    const got = await Promise.all(list.map(async ({ url, signing }) => {
      const who = `indexer ${signing.slice(0, 4)}..${signing.slice(-4)} at ${url}`;
      try {
        const answer = await readTallies(url, signing, i, undefined, 5000, MOST_FACT_BYTES);
        this.conduct.reached(signing);
        if (this.indexerDown.delete(url)) this.log(`${who} answers again`);
        return { indexer: signing, ...answer };
      } catch (e: any) {
        const why = String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e);
        if (this.indexerDown.get(url) !== why) this.log(`${who} doesn't answer (${why}) - still trying; nothing more is said until it answers or the reason changes`);
        this.indexerDown.set(url, why);
        return null;
      }
    }));
    const out = { at: Date.now(), answers: got.filter((x): x is NonNullable<typeof x> => x !== null) };
    this.tallyAnswersHeld.set(i, out);
    for (const k of [...this.tallyAnswersHeld.keys()]) if (k < i - 8) this.tallyAnswersHeld.delete(k);
    return out;
  }

  /** One wallet's lists for a window, as the indexers hand them over (69D: audits and
   *  challenges), and how many indexers answered at all. */
  private async tallyLists(window: number, wallet: string): Promise<{ lists: SignedTally[]; reached: number }> {
    const list = await this.indexers();
    let reached = 0;
    const lists: SignedTally[] = [];
    await Promise.all(list.map(async ({ url, signing }) => {
      try {
        const a = await readTallies(url, signing, window, wallet);
        reached++;
        this.conduct.reached(signing);
        lists.push(...a.tallies.filter((t) => t.wallet === wallet));
      } catch { /* not reached */ }
    }));
    return { lists, reached };
  }

  private tallyPda(i: number, wallet: PublicKey, t: Pick<Tally, "attempts" | "root" | "firstSlot" | "lastSlot">): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("tally"), u64(i), tallySeed(wallet, t)], this.p.mining.programId)[0];
  }

  /** Tally records at these addresses (null where there is none), a hundred to a request. */
  private async readTallyRecords(keys: PublicKey[]): Promise<(WalletTallyRecord | null)[]> {
    const out: (WalletTallyRecord | null)[] = [];
    for (let n = 0; n < keys.length; n += 100) {
      const infos = await this.conn.getMultipleAccountsInfo(keys.slice(n, n + 100));
      for (const info of infos) out.push(info && info.data.subarray(0, 8).equals(WALLET_TALLY_TAG) ? decodeWalletTally(info.data) : null);
    }
    return out;
  }

  /** A window's tally records (one search of the program). */
  private async windowTallies(i: number): Promise<{ publicKey: PublicKey; account: WalletTallyRecord }[]> {
    const bs58 = anchor.utils.bytes.bs58.encode;
    const all = await this.conn.getProgramAccounts(this.p.mining.programId, {
      filters: [{ memcmp: { offset: 0, bytes: bs58(WALLET_TALLY_TAG) } }, { memcmp: { offset: 9, bytes: bs58(u64(i)) } }],
    });
    return all.map((x) => ({ publicKey: x.pubkey, account: decodeWalletTally(x.account.data) }));
  }

  /** The lists this keeper found false, by wallet (69B: not checked again). */
  private readonly tallyRejected = new Map<string, Set<string>>();
  /** The list this keeper checked and chose, by wallet - until its vote lands. */
  private readonly tallyPicked = new Map<string, string>();

  /**
   * Votes window `i`'s wallet tallies (66B, 67B, 67C): once it has closed, until its
   * reporting deadline, many wallets a transaction. Only the keepers on its committee vote;
   * a wallet's list is checked before its first vote here (tallywork.ts: 66C, 69B), and a
   * list signed by an indexer with an invented entry in it is looked into (69E).
   */
  private async voteOnTallies(i: number, w: any, now: number) {
    const me = this.hot.publicKey;
    const a = this.a;
    if (!this.onDuty(w).some((k) => k.equals(me))) return;
    // 71F: when the window last gained a participant - its last tally confirmed so far.
    const seen = this.lastConfirmed.get(i);
    if (!seen || seen.n !== w.participants) this.lastConfirmed.set(i, { n: w.participants, slot: await this.conn.getSlot("confirmed") });
    const openedAtSlot = w.openedAtSlot.toNumber(), closedAtSlot = w.closedAtSlot.toNumber();
    const { answers } = await this.tallyAnswers(i);
    const byWallet = new Map<string, Version[]>();
    for (const ans of answers) {
      // Evidence only if the indexer signed it for the window as the chain has it.
      if (ans.openedAtSlot !== openedAtSlot) continue;
      for (const st of ans.tallies) {
        if (this.store.all("SELECT 1 FROM votes WHERE fact = ?", `tally:${i}:${st.wallet}`).length) continue;
        const t = tallyFromList(st);
        if (!t) {
          this.logOnce(`mismatch:${ans.indexer}:${i}:${st.wallet}`, `indexer ${ans.indexer.slice(0, 4)}..${ans.indexer.slice(-4)}'s list for wallet ${st.wallet.slice(0, 8)} (window ${i}) isn't the one its own report signs: not used`);
          continue;
        }
        const vs = byWallet.get(st.wallet) ?? [];
        const same = vs.find((v) => v.tally.root.equals(t.root) && v.tally.attempts === t.attempts);
        if (same) { same.from.push(ans.indexer); same.signed.push(st); } else vs.push({ tally: t, from: [ans.indexer], signed: [st] });
        byWallet.set(st.wallet, vs);
      }
    }
    const wallets = [...byWallet.keys()].filter((x) => (this.notMine.get(`tally:${i}:${x}`) ?? 0) <= Date.now());
    if (!wallets.length) return;
    const walletKeys = wallets.map((x) => new PublicKey(x));
    const [bless, parts] = await Promise.all([
      readMany(this.p.mining.account.blessingRecord, walletKeys.map((k) => a.blessing(k))),
      readMany(this.p.mining.account.participation, walletKeys.map((k) => a.participation(i, k))),
    ]);
    const versionKeys = wallets.map((x, n) => byWallet.get(x)!.map((v) => this.tallyPda(i, walletKeys[n], v.tally)));
    const recs = await this.readTallyRecords(versionKeys.flat());
    interface TallyBallot { claim: string; label: string; wallet: PublicKey; tally: PublicKey; report: { attempts: number; root: number[]; firstSlot: anchor.BN; lastSlot: anchor.BN } | null }
    // Each wallet's versions in the records read above (several per wallet when indexers differ).
    const starts: number[] = [];
    { let r = 0; for (const x of wallets) { starts.push(r); r += byWallet.get(x)!.length; } }
    // 71A: lists are checked several at once - each check is a few reads, and all of a
    // window's tally votes must go out inside its reporting deadline.
    const checked = await inFlight(wallets, TALLY_IN_FLIGHT * 2, async (wallet, n): Promise<TallyBallot | null> => {
      const versions = byWallet.get(wallet)!;
      const records = recs.slice(starts[n], starts[n] + versions.length);
      const claim = `tally:${i}:${wallet}`;
      const settle = (result: string) => this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", claim, i, result, now);
      // Only one version of a wallet's tally is ever confirmed.
      if (parts[n]?.counted || records.some((x) => x?.consensusFinalized)) { settle("confirmed without me"); return null; }
      if (!bless[n]) { settle("rejected: wallet not blessed"); return null; }
      if (records.some((x) => x?.votes.some((k) => k.equals(me)))) { this.leave(claim); return null; }
      let k = versions.findIndex((v) => v.tally.root.toString("hex") === this.tallyPicked.get(claim));
      if (k < 0) {
        const rejected = this.tallyRejected.get(claim) ?? new Set<string>();
        const open = versions.filter((v) => !rejected.has(v.tally.root.toString("hex")));
        if (!open.length) return null;
        const choice = await forFacts(() => chooseVersion(this.tallyChain, wallet, { openedAtSlot, closedAtSlot }, bless[n].blessedAtSlot.toNumber(), open));
        choice.verdicts.forEach((v, j) => {
          if (v.ok !== false) return;
          rejected.add(open[j].tally.root.toString("hex"));
          this.log(`rejected wallet ${wallet.slice(0, 8)}'s tally for window ${i} (from ${open[j].from.length} indexer(s)): ${v.why}`);
          this.store.record(now, `reject:${i}:${wallet.slice(0, 8)}`, true, v.why);
          // Something that isn't on the chain at all, in a list an indexer signed: looked
          // into properly, and held against it if it holds up (69E). A failed transaction
          // is turned away, not accused (15B).
          if (v.bad !== undefined && !/failed/.test(v.why)) open[j].from.forEach((ind, m) => this.conduct.suspectTally(ind, i, openedAtSlot, open[j].signed[m], v.bad!));
        });
        this.tallyRejected.set(claim, rejected);
        if (choice.pick === null) return null;
        k = versions.indexOf(open[choice.pick]);
        const t = versions[k].tally;
        this.tallyPicked.set(claim, t.root.toString("hex"));
        // Kept to prove the wallet's win from (69C), and so the audit knows it (69D).
        this.store.run("INSERT OR IGNORE INTO tally_lists VALUES (?, ?, ?, ?)", i, wallet, t.root.toString("hex"), JSON.stringify(versions[k].signed[0].entries));
        this.store.run("INSERT OR IGNORE INTO checked VALUES (?, ?)", versionKeys[n][k].toBase58(), i);
      }
      const t = versions[k].tally;
      return {
        claim, label: wallet.slice(0, 8), wallet: walletKeys[n], tally: versionKeys[n][k],
        report: records[k] ? null : { attempts: t.attempts, root: Array.from(t.root), firstSlot: new anchor.BN(t.firstSlot), lastSlot: new anchor.BN(t.lastSlot) },
      };
    });
    const ballots = checked.filter((b): b is TallyBallot => b !== null);
    if (!ballots.length) return;
    const build = (group: TallyBallot[]) => {
      const ordered = reportsFirst(group);
      return this.p.mining.methods
        .submitTallies(new anchor.BN(i), ordered.filter((b) => b.report).map((b) => b.report))
        .accounts({
          payer: me, ...this.keeperAccounts(), work: a.keeperWork(me), config: a.config, window: a.window(i),
          treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook, treasuryProgram: this.p.treasury.programId,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts(ordered.flatMap((b) => [b.tally, a.participation(i, b.wallet), a.blessing(b.wallet)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }))))
        .preInstructions([VOTE_ALLOWANCE]);
    };
    const send = async (group: TallyBallot[]) => {
      const ok = await this.attempt(`tallies:${i}:${group[0].label}${group.length > 1 ? `+${group.length - 1}` : ""}`, now, () => build(group).rpc());
      if (ok === true) for (const b of group) { this.store.run("INSERT OR IGNORE INTO votes VALUES (?, ?, ?, ?)", b.claim, i, "voted", now); this.tallyPicked.delete(b.claim); }
      return ok;
    };
    // 71A: several batches in flight at once, not one confirmed after another. (Each batch
    // stands alone: a wallet whose record didn't exist when read carries its full report.)
    const groups = await fitBatches(reportsFirst(ballots), MOST.votes, me, async (g) => [...(await build(g).transaction()).instructions]);
    await inFlight(groups, TALLY_IN_FLIGHT, async (group) => {
      if ((await send(group)) === false && group.length > 1) for (const b of group) await send([b]);
    });
  }

  /** 71F: by window, its participants as last seen while voting, and the slot they last grew in. */
  private readonly lastConfirmed = new Map<number, { n: number; slot: number }>();
  private readonly tallyWatched = new Set<number>();

  /**
   * 71F: once a tally window's reporting deadline has passed, every wallet an indexer listed
   * should have a confirmed tally - a wallet left without one earns nothing for the window.
   * Alerts when any was left, or when the last tally was confirmed in the deadline's final
   * quarter, as this keeper saw while voting (keepers close to too slow for the number of
   * wallets: 71E, 71G).
   */
  /** 72G: when the running lists were last opened ahead, and how many were, by window. */
  private readonly prechecked = new Map<number, number>();
  private readonly openedAhead = new Map<number, number>();

  /**
   * 72G: while a tally window is open, the transactions the indexers have seen so far are
   * opened ahead (each wallet's first 50 in slot order, at most PRECHECK_MOST a look), at the
   * indexers' own pace and in the background (the round doesn't wait) - so after the close
   * only what landed since is left to open. A look that fails is simply tried at the next.
   */
  private precheckRunning = false;
  private precheck(i: number, w: any) {
    if (this.precheckRunning) return;
    if (Date.now() - (this.prechecked.get(i) ?? 0) < Math.max(this.timing.pollMs, this.timing.indexerPassSecs * 1000)) return;
    this.prechecked.set(i, Date.now());
    this.precheckRunning = true;
    void this.precheckNow(i, w).finally(() => { this.precheckRunning = false; });
  }

  private async precheckNow(i: number, w: any) {
    for (const k of [...this.prechecked.keys()]) if (k < i - 2) this.prechecked.delete(k);
    for (const k of [...this.openedAhead.keys()]) if (k < i - 4) this.openedAhead.delete(k);
    try {
      const byWallet = new Map<string, Candidate[]>();
      for (const c of await this.candidates(i, w.openedAtSlot.toNumber())) {
        if (!c.from.length) continue;
        byWallet.set(c.wallet, [...(byWallet.get(c.wallet) ?? []), c]);
      }
      const todo: string[] = [];
      for (const list of byWallet.values()) {
        for (const c of list.sort((x, y) => x.slot - y.slot).slice(0, MAX_COUNTED)) if (!this.tallyChain.known(c.signature)) todo.push(c.signature);
      }
      if (!todo.length) return;
      const opened = await this.tallyChain.preOpen(todo.slice(0, PRECHECK_MOST), PRECHECK_IN_FLIGHT);
      this.openedAhead.set(i, (this.openedAhead.get(i) ?? 0) + opened);
    } catch (e: any) {
      this.log(`opening window ${i}'s transactions ahead failed: ${errorCode(e)}`);
    }
  }

  private async watchTallies(i: number, w: any, grace: number, now: number) {
    if (this.tallyWatched.has(i)) return;
    this.tallyWatched.add(i);
    const openedAtSlot = w.openedAtSlot.toNumber(), closedAtSlot = w.closedAtSlot.toNumber();
    let listed: string[] = [];
    try {
      const { answers } = await this.tallyAnswers(i);
      listed = [...new Set(answers.filter((x) => x.openedAtSlot === openedAtSlot).flatMap((x) => x.tallies.map((t) => t.wallet)))];
    } catch { /* no indexer answers: nothing to compare */ }
    const keys = listed.map((x) => new PublicKey(x));
    const parts = keys.length ? await readMany(this.p.mining.account.participation, keys.map((k) => this.a.participation(i, k))) : [];
    const missed = keys.filter((_, n) => !parts[n]?.counted).length;
    const last = this.lastConfirmed.get(i);
    const used = !last || last.n === 0 ? null : Math.max(0, last.slot - closedAtSlot) / Math.max(1, grace);
    const detail = `window ${i}: ${listed.length - missed} of ${listed.length} listed wallets' tallies confirmed before the reporting deadline` +
      ` (${grace} slots after the close, about ${grace * 0.4 < 120 ? `${Math.round(grace * 0.4)} s` : `${Math.round((grace * 0.4) / 60)} min`})` +
      (used === null ? "" : `; the last one confirmed ${Math.round(used * 100)}% of the way to it, as this keeper saw`) +
      `; ${this.openedAhead.get(i) ?? 0} transaction(s) opened ahead while it was open (72G)`;
    this.store.record(now, `tallywatch:${i}`, missed === 0 && (used === null || used <= 0.75), detail);
    if (missed > 0) {
      this.log(`ALERT: ${detail} - ${missed} wallet(s) earn nothing for the window`);
      void this.alerts.send("tallies-missed", "wallets left uncounted", `${this.name}: ${detail}. ${missed} wallet(s) earn nothing for it: the keepers can't vote every tally in time (71F).`, "high");
    } else if (used !== null && used > 0.75) {
      this.log(`ALERT: ${detail} - close to the deadline`);
      void this.alerts.send("tallies-late", "tally voting close to its deadline", `${this.name}: ${detail}. More wallets and some would be left uncounted (71F).`);
    }
  }

  /** Windows whose winners this keeper has found all proven. */
  private readonly proven = new Set<number>();

  /**
   * A closed tally window after its reporting deadline (67D, 69C): the roll, the winners
   * proven during the proof time, then finalize.
   */
  private async settleTallies(i: number, w: any, slot: number, now: number, cfg: any, duty: PublicKey[]): Promise<boolean> {
    const a = this.a;
    const m = this.p.mining.methods;
    const inSlots = (target: number) => this.due((target + 1 - slot) * 400);
    const deadline = reportingDeadline(w, cfg);
    if (slot <= deadline) { inSlots(deadline); return false; }
    await this.watchTallies(i, w, reportingGrace(w, cfg), now);
    if (w.participants > 0) {
      if (!w.rollCaptured) {
        const due = w.rollTargetSlot.toNumber() + 32;
        inSlots(due);
        if (slot > due && this.myTurn(`roll:${i}`, now, i, duty, now)) {
          await this.act(`roll:${i}`, now, () => m.captureOutcomeRoll().accounts({ ...this.worker(), window: a.window(i) }).rpc());
        }
        return false;
      }
      const at = w.rollCapturedAtSlot.toNumber();
      const proofTime = proofGrace(w, cfg, this.timing); // 72B: grows with a big window
      const until = at + proofTime;
      if (slot <= until) {
        inSlots(until);
        // 69C: the keepers on duty in turn; once half the proof time is gone, any keeper.
        const half = at + Math.floor(proofTime / 2);
        if (!this.proven.has(i) && (this.myTurn(`prove:${i}`, now, i, duty, now) || slot > half)) await this.proveWins(i, w, duty, now);
        else if (!this.proven.has(i)) inSlots(half);
        return false;
      }
    }
    if (this.myTurn(`finalize:${i}`, now, i, duty, now)) {
      await this.act(`finalize:${i}`, now, () =>
        m.finalizeWindow().accounts({
          ...this.keeperAccounts(), config: a.config, window: a.window(i), ziranMint: a.ziranMint,
          treasuryZiran: a.treasuryZiran, mintAuthority: a.mintAuthority, tokenProgram: TOKEN_PROGRAM_ID, ...this.notice(),
        }).rpc()
      );
    }
    return false;
  }

  /** 66D, 69C: proves every confirmed tally's win in window `i` not yet proven - many a
   *  transaction - from the lists this keeper checked, or the indexers' where it has none. */
  private async proveWins(i: number, w: any, duty: PublicKey[], now: number) {
    const roll = Buffer.from(w.roll);
    const expected = expectedHexAt(Number(w.targetCharacterIndex));
    if (expected === null) return;
    const tallies = (await this.windowTallies(i)).filter((t) => t.account.consensusFinalized);
    const parts = await readMany(this.p.mining.account.participation, tallies.map((t) => this.a.participation(i, t.account.wallet)));
    let answers: Awaited<ReturnType<KeeperDaemon["tallyAnswers"]>> | null = null;
    interface Item { tally: PublicKey; part: PublicKey; proof: { index: number; txSignature: number[]; landingSlot: anchor.BN; siblings: number[][] } }
    const items: Item[] = [];
    let unknown = 0;
    for (const [n, t] of tallies.entries()) {
      if (!parts[n] || parts[n].won) continue;
      const wallet = t.account.wallet.toBase58();
      const root = t.account.root.toString("hex");
      const shape = { attempts: t.account.attempts, root, firstSlot: t.account.firstSlot, lastSlot: t.account.lastSlot };
      const kept = (this.store.all("SELECT entries FROM tally_lists WHERE window = ? AND wallet = ? AND root = ?", i, wallet, root)[0] as any)?.entries;
      let list: Tally | null = kept ? tallyFromList({ ...shape, entries: JSON.parse(kept) }) : null;
      if (!list) {
        answers ??= await this.tallyAnswers(i, false);
        for (const ans of answers.answers) {
          const st = ans.tallies.find((x) => x.wallet === wallet && x.root === root);
          if (st && (list = tallyFromList(st))) break;
        }
      }
      if (!list) {
        unknown++;
        this.logOnce(`prove:${i}:${wallet}`, `can't look for window ${i}'s win for wallet ${wallet.slice(0, 8)}: no indexer hands over the list behind its confirmed tally`);
        continue;
      }
      const k = winningEntry(list, roll, expected);
      if (k === null) continue;
      const e = list.counted[k];
      items.push({
        tally: t.publicKey, part: this.a.participation(i, t.account.wallet),
        proof: { index: k, txSignature: Array.from(e.signature), landingSlot: new anchor.BN(e.slot), siblings: proof(list.leaves, k).map((x) => Array.from(x)) },
      });
    }
    if (!items.length) { if (!unknown) this.proven.add(i); return; }
    const build = (group: Item[]) =>
      this.p.mining.methods.proveWins(new anchor.BN(i), group.map((x) => x.proof)).accounts({ window: this.a.window(i), ...this.worker() })
        .remainingAccounts(group.flatMap((x) => [x.tally, x.part].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }))));
    for (const group of await fitBatches(this.inTurnOrder(i, duty, items), MOST.outcomes, this.hot.publicKey, async (g) => [await build(g).instruction()])) {
      const send = (g: Item[]) => this.act(`prove:${i}:${g[0].tally.toBase58().slice(0, 8)}${g.length > 1 ? `+${g.length - 1}` : ""}`, now, () => build(g).rpc());
      if (!(await send(group)) && group.length > 1) for (const x of group) await send([x]);
    }
  }

  /** A settled tally window, a window's length on (28C, 67E): its tallies closed, each
   *  deposit back to whoever paid it. */
  private async closeTallies(i: number, w: any, now: number, duty: PublicKey[]): Promise<boolean> {
    if (Number(w.talliesOpen) === 0) { this.forgetWindow(i); return true; }
    if (!this.myTurn(`closetallies:${i}`, now, i, duty, now)) return false;
    const recs = this.inTurnOrder(i, duty, await this.windowTallies(i));
    if (!recs.length) { this.forgetWindow(i); return true; }
    const build = (group: typeof recs) =>
      this.p.mining.methods.closeTallies(new anchor.BN(i)).accounts({ window: this.a.window(i), ...this.worker() })
        .remainingAccounts(group.flatMap((t) => [
          { pubkey: t.publicKey, isSigner: false, isWritable: true },
          { pubkey: t.account.rentPayer, isSigner: false, isWritable: true },
        ]));
    for (const group of await fitBatches(recs, MOST.closings, this.hot.publicKey, async (g) => [await build(g).instruction()])) {
      const send = (g: typeof recs) => this.act(`closetallies:${i}:${g[0].publicKey.toBase58().slice(0, 8)}+${g.length - 1}`, now, () => build(g).rpc());
      if (!(await send(group)) && group.length > 1) for (const t of group) await send([t]);
    }
    return false;
  }

  /** 69D: after a tally window's deadline, the confirmed tallies this keeper didn't check
   *  itself are checked against the wallet's list, every entry opened, and challenged if
   *  false. Done once a window; nothing read while every tally is one it checked. */
  private async auditTallies(i: number, w: any, now: number, done: (why: string) => void) {
    const known = Number((this.store.all("SELECT COUNT(*) n FROM checked WHERE window = ?", i)[0] as any)?.n ?? 0);
    if (w.participants <= known) return done("all known");
    const strangers = (await this.windowTallies(i)).filter((t) => t.account.consensusFinalized && !this.store.all("SELECT 1 FROM checked WHERE fact = ?", t.publicKey.toBase58()).length);
    let pending = 0;
    for (const t of strangers) {
      const r = await this.tallySuspicions.consider(this.challengeCtx(), t.publicKey, t.account, now);
      if (r === "true") this.store.run("INSERT OR IGNORE INTO checked VALUES (?, ?)", t.publicKey.toBase58(), i);
      else if (r === "pending") pending++;
    }
    if (pending === 0) done(`${strangers.length} tallies looked at`);
    else this.due(this.timing.recheckSecs * 1000);
  }

  /** A window that is done with: nothing kept for it. */
  private forgetWindow(i: number) {
    this.fixedFacts.delete(i);
    this.fixedParts.delete(i);
  }
}

/** 65A: records of one kind at these addresses, a hundred to a request (the node's limit);
 *  null where there is none. */
export async function readMany(kind: { fetchMultiple(keys: PublicKey[]): Promise<any[]> }, keys: PublicKey[]): Promise<any[]> {
  const out: any[] = [];
  for (let n = 0; n < keys.length; n += 100) out.push(...(await kind.fetchMultiple(keys.slice(n, n + 100))));
  return out;
}

function u64(i: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(i));
  return b;
}

if (require.main === module) {
  const name = arg("name");
  if (!name) {
    console.error("usage: keeper.ts --name <keeper-name>   (key file: $ZIRAN_HOME/keys/<name>.json)");
    process.exit(2);
  }
  const key = signingKey(name);
  let ending = false;
  let d: KeeperDaemon | null = null;
  const end = () => { ending = true; d?.stop(); };
  process.on("SIGTERM", end);
  process.on("SIGINT", end);
  // Set up from the download: wait for the owner's SOL and register first (operator.ts).
  ensureRegistered(name, "keeper", key, (t) => console.log(`${new Date().toISOString()} [${name}] ${t}`), () => ending)
    .then(async (ok) => {
      if (!ok) process.exit(0);
      // Its records are one chain's: a practice chain that was replaced starts them afresh.
      await recordsForThisChain(name, (t) => console.log(`${new Date().toISOString()} [${name}] ${t}`));
      d = new KeeperDaemon(name, key);
      return d.run();
    })
    .then(() => process.exit(0))
    .catch((e) => { console.error(`${name}: ${e?.message ?? e}`); process.exit(1); });
}
