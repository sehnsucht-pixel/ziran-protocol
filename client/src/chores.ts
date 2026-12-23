// The chores (77M, 85A-85B, 83D, 102A, 106D, 107A-107L): open each window and each draw with
// NFT slots as it starts, close windows and draws as they end, capture their rolls, count
// burns, and settle seats left waiting. Anyone can run them; the site does for anyone who
// opts in (107A), and the command-line runner does on always-on computers (107H). Wrong is
// impossible, only late - every step is checked by the program, and a step someone else
// already did is simply refused.
//
// Taking turns (107C): a chore is done only once it has been needed for this helper's own
// wait (turns.ts), so several helpers share the work instead of racing for it.
//
// What it reads (114F): a pass reads nothing itself. It works from the shared view of the
// chain near now (view.ts) - the site's, when it runs in a page, or its own - and asks the
// chain directly only to recheck a chore that's due just before sending it (107C), and for
// the occasional scans for burns and seats left waiting.
import { nftRecordsWhere } from "./search";
import { utils } from "@coral-xyz/anchor";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { DRAWS_PER_WINDOW, LEGACY_PACE, NO_WINDOW } from "./constants";
import type { WindowEntry } from "./accounts";
import { errorName } from "./errors";
import { clockAt, drawIndex, drawTimes, windowEnd, windowStart } from "./schedule";
import { readEntries } from "./community";
import { SETTLE_AFTER_WINDOWS, TURN_MS, turnDelayMs } from "./turns";
import { ChainView } from "./view";
import { Ziran } from "./ziran";

/** Refusals that only mean someone else got there first, or it isn't time yet. */
const HARMLESS = new Set([
  "WindowAlreadyOpen",
  "DrawAlreadyOpen",
  "DrawOver",
  "DrawNotStarted",
  "WindowAlreadyClosed",
  "DrawAlreadyClosed",
  "RollAlreadyCaptured",
  "RollNotYet",
  "WindowNotStarted",
  "WindowNotOver",
  "DrawNotOver",
  "WindowNotClosed",
  "WrongDraw",
  "NftBurned",
  "SeatStillOpen",
  // Another helper settled it first (107C, 107E).
  "AlreadySettled",
]);

/** Where an NFT record keeps its seat's window and its `settled` flag (state.rs: the
 *  record's fields in order after Anchor's 8-byte name; checked against a decoded record in
 *  tests/ziran/helpers-chores.ts). */
export const SEAT_WINDOW_OFFSET = 99;
export const SEAT_SETTLED_OFFSET = 207;
/** How many windows back helpers look for seats left waiting (107E). */
export const SETTLE_LOOKBACK = 8;

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

export interface ChoreOptions {
  /** The longest this helper waits for its turn (107C); 0 does every chore at once (tests). */
  turnMs?: number;
  /** Settle other people's seats left waiting (107E). */
  settleOthers?: boolean;
  /** The shared view to read from (the site's); the runner makes its own if not given. */
  view?: ChainView;
  /** Only opens, closes and rolls (169C), for a public node: no looks for burns or seats, which
   *  need searches it refuses, and sends confirmed by asking, not over a websocket. */
  basics?: boolean;
}

/** The fewest seconds between scans for burns and for seats left waiting (114F), outside
 *  test builds; a test build scans on the pass count alone, as before. */
export const BURN_SCAN_SECS = 120;
export const SEAT_SCAN_SECS = 300;

/** One chore this runner has done (or tried), for the site's count and the logs; `why` is
 *  the program's refusal. */
export interface ChoreDone { name: string; at: number; ok: boolean; why?: string }

/** A roll needs the hashes of the 32 blocks from its first slot (draws.rs, ROLL_SLOTS), and
 *  the chain's record of block hashes runs to the block before the current one: so it can
 *  be captured from 33 slots after its first slot - 34 after the close, when it starts there.
 *  Trying sooner is refused (RollNotYet). */
export const ROLL_READY_SLOTS = 34;

/** Whether an account is a live SPL token account (120A): the Token program's, its size.
 *  An address someone only sent SOL to, or a closed account, isn't. */
export function isTokenAccount(a: { owner: PublicKey; data: Buffer | Uint8Array } | null | undefined): boolean {
  return !!a && a.owner.equals(TOKEN_PROGRAM_ID) && a.data.length === 165;
}

/** The pace a window's rolls - its own and its draws' - are counted at (148A): as measured
 *  when it opened, or 400 ms a slot for one opened before 148. The program's `roll_pace`. */
