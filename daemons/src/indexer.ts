// The indexer daemon (step 5b).
//
// It watches blessed wallets directly (decision FFFFF) - nothing else on the chain:
//   - keeps the list of blessed wallets up to date from their on-chain blessing records;
//   - walks through them in batches, asking each wallet only for transactions since it
//     last looked (re-reading anything not yet in a finalized block - scan.ts), and completes a full pass every `passSecs` (UUUUU: 20 minutes in
//     production, so one last pass after a window closes fits inside its 30-minute
//     reporting deadline);
//   - keeps only transactions that succeeded with the blessed wallet as fee payer
//     (EEEEE), landed while a window was open, and after the wallet's blessing;
//   - serves them as candidate facts over HTTP (VVVVV): GET /facts?window=N, and
//     GET /health. Keepers check every one against the chain themselves (WWWWW).
//   - in a window confirmed by wallet tallies (66), serves each wallet's list and a signed
//     tally report (68D) once the window has closed and the wallet has been looked at
//     since: GET /tallies?window=N[&wallet=W]. The list behind a report is kept as it was
//     signed, so the same list is handed to anyone who asks later (68E, 69A: 7 days).
//   - deletes what it found, and the lists it signed, after 7 days (69A).
//     Every answer is signed with its signing key, and so is each report in it
//     (13K, 15A; reports.ts): a false report is evidence against whoever signed it.
//   - sends its own heartbeat each period (it earns fees by uptime, §1.9).
//   - records the address keepers read it at in its own on-chain record (13A, 14A, 14B),
//     and keeps it current; keepers find every indexer there, not on any site's list.
//
// Usage: npx ts-node daemons/src/indexer.ts --name indexer-1 [--port 8765]   (or ZIRAN_INDEXER_PORT)
// Its address: ZIRAN_INDEXER_URL, or ZIRAN_PUBLIC_HOST with the port (chain.ts indexerUrl).

import { BatchedReads } from "./batchreads";
import { reportingDeadline } from "./deadlines";
import { INDEXER_IN_FLIGHT, inFlight } from "./batch";
import { Meter } from "./meter";
import { LOW_BALANCE_WARN_LAMPORTS, ensureRegistered, recordsForThisChain } from "./operator";
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { Alerter } from "./alerts";
import { StakeWatch } from "./stakewatch";
import { LandingWatch, sendStats } from "./send";
import { MAX_ATTEMPTS_PER_WINDOW, TEST_IGNORE_CAP, chainClock, connect, dataDir, u64Le, endpointIsValid, errorCode, indexerUrl, isLocalUrl, logFilesEnabled, logsDir, pdas, signingKey } from "./chain";
import { Store } from "./store";
import { CHALLENGE_OPEN_WINDOWS, ChallengeCtx, Suspicions, challengePda } from "./challenges";
import { SignedReport, SignedTally, healthMessage, signAnswer, signReport, signTallies, signTally, signWith } from "./reports";
import { tallyOf } from "./tally";
import { ListedSignature, ScanChain, scanWallet } from "./scan";
import { Timing, heartbeatDone, indexerPace, periodOf, timingFor } from "./timing";

/** 58C: looks that found nothing new before a wallet counts as idle, and how often an idle
 *  wallet is looked at then (every IDLE_EVERY-th pass). */
export const QUIET_LOOKS = 3;
export const IDLE_EVERY = 3;
/** Whether a wallet is passed over this pass: idle (QUIET_LOOKS looks with nothing new), and
 *  this isn't its pass (`spread`: a number from its address, so idle wallets take turns). */
export function idleSkips(quietLooks: number, pass: number, spread: number): boolean {
  return quietLooks >= QUIET_LOOKS && (pass + spread) % IDLE_EVERY !== 0;
}

export interface CandidateFact {
  window: number;
  wallet: string;
  signature: string; // base58
  slot: number;
  /** When this indexer found it (unix seconds). */
  found_at?: number | null;
}

interface WindowSpan {
  index: number;
  openedAtSlot: number;
  closedAtSlot: number | null; // null while open
  /** The window's scheduled end (unix seconds): its facts may be closed one window later. */
  closesAt: number;
  /** Confirmed by wallet tallies (66), not transaction by transaction. */
  tallies: boolean;
  /** The last slot it takes votes in (72A: a tally window's grows with the blessed wallets). */
  deadlineSlot: number | null;
}

const SKIP_EVERY = Number(process.env.ZIRAN_TEST_INDEXER_SKIP_EVERY ?? 0);
/** 69A: how long what an indexer found, and the lists it signed, are kept. */
export const KEEP_SECS = 7 * 24 * 60 * 60;
/** Test only (e2e-tally-liars): a file of lists this indexer serves in place of what it
 *  found - {window: {wallet: [[signature, slot], ...] | "hide"}} - signed as its own.
 *  Never set on a real network. */
const TEST_PLANT = process.env.ZIRAN_TEST_TALLY_PLANT ?? "";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

