// The reader behind collection.ts (163A-163C), kept free of React so the tests can run it.
// Every NFT's totals and who holds them (163A-163C): read in the background from soon after the
// site opens, a batch at a time (10 NFTs on a public node, 100 on your own; 164A) at a gentle pace, so Community has them by the time
// someone gets there. Batched reads of known addresses - no scan of all of Core, which public
// mainnet nodes refuse. Kept for the visit, and in the browser for 10 minutes.
import { batches, nftTotalsFor, ownersOf, spreadFrom, type HolderSpread, type NftEarnings, type Ziran } from "../../client/src";
import type { Store } from "./proofstore";

/** Between one batched read and the next. */
export const COLLECTION_PACE_MS = 1_000;
/** How long a full reading is kept before it's read again. */
export const COLLECTION_KEEP_MS = 10 * 60_000;
/** How long after the site opens the reading starts, so the page's own first reads go first. */
export const COLLECTION_START_MS = 10_000;
/** After a failed batch, this long before the reading starts over. */
export const COLLECTION_RETRY_MS = 30_000;

export interface CollectionDone { nfts: NftEarnings[]; spread: HolderSpread; at: number }
export interface CollectionState {
  /** The last full reading, or null before the first. */
  done: CollectionDone | null;
  /** How far the reading under way has got, of how many NFTs. */
  read: number;
  total: number;
  reading: boolean;
  problem: string | null;
}

export interface CollectionDeps {
  sleep(ms: number): Promise<void>;
  now(): number;
  hidden(): boolean;
  store: Store | null;
  /** A failed read, in words. */
  describe(e: unknown): string;
  /** NFTs per batched read: the node's limit (164A) - 10 on a public node, 100 on your own. */
  batch: number;
}

/** Reads the collection batch by batch; anything that wants it subscribes. */
export class CollectionReader {
  state: CollectionState = { done: null, read: 0, total: 0, reading: false, problem: null };
  private listeners = new Set<(s: CollectionState) => void>();
  private stopped = false;

  constructor(private z: Ziran, private count: () => Promise<number>, private deps: CollectionDeps, private key: string) {
    this.state.done = this.loadKept();
  }

  subscribe(fn: (s: CollectionState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => { this.listeners.delete(fn); };
  }
  stop() { this.stopped = true; }
  private set(p: Partial<CollectionState>) {
    this.state = { ...this.state, ...p };
    for (const fn of this.listeners) fn(this.state);
  }

  /** Waits `ms`, and while the tab is hidden (114F: nothing is read then); false once stopped. */
  private async wait(ms: number): Promise<boolean> {
    if (ms > 0) await this.deps.sleep(ms);
    while (!this.stopped && this.deps.hidden()) await this.deps.sleep(5_000);
    return !this.stopped;
  }

  /** One full reading, batch by batch. */
  async pass(): Promise<boolean> {
    const total = await this.count();
    this.set({ reading: true, read: 0, total, problem: null });
    const nfts: NftEarnings[] = [];
    const owners: (string | null)[] = [];
    for (const b of batches(total, this.deps.batch)) {
      if (!(await this.wait(0))) return false;
      nfts.push(...(await nftTotalsFor(this.z, b)));
      if (!(await this.wait(COLLECTION_PACE_MS))) return false;
      owners.push(...(await ownersOf(this.z, b)));
      this.set({ read: this.state.read + b.length });
      if (!(await this.wait(COLLECTION_PACE_MS))) return false;
    }
    const done = { nfts, spread: spreadFrom(owners), at: this.deps.now() };
    this.keep(done);
    this.set({ done, reading: false });
    return true;
  }

  /** Reads now and every COLLECTION_KEEP_MS after, until stopped. */
  async run(startAfter = COLLECTION_START_MS) {
    if (!(await this.wait(startAfter))) return;
    while (!this.stopped) {
      const kept = this.state.done;
      const due = kept ? kept.at + COLLECTION_KEEP_MS - this.deps.now() : 0;
      if (due > 0) { if (!(await this.wait(Math.min(due, 60_000)))) return; continue; }
      try {
        if (!(await this.pass())) return;
      } catch (e) {
        this.set({ reading: false, problem: this.deps.describe(e) });
        if (!(await this.wait(COLLECTION_RETRY_MS))) return;
      }
    }
  }

  private keep(d: CollectionDone) {
    try {
      this.deps.store?.setItem(this.key, JSON.stringify({ ...d, nfts: d.nfts.map((n) => ({ ...n, paid: n.paid.toString() })) }));
    } catch { /* this visit only */ }
  }
  private loadKept(): CollectionDone | null {
    try {
      const t = this.deps.store?.getItem(this.key);
      if (!t) return null;
      const j = JSON.parse(t);
      if (typeof j?.at !== "number" || this.deps.now() - j.at >= COLLECTION_KEEP_MS) return null;
      return { at: j.at, spread: j.spread, nfts: j.nfts.map((n: any) => ({ ...n, paid: BigInt(n.paid) })) };
    } catch { return null; }
  }
}

