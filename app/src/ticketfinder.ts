// Your tickets (171A-171C): each one this browser sends is remembered, in the browser, and read
// at its own address - no program-wide search, so any node can do it. Tickets from elsewhere
// (another browser, storage cleared) come from a search where the node does them, otherwise
// from the wallet's own transactions. What can't be read is said, never left as "waiting".
import { PublicKey } from "@solana/web3.js";
import { TICKET_LOOK_BACK_SECS, retryOnLimit, searchWorks, ticketsSentBy, type NamedTicket, type Pace, type Ziran } from "../../client/src";
import { batchLimitOf } from "../../client/src";
import type { Store } from "./proofstore";

/** At most this many remembered; the oldest draws' go first. */
export const REMEMBER_MAX = 6_000;
/** A remembered ticket the chain doesn't have is forgotten this long after its draw ended:
 *  closed or minted. Before that it may only be on its way in. */
export const GONE_AFTER_SECS = 120;

interface Saved { newest?: string; t: Record<string, number> }

export function sentKey(z: { program: { programId: { toBase58(): string } }; timing: { start: number } }, wallet: string) {
  return `ziran.sent.${z.program.programId.toBase58()}.${z.timing.start}.${wallet}`;
}

export interface FoundTicket { publicKey: PublicKey; account: any }

export class TicketFinder {
  /** Why tickets from elsewhere can't be found, in the reader's words, or null. */
  problem: string | null = null;
  /** Going through the wallet's transactions: how many of how many, or null. */
  looking: { done: number; of: number } | null = null;
  /** The transactions turned up tickets, or were finished: read again. */
  news = false;
  private memory: Saved = { t: {} };
  private readonly seen = new Set<string>();
  private running = false;
  private stopped = false;

  constructor(
    private readonly z: Ziran,
    private readonly me: PublicKey,
    private readonly store: Store | null,
    private readonly key: string,
    private readonly d: { chainNow: () => number; drawEnd: (draw: number) => number; words: (e: unknown) => string; pace?: Pace },
  ) {
    this.load();
  }

  /** What is stored, with what this page knows (another tab may have added to it). */
  private load(): Saved {
    try {
      const s = JSON.parse(this.store?.getItem(this.key) ?? "null") as Saved | null;
      if (s && typeof s.t === "object" && s.t) {
        for (const [k, v] of Object.entries(s.t)) if (Number.isInteger(v)) this.memory.t[k] = v;
        this.memory.newest = typeof s.newest === "string" ? s.newest : this.memory.newest;
      }
    } catch { /* nothing usable kept */ }
    return this.memory;
  }
  private save() {
    const all = Object.entries(this.memory.t);
    if (all.length > REMEMBER_MAX) this.memory.t = Object.fromEntries(all.sort((a, b) => b[1] - a[1]).slice(0, REMEMBER_MAX));
    try { this.store?.setItem(this.key, JSON.stringify(this.memory)); } catch { /* full or off: kept for this visit */ }
  }

  /** Tickets about to be sent, or found: before sending, so one whose answer is lost is still
   *  followed. One the chain never takes is forgotten after its draw. */
  remember(list: NamedTicket[]) {
    if (!list.length) return;
    this.load();
    for (const t of list) this.memory.t[t.key] = t.draw;
    this.save();
  }
  /** Refused by the chain: not a ticket after all. */
  forget(keys: string[]) {
    if (!keys.length) return;
    this.load();
    for (const k of keys) delete this.memory.t[k];
    this.save();
  }
  /** This wallet's tickets in a draw, as far as this browser knows (173B): sent by any of its
   *  tabs, before a reload or after, or found from elsewhere. */
  inDraw(draw: number): string[] {
    this.load();
    return Object.keys(this.memory.t).filter((k) => this.memory.t[k] === draw);
  }
  /** A transaction this page sent: no need to look it up. */
  sent(signature: string) { this.seen.add(signature); }
  get count() { return Object.keys(this.memory.t).length; }

  /** The wallet's open tickets. `elsewhere`: also those this browser doesn't know of. Throws
   *  only if the remembered ones can't be read. */
  async read(elsewhere: boolean): Promise<FoundTicket[]> {
    this.news = false;
    this.load();
    const out = new Map<string, FoundTicket>();
    const keys = Object.keys(this.memory.t);
    const gone: string[] = [];
    for (let i = 0; i < keys.length; ) {
      const part = keys.slice(i, i + batchLimitOf(this.z.conn));
      const infos = await retryOnLimit(() => this.z.conn.getMultipleAccountsInfo(part.map((k) => new PublicKey(k)), "confirmed"), this.d.pace);
      part.forEach((k, j) => {
        const a = infos[j];
        if (!a) { if (this.d.chainNow() > this.d.drawEnd(this.memory.t[k]) + GONE_AFTER_SECS) gone.push(k); return; }
        const account = this.decode(a.data);
        if (account && account.owner.equals(this.me)) out.set(k, { publicKey: new PublicKey(k), account });
        else gone.push(k);
      });
      i += part.length;
    }
    if (gone.length) {
      // Another tab may have saved since: its tickets stay, only these go.
      this.load();
      for (const k of gone) delete this.memory.t[k];
      this.save();
    }
    if (elsewhere) await this.fromElsewhere(out);
    return [...out.values()];
  }
  private decode(data: Buffer | Uint8Array): any | null {
    try { return (this.z.program.coder.accounts as any).decode("ticket", Buffer.from(data)); } catch { return null; }
  }

  private async fromElsewhere(out: Map<string, FoundTicket>) {
    if (await searchWorks(this.z)) {
      try {
        const found = (await this.z.acct.ticket.all([{ memcmp: { offset: 8, bytes: this.me.toBase58() } }])) as FoundTicket[];
        const fresh: NamedTicket[] = [];
        for (const t of found) {
          const k = t.publicKey.toBase58();
          if (!out.has(k)) { out.set(k, t); fresh.push({ key: k, draw: t.account.draw.toNumber() }); }
        }
        this.remember(fresh);
        this.problem = null;
      } catch (e) {
        this.problem = `Tickets sent from another browser can't be looked for right now: ${this.d.words(e)}`;
      }
      return;
    }
    void this.fromTransactions();
  }

  /** In the background: hundreds of lookups, paced, can take a minute or more. */
  async fromTransactions(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      const newest = await ticketsSentBy(this.z, this.me, {
        ...this.d.pace, until: this.memory.newest, since: this.d.chainNow() - TICKET_LOOK_BACK_SECS, skip: this.seen,
        onPage: (found, done, of) => {
          if (this.stopped) throw new Error("stopped");
          this.looking = { done, of };
          if (found.length) { this.remember(found); this.news = true; }
        },
      });
      this.load();
      this.memory.newest = newest;
      this.save();
      this.problem = null;
    } catch (e) {
      if (!this.stopped) this.problem = `Tickets sent from another browser can't be looked for: this node doesn't search, and your wallet's transactions couldn't be read (${this.d.words(e)})`;
    } finally {
      this.looking = null;
      this.running = false;
      this.news = true;
    }
  }
  start() { this.stopped = false; }
  stop() { this.stopped = true; }
}

/** The Mint page's line when your tickets need a word (171C), or null. */
export function ticketTrouble(t: { unread: string | null; elsewhere: string | null; otherTab: boolean }): string | null {
  if (t.unread) return `Your tickets can't be read right now, so wins aren't being minted and rent isn't coming back: ${t.unread}`;
  if (t.otherTab) return "Another tab of this browser is minting and refunding for this wallet, so this one leaves it be. If nothing happens, close the other tab.";
  return t.elsewhere;
}