export class IndexerDaemon {
  private stopped = false;
  private timing!: Timing;
  private readonly conn: Connection;
  private readonly p: any;
  private readonly a;
  private readonly store: Store;
  private readonly logFile: string;
  private server?: http.Server;
  private wallets: { wallet: PublicKey; blessedAtSlot: number }[] = [];
  private cursor = 0;
  /**
   * 58C (dev 2026-10-25): idle wallets are looked at less often. Most blessed wallets do
   * nothing most of the time, and each look is a lookup. A wallet whose last QUIET_LOOKS
   * looks found nothing new is looked at every IDLE_EVERY-th pass instead of every pass -
   * and, whatever it did, once in the pass after each window closes, so everything it did
   * in that window is reported inside the reporting deadline as before (UUUUU: one pass fits
   * inside it). Anything new puts it back on every pass.
   */
  private readonly quietLooks = new Map<string, number>();
  private pass = 0;
  /** Wallets to look at once whatever they've been doing: the pass after a window closed. */
  private dueOnce = new Set<string>();
  private newestClosed = -1;
  private lastWalletRefresh = 0;
  private spans: WindowSpan[] = [];
  /** The slot at which the spans were last read: a transaction newer than this may
   *  belong to a window whose close or open we haven't seen yet. */
  private spansSlot = 0;
  /** The newest finalized slot: the wallet bookmarks never move past it (scan.ts). */
  private finalizedSlot = 0;
  /** Transactions already handled (reported or ruled out) that a pass may list again,
   *  with their slots; pruned once well behind the finalized slot. */
  private readonly handled = new Map<string, number>();
  private testSeen = 0;
  private lastBalanceWarn = 0;
  private readonly alerts = new Alerter(this.name, (m) => this.log(m));
  /** 75B: says when this indexer's stake falls short of the requirement, and how long its pay lasts. */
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
  /** Counts this indexer's lookups and transactions, for the cost figures (meter.ts). */
  private readonly meter: Meter;
  /** 44B: each loop's reads, one batched request a round (batchreads.ts). */
  private readonly batch = new BatchedReads(2000);
  /** How often its reports were read in the current heartbeat period, and from where
   *  (13D: an operator can see whether the work is being used). */
  private reads = 0;
  private readonly readers = new Set<string>();
  private readsPeriod: number | null = null;

  /** `url`: the address keepers read this indexer at, recorded on the chain (14A). */
  constructor(readonly name: string, readonly hot: Keypair, readonly port: number, readonly url: string = indexerUrl(port)) {
    const { conn, programs } = connect(hot);
    this.meter = new Meter(name, "indexer").watch(conn).start();
    this.batch.attach(conn);
    this.meter.loopOf = () => this.batch.currentLoop();
    this.conn = conn;
    this.p = programs;
    this.a = pdas(programs);
    this.store = new Store(path.join(dataDir(), `${name}.sqlite`));
    this.store.exec(`CREATE TABLE IF NOT EXISTS candidates (
      signature TEXT PRIMARY KEY, window INTEGER NOT NULL, wallet TEXT NOT NULL, slot INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS candidates_window ON candidates(window);
      CREATE TABLE IF NOT EXISTS scanned (wallet TEXT PRIMARY KEY, last_signature TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tallies (
        window INTEGER NOT NULL, wallet TEXT NOT NULL, attempts INTEGER NOT NULL, root TEXT NOT NULL,
        first_slot INTEGER NOT NULL, last_slot INTEGER NOT NULL, entries TEXT NOT NULL, sig TEXT NOT NULL,
        made_at REAL NOT NULL, PRIMARY KEY (window, wallet));`);
    // 66: the confirmed slot each wallet had been looked at up to (a wallet's list for a
    // window is final once it has been looked at past the window's close).
    try { this.store.exec("ALTER TABLE scanned ADD COLUMN looked_through INTEGER"); } catch { /* already there */ }
    // When each candidate was found (5f-ii-b: how quickly the indexer reports), added
    // after the first runs - an existing database gets the column.
    try { this.store.exec("ALTER TABLE candidates ADD COLUMN found_at REAL"); } catch { /* already there */ }
    // Each report's own signature (13K), made once when it is found.
    try { this.store.exec("ALTER TABLE candidates ADD COLUMN sig TEXT"); } catch { /* already there */ }
    fs.mkdirSync(logsDir(), { recursive: true });
    this.logFile = path.join(logsDir(), `${name}.log`);
  }

  log(msg: string) {
    const line = `${new Date().toISOString()} [${this.name}] ${msg}`;
    console.log(line);
    if (logFilesEnabled()) fs.appendFileSync(this.logFile, line + "\n");
  }

  stop() {
    this.stopped = true;
    this.server?.close();
  }

  candidates(window: number): CandidateFact[] {
    return this.store.all("SELECT window, wallet, signature, slot, found_at FROM candidates WHERE window = ? ORDER BY slot", window);
  }

  /** The slot window `window` opened at, as this indexer knows it (part of what it signs);
   *  null if it doesn't know the window. */
  private openedAt(window: number): number | null {
    return this.spans.find((s) => s.index === window)?.openedAtSlot ?? null;
  }

  /** The signed answer for one window (13K, 15A): every report it found there, each with
   *  its own signature, and the whole signed as this indexer's, now. A window it doesn't
   *  know yet gets an empty answer - signed all the same, so a keeper knows it was reached. */
  answer(window: number) {
    const opened = this.openedAt(window);
    const at = Math.floor(Date.now() / 1000);
    if (opened === null) return signAnswer(this.hot, window, 0, at, []);
    const rows: any[] = this.store.all("SELECT wallet, signature, slot, found_at, sig FROM candidates WHERE window = ? ORDER BY slot", window);
    const facts: SignedReport[] = rows.map((r) => {
      // (A report kept before signing began is signed now, once.)
      if (!r.sig) {
        r.sig = signReport(this.hot, window, opened, r);
        this.store.run("UPDATE candidates SET sig = ? WHERE signature = ?", r.sig, r.signature);
      }
      return { wallet: r.wallet, signature: r.signature, slot: r.slot, found_at: r.found_at, sig: r.sig };
    });
    return signAnswer(this.hot, window, opened, at, facts);
  }

