// One shared reading of the chain near now (114F): the window entries and draw records
// around the current window, the ledger, and any accounts a page watches (a wallet's SOL
// and ZIRAN, a helper key's balance) - in two calls, however many parts of a page use them.
// The chore runner, the health check, the balances and the mining loops all read from it
// instead of each asking the chain for itself.
//
// Its pace follows the protocol's own clock. Things happen only at a window's or a draw's
// start and end, and in the minute or so after (closes, rolls, mints). A page that's only
// being looked at reads every 20 s (a minute in a hidden tab), and once just after each
// boundary. A page doing work - helping with the chores, mining, waiting on a ticket - asks
// for the busy pace: every 2 s for 75 s after each boundary. A part waiting on something
// can also ask it to hurry for a while.
import type { AccountInfo, PublicKey } from "@solana/web3.js";
import { ENTRY_SIZE, type WindowEntry, collectionCountsFrom, decodeEntry } from "./accounts";
import { DRAWS_PER_WINDOW } from "./constants";

/** Characters in the text, and so windows in Genesis. */
const TOTAL_CHARACTERS = 5_288;
import { type Timing, clockAt, drawIndex, drawTimes, retarget, slottedBetween, windowEnd, windowStart } from "./schedule";
import type { Ziran } from "./ziran";

export interface ViewOptions {
  /** Between boundaries: how long to wait between reads (default 20 s). */
  idleMs?: number;
  /** The same, while the page is hidden (default 60 s). */
  hiddenIdleMs?: number;
  /** Around boundaries, or when hurried (default 2 s). */
  busyMs?: number;
  /** How long after a boundary counts as around it (default 75 s). */
  busySecs?: number;
  /** How often the chain's clock is read again (default 10 minutes, 152H-C: it's set at the
   *  first reading, and a device's clock drifts far less than that in 10 minutes). */
  clockEveryMs?: number;
  /** Whether the page is hidden now (browsers only). */
  isHidden?: () => boolean;
  /** A sleep that keeps time in a hidden tab (the site's own, timer.ts). */
  sleep?: (ms: number) => Promise<void>;
}

/** What one reading saw. */
export interface ViewSnapshot {
  /** The slot the chain answered at. */
  slot: number;
  /** When it was read, by this device's clock (ms). */
  readAt: number;
  /** The windows read: their numbers and entries. */
  from: number;
  to: number;
  entries: Map<number, WindowEntry>;
  /** Draw records by position: decoded, or null where no record exists yet. */
  draws: Map<number, any | null>;
  ledger: any | null;
  /** Watched accounts by address. */
  accounts: Map<string, AccountInfo<Buffer> | null>;
}