export function rollPace(entryPace: number): number {
  return entryPace === 0 ? LEGACY_PACE : entryPace;
}

/** Where a roll starts (120K, 148A) - the program's `constants::roll_target`: `secs` (the
 *  window's or draw's length) at `pace` (its window's, slots per 1,000 s) plus 5% after its
 *  opening, or the slot after its close if that is later. */
export function rollTarget(openedSlot: number, closedSlot: number, secs: number, pace: number): number {
  const afterClose = closedSlot + 1;
  if (openedSlot === 0) return afterClose;
  const offset = Math.floor((secs * rollPace(pace) * 105) / 100_000);
  return Math.max(openedSlot + offset, afterClose);
}

/** Whether a closed window's or draw's roll can be captured at `slot` (120K); `pace` is its
 *  window entry's (148A). */
export function rollReady(slot: number, openedSlot: number, closedSlot: number, secs: number, pace: number): boolean {
  return closedSlot !== 0 && slot >= rollTarget(openedSlot, closedSlot, secs, pace) + ROLL_READY_SLOTS - 1;
}

/** A helper opens a draw at a never-used record position (paying its rent, once for the
 *  protocol's life) only if this much would still be left for fees afterwards. */
export const RENT_RESERVE_LAMPORTS = 2_000_000;
/** A chore that failed for a real reason (not "someone did it first") waits this long. */
export const RETRY_AFTER_MS = 30_000;

/** A window or draw is opened this long after it starts, and closed this long after it ends,
 *  by the chores' clock (120L, C-01): a block's time can trail that clock by a second, and the
 *  program would refuse it as early. */
export const OPEN_MARGIN_SECS = 2;

/** A refusal, short enough for a log line. */
export function shortReason(e: unknown): string {
  const n = errorName(e);
  if (/insufficient lamports|insufficient funds|Attempt to debit/i.test(n)) return "not enough SOL";
  return n.length > 80 ? n.slice(0, 80) + "…" : n;
}

/** NFT records whose seat is in window `w` and not yet paid (107E, 107I). */
export async function unsettledSeatsIn(z: Ziran, w: number): Promise<{ number: number; holder: PublicKey; proofs: number }[]> {
  const rows: { account: any }[] = await nftRecordsWhere(z, [
    { memcmp: { offset: SEAT_WINDOW_OFFSET, bytes: utils.bytes.bs58.encode(u32(w)) } },
    { memcmp: { offset: SEAT_SETTLED_OFFSET, bytes: utils.bytes.bs58.encode(Buffer.from([0])) } },
  ]);
  return rows
    .filter((r) => r.account.seat.window === w && !r.account.seat.settled)
    .map((r) => ({ number: r.account.number, holder: r.account.seat.holder as PublicKey, proofs: r.account.seat.proofs }));
}

/** Every NFT record whose seat isn't paid yet, any window (138D): one scan. With each seat's
 *  holder, for the helpers' look for seats left waiting (152H-B). */
export async function unsettledSeatsAll(z: Ziran): Promise<{ number: number; window: number; holder: PublicKey }[]> {
  const rows: { account: any }[] = await nftRecordsWhere(z, [
    { memcmp: { offset: SEAT_SETTLED_OFFSET, bytes: utils.bytes.bs58.encode(Buffer.from([0])) } },
  ]);
  return rows
    .filter((r) => !r.account.seat.settled && r.account.seat.window !== NO_WINDOW)
    .map((r) => ({ number: r.account.number as number, window: r.account.seat.window as number, holder: r.account.seat.holder as PublicKey }));
}

/** Unpaid seats counted by how long they've waited (107E, 138D): in the last `lookback` closed
 *  windows; of those, more than `after` windows ago; and older than the look-back. */
export function countUnpaid(seats: { window: number }[], lastClosed: number, lookback: number, after: number) {
  let waiting = 0, waitingLong = 0, older = 0;
  for (const s of seats) {
    if (s.window > lastClosed) continue; // a window still open: not waiting
    if (s.window > lastClosed - lookback) {
      waiting++;
      if (s.window <= lastClosed - after) waitingLong++;
    } else older++;
  }
  return { waiting, waitingLong, older };
}

/** A chore: its name (the same for every helper), whether it's still needed (read fresh
 *  just before sending, 107C), its instruction, and anything to tidy once it's been tried. */
interface Chore {
  name: string;
  check: () => Promise<boolean>;
  ix: () => Promise<TransactionInstruction>;
  units?: number;
  after?: () => void;
}

