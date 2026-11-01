// The app's views (step 6b-i, read-only): what the app's pages need beyond the results
// view's /api/state and /api/history. Served by the results server (dashboard.ts), which
// holds no keys and only reads.
//
//   GET /api/chapters          - the 81 chapters: title, how many characters are revealed,
//                                and the revealed text only (never a character still to mine)
//   GET /api/app               - the protocol's fixed values (from the genesis record),
//                                the community's figures and the holders' distribution
//   GET /api/wallet?address=   - one wallet, as the app's "your wallet" sections show it:
//                                balances, blessing, maturation, this window's attempts,
//                                and its history of windows and rewards
//   GET /api/wallets           - wallets to pick from: a simulation's users (never their
//                                keys), otherwise the blessed wallets
//
// A wallet's history needs records the chain doesn't keep: each wallet's record for a
// window (attempts, hash win, maturation) and each transaction's fact are closed, and
// their rent refunded, once the window is paid out. So the results server copies them
// into its own database while they exist (every few seconds), and when a window settles
// it works out each wallet's reward with the program's own arithmetic and checks the
// window's books: the wallets' count, their hash wins and their attempts must equal the
// window's own totals, and the rewards must add up to the window's reward less rounding.
// A window that doesn't check out is marked incomplete and shown as such - never guessed.
//
// Windows counted one wallet at a time (66) have no per-transaction facts: the server copies
// each wallet's tally record instead, and keeps the wallet's list behind its confirmed tally
// as an indexer hands it over - only a list that matches the tally the keepers confirmed
// (70C) - since indexers delete theirs after 7 days. A tally window's books compare the
// wallets' scores with the window's total score, as its own attempt total stays 0 (70A).

import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import Database from "better-sqlite3";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { NATIVE_MINT, Pdas, Programs, TOKEN_PROGRAM_ID, homeDir, indexerAddresses } from "./chain";
import { Store } from "./store";
import { SIM_WINDOW_SECS } from "./timing";
import { SignedTally, readIndexer, readTallies } from "./reports";
import { tallyFromList } from "./tallywork";

const ROOT = path.join(__dirname, "..", "..");
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8"));
const TEXT = [...(DATA.full_text as string)];
const bs58 = anchor.utils.bytes.bs58;

const n = (x: any) => (x === null || x === undefined ? 0 : typeof x === "number" ? x : Number(x.toString()));
const s = (x: any) => (x === null || x === undefined ? "0" : x.toString());
const big = (x: any) => BigInt(s(x));
const variant = (e: any) => (e && typeof e === "object" ? Object.keys(e)[0] : String(e));

// ---------------------------------------------------------------- the program's arithmetic

const Q = BigInt(62);
const ONE_Q62 = BigInt(1) << Q;
/** ziran-mining's EXP2_TABLE: floor(2^(1/2^j) * 2^62), j = 1..62 (programs/ziran-mining/src/rewards.rs). */
const EXP2_TABLE = [
  "6521908912666391106", "5484249825272419511", "5029079263719320435", "4815862801830788490", "4712668792719003883",
  "4661903986662671289", "4636727017470743990", "4624189567668517720", "4617933561212708776", "4614808732577250068",
  "4613247111281068008", "4612466498810092974", "4612076242109103707", "4611881126141011236", "4611783571252412753",
  "4611734794581956353", "4611710406440186475", "4611698212417665819", "4611692115418496524", "4611689066921934630",
  "4611687542674409371", "4611686780550835663", "4611686399489096040", "4611686208958238036", "4611686113692811986",
  "4611686066060099699", "4611686042243743740", "4611686030335565806", "4611686024381476851", "4611686021404432376",
  "4611686019915910140", "4611686019171649022", "4611686018799518462", "4611686018613453183", "4611686018520420543",
  "4611686018473904223", "4611686018450646063", "4611686018439016983", "4611686018433202443", "4611686018430295173",
  "4611686018428841538", "4611686018428114721", "4611686018427751312", "4611686018427569608", "4611686018427478756",
  "4611686018427433330", "4611686018427410617", "4611686018427399260", "4611686018427393582", "4611686018427390743",
  "4611686018427389323", "4611686018427388613", "4611686018427388258", "4611686018427388081", "4611686018427387992",
  "4611686018427387948", "4611686018427387926", "4611686018427387915", "4611686018427387909", "4611686018427387906",
  "4611686018427387905", "4611686018427387904",
].map((x) => BigInt(x));

/** attempts^0.7 in Q32, exactly as ziran-mining's `participation_score` computes it. */
export function participationScore(attempts: number): bigint {
  if (attempts <= 0) return BigInt(0);
  const v = BigInt(attempts);
  let intPart = 0;
  while (v >> BigInt(intPart + 1) > BigInt(0)) intPart++; // floor(log2 attempts)
  let y = (v << Q) >> BigInt(intPart);
  let log = BigInt(intPart) << Q;
  for (let bit = ONE_Q62 >> BigInt(1); bit > BigInt(0); bit >>= BigInt(1)) {
    y = (y * y) >> Q;
    if (y >= BigInt(2) * ONE_Q62) {
      y >>= BigInt(1);
      log += bit;
    }
  }
  const x = (log * BigInt(7)) / BigInt(10);
  const frac = x & (ONE_Q62 - BigInt(1));
  let result = ONE_Q62;
  for (let j = 0; j < 62; j++) {
    if ((frac & (BigInt(1) << BigInt(61 - j))) !== BigInt(0)) result = (result * EXP2_TABLE[j]) >> Q;
  }
  return (result << (x >> Q)) >> BigInt(30);
}

/** What a window's pools were, as its account records them. */
export interface WindowPools {
  hashPool: bigint;
  participationPool: bigint;
  lotteryPool: bigint;
  totalScore: bigint;
  hashWinners: number;
  lotteryWinnerIndex: number;
}

const MATURATION_ONE = BigInt(1_000_000_000);

/** A counted wallet's reward for a window, as ziran-mining's `distribute_reward` pays it:
 *  gross (before maturation) and the matured part the wallet receives. */
export function rewardOf(w: WindowPools, p: { attempts: number; won: boolean; participantIndex: number; maturation: bigint }) {
  let gross = BigInt(0);
  if (p.won) gross += w.hashPool / BigInt(Math.max(1, w.hashWinners));
  else if (w.totalScore > BigInt(0)) gross += (w.participationPool * participationScore(p.attempts)) / w.totalScore;
  const lottery = p.participantIndex === w.lotteryWinnerIndex && w.lotteryPool > BigInt(0);
  if (lottery) gross += w.lotteryPool;
  const m = p.maturation < MATURATION_ONE ? p.maturation : MATURATION_ONE;
  return { gross, matured: (gross * m) / MATURATION_ONE, lottery };
}

/** ziran-mining's `maturation` (MATURATION_ONE = 100%), from the genesis record's values. */
export function maturationAt(g: { start: bigint; one: bigint; periodSecs: number; bonus: bigint; max: number }, blessedAt: number, now: number, accelerations: number): bigint {
  const elapsed = BigInt(Math.max(0, Math.min(g.periodSecs, now - blessedAt)));
  const natural = ((g.one - g.start) * elapsed) / BigInt(g.periodSecs);
  const total = g.start + natural + g.bonus * BigInt(Math.min(accelerations, g.max));
  return total < g.one ? total : g.one;
}