/** Reads a part of the chain: from a view where it can, otherwise from the chain. */
export interface Reader {
  entry(window: number): Promise<WindowEntry>;
  drawRecord(window: number, draw: number): Promise<any | null>;
  /** A window's entry if it's already in hand - no call (152H-C). */
  held?(window: number): WindowEntry | undefined;
  /** True when what's in hand shows no burn can be waiting to be counted (154G): Core's
   *  collection counts as many NFTs as the program does. Undefined when it can't say. */
  noBurnsWaiting?(): boolean | undefined;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ChainView {
  snap: ViewSnapshot | null = null;
  /** The chain's clock less this device's, in seconds. */
  offsetSecs = 0;
  /** Calls made, for the meter and the tests. */
  calls = 0;
  private clockReadAt = 0;
  private watched = new Map<string, { key: PublicKey; uses: number }>();
  private listeners = new Set<(s: ViewSnapshot) => void>();
  private hurryUntil = 0;
  /** The parts doing work now, which want the busy pace around boundaries. */
  private working = new Set<string>();
  private inflight: Promise<ViewSnapshot> | null = null;
  private running = false;
  private wake: (() => void) | null = null;
  /** When the current wait between readings ends (ms), while waiting. */
  private waitingUntil = 0;
  readonly o: Required<Omit<ViewOptions, "isHidden">> & { isHidden: () => boolean };

  constructor(readonly z: Ziran, opts: ViewOptions = {}) {
    this.o = {
      idleMs: opts.idleMs ?? 20_000,
      hiddenIdleMs: opts.hiddenIdleMs ?? 60_000,
      busyMs: opts.busyMs ?? 2_000,
      busySecs: opts.busySecs ?? 75,
      clockEveryMs: opts.clockEveryMs ?? 600_000,
      isHidden: opts.isHidden ?? (() => false),
      sleep: opts.sleep ?? defaultSleep,
    };
  }

  /** The chain's time now, in seconds. */
  now(): number {
    return Math.floor(Date.now() / 1000 + this.offsetSecs);
  }

  /** The windows a reading covers at `now`: the current one and the two before it. */
  windowsNear(now: number): { from: number; to: number } {
    const t = this.z.timing;
    const c = clockAt(t, now);
    const current = c.kind === "window" ? c.window : c.kind === "meditation" ? c.next - 1 : c.kind === "complete" ? TOTAL_CHARACTERS - 1 : t.first;
    return { from: Math.max(t.first, current - 2), to: Math.max(t.first, current) };
  }

  /** Watch an account (its balance or data comes with every reading); returns an unwatch. */
  watch(key: PublicKey): () => void {
    const k = key.toBase58();
    const w = this.watched.get(k);
    if (w) w.uses++;
    else this.watched.set(k, { key, uses: 1 });
    return () => {
      const x = this.watched.get(k);
      if (x && --x.uses <= 0) this.watched.delete(k);
    };
  }

  subscribe(fn: (s: ViewSnapshot) => void): () => void {
    this.listeners.add(fn);
    if (this.snap) fn(this.snap);
    return () => { this.listeners.delete(fn); };
  }

  /** A part starts or stops doing work: while any is, the pace is busy around boundaries. */
  setWorking(name: string, on: boolean) {
    if (on) this.working.add(name);
    else this.working.delete(name);
    if (on) this.shortenWait();
  }

  /** Read at the busy pace for the next `ms` (something is waiting on the chain). */
  hurry(ms: number) {
    this.hurryUntil = Math.max(this.hurryUntil, Date.now() + ms);
    this.shortenWait();
  }

  /** A long wait between readings is cut to the busy pace. Never a reading at once: a part
   *  that hurries on every reading (the chores do) would otherwise make readings run back
   *  to back. */
  private shortenWait() {
    if (!this.running || !this.wake) return;
    const left = this.waitingUntil - Date.now();
    if (left > this.o.busyMs) {
      const wake = this.wake;
      this.wake = null;
      this.waitingUntil = Date.now() + this.o.busyMs;
      void this.o.sleep(this.o.busyMs).then(wake);
    }
  }

  /** Read now. Two calls (three when the clock is due); calls already on their way are shared. */
  refresh(): Promise<ViewSnapshot> {
    if (!this.inflight) this.inflight = this.read().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async read(): Promise<ViewSnapshot> {
    const z = this.z;
    // The first reading sets the clock before choosing which windows to read, in case this
    // device's clock is off.
    if (this.clockReadAt === 0) {
      const slot = await z.conn.getSlot("confirmed");
      const t = await z.conn.getBlockTime(slot).catch(() => null);
      this.calls += 2;
      if (t) { this.offsetSecs = t - Date.now() / 1000; this.clockReadAt = Date.now(); }
    }
    const { from, to } = this.windowsNear(this.now());
    const almanac = await z.conn.getAccountInfoAndContext(z.almanac, {
      commitment: "confirmed",
      dataSlice: { offset: 8 + from * ENTRY_SIZE, length: (to - from + 1) * ENTRY_SIZE },
    });
    this.calls++;
    if (!almanac.value) throw new Error("no almanac");
    const entries = new Map<number, WindowEntry>();
    for (let w = from; w <= to; w++) entries.set(w, decodeEntry(Buffer.from(almanac.value.data.subarray((w - from) * ENTRY_SIZE, (w - from + 1) * ENTRY_SIZE))));

    const positions = new Set<number>();
    for (let w = from; w <= to; w++) for (let d = 0; d < DRAWS_PER_WINDOW; d++) positions.add(z.position(w, d));
    const pos = [...positions];
    const others = [...this.watched.values()].map((x) => x.key);
    const keys = [z.addr.ledger, ...pos.map((p) => z.addr.drawRecord(p)), ...others];
    const infos = await z.conn.getMultipleAccountsInfo(keys, "confirmed");
    this.calls++;
    const draws = new Map<number, any | null>();
    pos.forEach((p, i) => draws.set(p, decode(z, "drawRecord", infos[i + 1])));
    const accounts = new Map<string, AccountInfo<Buffer> | null>();
    others.forEach((k, i) => accounts.set(k.toBase58(), infos[1 + pos.length + i]));

    const slot = almanac.context.slot;
    if (Date.now() - this.clockReadAt > this.o.clockEveryMs) {
      const t = await z.conn.getBlockTime(slot).catch(() => null);
      this.calls++;
      if (t) { this.offsetSecs = t - Date.now() / 1000; this.clockReadAt = Date.now(); }
    }
    const snap: ViewSnapshot = { slot, readAt: Date.now(), from, to, entries, draws, ledger: decode(z, "ledger", infos[0]), accounts };
    this.snap = snap;
    for (const fn of [...this.listeners]) { try { fn(snap); } catch { /* a listener's own problem */ } }
    return snap;
  }

  /** How long to wait before the next reading. */
  paceMs(): number {
    if (Date.now() < this.hurryUntil) return this.o.busyMs;
    return paceAt(this.z.timing, Date.now() / 1000 + this.offsetSecs, this.o.isHidden(), this.working.size > 0, this.o);
  }

  /** Keep reading at the pace above, until stopped. */
  start() {
    if (this.running) return;
    this.running = true;
    void (async () => {
      while (this.running) {
        await this.refresh().catch(() => undefined);
        if (!this.running) return;
        const ms = this.paceMs();
        this.waitingUntil = Date.now() + ms;
        await Promise.race([this.o.sleep(ms), new Promise<void>((r) => { this.wake = r; })]);
        this.wake = null;
        this.waitingUntil = 0;
      }
    })();
  }
  stop() {
    this.running = false;
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  // --- Reading the latest snapshot -------------------------------------------------

  /** Whether the last reading shows no burn waiting to be counted (154G): it carries the
   *  collection (a part watches it) and the ledger, and Core counts as many NFTs as the program.
   *  Undefined when the reading doesn't carry them. */
  noBurnsWaiting(): boolean | undefined {
    const collection = this.z.addr?.collection;
    const info = collection ? this.snap?.accounts.get(collection.toBase58()) : undefined;
    const l = this.snap?.ledger;
    if (!info || !l) return undefined;
    try {
      return collectionCountsFrom(info.data).current >= Number(l.nftCount) - Number(l.burned);
    } catch {
      return undefined;
    }
  }

  /** A window's entry, if the last reading covered it. */
  entry(window: number): WindowEntry | undefined {
    return this.snap?.entries.get(window);
  }
  /** Whether the last reading covered the draw's record position. */
  hasDraw(window: number, draw: number): boolean {
    return !!this.snap && this.snap.draws.has(this.z.position(window, draw));
  }
  /** The record at a draw's position (whatever draw it holds now), as `Ziran.drawRecord`. */
  drawRecord(window: number, draw: number): any | null | undefined {
    if (!this.snap) return undefined;
    const p = this.z.position(window, draw);
    return this.snap.draws.has(p) ? this.snap.draws.get(p)! : undefined;
  }
  /** The draw's seed and difficulty once it's open (102A), as `Ziran.openDraw`; undefined if not read. */
  openDraw(window: number, draw: number): { seed: Uint8Array; difficulty: number } | null | undefined {
    const rec = this.drawRecord(window, draw);
    if (rec === undefined) return undefined;
    if (!rec || !rec.inUse || rec.draw.toNumber() !== drawIndex(window, draw)) return null;
    return { seed: Uint8Array.from(rec.seed), difficulty: rec.difficulty };
  }
  /** The difficulty a ticket for this draw must reach, as `Ziran.ticketDifficulty`, from the last reading. */
  ticketDifficulty(window: number, draw: number): number | undefined {
    const rec = this.drawRecord(window, draw);
    const l = this.snap?.ledger;
    if (rec === undefined || !l) return undefined;
    const idx = drawIndex(window, draw);
    if (rec && rec.inUse && rec.draw.toNumber() === idx) return rec.difficulty;
    const current = BigInt(l.currentDraw.toString());
    if (current === 0xffffffffffffffffn || Number(current) === idx) return l.difficulty;
    const room = Math.max(0, l.difficulty - this.z.ticketFloor);
    return retarget(l.difficulty, l.currentTickets, l.currentTarget, slottedBetween(Number(current), idx, room), this.z.ticketFloor);
  }
  /** A watched account's lamports; undefined until read, null if it doesn't exist. */
  lamports(key: PublicKey): number | null | undefined {
    const a = this.snap?.accounts.get(key.toBase58());
    return a === undefined ? undefined : a ? a.lamports : null;
  }
  /** A watched token account's amount (base units); 0n if it doesn't exist. */
  tokenAmount(key: PublicKey): bigint | undefined {
    const a = this.snap?.accounts.get(key.toBase58());
    if (a === undefined) return undefined;
    return a && a.data.length >= 72 ? a.data.readBigUInt64LE(64) : 0n;
  }

  /** A reader that answers from the last reading and asks the chain only past it. */
  reader(): Reader {
    return {
      entry: async (w) => this.entry(w) ?? this.z.entry(w),
      held: (w) => this.entry(w),
      noBurnsWaiting: () => this.noBurnsWaiting(),
      drawRecord: async (w, d) => {
        const r = this.drawRecord(w, d);
        return r === undefined ? this.z.drawRecord(w, d) : r;
      },
    };
  }
}

/** Decode one of the program's accounts by its name as the client names it ("drawRecord"). */
function decode(z: Ziran, name: string, info: AccountInfo<Buffer> | null | undefined): any | null {
  if (!info || !info.data.length) return null;
  try {
    return z.program.coder.accounts.decode(name, info.data);
  } catch {
    return null;
  }
}

/** The wait before the next reading at chain time `now` (seconds), when nothing has asked to
 *  hurry: for a page doing work, the busy pace within `busySecs` after a boundary; otherwise
 *  the idle pace, cut short to wake just after the next boundary. */
export function paceAt(t: Timing, now: number, hidden: boolean, working: boolean, o: { idleMs: number; hiddenIdleMs: number; busyMs: number; busySecs: number }): number {
  const { last, next } = boundaries(t, now);
  if (working && last !== null && now - last < o.busySecs) return o.busyMs;
  const idle = hidden ? o.hiddenIdleMs : o.idleMs;
  return next === null ? idle : Math.max(o.busyMs, Math.min(idle, Math.ceil((next - now) * 1000) + 500));
}

/** The last boundary (a window's or a draw's start or end) at or before `now`, and the next
 *  after it, in chain seconds. */
export function boundaries(t: Timing, now: number): { last: number | null; next: number | null } {
  const c = clockAt(t, Math.floor(now));
  const current = c.kind === "window" ? c.window : c.kind === "meditation" ? c.next - 1 : c.kind === "complete" ? TOTAL_CHARACTERS - 1 : t.first;
  let last: number | null = null, next: number | null = null;
  for (let w = Math.max(t.first, current - 1); w <= Math.min(TOTAL_CHARACTERS - 1, current + 1); w++) {
    const s = windowStart(t, w), e = windowEnd(t, w);
    if (s === null || e === null) continue;
    const times = [s, e];
    for (let d = 0; d < DRAWS_PER_WINDOW; d++) times.push(drawTimes(t, w, d)!.start);
    for (const x of times) {
      if (x <= now && (last === null || x > last)) last = x;
      if (x > now && (next === null || x < next)) next = x;
    }
  }
  return { last, next };
}