export class ChoreRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private passes = 0;
  /** Chores waiting for this helper's turn (107C), and those being sent now. */
  private turns = new Map<string, ReturnType<typeof setTimeout>>();
  private sending = new Set<string>();
  /** Burns found by the last scan, still to count (106D). */
  private burns = new Set<number>();
  /** Seats found waiting by the last scan, still to settle (107E). */
  private seats = new Map<number, { window: number; holder: PublicKey }>();
  readonly turnMs: number;
  readonly settleOthers: boolean;
  readonly basics: boolean;
  /** Every step taken, for tests and logs. */
  readonly done: string[] = [];
  /** Every chore sent, done or refused (107G's count). */
  readonly sent: ChoreDone[] = [];
  /** Chores another helper did before this one's turn came (107C). */
  othersFirst = 0;
  /** When a chore last failed for a real reason, so it isn't retried every pass. */
  private failedAt = new Map<string, number>();
  private drawRent: number | null = null;
  /** The view it reads from, and whether it's this runner's own (then each pass reads it fresh). */
  readonly view: ChainView;
  private ownView: boolean;
  private unwatch: () => void;
  private unfollow: (() => void) | null = null;
  private burnScanAt = 0;
  private seatScanAt = 0;
  /** Windows older than the passes reach whose unpaid seats are held up by them - not closed,
   *  or closed without their roll (139B) - as last read. */
  private stuck = new Map<number, WindowEntry>();
  private stuckScanAt = 0;
  private stuckScanning = false;

  constructor(readonly z: Ziran, readonly payer: Keypair, readonly log: (s: string) => void = () => {}, opts: ChoreOptions = {}) {
    this.turnMs = opts.turnMs ?? TURN_MS;
    this.settleOthers = opts.settleOthers ?? true;
    this.basics = opts.basics ?? false;
    this.ownView = !opts.view;
    this.view = opts.view ?? new ChainView(z);
    // Its own balance comes with every reading (for opening a never-used draw record).
    const unPayer = this.view.watch(payer.publicKey);
    // 154G: the collection rides in the shared reading too, so the look for burns asks the
    // chain nothing of its own while none can be waiting.
    const unCollection = z.addr?.collection ? this.view.watch(z.addr.collection) : () => {};
    this.unwatch = () => { unPayer(); unCollection(); };
  }

  private async step(name: string, ix: Promise<TransactionInstruction>, units?: number) {
    try {
      if (this.basics) await this.z.sendAs(this.payer, [ix], units);
      else await this.z.send([ix], [this.payer], units);
      this.done.push(name);
      this.sent.push({ name, at: Date.now(), ok: true });
      this.log(name);
    } catch (e) {
      const n = errorName(e);
      this.sent.push({ name, at: Date.now(), ok: false, why: n });
      if (!HARMLESS.has(n)) {
        this.failedAt.set(name, Date.now());
        this.log(`${name}: ${shortReason(e)}`);
      }
    }
  }

  /** Try a chore now: if `recheck`, only if it's still needed (someone may have done it). */
  private async attempt(c: Chore, recheck: boolean) {
    if (this.sending.has(c.name)) return;
    this.sending.add(c.name);
    try {
      if (recheck && !(await c.check().catch(() => true))) {
        this.othersFirst++;
        return;
      }
      await this.step(c.name, c.ix(), c.units);
    } finally {
      this.sending.delete(c.name);
      c.after?.();
    }
  }

  /** A chore that's needed: done at once if this helper's wait is 0, otherwise when its turn
   *  comes (107C) - unless a later pass finds it no longer needed first. */
  private async offer(c: Chore, seen: Set<string>) {
    seen.add(c.name);
    if (this.turns.has(c.name) || this.sending.has(c.name)) return;
    const failed = this.failedAt.get(c.name);
    if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return;
    const wait = turnDelayMs(c.name, this.payer.publicKey, this.longestTurn);
    if (wait === 0) return this.attempt(c, false);
    this.turns.set(c.name, setTimeout(() => {
      this.turns.delete(c.name);
      void this.attempt(c, true);
    }, wait));
  }

  /** Whether this helper can open the draw: a record position used before costs only the
   *  fee; a never-used one costs its rent too, paid only with RENT_RESERVE_LAMPORTS left. */
  private async canOpen(w: number, d: number): Promise<boolean> {
    const rec = this.view.drawRecord(w, d);
    if (rec === undefined ? await this.z.drawRecord(w, d) : rec) return true;
    if (this.drawRent === null) {
      const size = this.z.acct.drawRecord.size;
      this.drawRent = await this.z.conn.getMinimumBalanceForRentExemption(size);
    }
    const seen = this.view.lamports(this.payer.publicKey);
    const balance = typeof seen === "number" ? seen : await this.z.conn.getBalance(this.payer.publicKey, "confirmed");
    return balance >= this.drawRent + RENT_RESERVE_LAMPORTS;
  }

  /** Whether a scan is due (114F): at least `secs` since the last, the first after `offset`
   *  passes. The test build's one-minute windows keep the old rule, a run of 15 passes, so
   *  the tests can drive it pass by pass. */
  private scanDue(offset: number, last: number, secs: number): boolean {
    if (this.z.timing.windowSecs <= 60) return (this.passes - 1) % 15 === offset;
    return Date.now() - last >= secs * 1000 && (last !== 0 || this.passes - 1 >= offset);
  }

  /** Look for burns to count (106D); nothing read past one account when there are none. */
  private async scanBurns() {
    if (!this.scanDue(0, this.burnScanAt, BURN_SCAN_SECS)) return;
    this.burnScanAt = Date.now();
    this.burns = this.view.noBurnsWaiting?.() === true ? new Set() : new Set(await this.z.uncountedBurns());
  }

  /** Look for windows holding seats up (139B), every SEAT_SCAN_SECS: unpaid seats in a window
   *  older than the passes reach (the last three) that isn't closed, or has no roll yet. Such a
   *  seat can't be paid, so its NFT can't send proofs - however old the window. */
  private async scanStuck(oldestReached: number) {
    if (!this.scanDue(11, this.stuckScanAt, SEAT_SCAN_SECS)) return;
    this.stuckScanAt = Date.now();
    const windows = new Set((await unsettledSeatsAll(this.z)).map((s) => s.window).filter((w) => w < oldestReached));
    const next = new Map<number, WindowEntry>();
    for (const w of windows) {
      const e = await this.z.entry(w);
      if (!e.rollCaptured) next.set(w, e);
    }
    this.stuck = next;
  }

  /** Look for seats left waiting (107E) - every 15th pass, from the last few windows that
   *  closed more than SETTLE_AFTER_WINDOWS windows ago. A holder with no ZIRAN account yet
   *  is skipped: making one would cost the helper its rent. */
  private async scanSeats(lastClosed: number) {
    if (!this.settleOthers || !this.scanDue(7, this.seatScanAt, SEAT_SCAN_SECS)) return; // the 8th pass, then every 15th
    this.seatScanAt = Date.now();
    const newest = lastClosed - SETTLE_AFTER_WINDOWS;
    const found = new Map<number, { window: number; holder: PublicKey }>();
    const from = Math.max(this.z.timing.first, newest - SETTLE_LOOKBACK + 1);
    // The windows' entries in one read; only those rolled and with seats can be paid. Their
    // unpaid seats from one scan of every unpaid seat, not one scan a window (152H-B).
    const entries = newest >= from ? await readEntries(this.z, from, newest) : [];
    const payable = entries.filter((e) => e.rollCaptured && e.seats > 0).map((e) => e.window);
    if (payable.length) {
      const unpaid = await unsettledSeatsAll(this.z);
      for (const w of payable.reverse()) for (const s of unpaid) if (s.window === w) found.set(s.number, { window: w, holder: s.holder });
    }
    if (found.size) {
      const list = [...found.entries()];
      const accounts = await this.z.conn.getMultipleAccountsInfo(list.map(([, s]) => this.z.ziranAccount(s.holder)), "confirmed");
      list.forEach(([n], i) => { if (!isTokenAccount(accounts[i])) found.delete(n); });
    }
    this.seats = found;
  }

  /** One pass over the windows near now. With its own view it reads that fresh first (two
   *  calls); following a shared one (`follow`), it works from the latest reading. */
  async tick(opts: { fresh?: boolean } = {}) {
    if (this.busy) return;
    this.busy = true;
    this.passes++;
    const seen = new Set<string>();
    const z = this.z;
    const v = this.view;
    try {
      if (opts.fresh ?? this.ownView) await v.refresh();
      if (!v.snap) return;
      const t = z.timing;
      const now = v.now();
      const c = clockAt(t, now);
      if (c.kind === "countdown") return;
      const slot = v.snap.slot;
      const drawSecs = t.windowSecs / DRAWS_PER_WINDOW;
      const current = c.kind === "window" ? c.window : c.kind === "meditation" ? c.next - 1 : 5_287;
      const lastClosed = c.kind === "window" ? c.window - 1 : current;
      for (let w = Math.max(t.first, current - 2); w <= current; w++) {
        const e = v.entry(w) ?? (await z.entry(w));
        const start = windowStart(t, w)!;
        const end = windowEnd(t, w)!;
        if (e.openedSlot === 0 && now >= start + OPEN_MARGIN_SECS && now < end) {
          await this.offer({ name: `open ${w}`, check: async () => (await z.entry(w, { fresh: true })).openedSlot === 0, ix: () => z.openWindowIx(w) }, seen);
        }
        if (now >= end + OPEN_MARGIN_SECS && e.closedSlot === 0) {
          await this.offer({ name: `close ${w}`, check: async () => (await z.entry(w, { fresh: true })).closedSlot === 0, ix: () => z.closeWindowIx(w) }, seen);
        } else if (e.closedSlot !== 0 && !e.rollCaptured && rollReady(slot, e.openedSlot, e.closedSlot, t.windowSecs, e.pace)) {
          await this.offer({ name: `roll ${w}`, check: async () => !(await z.entry(w, { fresh: true })).rollCaptured, ix: () => z.captureWindowRollIx(w) }, seen);
        }
        for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
          const dt = drawTimes(t, w, d)!;
          // A running draw with slots, once its window is open (102A). The view's "not open"
          // (null) is its answer; only a draw it hasn't read (undefined) is read here (135C -
          // before, "not open" fell through to a fresh read on every pass).
          if (now >= dt.start + OPEN_MARGIN_SECS && now < dt.end && z.slotsIn(w, d) > 0 && e.openedSlot !== 0 && !(await knownOrRead(v.openDraw(w, d), () => z.openDraw(w, d))) && (await this.canOpen(w, d))) {
            await this.offer({ name: `open draw ${w}.${d}`, check: async () => !(await z.openDraw(w, d)), ix: () => z.openDrawIx(this.payer.publicKey, w, d) }, seen);
          }
          if (now < dt.end + OPEN_MARGIN_SECS) continue;
          const seenRec = v.drawRecord(w, d);
          const rec = seenRec === undefined ? await z.drawRecord(w, d) : seenRec;
          if (!rec || !rec.inUse || rec.draw.toNumber() !== drawIndex(w, d)) continue;
          const fresh = async () => {
            const r = await z.drawRecord(w, d);
            return r && r.inUse && r.draw.toNumber() === drawIndex(w, d) ? r : null;
          };
          // A window's last draw closes after the window does (85A).
          if (rec.closedSlot.toNumber() === 0 && (d + 1 < DRAWS_PER_WINDOW || e.closedSlot !== 0)) {
            await this.offer({ name: `close draw ${w}.${d}`, check: async () => (await fresh())?.closedSlot.toNumber() === 0, ix: () => z.closeDrawIx(w, d) }, seen);
          } else if (rec.closedSlot.toNumber() !== 0 && !rec.rollCaptured && rollReady(slot, rec.openedSlot.toNumber(), rec.closedSlot.toNumber(), drawSecs, e.pace)) {
            await this.offer({ name: `roll draw ${w}.${d}`, check: async () => { const r = await fresh(); return !!r && !r.rollCaptured; }, ix: () => z.captureDrawRollIx(w, d) }, seen);
          }
        }
      }
      if (this.basics) return;
      // A look that fails says so and doesn't stop the chores after it (169B).
      await this.scanBurns().catch((e) => this.log(`looking for burns: ${shortReason(e)}`));
      for (const n of [...this.burns]) {
        await this.offer({
          name: `count burn #${n}`,
          check: async () => (await z.acct.nftRecord.fetch(z.addr.nftRecord(n))).burnedAt.toNumber() === 0,
          ix: () => z.recordBurnIx(this.payer.publicKey, n),
          after: () => this.burns.delete(n),
        }, seen);
      }
      if (lastClosed >= t.first) await this.scanSeats(lastClosed).catch((e) => this.log(`looking for unpaid seats: ${shortReason(e)}`));
      // Old windows holding seats up (139B): closed, then their roll captured - which, this
      // late, marks it aged out and lets its seats be paid for participation.
      // In the background (139B): a pass never waits on the scan - found in the chain tests,
      // where waiting on it made the helpers late with their own chores. Only once there can
      // be windows older than the passes reach.
      const oldestReached = Math.max(t.first, current - 2);
      if (oldestReached > t.first && !this.stuckScanning) {
        this.stuckScanning = true;
        void this.scanStuck(oldestReached).catch((e) => this.log(`stuck windows: ${shortReason(e)}`)).finally(() => { this.stuckScanning = false; });
      }
      for (const [w, e] of [...this.stuck]) {
        if (e.closedSlot === 0) {
          await this.offer({ name: `close ${w}`, check: async () => (await z.entry(w, { fresh: true })).closedSlot === 0, ix: () => z.closeWindowIx(w), after: () => this.stuck.delete(w) }, seen);
        } else if (rollReady(slot, e.openedSlot, e.closedSlot, t.windowSecs, e.pace)) {
          await this.offer({ name: `roll ${w}`, check: async () => !(await z.entry(w, { fresh: true })).rollCaptured, ix: () => z.captureWindowRollIx(w), after: () => this.stuck.delete(w) }, seen);
        }
      }
      for (const [n, s] of [...this.seats]) {
        await this.offer({
          name: `settle #${n}`,
          // The holder's ZIRAN account is checked again just before sending (120A): the
          // program refuses a helper that would have to open it.
          check: async () => {
            const seat = (await z.acct.nftRecord.fetch(z.addr.nftRecord(n))).seat;
            if (seat.window !== s.window || seat.settled) return false;
            return isTokenAccount(await z.conn.getAccountInfo(z.ziranAccount(s.holder), "confirmed"));
          },
          ix: () => z.settleIx(this.payer.publicKey, n, s.holder),
          units: 200_000,
          after: () => this.seats.delete(n),
        }, seen);
      }
    } finally {
      // Chores no longer needed (someone else did them) are let go.
      for (const [name, timer] of [...this.turns]) {
        if (!seen.has(name)) { clearTimeout(timer); this.turns.delete(name); }
      }
      // Something is due: keep reading at the busy pace until it's done (114F).
      if (seen.size) v.hurry(5_000);
      this.busy = false;
    }
  }

  /** Run on its own: read and pass at the view's pace (114F) - every 2 s around a boundary
   *  or while a chore is due, otherwise at the idle pace. `everyMs`, if given, is a fixed
   *  pace instead (the tests' helpers). */
  start(everyMs?: number) {
    if (this.timer || this.unfollow) return;
    if (everyMs !== undefined) {
      this.timer = setInterval(() => this.tick().catch((e) => this.log(`tick: ${errorName(e)}`)), everyMs);
      return;
    }
    let stop = false;
    this.view.setWorking("chores", true);
    this.unfollow = () => { stop = true; this.view.setWorking("chores", false); };
    void (async () => {
      while (!stop) {
        await this.tick({ fresh: true }).catch((e) => this.log(`tick: ${errorName(e)}`));
        if (stop) return;
        await new Promise((r) => setTimeout(r, this.view.paceMs()));
      }
    })();
  }
  /** Run from a shared view the page keeps reading (114F): a pass on each new reading. */
  follow() {
    if (this.timer || this.unfollow) return;
    this.view.setWorking("chores", true);
    const un = this.view.subscribe(() => { void this.tick({ fresh: false }).catch((e) => this.log(`tick: ${errorName(e)}`)); });
    this.unfollow = () => { un(); this.view.setWorking("chores", false); };
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unfollow?.();
    this.unfollow = null;
    for (const t of this.turns.values()) clearTimeout(t);
    this.turns.clear();
  }
  /** Stop, and stop watching its balance in a shared view. */
  dispose() {
    this.stop();
    this.unwatch();
  }
  get running() { return this.timer !== null || this.unfollow !== null; }
  /** The longest wait for a turn: `turnMs`, but never more than a third of a draw, so a
   *  helper's turn to open a draw always comes while it's running (the test build's draws
   *  last 10 s; production's 30 minutes, where 15 s applies). */
  get longestTurn(): number {
    return Math.min(this.turnMs, Math.floor((this.z.timing.windowSecs / DRAWS_PER_WINDOW) * 1000 / 3));
  }
}

/** The view's answer when it has one - `null` included, meaning "read, and not there" - and a
 *  read from the chain only when it hasn't read it (`undefined`) (135C). */
export async function knownOrRead<T>(known: T | null | undefined, read: () => Promise<T | null>): Promise<T | null> {
  return known === undefined ? read() : known;
}