/** An attempt's guess: the last hex digit of sha256(signature || the window's roll). */
/** 40A: what acceleration number `done + 1` costs, in lamports: base x num^done / den^done
 *  in one division, as ziran-mining's `step_cost` works it out (0.1 SOL, then 1.5x each). */
export function accelerationStepCost(p: { baseCostLamports: string; stepNum: string; stepDen: string }, done: number): bigint {
  return (BigInt(p.baseCostLamports) * BigInt(p.stepNum) ** BigInt(done)) / BigInt(p.stepDen) ** BigInt(done);
}

export function outcomeNibble(signature: Buffer, roll: Buffer): number {
  return crypto.createHash("sha256").update(Buffer.concat([signature, roll])).digest()[31] & 0x0f;
}

/** How fast this build's clock runs against production (10 for the 10x build). Periods
 *  the pages call "a day" or "30 days" are divided by it, as the programs' own are. */
export function paceOf(windowSecs: number): number {
  return windowSecs === SIM_WINDOW_SECS ? 10 : 1;
}

/** Governance's fixed values (programs/ziran-governance/src/rules.rs), per build. */
export function governanceRules(windowSecs: number, testTiming: boolean) {
  const DAY = 86_400;
  const pace = paceOf(windowSecs);
  const year = Math.floor((365 * DAY + DAY / 4) / pace);
  const short = testTiming && pace === 1; // the 60-second test build
  return {
    bondLamports: "2000000000", quorumBps: 500, bondRefundMinForBps: 2500, windDownBps: 6000,
    votingSecs: short ? 40 : (7 * DAY) / pace, timelockSecs: short ? 10 : (2 * DAY) / pace,
    yearSecs: year, activitySecs: (30 * DAY) / pace,
    bounds: { ammFeeBps: [10, 50], keeperStakeRateBps: [0, 20], indexerStakeRateBps: [0, 10], keeperUptimeBps: [8500, 9900], indexerUptimeBps: [9000, 9900], rotationSize: [3, 11], keeperRefundLamports: [1000, 50000] },
  };
}

/** ziran-governance's `vote_weight`: 1-4 by time since blessing, plus 1 if it mined lately. */
export function voteWeight(rules: { yearSecs: number; activitySecs: number }, blessedAt: number, lastMinedAt: number, now: number): number {
  const age = now - blessedAt;
  const base = age >= 2 * rules.yearSecs ? 4 : age >= rules.yearSecs ? 3 : age >= Math.floor(rules.yearSecs / 2) ? 2 : 1;
  return base + (lastMinedAt > 0 && now - lastMinedAt <= rules.activitySecs ? 1 : 0);
}

// ---------------------------------------------------------------- chapters

/** Each chapter's English title, from the chapter pages' own descriptions. */
function chapterTitles(): { title: string; chinese: string }[] {
  const out: { title: string; chinese: string }[] = [];
  for (let c = 1; c <= 81; c++) {
    let title = "", chinese = "";
    try {
      const head = fs.readFileSync(path.join(ROOT, "app", "public", "chapters", `tao_chapter_${c}.html`), "utf8").slice(0, 4000);
      title = head.match(/"title":\s*"([^"]+)"/)?.[1] ?? "";
      chinese = head.match(/"chinese_title":\s*"([^"]+)"/)?.[1] ?? "";
    } catch { /* a missing page just has no title */ }
    out.push({ title, chinese });
  }
  return out;
}
const TITLES = chapterTitles();

/** The chapters as revealed so far. `revealed` = characters whose windows have closed.
 *  The English meaning unfolds in step with the characters, cut at a word. */
export function chaptersView(revealed: number) {
  return (DATA.chapters as any[]).map((c) => {
    const length = c.length as number;
    const shown = Math.max(0, Math.min(length, revealed - (c.start_position as number)));
    const english = String(c.english ?? "");
    let cut = shown >= length ? english.length : Math.floor((english.length * shown) / length);
    if (cut < english.length) cut = Math.max(0, english.lastIndexOf(" ", cut));
    return {
      chapter: c.chapter_num as number, start: c.start_position as number, length, revealed: shown,
      title: shown > 0 ? TITLES[c.chapter_num - 1]?.title ?? "" : "",
      text: [...(c.text as string)].slice(0, shown).join(""),
      english: english.slice(0, cut), englishHidden: english.length - cut,
    };
  });
}

/** The window's blessing slots in a chapter (ziran-mining's `blessing_slots_for_chapter`). */
const slotsForChapter = (chapter: number) => 82 - chapter;

/** Blessing slots still to come in Genesis after `revealed` characters. */
export function slotsLeft(revealed: number): number {
  let left = 0;
  for (const c of DATA.chapters as any[]) {
    const remaining = Math.max(0, Math.min(c.length, c.start_position + c.length - revealed));
    left += remaining * slotsForChapter(c.chapter_num);
  }
  return left;
}

// ---------------------------------------------------------------- the views

export class AppViews {
  private appCache: { at: number; body: any } | null = null;
  private walletCache = new Map<string, { at: number; body: any }>();
  /** 51F: on a public network a wallet's view is shared for 20 s, not 2, and its transactions
   *  come from this site's own copy (set by the server). */
  slow = false;

  constructor(
    private readonly conn: Connection,
    private readonly p: Programs,
    private readonly a: Pdas,
    private readonly store: Store,
    private readonly log: (msg: string) => void
  ) {
    this.store.exec(`
      -- Each wallet's record for a window, copied while it exists; gross/matured are
      -- worked out when the window settles (base units, text).
      CREATE TABLE IF NOT EXISTS parts (
        window INTEGER, wallet TEXT, attempts INTEGER, won INTEGER, counted INTEGER, maturation TEXT, pidx INTEGER,
        gross TEXT, matured TEXT, lottery INTEGER, PRIMARY KEY (window, wallet));
      CREATE INDEX IF NOT EXISTS parts_wallet ON parts (wallet);
      -- Each transaction's fact, copied while it exists.
      CREATE TABLE IF NOT EXISTS facts (
        window INTEGER, sig TEXT, wallet TEXT, slot INTEGER, votes INTEGER, confirmed INTEGER, resolved INTEGER, won INTEGER,
        PRIMARY KEY (window, sig));
      CREATE INDEX IF NOT EXISTS facts_wallet ON facts (wallet, window);
      -- Each settled window's books: 1 = the copied records add up to the window's totals.
      CREATE TABLE IF NOT EXISTS winfo (
        window INTEGER PRIMARY KEY, complete INTEGER, detail TEXT, roll TEXT, target INTEGER, hash_pool TEXT,
        part_pool TEXT, lottery_pool TEXT, lottery_winner TEXT);
      -- 70C: each wallet's tally records (every version keepers voted on), copied while they
      -- exist; and the list behind its confirmed one, as an indexer handed it over.
      CREATE TABLE IF NOT EXISTS tallies (
        window INTEGER, wallet TEXT, root TEXT, attempts INTEGER, first_slot INTEGER, last_slot INTEGER, votes INTEGER, confirmed INTEGER,
        PRIMARY KEY (window, wallet, root));
      CREATE INDEX IF NOT EXISTS tallies_wallet ON tallies (wallet, window);
      CREATE TABLE IF NOT EXISTS tally_lists (window INTEGER, wallet TEXT, root TEXT, entries TEXT, PRIMARY KEY (window, wallet));
      -- When the lists of a window were first and last asked for (given up on after 8 days).
      CREATE TABLE IF NOT EXISTS tally_list_tries (window INTEGER PRIMARY KEY, first_at INTEGER, last_at INTEGER);
      -- 71F: every wallet an indexer listed for a tally window - set against the confirmed
      -- ones when the window's books are closed (a wallet left without one earned nothing).
      CREATE TABLE IF NOT EXISTS tally_listed (window INTEGER, wallet TEXT, PRIMARY KEY (window, wallet));`);
  }