  private serve() {
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/facts") {
        const w = Number(url.searchParams.get("window"));
        if (!Number.isInteger(w) || w < 0) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: "window must be a window number" }));
        }
        this.reads++;
        this.readers.add(req.socket.remoteAddress ?? "?");
        return res.end(JSON.stringify(this.answer(w)));
      }
      if (url.pathname === "/tallies") {
        const w = Number(url.searchParams.get("window"));
        const wallet = url.searchParams.get("wallet") ?? undefined;
        if (!Number.isInteger(w) || w < 0) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: "window must be a window number" }));
        }
        this.reads++;
        this.readers.add(req.socket.remoteAddress ?? "?");
        return res.end(JSON.stringify(this.talliesAnswer(w, wallet)));
      }
      if (url.pathname === "/health") {
        const at = Math.floor(Date.now() / 1000);
        const signing = this.hot.publicKey.toBase58();
        return res.end(JSON.stringify({ name: this.name, signing, wallets: this.wallets.length, windowsKnown: this.spans.length, at, sig: signWith(this.hot, healthMessage(signing, at)).toString("base64") }));
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });
    // Only this machine can reach its own local address, so an indexer whose recorded
    // address is local listens there only; any other address means other machines read
    // it, so it listens on all of this machine's addresses.
    const host = isLocalUrl(this.url) ? "127.0.0.1" : "0.0.0.0";
    this.server.listen(this.port, host);
    this.log(`serving candidate facts on port ${this.port} (${host === "127.0.0.1" ? "this machine only" : "all of this machine's addresses"}): /facts?window=N, /tallies?window=N`);
  }

  // --- wallet tallies (66, 68D, 69A) ---------------------------------------------------

  /** The confirmed slot each wallet was last looked at from (kept in `scanned`). */
  private lookedThrough(wallet: string): number {
    return Number((this.store.all("SELECT looked_through FROM scanned WHERE wallet = ?", wallet)[0] as any)?.looked_through ?? -1);
  }

  /** Test only: the planted lists for window `window` (see TEST_PLANT). */
  private planted(window: number): Record<string, [string, number][] | "hide"> {
    if (!TEST_PLANT) return {};
    try { return JSON.parse(fs.readFileSync(TEST_PLANT, "utf8"))[String(window)] ?? {}; } catch { return {}; }
  }

  /**
   * Signs the tallies of closed tally window `s` that are final here: every wallet with
   * transactions in it that has been looked at past the window's close. Each is signed
   * once and kept as signed - the list behind a report never changes afterwards.
   */
  /** 71A: tally windows whose wallets have all been looked at once more since the close. */
  private readonly rushed = new Set<number>();

  private makeTallies(s: WindowSpan) {
    if (!s.tallies || s.closedAtSlot === null) return;
    const done = new Set(this.store.all("SELECT wallet FROM tallies WHERE window = ?", s.index).map((r: any) => r.wallet));
    const plant = this.planted(s.index);
    const wallets = this.store.all("SELECT DISTINCT wallet FROM candidates WHERE window = ?", s.index).map((r: any) => r.wallet as string);
    for (const w of Object.keys(plant)) if (!wallets.includes(w)) wallets.push(w);
    for (const wallet of wallets) {
      if (done.has(wallet) || this.lookedThrough(wallet) < s.closedAtSlot || plant[wallet] === "hide") continue;
      const rows: [string, number][] = Array.isArray(plant[wallet])
        ? (plant[wallet] as [string, number][])
        : this.store.all("SELECT signature, slot FROM candidates WHERE window = ? AND wallet = ?", s.index, wallet).map((r: any) => [r.signature, r.slot]);
      if (!rows.length) continue;
      const t = tallyOf(rows.map(([sig, slot]) => ({ signature: Buffer.from(anchor.utils.bytes.bs58.decode(sig)), slot })));
      const entries: [string, number][] = t.counted.map((a) => [anchor.utils.bytes.bs58.encode(a.signature), a.slot]);
      const view = { wallet, attempts: t.attempts, root: t.root.toString("hex"), firstSlot: t.firstSlot, lastSlot: t.lastSlot };
      const sig = signTally(this.hot, s.index, s.openedAtSlot, view);
      this.store.run(
        "INSERT OR IGNORE INTO tallies (window, wallet, attempts, root, first_slot, last_slot, entries, sig, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        s.index, wallet, view.attempts, view.root, view.firstSlot, view.lastSlot, JSON.stringify(entries), sig, Date.now() / 1000
      );
    }
  }

  /** The signed answer for a tally window: every wallet's signed tally and list (or one
   *  wallet's). A window it doesn't know, or that isn't closed yet, gets an empty answer -
   *  signed all the same. */
  talliesAnswer(window: number, wallet?: string) {
    const at = Math.floor(Date.now() / 1000);
    const span = this.spans.find((s) => s.index === window);
    if (span) this.makeTallies(span);
    const opened = span?.openedAtSlot ?? Number(this.store.get(`opened:${window}`) ?? NaN);
    if (!Number.isFinite(opened)) return signTallies(this.hot, window, 0, at, []);
    const plant = this.planted(window);
    const rows: any[] = wallet
      ? this.store.all("SELECT * FROM tallies WHERE window = ? AND wallet = ?", window, wallet)
      : this.store.all("SELECT * FROM tallies WHERE window = ? ORDER BY wallet", window);
    const tallies: SignedTally[] = rows.filter((r) => plant[r.wallet] !== "hide").map((r) => ({
      wallet: r.wallet, attempts: r.attempts, root: r.root, firstSlot: r.first_slot, lastSlot: r.last_slot, entries: JSON.parse(r.entries), sig: r.sig,
    }));
    return signTallies(this.hot, window, opened, at, tallies);
  }

  /** 69A: what it found, and the lists it signed, go after 7 days (once an hour). */
  private lastPrune = 0;
  private prune() {
    if (Date.now() - this.lastPrune < 3600_000) return;
    this.lastPrune = Date.now();
    const before = Date.now() / 1000 - KEEP_SECS;
    const a = this.store.run("DELETE FROM candidates WHERE COALESCE(found_at, 0) < ?", before);
    const b = this.store.run("DELETE FROM tallies WHERE made_at < ?", before);
    const n = a + b;
    if (n) this.log(`deleted ${n} record(s) older than 7 days (69A)`);
  }

  /** Keeps this indexer's address on the chain (13A, 14A, 14B): keepers read every
   *  active indexer's address from its own record. Signed by the signing key; sent only
   *  when the record differs. Says so, and keeps saying so, while it can't be read (13C). */
  private async addressLoop() {
    let said = "";
    let saidAt = 0;
    while (!this.stopped) {
      let now = "";
      await this.batch.round("address", async () => {
        try {
          const mine = this.a.indexerOperator(this.hot.publicKey);
          const op: any = await this.p.indexer.account.indexerOperator.fetchNullable(mine);
          if (op && "active" in op.status) {
            if (!endpointIsValid(this.url)) {
              now = `NOT BEING READ BY KEEPERS: this indexer's address "${this.url}" can't be recorded (it must start with http:// or https://, hold no spaces, and be at most 128 characters) - set ZIRAN_PUBLIC_HOST or ZIRAN_INDEXER_URL`;
            } else {
              if (op.endpoint !== this.url) {
                await this.p.indexer.methods.setEndpoint(this.url).accounts({ authority: this.hot.publicKey, operator: mine }).rpc();
              }
              now = `recorded on the chain: keepers read this indexer at ${this.url}` +
                (isLocalUrl(this.url) ? " (this machine's own local address: only keepers on this machine can reach it)" : "");
            }
          }
        } catch (e: any) {
          now = `NOT BEING READ BY KEEPERS: couldn't record this indexer's address ${this.url} on the chain: ${errorCode(e)}`;
        }
      });
      // Said once when it changes; a problem is repeated every ten minutes.
      if (now && (now !== said || (now.startsWith("NOT") && Date.now() - saidAt > 600_000))) {
        this.log(now);
        said = now;
        saidAt = Date.now();
      }
      // 64A: every 30 seconds, or once a quiet interval where that is longer (5 minutes in production).
      const waitSecs = Math.max(30, Math.round(this.timing.quietMs / 1000));
      for (let i = 0; i < waitSecs && !this.stopped; i++) await new Promise((r) => setTimeout(r, 1000));
    }
  }

  /** Says where this indexer stands with the keepers (13K-13M): a new strike, being
   *  slashed, or a period gone by without a majority of the keepers on duty reaching it
   *  (which is a period without pay). Each said when it happens, with an alert. */
  private strikesSeen: number | null = null;
  private slashedSaid = false;
  private unreachedSaid = -1;
  private conduct(op: any, now: number) {
    if (!op) return;
    const strikes = Number(op.strikeCount ?? 0);
    if ("slashed" in op.status) {
      if (!this.slashedSaid) {
        this.slashedSaid = true;
        this.log("SLASHED: 2/3 of the keepers on duty found three of this indexer's reports false. Its stake is gone and it is no longer read or paid. Nothing more can be done with this indexer.");
        void this.alerts.send("slashed", "indexer slashed", `${this.name} (${this.hot.publicKey.toBase58()}) has been slashed for three false reports: its stake is gone`, "urgent");
      }
      return;
    }
    if (this.strikesSeen !== null && strikes > this.strikesSeen) {
      this.log(`STRIKE ${strikes} of 3: 2/3 of the keepers on duty found a report this indexer signed false (window ${Number(op.strikeWindows[strikes - 1])}). A third strike within 56 periods takes the whole stake.`);
      void this.alerts.send("strike", `strike ${strikes} of 3`, `${this.name}: the keepers found one of its reports false (window ${Number(op.strikeWindows[strikes - 1])}) - a third strike takes its stake`, "urgent");
    }
    this.strikesSeen = strikes;
    // The period just ended: heartbeat sent, but not reached by a majority of the keepers?
    if (!("active" in op.status) || !this.timing) return;
    const ended = periodOf(now, this.timing) - 1;
    const registered = Number(op.registeredPeriod);
    if (ended <= registered || ended === this.unreachedSaid) return;
    const bitAt = (bits: any, last: any) => { const age = Number(last) - ended; return age >= 0 && age < 64 && ((BigInt(bits.toString()) >> BigInt(age)) & BigInt(1)) === BigInt(1); };
    if (this.unreachedSaid >= 0 && bitAt(op.presenceBits, op.lastHeartbeatPeriod) && !bitAt(op.reachedBits, op.lastReachedPeriod)) {
      this.log(`period ${ended}: NOT COUNTED FOR PAY - its heartbeat was sent, but fewer than half of the keepers on duty marked that they reached it at ${this.url}`);
    }
    this.unreachedSaid = ended;
  }

  /** Once a heartbeat period: how much this indexer's reports were read (13D). */
  private readSummary(period: number) {
    if (this.readsPeriod === null) { this.readsPeriod = period; return; }
    if (period === this.readsPeriod) return;
    this.log(this.reads
      ? `period ${this.readsPeriod}: its reports were read ${this.reads} times from ${this.readers.size} address${this.readers.size === 1 ? "" : "es"}`
      : `period ${this.readsPeriod}: NOBODY READ ITS REPORTS - no keeper reached this indexer at ${this.url}`);
    this.reads = 0;
    this.readers.clear();
    this.readsPeriod = period;
  }

  async run() {
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    this.timing = timingFor(cfg.windowDurationSecs.toNumber());
    this.batch.ttlMs = this.timing.pollMs;
    this.serve();
    this.log(`started: signing key ${this.hot.publicKey.toBase58()}, full pass every ${this.timing.indexerPassSecs} s`);
    // 21A: its cost counters go to its site, signed, wherever this machine is.
    this.meter.reportTo(process.env.ZIRAN_SITE, this.hot, this.timing.pollMs <= 2000, this.alerts);
    // Heartbeats on their own loop, so a long scan never costs a period.
    const beats = this.heartbeatLoop();
    void this.addressLoop();
    while (!this.stopped) {
      try {
        await this.batch.round("main", () => this.tick());
      } catch (e: any) {
        this.log(`tick failed: ${errorCode(e)}`);
      }
      // 21C: said at most once an hour.
      const refusals = this.meter.refusalAlertDue();
      if (refusals !== null) {
        this.log(`THE NODE IS REFUSING REQUESTS: ${refusals} refusals in the last 10 minutes for being over its limit. This indexer needs a larger node plan (or its own node); wallets go unread while refused. sudo ziran-operator status shows its lookups a day.`);
        void this.alerts.send("node-limit", "the node is refusing requests", `${refusals} requests refused in 10 minutes for being over the node plan's limit - this indexer needs a larger plan`, "high");
      }
      // 64A: paced by how many wallets there are and when the open window closes.
      await new Promise((r) => setTimeout(r, this.pace().waitMs));
    }
    await beats;
    this.meter.stop();
    this.store.close();
    this.log("stopped");
  }

  private async heartbeatLoop() {
    const a = this.a;
    while (!this.stopped) {
      await this.batch.round("heartbeat", async () => {
        try {
          const { now } = await chainClock(this.conn);
          const op: any = await this.p.indexer.account.indexerOperator.fetchNullable(a.indexerOperator(this.hot.publicKey));
          this.conduct(op, now);
          if (op && "active" in op.status) {
            try {
              await this.stakeWatch.look(now, op, async () => BigInt(((await this.p.indexer.account.indexerRegistry.fetch(a.indexerRegistry)) as any).requiredStakeLamports.toString()));
            } catch (e: any) { this.log(`stake check failed: ${errorCode(e)}`); }
            // Low balance (5e): the signing key pays for its own heartbeats.
            const bal = await this.conn.getBalance(this.hot.publicKey);
            if (bal < LOW_BALANCE_WARN_LAMPORTS && now - this.lastBalanceWarn > 600) {
              this.lastBalanceWarn = now;
              this.log(`WARNING: signing key balance ${bal / LAMPORTS_PER_SOL} SOL - top it up`);
              void this.alerts.send("low-balance", "low balance", `signing key ${this.hot.publicKey.toBase58()} has ${bal / LAMPORTS_PER_SOL} SOL left for fees - top it up`);
            }
            // 27B: transactions that stop landing (and start again) are said once each.
            this.landingAlert();
            const period = periodOf(now, this.timing);
            this.readSummary(period);
            if (!heartbeatDone(op, period)) {
              try {
                await this.p.indexer.methods.heartbeat().accounts({ authority: this.hot.publicKey, operator: a.indexerOperator(this.hot.publicKey) }).rpc();
                this.log(`did heartbeat:${period}`);
              } catch (e) {
                this.log(`heartbeat:${period}: ${errorCode(e)}`);
              }
            }
          }
        } catch (e: any) {
          this.log(`heartbeat check failed: ${errorCode(e)}`);
        }
      });
      // 64A: one look per quiet interval (5 minutes in production; was every 10 seconds) -
      // a heartbeat is due once a period (3 hours), and a strike or a slashing is said
      // within minutes.
      await new Promise((r) => setTimeout(r, Math.max(this.timing.pollMs, Math.min(this.timing.quietMs, 1000 * this.timing.heartbeatPeriodSecs / 4))));
    }
  }

  /** 64A: this round's pace (timing.ts indexerPace). */
  private pace() {
    const open = this.spans.find((s) => s.closedAtSlot === null);
    const closesIn = open ? open.closesAt * 1000 - (Date.now() + this.clockSkewMs) : Infinity;
    return indexerPace(this.timing, this.wallets.length, closesIn);
  }
  /** The chain's clock less this machine's, as last read (so the close can be waited for). */
  private clockSkewMs = 0;
  /** ziran-mining's count of blessed wallets, as last read (64A: the wallets are searched
   *  for again only when it changes - blessings are never undone). */
  private blessedCount = -1;

  async tick() {
    const { now } = await chainClock(this.conn);
    this.clockSkewMs = now * 1000 - Date.now();
    const a = this.a;

    // (Heartbeats: see heartbeatLoop.)

    // The windows' slot spans, and the blessed wallets: searched for again only when the
    // protocol's count of them changed (64A; was every pass, and every round while there
    // were none) - and once a heartbeat period regardless.
    await this.refreshSpans();
    if (this.wallets.length !== this.blessedCount || now - this.lastWalletRefresh >= this.timing.heartbeatPeriodSecs) {
      const recs = await this.p.mining.account.blessingRecord.all();
      this.wallets = recs
        .map((r: any) => ({ wallet: r.account.wallet as PublicKey, blessedAtSlot: r.account.blessedAtSlot.toNumber() }))
        .sort((x: any, y: any) => x.wallet.toBase58().localeCompare(y.wallet.toBase58()));
      this.lastWalletRefresh = now;
    }
    try {
      await this.audit(now);
      const newest = this.spans[this.spans.length - 1]?.index ?? 0;
      await this.followUp(newest);
    } catch (e: any) {
      this.log(`checking confirmed facts failed: ${errorCode(e)}`);
    }
    if (this.wallets.length === 0) return;
    this.finalizedSlot = await this.conn.getSlot("finalized");
    // 66: what each wallet is looked at from this round is complete up to this slot - and
    // no further than the windows' spans were read at (a transaction after that is left for
    // the next look, scan.ts).
    const lookFrom = Math.min(await this.conn.getSlot("confirmed"), this.spansSlot - 1);
    for (const [sig, slot] of this.handled) if (slot < this.finalizedSlot - 1000) this.handled.delete(sig);

    // 71A: a tally window has just closed - its votes all fall inside the reporting deadline,
    // so every wallet seen transacting in it is looked at once more at once, several at a
    // time (not at the pass's pace: up to 20 minutes in production), and its list signed.
    for (const s of this.spans) {
      if (!s.tallies || s.closedAtSlot === null || lookFrom < s.closedAtSlot || this.rushed.has(s.index)) continue;
      const closed = s.closedAtSlot;
      const byKey = new Map(this.wallets.map((w) => [w.wallet.toBase58(), w]));
      const due = (this.store.all("SELECT DISTINCT wallet FROM candidates WHERE window = ?", s.index) as any[])
        .map((r) => r.wallet as string).filter((k) => byKey.has(k) && this.lookedThrough(k) < closed);
      let failed = 0;
      await inFlight(due, INDEXER_IN_FLIGHT, async (key) => {
        try {
          const w = byKey.get(key)!;
          const unseen = await this.scanWallet(w.wallet, w.blessedAtSlot);
          this.store.run("UPDATE scanned SET looked_through = ? WHERE wallet = ?", lookFrom, key);
          this.dueOnce.delete(key);
          this.quietLooks.set(key, unseen > 0 ? 0 : (this.quietLooks.get(key) ?? 0) + 1);
        } catch { failed++; }
      });
      this.makeTallies(s);
      if (!failed) this.rushed.add(s.index);
    }

    // This tick's batch: enough wallets that a full pass takes about `indexerPassSecs` (64A:
    // at this round's pace).
    const batch = this.pace().perRound;
    for (let k = 0; k < batch && k < this.wallets.length; k++) {
      const w = this.wallets[this.cursor % this.wallets.length];
      this.cursor = (this.cursor + 1) % this.wallets.length;
      if (this.cursor === 0) this.pass++;
      // 58C: an idle wallet takes its turn in the pass without a look, but on its own pass
      // (spread by its address, so the idle ones don't all come due at once).
      const key = w.wallet.toBase58();
      if (!this.dueOnce.has(key) && idleSkips(this.quietLooks.get(key) ?? 0, this.pass, w.wallet.toBytes()[0])) continue;
      this.dueOnce.delete(key);
      const unseen = await this.scanWallet(w.wallet, w.blessedAtSlot);
      this.store.run("UPDATE scanned SET looked_through = ? WHERE wallet = ?", lookFrom, key);
      this.store.run("INSERT OR IGNORE INTO scanned (wallet, last_signature, looked_through) VALUES (?, '', ?)", key, lookFrom);
      this.quietLooks.set(key, unseen > 0 ? 0 : (this.quietLooks.get(key) ?? 0) + 1);
    }
    // The closed tally windows still taking votes: their lists, signed as they become final.
    for (const s of this.spans) if (s.tallies && s.closedAtSlot !== null) this.makeTallies(s);
    this.prune();
  }

  // --- false facts (28C, 37A; challenges.ts) ---------------------------------------
  /** Challenges this indexer raised, by fact, with the window it was opened in (37H: its
   *  owner is told when one is upheld). */
  private readonly raised = new Map<string, { openedIn: number; at: number }>();
  private raisedLookedAt = 0;
  private async followUp(newestWindow: number) {
    if (this.raised.size === 0 || Date.now() - this.raisedLookedAt < Math.max(this.timing.pollMs, Math.min(this.timing.quietMs, this.timing.recheckSecs * 1000))) return;
    this.raisedLookedAt = Date.now();
    for (const [fact, { openedIn, at }] of [...this.raised]) {
      const ch: any = await this.p.mining.account.challenge.fetchNullable(challengePda(this.p.mining.programId, new PublicKey(fact)));
      // 39L: or a day after it was opened (`at` is when this indexer raised it, a moment before).
      const lapsed = newestWindow > openedIn + CHALLENGE_OPEN_WINDOWS || Date.now() / 1000 >= at + this.timing.judgingMaxSecs + 60;
      if (ch && !ch.upheld && !lapsed) continue;
      this.raised.delete(fact);
      if ((ch && ch.upheld) || (!ch && !lapsed)) {
        this.log(`the challenge of fact ${fact.slice(0, 8)} was upheld: the bond is back`);
        void this.alerts.send(`upheld-${fact}`, "challenge upheld", `A challenge ${this.name} raised was upheld: the keepers that vouched for a false fact lose their stakes, and the 0.05 SOL bond is back.`, "high");
      } else {
        this.log(`the challenge of fact ${fact.slice(0, 8)} lapsed without being upheld: the bond went to the treasury`);
        void this.alerts.send(`lapsed-${fact}`, "challenge lapsed", `A challenge ${this.name} raised was not upheld in time: the 0.05 SOL bond went to the treasury.`, "high");
      }
    }
  }
  private readonly suspicions = new Suspicions();
  /**
   * Once a window's reporting deadline has passed: are all its confirmed facts among the
   * transactions this indexer found? One read of the window's facts, once a window. A
   * confirmed fact it never found is looked up, and challenged if it isn't on the chain
   * as recorded. Windows from before this indexer started aren't checked - it didn't
   * watch them whole.
   */
  private async audit(now: number) {
    const slot = this.spansSlot;
    let from = Number(this.store.get("auditFrom") ?? NaN);
    if (!Number.isFinite(from)) {
      const open = this.spans.find((s) => s.closedAtSlot === null);
      from = open ? open.index + 1 : (this.spans[this.spans.length - 1]?.index ?? -1) + 1;
      this.store.set("auditFrom", from);
    }
    const ctx: ChallengeCtx = {
      conn: this.conn, p: this.p, a: this.a, me: this.hot, name: this.name, commitment: this.timing.vouchAt,
      recheckSecs: this.timing.recheckSecs, judgingMaxSecs: this.timing.judgingMaxSecs, log: (t) => this.log(t),
      tell: (key, title, message) => void this.alerts.send(key, title, message, "high"),
      act: async (chore, fn) => {
        try {
          await fn();
          return true;
        } catch (e: any) {
          const code = errorCode(e);
          if (code.includes("already in use")) return "benign";
          this.log(`${chore}: FAILED (${code})`);
          return false;
        }
      },
    };
    for (const s of this.spans) {
      if (s.index < from || s.deadlineSlot === null || slot <= s.deadlineSlot) continue;
      if (this.store.get(`audited:${s.index}`) !== undefined) continue;
      if (now >= s.closesAt + this.timing.factChallengeSecs) {
        this.store.set(`audited:${s.index}`, "too late");
        continue;
      }
      const facts = await this.p.mining.account.miningFact.all([{ memcmp: { offset: 9, bytes: anchor.utils.bytes.bs58.encode(u64Le(s.index)) } }]);
      let pending = 0, strangers = 0;
      for (const f of facts as any[]) {
        if (!f.account.consensusFinalized) continue;
        if (this.raised.has(f.publicKey.toBase58())) continue;
        const sig = anchor.utils.bytes.bs58.encode(Buffer.from(f.account.txSignature));
        if (this.store.all("SELECT 1 FROM candidates WHERE signature = ?", sig).length) continue;
        strangers++;
        const r = await this.suspicions.consider(ctx, f.publicKey, f.account, now);
        if (r === "pending") pending++;
        if (r === "challenged") this.raised.set(f.publicKey.toBase58(), { openedIn: s.index, at: Date.now() / 1000 });
      }
      if (pending === 0) this.store.set(`audited:${s.index}`, `${strangers} looked at`);
    }
  }

  /** The slot spans of the windows that can still take facts. */
  private async refreshSpans() {
    this.spansSlot = (await chainClock(this.conn)).slot;
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    this.blessedCount = Number(cfg.blessedWalletCount);
    const next = cfg.nextWindowIndex.toNumber();
    const known = new Map(this.spans.map((s) => [s.index, s]));
    // Re-read the newest few windows (the open one, and closed ones still in their
    // reporting grace); older spans never change once closed.
    for (let i = Math.max(0, next - 4); i < next; i++) {
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(i));
      if (!w) continue;
      known.set(i, {
        index: i,
        openedAtSlot: w.openedAtSlot.toNumber(),
        closedAtSlot: "open" in w.status ? null : w.closedAtSlot.toNumber(),
        closesAt: w.closesAt.toNumber(),
        tallies: !!w.tallies,
        deadlineSlot: "open" in w.status ? null : reportingDeadline(w, cfg),
      });
      // (Kept so a tally window's lists can still be answered for once it is no longer recent.)
      if (w.tallies) this.store.set(`opened:${i}`, w.openedAtSlot.toNumber());
    }
    this.spans = [...known.values()].sort((x, y) => x.index - y.index).slice(-64);
    // 58C: a window just closed - every wallet is looked at once in the pass that follows.
    const closed = this.spans.filter((s) => s.closedAtSlot !== null).map((s) => s.index);
    const newest = closed.length ? Math.max(...closed) : -1;
    if (newest > this.newestClosed) {
      if (this.newestClosed >= 0) this.dueOnce = new Set(this.wallets.map((w) => w.wallet.toBase58()));
      this.newestClosed = newest;
    }
  }

  private windowFor(slot: number): number | null {
    for (const s of this.spans) {
      if (slot > s.openedAtSlot && (s.closedAtSlot === null || slot < s.closedAtSlot)) return s.index;
    }
    return null;
  }

  /** Looks at one wallet; how many of its transactions were new to this indexer (58C). */
  private async scanWallet(wallet: PublicKey, blessedAtSlot: number): Promise<number> {
    const key = wallet.toBase58();
    const bookmark = (this.store.all("SELECT last_signature FROM scanned WHERE wallet = ?", key)[0] as any)?.last_signature || undefined;
    const r = await scanWallet(this.chain, key, bookmark, {
      blessedAtSlot,
      spansSlot: this.spansSlot,
      finalizedSlot: this.finalizedSlot,
      windowFor: (slot) => this.windowFor(slot),
      known: (sig) => this.handled.has(sig),
      // 49A: a wallet's first 50 in a window (oldest first) are reported; the rest aren't fetched.
      cap: TEST_IGNORE_CAP ? undefined : MAX_ATTEMPTS_PER_WINDOW,
      reportedIn: (w) => Number((this.store.all("SELECT COUNT(*) n FROM candidates WHERE wallet = ? AND window = ?", key, w)[0] as any).n),
      tiesAtCap: (w) => !!this.spans.find((s) => s.index === w)?.tallies,
      lastReportedSlot: (w) => Number((this.store.all("SELECT MAX(slot) m FROM candidates WHERE wallet = ? AND window = ?", key, w)[0] as any)?.m ?? -1),
    });
    for (const c of r.candidates) {
      // Test only (the simulator's end-to-end check proves its fact check catches a miss):
      // drop every Nth candidate. Never set on a real network.
      if (SKIP_EVERY > 0 && ++this.testSeen % SKIP_EVERY === 0) {
        this.log(`TEST: dropping candidate ${c.signature.slice(0, 12)} (ZIRAN_TEST_INDEXER_SKIP_EVERY)`);
        this.handled.set(c.signature, c.slot);
        continue;
      }
      const opened = this.openedAt(c.window);
      const sig = opened === null ? null : signReport(this.hot, c.window, opened, { wallet: key, signature: c.signature, slot: c.slot });
      this.store.run("INSERT OR IGNORE INTO candidates (signature, window, wallet, slot, found_at, sig) VALUES (?, ?, ?, ?, ?, ?)", c.signature, c.window, key, c.slot, Date.now() / 1000, sig);
      this.handled.set(c.signature, c.slot);
    }
    for (const x of r.ruledOut) this.handled.set(x.signature, x.slot);
    if (r.bookmark && r.bookmark !== bookmark) {
      this.store.run(
        "INSERT INTO scanned (wallet, last_signature) VALUES (?, ?) ON CONFLICT(wallet) DO UPDATE SET last_signature = excluded.last_signature",
        key, r.bookmark
      );
    }
    if (r.candidates.length) this.log(`${key.slice(0, 8)}: ${r.candidates.length} new candidate fact(s)`);
    return r.unseen;
  }

  /** The chain lookups the scan needs (see scan.ts). */
  private readonly chain: ScanChain = {
    signatures: async (wallet, until) => {
      const sigs: ListedSignature[] = [];
      for (let before: string | undefined; ; ) {
        const page = await this.conn.getSignaturesForAddress(new PublicKey(wallet), { until, before, limit: 1000 }, "confirmed");
        sigs.push(...page.map((x) => ({ signature: x.signature, slot: x.slot, err: x.err })));
        if (page.length < 1000) break;
        before = page[page.length - 1].signature;
      }
      return sigs;
    },
    transaction: async (signature) => {
      const tx = await this.conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx) return null;
      return { succeeded: !tx.meta?.err, feePayer: tx.transaction.message.staticAccountKeys[0].toBase58() };
    },
  };
}

if (require.main === module) {
  const name = arg("name");
  if (!name) {
    console.error("usage: indexer.ts --name <indexer-name> [--port 8765]   (key file: $ZIRAN_HOME/keys/<name>.json)");
    process.exit(2);
  }
  const key = signingKey(name);
  const port = Number(arg("port") ?? process.env.ZIRAN_INDEXER_PORT ?? 8765);
  let ending = false;
  let d: IndexerDaemon | null = null;
  const end = () => { ending = true; d?.stop(); };
  process.on("SIGTERM", end);
  process.on("SIGINT", end);
  // Set up from the download: wait for the owner's SOL and register first (operator.ts).
  ensureRegistered(name, "indexer", key, (t) => console.log(`${new Date().toISOString()} [${name}] ${t}`), () => ending)
    .then(async (ok) => {
      if (!ok) process.exit(0);
      // Its records are one chain's: a practice chain that was replaced starts them afresh.
      await recordsForThisChain(name, (t) => console.log(`${new Date().toISOString()} [${name}] ${t}`));
      d = new IndexerDaemon(name, key, port);
      return d.run();
    })
    .then(() => process.exit(0))
    .catch((e) => { console.error(`${name}: ${e?.message ?? e}`); process.exit(1); });
}

export { anchor };
