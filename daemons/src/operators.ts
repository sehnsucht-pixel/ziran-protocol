// The operator book (45C, dev 2026-10-15): every keeper or indexer registered on the
// chain, kept by a daemon without searching the whole program for them each time.
//
// A whole-program search costs a provider's 10 credits; a keeper used to make one for the
// indexers' addresses every 30 seconds, and two more (keepers and indexers) on most crank
// rounds. Here:
//   - The role's registry (one record at a known address, read with the round's other
//     reads) carries counters that move whenever an operator joins, leaves, is slashed,
//     or the duty list changes: keepers' active count, seasoned count, list version and
//     total stake; indexers' active count and total stake. The whole program is searched
//     only when one of them has moved since the last search.
//   - In between, the operators already known are read again by address, all in one
//     request (1 credit), at most every `freshMs`: that catches what the registry doesn't
//     count - an indexer's new web address, a heartbeat, a stake falling short.
//   - As a safety net the whole program is searched anyway once every `safetyMs` (a
//     heartbeat period): changes that happen to cancel out in the counters (one operator
//     joining with the same stake another withdraws, between two looks) are found then.
//   - If anything can't be read, the last book is kept and the next look searches.

import { PublicKey } from "@solana/web3.js";
import type { Pdas, Programs } from "./chain";

export type OperatorRole = "keeper" | "indexer";
export interface Listed { publicKey: PublicKey; account: any }

/** What the registry's counters say, as one string: a change means the book may be stale. */
export function registryMark(role: OperatorRole, r: any): string {
  const n = (x: any) => (x === undefined || x === null ? "" : x.toString());
  return role === "keeper"
    ? [n(r.activeCount), n(r.seasonedCount), n(r.listVersion), n(r.totalStakedLamports)].join(":")
    : [n(r.activeCount), n(r.totalStakedLamports)].join(":");
}

export class OperatorBook {
  private list: Listed[] | null = null;
  private mark = "";
  private searchedAt = 0;
  private readAt = 0;
  /** Whole-program searches and re-reads made (for the tests and the log). */
  readonly stats = { searches: 0, rereads: 0 };

  constructor(
    private readonly p: Programs,
    private readonly a: Pdas,
    readonly role: OperatorRole,
    private readonly safetyMs: () => number,
    private readonly freshMs: () => number,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  private account() {
    return this.role === "keeper" ? (this.p.keeper.account as any).keeperOperator : (this.p.indexer.account as any).indexerOperator;
  }

  /** Every operator of this role on the chain, as fresh as `freshMs` (or as the last
   *  search, after a change the registry shows). */
  async all(): Promise<Listed[]> {
    const now = this.nowMs();
    let mark: string | null = null;
    try {
      const reg: any = this.role === "keeper"
        ? await (this.p.keeper.account as any).keeperRegistry.fetch(this.a.keeperRegistry)
        : await (this.p.indexer.account as any).indexerRegistry.fetch(this.a.indexerRegistry);
      mark = registryMark(this.role, reg);
    } catch {
      mark = null; // the registry can't be read: search (a book with no counters can't be trusted)
    }
    const search = !this.list || mark === null || mark !== this.mark || now - this.searchedAt >= this.safetyMs();
    if (search) {
      try {
        this.list = await this.account().all();
        this.stats.searches++;
        this.mark = mark ?? "";
        this.searchedAt = this.readAt = now;
      } catch (e) {
        if (!this.list) throw e;
        this.mark = ""; // try a search again next time
      }
      return this.list!;
    }
    if (now - this.readAt >= this.freshMs() && this.list!.length) {
      try {
        const keys = this.list!.map((x) => x.publicKey);
        const accounts: any[] = await this.account().fetchMultiple(keys);
        this.stats.rereads++;
        // One gone (an operator withdrew): its account closed. Dropped from the book.
        this.list = keys.map((publicKey, k) => ({ publicKey, account: accounts[k] })).filter((x) => x.account);
        this.readAt = now;
      } catch {
        /* the last book stands; it is read again next time */
      }
    }
    return this.list!;
  }

  /** Forget everything: the next `all` searches. */
  reset() {
    this.list = null;
    this.mark = "";
  }
}