  /** 70A: the attempts a tally window's confirmed tallies counted, from the copied records. */
  attemptsCounted(window: number): number {
    return Number(this.store.all("SELECT COALESCE(SUM(attempts), 0) n FROM parts WHERE window = ? AND counted = 1", window)[0].n);
  }

  // ---- the indexers, for wallets' lists (70B, 70C)

  private indexers: { at: number; list: { url: string; signing: string }[] } | null = null;
  private async indexerList() {
    if (!this.indexers || Date.now() - this.indexers.at > 60_000) {
      let list: { url: string; signing: string }[] = [];
      try { list = (await indexerAddresses(this.p)).map((x) => ({ url: x.url, signing: x.signing })); } catch { /* none readable */ }
      this.indexers = { at: Date.now(), list };
    }
    return this.indexers.list;
  }

  /** Signed tallies for a window (or one wallet in it), from the first indexer that answers. */
  private async tallyAnswer(window: number, wallet?: string): Promise<SignedTally[] | null> {
    for (const ix of await this.indexerList()) {
      try { return (await readTallies(ix.url, ix.signing, window, wallet)).tallies; } catch { /* the next one */ }
    }
    return null;
  }

  /** Keeps a wallet's list if it is the one behind the tally the keepers confirmed. */
  private keepList(window: number, t: SignedTally): boolean {
    const row = this.store.all("SELECT root FROM tallies WHERE window = ? AND wallet = ? AND confirmed = 1", window, t.wallet)[0];
    if (!row || row.root !== t.root || !tallyFromList(t)) return false;
    this.store.run("INSERT OR REPLACE INTO tally_lists VALUES (?,?,?,?)", window, t.wallet, t.root, JSON.stringify(t.entries));
    return true;
  }

  /** 70C: for windows with confirmed tallies whose lists aren't kept yet, asks an indexer
   *  for the window's lists (every 20 s; 5 minutes on a public network), until all are
   *  kept or 8 days have passed (indexers keep them for 7). */
  private async saveLists() {
    const now = Date.now();
    const due = this.store.all(`SELECT DISTINCT t.window FROM tallies t
      LEFT JOIN tally_lists l ON l.window = t.window AND l.wallet = t.wallet
      LEFT JOIN tally_list_tries r ON r.window = t.window
      WHERE t.confirmed = 1 AND l.wallet IS NULL AND (r.first_at IS NULL OR r.first_at > ?) AND (r.last_at IS NULL OR r.last_at < ?)
      ORDER BY t.window DESC LIMIT 3`, now - 8 * 86_400_000, now - (this.slow ? 300_000 : 20_000));
    for (const { window } of due) {
      this.store.run(`INSERT INTO tally_list_tries VALUES (?,?,?) ON CONFLICT (window) DO UPDATE SET last_at = excluded.last_at`, window, now, now);
      const answer = await this.tallyAnswer(window);
      for (const t of answer ?? []) this.store.run("INSERT OR IGNORE INTO tally_listed VALUES (?, ?)", window, t.wallet);
      let kept = 0;
      for (const t of answer ?? []) if (this.keepList(window, t)) kept++;
      if (kept) this.log(`window ${window}: kept ${kept} wallet list(s) behind confirmed tallies`);
    }
  }

  /** 70B: the open window's transactions the indexers have seen so far, by wallet (one read
   *  of the window shared by every wallet asked about, for 10 s; 60 s on a public network). */
  private seen: { window: number; at: number; byWallet: Map<string, [string, number][]> } | null = null;
  private async seenSoFar(window: number, wallet: string): Promise<[string, number][] | null> {
    if (!this.seen || this.seen.window !== window || Date.now() - this.seen.at > (this.slow ? 60_000 : 10_000)) {
      let facts: { wallet: string; signature: string; slot: number }[] | null = null;
      for (const ix of await this.indexerList()) {
        try { facts = (await readIndexer(ix.url, ix.signing, window)).facts; break; } catch { /* the next one */ }
      }
      if (!facts) return null;
      const byWallet = new Map<string, [string, number][]>();
      for (const f of facts) byWallet.set(f.wallet, [...(byWallet.get(f.wallet) ?? []), [f.signature, f.slot]]);
      this.seen = { window, at: Date.now(), byWallet };
    }
    return (this.seen.byWallet.get(wallet) ?? []).slice().sort((x, y) => x[1] - y[1]);
  }

  /** 70B: a wallet's tally in a window counted one wallet at a time - what the indexers have
   *  seen while it is open; then its tally record(s) and the votes; then, after the roll,
   *  each counted entry's guess against the target, and whether a match has been proven. */
  private async tallyView(w: any, window: number, wallet: string, part: any) {
    const status = variant(w.status);
    if (status === "open") {
      const seen = await this.seenSoFar(window, wallet);
      return { seen: seen === null ? null : seen.map(([sig, slot]) => ({ sig, slot })), record: null, entries: null, target: null, rolled: false, matched: null, proven: false };
    }
    // Its tally records: read live, or from this site's copy on a public network (51F).
    let versions: { root: string; attempts: number; votes: number; confirmed: boolean }[];
    if (this.slow) {
      versions = (this.store.all("SELECT root, attempts, votes, confirmed FROM tallies WHERE window = ? AND wallet = ?", window, wallet) as any[])
        .map((r) => ({ root: r.root, attempts: r.attempts, votes: r.votes, confirmed: !!r.confirmed }));
    } else {
      const wbuf = Buffer.alloc(8);
      wbuf.writeBigUInt64LE(BigInt(window));
      // WalletTally: 8 (tag) + 1 (initialized) + 8 (window) + 32 (wallet) ...
      const found = await this.p.mining.account.walletTally.all([{ memcmp: { offset: 9, bytes: bs58.encode(wbuf) } }, { memcmp: { offset: 17, bytes: wallet } }]);
      versions = found.map((x: any) => ({ root: Buffer.from(x.account.root).toString("hex"), attempts: n(x.account.attempts), votes: x.account.votes.length, confirmed: !!x.account.consensusFinalized }));
      if (!versions.length) versions = (this.store.all("SELECT root, attempts, votes, confirmed FROM tallies WHERE window = ? AND wallet = ?", window, wallet) as any[])
        .map((r) => ({ root: r.root, attempts: r.attempts, votes: r.votes, confirmed: !!r.confirmed }));
    }
    const best = versions.find((v) => v.confirmed) ?? versions.slice().sort((x, y) => y.votes - x.votes)[0];
    const record = best ? { attempts: best.attempts, votes: best.votes, confirmed: best.confirmed, versions: versions.length } : null;
    // The list behind the confirmed tally: kept, or asked for now (and kept if it matches).
    let entries: [string, number][] | null = null;
    if (best?.confirmed) {
      const kept = this.store.all("SELECT root, entries FROM tally_lists WHERE window = ? AND wallet = ?", window, wallet)[0];
      if (kept && kept.root === best.root) entries = JSON.parse(kept.entries);
      else {
        // The copy of the tally records may lag: make sure the confirmed one is there to match.
        this.store.run(`INSERT INTO tallies (window, wallet, root, attempts, first_slot, last_slot, votes, confirmed) VALUES (?,?,?,?,0,0,?,1)
          ON CONFLICT (window, wallet, root) DO UPDATE SET votes = excluded.votes, confirmed = 1`, window, wallet, best.root, best.attempts, best.votes);
        const t = (await this.tallyAnswer(window, wallet))?.find((x) => x.wallet === wallet);
        if (t && this.keepList(window, t)) entries = t.entries;
      }
    }
    const rolled = !!w.rollCaptured;
    const roll = Buffer.from(w.roll);
    const target = rolled && !w.ceremonial ? parseInt(DATA.hex_mappings[TEXT[n(w.targetCharacterIndex)]] ?? "", 16) : null;
    const list = entries?.map(([sig, slot]) => {
      const guess = rolled ? outcomeNibble(Buffer.from(bs58.decode(sig)), roll) : null;
      return { sig, slot, guess, match: guess !== null && target !== null && !Number.isNaN(target) ? guess === target : null };
    }) ?? null;
    return {
      seen: null, record, entries: list, target: target !== null && !Number.isNaN(target) ? target : null, rolled,
      matched: list && rolled ? list.some((e) => e.match) : null, proven: !!part?.won,
    };
  }

  /** Copies the wallets' window records and the facts that exist right now, then closes
   *  the books of any window that has settled since. Called on every tick. */
  async record(state: any) {
    // 51F: on a public network the two whole-program searches are skipped while nothing they
    // copy can have changed - the same window, status and counts as last time - and made at
    // least every 5 minutes regardless. Wallets' records change only as facts are confirmed,
    // wallets join and windows close, which those counts show.
    const cur = state?.current;
    const mark = JSON.stringify([cur?.index, cur?.status, cur?.factsConfirmed, cur?.participants, cur?.hashWinners, cur?.blessingsUsed, state?.protocol?.windowsSettled]);
    const quiet = this.slow && mark === this.lastMark && Date.now() - this.lastSearchAt < 300_000;
    if (!quiet) await this.copyRecords();
    this.lastMark = mark;
    await this.saveLists();
    // Settled windows whose books aren't closed yet (the windows table is the results
    // view's own record of settled windows).
    const due = this.store.all(
      "SELECT w.idx FROM windows w LEFT JOIN winfo i ON i.window = w.idx WHERE w.chapter IS NOT NULL AND i.window IS NULL ORDER BY w.idx LIMIT 50"
    );
    for (const { idx } of due) await this.closeBooks(idx);
  }

  private lastMark = "";
  private lastSearchAt = 0;

  /** Copies the wallets' window records and the facts that exist right now. */
  private async copyRecords() {
    this.lastSearchAt = Date.now();
    const [parts, facts, tallies] = await Promise.all([
      this.p.mining.account.participation.all(), this.p.mining.account.miningFact.all(), this.p.mining.account.walletTally.all(),
    ]);
    for (const x of tallies) {
      const o: any = x.account;
      if (!o.initialized) continue;
      this.store.run(
        `INSERT INTO tallies (window, wallet, root, attempts, first_slot, last_slot, votes, confirmed) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT (window, wallet, root) DO UPDATE SET votes = excluded.votes, confirmed = excluded.confirmed`,
        n(o.windowIndex), o.wallet.toBase58(), Buffer.from(o.root).toString("hex"), n(o.attempts), n(o.firstSlot), n(o.lastSlot),
        o.votes.length, o.consensusFinalized ? 1 : 0
      );
    }
    for (const x of parts) {
      const o: any = x.account;
      this.store.run(
        `INSERT INTO parts (window, wallet, attempts, won, counted, maturation, pidx) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT (window, wallet) DO UPDATE SET attempts = excluded.attempts, won = excluded.won, counted = excluded.counted,
           maturation = excluded.maturation, pidx = excluded.pidx`,
        n(o.windowIndex), o.wallet.toBase58(), n(o.attempts), o.won ? 1 : 0, o.counted ? 1 : 0, s(o.maturation), n(o.participantIndex)
      );
    }
    for (const x of facts) {
      const o: any = x.account;
      if (!o.initialized) continue;
      this.store.run(
        `INSERT INTO facts (window, sig, wallet, slot, votes, confirmed, resolved, won) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT (window, sig) DO UPDATE SET votes = excluded.votes, confirmed = excluded.confirmed, resolved = excluded.resolved, won = excluded.won`,
        n(o.windowIndex), bs58.encode(Buffer.from(o.txSignature)), o.wallet.toBase58(), n(o.landingSlot), o.votes.length,
        o.consensusFinalized ? 1 : 0, o.outcomeResolved ? 1 : 0, o.won ? 1 : 0
      );
    }
  }

  /** Works out every counted wallet's reward for a settled window and checks the books. */
  private async closeBooks(idx: number) {
    const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(idx));
    if (!w || variant(w.status) !== "settled") return;
    const pools: WindowPools = {
      hashPool: big(w.hashPool), participationPool: big(w.participationPool), lotteryPool: big(w.lotteryPool),
      totalScore: big(w.totalScore), hashWinners: n(w.hashWinners), lotteryWinnerIndex: n(w.lotteryWinnerIndex),
    };
    const rows = this.store.all("SELECT * FROM parts WHERE window = ?", idx);
    let paid = BigInt(0), counted = 0, winners = 0, attempts = 0, lotteryWinner = "";
    for (const r of rows) {
      if (!r.counted) {
        this.store.run("UPDATE parts SET gross = '0', matured = '0', lottery = 0 WHERE window = ? AND wallet = ?", idx, r.wallet);
        continue;
      }
      const reward = rewardOf(pools, { attempts: r.attempts, won: !!r.won, participantIndex: r.pidx, maturation: BigInt(r.maturation) });
      this.store.run("UPDATE parts SET gross = ?, matured = ?, lottery = ? WHERE window = ? AND wallet = ?",
        reward.gross.toString(), reward.matured.toString(), reward.lottery ? 1 : 0, idx, r.wallet);
      paid += reward.gross;
      counted++;
      winners += r.won ? 1 : 0;
      attempts += r.attempts;
      if (reward.lottery) lotteryWinner = r.wallet;
    }
    // The books: the same totals the window's own account holds. The rewards must add up
    // to the three pools less rounding (under one base unit a wallet).
    const due = pools.hashPool + pools.participationPool + pools.lotteryPool;
    const problems: string[] = [];
    if (counted !== n(w.participants)) problems.push(`${counted} wallets recorded, the window counted ${n(w.participants)}`);
    if (winners !== n(w.hashWinners)) problems.push(`${winners} hash winners recorded, the window counted ${n(w.hashWinners)}`);
    if (w.tallies) {
      // 70A: a tally window keeps no attempt total; its total score is what the program
      // keeps instead - every counted wallet's attempts^0.7, less the hash winners'.
      let score = BigInt(0);
      for (const r of rows) if (r.counted && !r.won) score += participationScore(r.attempts);
      if (score !== big(w.totalScore)) problems.push(`the wallets' scores add up to ${score}, the window's total score is ${s(w.totalScore)}`);
      // 71F: wallets an indexer listed that have no confirmed tally - left uncounted.
      const missed = Number(this.store.all(`SELECT COUNT(*) n FROM tally_listed l LEFT JOIN parts p ON p.window = l.window AND p.wallet = l.wallet AND p.counted = 1
        WHERE l.window = ? AND p.wallet IS NULL`, idx)[0].n);
      this.store.run("UPDATE windows SET facts = ?, missed = ? WHERE idx = ?", attempts, missed, idx);
      if (missed) this.log(`window ${idx}: ${missed} wallet(s) an indexer listed had no confirmed tally - left uncounted (71F)`);
    } else if (attempts !== n(w.factsConfirmed)) problems.push(`${attempts} attempts recorded, the window confirmed ${n(w.factsConfirmed)}`);
    if (paid > due || due - paid > BigInt(counted + 1)) problems.push(`rewards add up to ${paid}, the window's pools to ${due}`);
    const ci = n(w.targetCharacterIndex);
    this.store.run("INSERT OR REPLACE INTO winfo VALUES (?,?,?,?,?,?,?,?,?)", idx, problems.length ? 0 : 1, problems.join("; "),
      Buffer.from(w.roll).toString("hex"), w.ceremonial ? null : parseInt(DATA.hex_mappings[TEXT[ci]] ?? "0", 16),
      s(w.hashPool), s(w.participationPool), s(w.lotteryPool), lotteryWinner);
    if (problems.length) this.log(`window ${idx}: the wallets' records don't add up (${problems.join("; ")}) - shown as incomplete`);
  }

  // ---- /api/app

  async app(state: any) {
    // Shared for 10 s; for 2 minutes on a public network (51F) - it changes slowly there.
    if (this.appCache && Date.now() - this.appCache.at < (this.slow ? 120_000 : 10_000)) return this.appCache.body;
    const g: any = await this.p.mining.account.genesisRecord.fetchNullable(this.a.genesis);
    const windowSecs = state.build.windowSecs as number;
    const pace = paceOf(windowSecs);
    const daySecs = 86_400 / pace;
    const now = state.now as number;
    const constants = {
      pace, daySecs,
      rewardPerCharacter: g ? (big(g.totalSupplyUnits) / BigInt(n(g.totalCharacters))).toString() : "18910741301059",
      splitBps: g ? { treasury: g.rewardSplitBps[0], hash: g.rewardSplitBps[1], participation: g.rewardSplitBps[2], lottery: g.rewardSplitBps[3] }
        : { treasury: 1000, hash: 5400, participation: 3150, lottery: 450 },
      blessingLamports: s(g?.blessingCostLamports ?? 100_000_000), maxBlessedWallets: n(g?.maxBlessedWallets ?? 215_859),
      maturation: this.maturationRules(g),
      oddsDenominator: n(g?.miningOddsDenominator ?? 16), maxAttemptsPerWindow: n(g?.maxAttemptsPerWindow ?? 50), windowSecs, meditationSecs: state.build.meditationSecs,
      totalCharacters: TEXT.length, totalChapters: 81, burnFloor: s(g?.burnFloorUnits ?? "10000000000000000"),
      governance: governanceRules(windowSecs, !!state.build.testTiming),
    };

    // Everyone blessed, and what each holds.
    const blessings = (await this.p.mining.account.blessingRecord.all()).map((x: any) => x.account);
    const held = await this.ziranByOwner();
    const balances = blessings.map((b: any) => held.get(b.wallet.toBase58()) ?? BigInt(0)).sort((x: bigint, y: bigint) => (x < y ? -1 : x > y ? 1 : 0));
    const ziran = (x: bigint) => Number(x) / 1e9;
    const total = balances.reduce((x: bigint, y: bigint) => x + y, BigInt(0));
    const count = balances.length;
    // Gini coefficient over the blessed wallets' balances (0 = even, 1 = one holder).
    let weighted = 0;
    balances.forEach((b: bigint, i: number) => { weighted += (i + 1) * ziran(b); });
    const gini = count > 0 && total > BigInt(0) ? (2 * weighted) / (count * ziran(total)) - (count + 1) / count : null;
    const holders = {
      wallets: count,
      tiers: { t1000: balances.filter((b: bigint) => ziran(b) >= 1000).length, t100: balances.filter((b: bigint) => ziran(b) >= 100).length,
        t10: balances.filter((b: bigint) => ziran(b) >= 10).length, any: balances.filter((b: bigint) => b > BigInt(0)).length },
      top: count ? ziran(balances[count - 1]) : 0, average: count ? ziran(total) / count : 0,
      median: count ? ziran(balances[Math.floor((count - 1) / 2)]) : 0, gini, total: total.toString(),
    };

    // Periods, from the settled windows the server has recorded (plus the open one).
    const period = (sinceSecs: number | null) => {
      const since = sinceSecs === null ? null : now - sinceSecs;
      const wins = this.store.all(`SELECT idx, hash_winners, blessings, blessing_slots FROM windows WHERE chapter IS NOT NULL AND ceremonial = 0 ${since === null ? "" : "AND closed_at >= ?"}`, ...(since === null ? [] : [since]));
      if (wins.length === 0) return { windows: 0, participating: 0, hashWinners: 0, attempts: 0, avgAttempts: null, newBlessings: 0, slots: 0 };
      const lo = wins[0].idx, hi = wins[wins.length - 1].idx;
      const p = this.store.all("SELECT COUNT(DISTINCT wallet) wallets, COUNT(*) rows, SUM(attempts) attempts FROM parts WHERE counted = 1 AND window BETWEEN ? AND ?", lo, hi)[0];
      return {
        windows: wins.length, participating: p.wallets ?? 0, hashWinners: wins.reduce((x: number, w: any) => x + w.hash_winners, 0),
        attempts: p.attempts ?? 0, avgAttempts: p.rows ? (p.attempts ?? 0) / p.rows : null, newBlessings: wins.reduce((x: number, w: any) => x + w.blessings, 0),
        slots: wins.reduce((x: number, w: any) => x + w.blessing_slots, 0),
      };
    };
    const cur = state.current;
    const liveNow = cur && cur.status !== "settled"
      ? this.store.all("SELECT COUNT(*) rows, SUM(attempts) attempts FROM parts WHERE counted = 1 AND window = ?", cur.index)[0] : null;
    const all = period(null);
    // How hard wallets mine: each wallet's attempts in each window it took part in.
    const d = this.store.all(`SELECT SUM(attempts <= 5) casual, SUM(attempts BETWEEN 6 AND 30) active, SUM(attempts > 30) intense, COUNT(*) rows,
      SUM(attempts) attempts, SUM(won) wins, SUM(lottery) lotteries FROM parts WHERE counted = 1`)[0];
    const incomplete = this.store.all("SELECT COUNT(*) c FROM winfo WHERE complete = 0")[0].c;
    // ZIRAN the miners received for each SOL they gave the protocol (gifts and accelerations).
    const received = this.store.all("SELECT matured FROM parts WHERE counted = 1 AND matured IS NOT NULL").reduce((x: bigint, r: any) => x + BigInt(r.matured), BigInt(0));
    const given = BigInt(state.protocol.blessingSol) + BigInt(state.protocol.accelerationSol);
    const sinceBlessing = blessings.map((b: any) => now - n(b.blessedAt));
    const community = {
      blessed: blessings.length,
      activeWeek: blessings.filter((b: any) => n(b.lastMinedAt) > 0 && now - n(b.lastMinedAt) <= 7 * daySecs).length,
      avgSecsSinceBlessing: sinceBlessing.length ? sinceBlessing.reduce((x: number, y: number) => x + y, 0) / sinceBlessing.length : null,
      accelerations: blessings.reduce((x: number, b: any) => x + n(b.accelerations), 0),
      periods: {
        window: cur ? { windows: 1, participating: cur.participants, hashWinners: cur.status === "open" ? null : cur.hashWinners,
          attempts: cur.attemptsCounted ?? cur.factsConfirmed, avgAttempts: liveNow?.rows ? (liveNow.attempts ?? 0) / liveNow.rows : null,
          newBlessings: cur.blessingsUsed, slots: cur.blessingSlots } : null,
        day: period(daySecs), week: period(7 * daySecs), month: period(30 * daySecs),
      },
      demographics: d.rows ? { casual: d.casual / d.rows, active: d.active / d.rows, intense: d.intense / d.rows, walletWindows: d.rows } : null,
      lifetime: { attempts: d.attempts ?? 0, hashWins: d.wins ?? 0, lotteries: d.lotteries ?? 0, windows: all.windows },
      slots: { offered: all.slots, used: all.newBlessings, left: slotsLeft(state.protocol.charactersRevealed) },
      holders, incompleteWindows: incomplete,
      ziranReceived: received.toString(), ziranPerSolGiven: given > BigInt(0) ? Number(received) / Number(given) : null,
    };
    // Chapter pace: how long each finished chapter took (first window opened to last closed).
    const ch = this.store.all("SELECT chapter, MIN(opened_at) a, MAX(closed_at) b, COUNT(*) c FROM windows WHERE chapter IS NOT NULL AND ceremonial = 0 GROUP BY chapter ORDER BY chapter");
    const done = ch.filter((c: any) => c.c === (DATA.chapters[c.chapter - 1]?.length ?? -1)).map((c: any) => ({ chapter: c.chapter, secs: c.b - c.a }));
    const chapters = {
      finished: done.length, avgSecs: done.length ? done.reduce((x: number, c: any) => x + c.secs, 0) / done.length : null,
      fastest: done.length ? done.reduce((x: any, c: any) => (c.secs < x.secs ? c : x)) : null,
      slowest: done.length ? done.reduce((x: any, c: any) => (c.secs > x.secs ? c : x)) : null,
    };
    const body = { constants, community, chapters };
    this.appCache = { at: Date.now(), body };
    return body;
  }

  private maturationRules(g: any) {
    return {
      start: s(g?.maturationStart ?? 500_000_000), one: s(g?.maturationOne ?? 1_000_000_000), periodSecs: n(g?.maturationPeriodSecs ?? 70 * 86_400),
      bonus: s(g?.accelerationBonus ?? 50_000_000), baseCostLamports: s(g?.accelerationBaseCostLamports ?? 100_000_000),
      // 40B: each acceleration costs stepNum / stepDen times the one before (3 / 2).
      stepNum: s(g?.accelerationCostStepNumerator ?? 3), stepDen: s(g?.accelerationCostStepDenominator ?? 2),
      max: n(g?.maxAccelerations ?? 7), cooldownSecs: n(g?.accelerationCooldownSecs ?? 3 * 86_400),
    };
  }

  /** ZIRAN held, by owner: every ZIRAN token account (owner and amount only). */
  private async ziranByOwner(): Promise<Map<string, bigint>> {
    const accts = await this.conn.getProgramAccounts(TOKEN_PROGRAM_ID, {
      commitment: "confirmed", dataSlice: { offset: 32, length: 40 },
      filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: this.a.ziranMint.toBase58() } }],
    });
    const out = new Map<string, bigint>();
    for (const x of accts) {
      const owner = new PublicKey(x.account.data.subarray(0, 32)).toBase58();
      out.set(owner, (out.get(owner) ?? BigInt(0)) + x.account.data.readBigUInt64LE(32));
    }
    return out;
  }

  // ---- /api/wallet

  /** A token account's balance, or null if the account doesn't exist. */
  private async tokenHeld(account: PublicKey): Promise<bigint | null> {
    const info = await this.conn.getAccountInfo(account, "confirmed");
    return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : null;
  }

  private async tokenAmount(account: PublicKey): Promise<bigint> {
    return (await this.tokenHeld(account)) ?? BigInt(0);
  }

  /** Drops what is remembered about a wallet, so its next view is read fresh (after it acted). */
  forget(address: string) {
    this.walletCache.delete(address);
  }

  async wallet(address: string, state: any) {
    let key: PublicKey;
    try {
      key = new PublicKey(address);
    } catch {
      return null;
    }
    const id = key.toBase58();
    const cached = this.walletCache.get(id);
    if (cached && Date.now() - cached.at < (this.slow ? 20_000 : 2000)) return cached.body;
    if (this.walletCache.size > 200) this.walletCache.clear();
    const now = state.now as number;
    const ata = (mint: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner: key });
    const tr: any = await this.p.treasury.account.treasury.fetchNullable(this.a.treasury);
    const g: any = await this.p.mining.account.genesisRecord.fetchNullable(this.a.genesis);
    const rules = this.maturationRules(g);
    const gov = governanceRules(state.build.windowSecs, !!state.build.testTiming);

    const [sol, ziranHeld, usdcHeld, wsol, b] = await Promise.all([
      this.conn.getBalance(key, "confirmed"), this.tokenHeld(this.a.ziranAccountOf(key)),
      tr?.usdcMint ? this.tokenHeld(ata(tr.usdcMint)) : Promise.resolve(null), this.tokenAmount(ata(NATIVE_MINT)),
      this.p.mining.account.blessingRecord.fetchNullable(this.a.blessing(key)) as Promise<any>,
    ]);

    const ziran = ziranHeld ?? BigInt(0), usdc = usdcHeld ?? BigInt(0);
    // Liquidity positions: the wallet's share of each pool, and what it would get back.
    const lp: any[] = [];
    // Whether the wallet has an account for each pool's LP units yet (opening one costs a refundable deposit).
    const lpAccounts: Record<string, boolean> = {};
    for (const [name, quote, decimals] of [["ZIRAN/SOL", NATIVE_MINT, 9], ["ZIRAN/USDC", tr?.usdcMint, 6]] as const) {
      if (!quote) continue;
      const pool = this.a.pool(quote);
      const po: any = await this.p.amm.account.pool.fetchNullable(pool);
      if (!po) continue;
      const lpHeld = await this.tokenHeld(ata(po.lpMint));
      lpAccounts[name] = lpHeld !== null;
      const units = lpHeld ?? BigInt(0);
      const supply = big(po.lpSupply);
      if (units === BigInt(0) || supply === BigInt(0)) continue;
      lp.push({ pool: name, quoteDecimals: decimals, lp: units.toString(), lpSupply: supply.toString(),
        ziran: ((big(po.ziranReserve) * units) / supply).toString(), quote: ((big(po.quoteReserve) * units) / supply).toString() });
    }

    let blessing: any = null;
    if (b) {
      const m = { start: BigInt(rules.start), one: BigInt(rules.one), periodSecs: rules.periodSecs, bonus: BigInt(rules.bonus), max: rules.max };
      const acc = n(b.accelerations), blessedAt = n(b.blessedAt), lastAcc = n(b.lastAccelerationAt);
      const mat = maturationAt(m, blessedAt, now, acc);
      // The next acceleration: none left, already fully matured, or its cost and when it's allowed.
      const full = mat >= m.one;
      // Fully matured (without further accelerations) when the natural curve fills the rest.
      const missing = m.one - m.start - m.bonus * BigInt(Math.min(acc, m.max));
      const fullAt = missing <= BigInt(0) ? blessedAt : blessedAt + Number((missing * BigInt(rules.periodSecs) + (m.one - m.start) - BigInt(1)) / (m.one - m.start));
      // 40A: acceleration number done + 1 costs base x num^done / den^done, as ziran-mining's step_cost works it out.
      const stepCost = (done: number) => accelerationStepCost(rules, done);
      // SOL given to the protocol: the blessing gift and each acceleration.
      let given = big(g?.blessingCostLamports ?? 100_000_000);
      for (let k = 0; k < Math.min(acc, rules.max); k++) given += stepCost(k);
      blessing = {
        blessedAt, blessedAtSlot: n(b.blessedAtSlot), blessedInWindow: n(b.blessedInWindow), accelerations: acc, lastAccelerationAt: lastAcc, lastMinedAt: n(b.lastMinedAt),
        maturation: Number(mat) / Number(m.one), fullyMaturedAt: fullAt,
        nextAcceleration: acc >= rules.max ? { available: false, why: "all used" } : full ? { available: false, why: "fully matured" }
          : { available: acc === 0 || now >= lastAcc + rules.cooldownSecs, at: acc === 0 ? now : lastAcc + rules.cooldownSecs,
              costLamports: stepCost(acc).toString(), ...(acc + 1 < rules.max ? { afterLamports: stepCost(acc + 1).toString() } : {}) },
        solGiven: given.toString(), voteWeight: voteWeight(gov, blessedAt, n(b.lastMinedAt), now),
      };
    }

    // How the wallet voted on each proposal still being voted on (its vote receipt exists
    // until the keepers close it after voting ends).
    // The wallet's own open proposal, if it has one (a wallet may have one at a time).
    const marker: any = await this.p.governance.account.proposerState.fetchNullable(
      PublicKey.findProgramAddressSync([Buffer.from("proposer"), key.toBuffer()], this.p.governance.programId)[0]);
    const openProposal = marker ? n(marker.openProposal) : 0;
    const votes: Record<string, { support: boolean; weight: number }> = {};
    const open = ((state.proposals ?? []) as any[]).filter((x) => x.status === "voting");
    if (open.length) {
      const id64 = (i: number) => { const buf = Buffer.alloc(8); buf.writeBigUInt64LE(BigInt(i)); return buf; };
      const receipts = open.map((x) => PublicKey.findProgramAddressSync([Buffer.from("vote"), id64(x.id), key.toBuffer()], this.p.governance.programId)[0]);
      const found: any[] = await this.p.governance.account.voteRecord.fetchMultiple(receipts);
      found.forEach((r, i) => { if (r) votes[String(open[i].id)] = { support: !!r.support, weight: n(r.weight) }; });
    }

    // This window (or the last one opened, until it's paid out): the wallet's record and
    // its transactions, straight from the chain.
    let current: any = null;
    const cur = state.current;
    if (cur) {
      const part: any = await this.p.mining.account.participation.fetchNullable(this.a.participation(cur.index, key));
      const w: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(cur.index));
      const committee = w ? (w.rotationDrawn ? n(w.rotationLen) : n(w.inheritedLen)) : 0;
      // 70B: a window counted one wallet at a time has no facts - its tally instead.
      const tally = w?.tallies ? await this.tallyView(w, cur.index, id, part) : null;
      const wbuf = Buffer.alloc(8);
      wbuf.writeBigUInt64LE(BigInt(cur.index));
      // MiningFact: 8 (tag) + 1 (initialized) + 8 (window) + 32 (wallet) ...
      // On a public network (51F) from this site's own copy, made every reading cycle - not a
      // whole-program search for every look at a wallet.
      const facts = tally ? [] : this.slow
        ? (this.store.all("SELECT sig, slot, votes, confirmed, resolved, won FROM facts WHERE window = ? AND wallet = ?", cur.index, id) as any[]).map((r) => ({ stored: r }))
        : await this.p.mining.account.miningFact.all([
          { memcmp: { offset: 9, bytes: bs58.encode(wbuf) } }, { memcmp: { offset: 17, bytes: id } },
        ]);
      const recorded = this.store.all("SELECT attempts, won, counted, gross, matured, lottery FROM parts WHERE window = ? AND wallet = ?", cur.index, id)[0];
      current = {
        window: cur.index, status: cur.status,
        attempts: part ? n(part.attempts) : recorded?.attempts ?? 0, counted: part ? !!part.counted : !!recorded?.counted,
        won: cur.status === "open" ? null : part ? !!part.won : recorded ? !!recorded.won : null,
        votesNeeded: Math.ceil((committee * 2) / 3), committee,
        facts: facts.map((x: any) => x.stored ? {
          sig: x.stored.sig, slot: x.stored.slot, votes: x.stored.votes,
          confirmed: !!x.stored.confirmed, resolved: !!x.stored.resolved, won: x.stored.resolved ? !!x.stored.won : null,
        } : {
          sig: bs58.encode(Buffer.from(x.account.txSignature)), slot: n(x.account.landingSlot), votes: x.account.votes.length,
          confirmed: !!x.account.consensusFinalized, resolved: !!x.account.outcomeResolved, won: x.account.outcomeResolved ? !!x.account.won : null,
        }).sort((x: any, y: any) => y.slot - x.slot).slice(0, 50),
        factCount: facts.length,
        counting: tally ? "wallet" : "transaction", tally,
        previous: null as any,
      };
      // 70B: the next window opens the moment one closes, so a window counted one wallet at a
      // time is voted, rolled and proven while the next one is open: shown beside it until it
      // settles.
      if (cur.status === "open" && cur.index > 0) {
        const pw: any = await this.p.mining.account.miningWindow.fetchNullable(this.a.window(cur.index - 1));
        if (pw?.tallies && variant(pw.status) !== "settled") {
          const pp: any = await this.p.mining.account.participation.fetchNullable(this.a.participation(cur.index - 1, key));
          const pc = pw.rotationDrawn ? n(pw.rotationLen) : n(pw.inheritedLen);
          current.previous = {
            window: cur.index - 1, status: variant(pw.status), attempts: pp ? n(pp.attempts) : 0, committee: pc, votesNeeded: Math.ceil((pc * 2) / 3),
            // 72A, 72H: its own reporting deadline (longer with more wallets blessed); null for a
            // window closed before 72 kept it.
            deadlineSlot: n(pw.reportingDeadlineSlot ?? 0) || null,
            graceSlots: n(pw.reportingDeadlineSlot ?? 0) ? n(pw.reportingDeadlineSlot) - n(pw.closedAtSlot) : null,
            tally: await this.tallyView(pw, cur.index - 1, id, pp),
          };
        }
      }
    }

    // History: every settled window the wallet was counted in.
    const t = this.store.all(`SELECT COUNT(*) windows, SUM(attempts) attempts, SUM(won) wins, SUM(lottery) lotteries FROM parts p
      JOIN winfo i ON i.window = p.window WHERE p.wallet = ? AND p.counted = 1`, id)[0];
    const sums = this.store.all("SELECT gross, matured FROM parts WHERE wallet = ? AND counted = 1 AND gross IS NOT NULL", id);
    const gross = sums.reduce((x: bigint, r: any) => x + BigInt(r.gross), BigInt(0));
    const matured = sums.reduce((x: bigint, r: any) => x + BigInt(r.matured), BigInt(0));
    const recent = this.store.all(`SELECT p.window, p.attempts, p.won, p.lottery, p.maturation, p.gross, p.matured, w.character, w.chapter, w.closed_at,
      w.participants, w.hash_winners, i.complete FROM parts p JOIN windows w ON w.idx = p.window JOIN winfo i ON i.window = p.window
      WHERE p.wallet = ? AND p.counted = 1 ORDER BY p.window DESC LIMIT 30`, id);
    // Its transactions in the latest settled window it mined in, each with its guess.
    let lastFacts: any = null;
    if (recent.length > 0) {
      const info = this.store.all("SELECT roll, target FROM winfo WHERE window = ?", recent[0].window)[0];
      const roll = Buffer.from(info?.roll ?? "", "hex");
      const byWallet = !!this.store.all("SELECT tallies FROM windows WHERE idx = ?", recent[0].window)[0]?.tallies;
      if (byWallet) {
        // 70C: the list behind the wallet's confirmed tally, as this site kept it - every entry
        // counted, each with its guess. Without a kept list, only the count is known.
        const kept = this.store.all("SELECT entries FROM tally_lists WHERE window = ? AND wallet = ?", recent[0].window, id)[0];
        const entries: [string, number][] = kept ? JSON.parse(kept.entries) : [];
        lastFacts = {
          window: recent[0].window, character: recent[0].character, target: info?.target ?? null, counting: "wallet", listKept: !!kept, proven: !!recent[0].won,
          facts: entries.slice().sort((x, y) => y[1] - x[1]).map(([sig, slot]) => {
            const guess = roll.length === 32 ? outcomeNibble(Buffer.from(bs58.decode(sig)), roll) : null;
            return { sig, slot, confirmed: true, won: guess !== null && info?.target !== null && info?.target !== undefined ? guess === info.target : null, guess };
          }),
        };
      } else {
        const rows = this.store.all("SELECT sig, slot, confirmed, resolved, won FROM facts WHERE window = ? AND wallet = ? ORDER BY slot DESC LIMIT 50", recent[0].window, id);
        lastFacts = {
          window: recent[0].window, character: recent[0].character, target: info?.target ?? null, counting: "transaction",
          facts: rows.map((r: any) => ({ sig: r.sig, slot: r.slot, confirmed: !!r.confirmed, won: r.resolved ? !!r.won : null,
            guess: r.resolved && roll.length === 32 ? outcomeNibble(Buffer.from(bs58.decode(r.sig)), roll) : null })),
        };
      }
    }
    // Rank among everyone who has mined, by ZIRAN received.
    const ranks = this.store.all("SELECT wallet, gross IS NOT NULL ok, matured FROM parts WHERE counted = 1 AND gross IS NOT NULL");
    const byWallet = new Map<string, bigint>();
    for (const r of ranks) byWallet.set(r.wallet, (byWallet.get(r.wallet) ?? BigInt(0)) + BigInt(r.matured));
    const rank = byWallet.has(id) ? [...byWallet.values()].filter((v) => v > matured).length + 1 : null;

    const body = {
      address: id, sol: sol.toString(), wrappedSol: wsol.toString(), ziran: ziran.toString(), usdc: usdc.toString(),
      // Whether the wallet has an account for each token yet (opening one costs a refundable deposit).
      hasZiranAccount: ziranHeld !== null, hasUsdcAccount: usdcHeld !== null, lpAccounts, lp, votes, openProposal, blessing, current,
      totals: { windows: t.windows ?? 0, attempts: t.attempts ?? 0, hashWinWindows: t.wins ?? 0, lotteryWins: t.lotteries ?? 0,
        gross: gross.toString(), matured: matured.toString(), rank, miners: byWallet.size },
      recent: recent.map((r: any) => ({ window: r.window, chapter: r.chapter, character: r.character, closedAt: r.closed_at, attempts: r.attempts,
        won: !!r.won, lottery: !!r.lottery, maturation: Number(r.maturation) / 1e9, gross: r.gross, matured: r.matured,
        participants: r.participants, hashWinners: r.hash_winners, complete: !!r.complete })),
      lastFacts,
    };
    this.walletCache.set(id, { at: Date.now(), body });
    return body;
  }

  // ---- /api/wallets

  /** Wallets to pick from. During a simulation: its users, by type (address only - the
   *  simulator's database also holds their keys, which are never read here). */
  async wallets() {
    const f = path.join(homeDir(), "sim", "sim.sqlite");
    if (fs.existsSync(f)) {
      try {
        const db = new Database(f, { readonly: true, fileMustExist: true });
        try {
          const users = db.prepare("SELECT id, type, pubkey, blessed_window FROM users WHERE pubkey IS NOT NULL ORDER BY id LIMIT 2000").all() as any[];
          if (users.length > 0) {
            return { source: "simulation", wallets: users.map((u) => ({ address: u.pubkey, label: `${u.type} #${u.id}`, type: u.type, blessed: u.blessed_window !== null && u.blessed_window !== undefined })) };
          }
        } finally {
          db.close();
        }
      } catch {
        /* no readable simulation: fall through to the chain */
      }
    }
    const blessings = await this.p.mining.account.blessingRecord.all();
    return {
      source: "chain",
      wallets: blessings.map((x: any) => x.account).sort((x: any, y: any) => n(x.blessedAt) - n(y.blessedAt)).slice(0, 2000)
        .map((b: any, i: number) => ({ address: b.wallet.toBase58(), label: `blessed wallet ${i + 1}`, type: "blessed", blessed: true })),
    };
  }
}
