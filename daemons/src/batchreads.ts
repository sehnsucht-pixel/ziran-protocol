// Batched reads (44B, dev 2026-10-15): a daemon's loops read the same handful of records
// every round - its own registration, the protocol's settings, the current windows, the
// treasury, its balance - one request each, ~35 requests a round. Here they are read in one
// request (up to 100 records each) at the start of the round, and the loop's own reads are
// answered from that.
//
// How it stays correct:
//   - Only within a round (`round`), only for the loop that started it (AsyncLocalStorage),
//     and only for plain reads: getAccountInfo in base64 and getBalance, at the round's
//     commitment, with no other options. Anything else goes to the node as before.
//   - Anything the round sends (a transaction) throws the batch away: the next reads go to
//     the node fresh, as the daemon may just have changed what it reads.
//   - The batch is also dropped after `ttlMs` (the build's poll interval), so a round that
//     waits never answers from an old picture.
//   - The batch is read on the round's first read that has to go to the node, never ahead:
//     a round that needs nothing from the node (it holds what it needs) costs nothing.
//   - Which records to batch is learned: a round batches what the same loop read in its last
//     few rounds. A record read for the first time goes to the node, and is batched from
//     the next round on. A record a loop stopped reading drops out after `keepRounds`.
//   - Records that don't exist are batched too (the answer "none" is as true as any other).
//   - A record new to the round while its batch is still good (57A, dev 2026-10-24) is read
//     on its own and added to the batch - not the whole batch again. Reads asked for at once
//     share one request. Before 57A every new record re-read everything held, so a round
//     reading many new records one after another (a keeper catching up on thousands of
//     windows) cost reads growing with the square of their number and never finished.
//
// The cost meter (meter.ts) sits underneath: answers from the batch aren't requests, and
// aren't counted; the batched request is, once.

import { AsyncLocalStorage } from "async_hooks";
import type { Connection } from "@solana/web3.js";

/** Records per batched request: the node's own limit for getMultipleAccounts. */
export const MAX_PER_REQUEST = 100;

type Rpc = (method: string, args: unknown[]) => Promise<any>;

interface Held { context: any; value: any }

class Round {
  readonly held = new Map<string, Held>();
  readonly used = new Set<string>();
  takenAt = 0;
  /** The batch being read (reads made meanwhile wait for it). */
  filling: Promise<void> | null = null;
  /** New records waiting to be added to the batch (57A), and the read that adds them. */
  readonly wanted = new Set<string>();
  adding: Promise<void> | null = null;
  /** Counts each time the batch is thrown away, so a read that was under way then can't
   *  put what it saw before into the new one. */
  generation = 0;
  constructor(readonly loop: string, readonly commitment: string, readonly known: string[]) {}
}

/** Which options a read may carry and still be answered from the batch. */
const PLAIN = new Set(["encoding", "commitment"]);

/** A read of one record that the batch can answer: its address, or null. */
export function batchable(method: string, args: unknown[], commitment: string): string | null {
  if (method !== "getAccountInfo" && method !== "getBalance") return null;
  const [address, config] = args as [unknown, Record<string, unknown> | undefined];
  if (typeof address !== "string") return null;
  const c = config ?? {};
  if (Object.keys(c).some((k) => !PLAIN.has(k))) return null;
  if ((c.commitment ?? commitment) !== commitment) return null;
  if (method === "getAccountInfo" && c.encoding !== "base64") return null;
  return address;
}

/** The node's answer to a single read, made from a batched one. */
export function answerFrom(method: string, held: Held): any {
  const value = method === "getBalance" ? (held.value ? held.value.lamports : 0) : held.value;
  return { jsonrpc: "2.0", id: "batched", result: { context: held.context, value } };
}

export class BatchedReads {
  private readonly scope = new AsyncLocalStorage<Round>();
  /** Per loop: each address, and the round it was last read in (and when). */
  private readonly learned = new Map<string, Map<string, { round: number; at: number }>>();
  /** 64A: a record is also kept in its loop's batch while it was read within this long - a
   *  loop that holds what it reads for a quiet interval reads it only once a stretch, many
   *  rounds apart, and would otherwise lose it from the batch and read it on its own. */
  keepMs = 0;
  private readonly rounds = new Map<string, number>();
  private inner: Rpc | null = null;
  /** Answers given from batches, and batched requests made (for the tests and the log). */
  readonly stats = { answered: 0, batches: 0 };

  constructor(public ttlMs: number, private readonly commitment = "confirmed", private readonly keepRounds = 5) {}

  /** 64A: which loop's round is running here (the meter counts lookups by loop). */
  currentLoop(): string | undefined {
    return this.scope.getStore()?.loop;
  }

  /** Puts the batch in front of the connection's requests. Call after the meter's `watch`,
   *  so the meter counts only what reaches the node. */
  attach(conn: Connection): this {
    // ZIRAN_BATCH=0 (checks only): reads one by one, as before 44B - for comparing the two.
    if (process.env.ZIRAN_BATCH === "0") return this;
    const c = conn as any;
    const inner: Rpc = c._rpcRequest.bind(c);
    this.inner = inner;
    c._rpcRequest = (method: string, args: unknown[]) => this.request(method, args);
    return this;
  }

  private async request(method: string, args: unknown[]): Promise<any> {
    const r = this.scope.getStore();
    if (r) {
      if (method === "sendTransaction") {
        r.held.clear(); // what the round reads next may have just changed
        r.takenAt = 0;
        r.generation++;
      } else {
        const address = batchable(method, args, r.commitment);
        if (address) {
          r.used.add(address);
          const fresh = () => Date.now() - r.takenAt < this.ttlMs;
          if (r.filling) await r.filling;
          // No batch yet, or it was thrown away or grew old: read it now - everything this
          // loop read lately, and this record with it - in as few requests as it takes.
          if (!fresh()) {
            if (!r.filling) r.filling = this.fill(r, [...new Set([...r.known, ...r.used])]).finally(() => { r.filling = null; });
            await r.filling;
          }
          // The batch is good but hasn't got this record (57A): read just the new ones.
          if (!r.held.has(address) && fresh()) await this.add(r, address);
          const h = r.held.get(address);
          if (h && fresh()) {
            this.stats.answered++;
            return answerFrom(method, h);
          }
        }
      }
    }
    return this.inner!(method, args);
  }

  /** Runs one round of `loop`: reads what it read lately in one go, then `fn`. */
  async round<T>(loop: string, fn: () => Promise<T>): Promise<T> {
    if (!this.inner) return fn();
    const n = (this.rounds.get(loop) ?? 0) + 1;
    this.rounds.set(loop, n);
    const known = this.learned.get(loop) ?? new Map<string, { round: number; at: number }>();
    this.learned.set(loop, known);
    const now = Date.now();
    for (const [addr, last] of known) if (n - last.round > this.keepRounds && now - last.at >= this.keepMs) known.delete(addr);
    const r = new Round(loop, this.commitment, [...known.keys()]);
    try {
      return await this.scope.run(r, fn);
    } finally {
      for (const addr of r.used) known.set(addr, { round: n, at: Date.now() });
    }
  }

  /** Runs `fn` with every read going to the node fresh, even inside a round: for the
   *  auto-pause watcher, whose verdicts must rest on the chain as it is now. */
  outside<T>(fn: () => Promise<T>): Promise<T> {
    return this.scope.exit(fn);
  }

  private async fill(r: Round, addresses: string[]) {
    r.held.clear();
    r.takenAt = Date.now();
    r.generation++;
    await this.read(r, addresses);
  }

  /** Adds `address` to the round's batch (57A). New records asked for at once - before the
   *  read starts - go in the same request. */
  private add(r: Round, address: string): Promise<void> {
    r.wanted.add(address);
    if (!r.adding) {
      r.adding = Promise.resolve().then(() => {
        const addresses = [...r.wanted];
        r.wanted.clear();
        r.adding = null;
        return this.read(r, addresses);
      });
    }
    return r.adding;
  }

  /** Reads `addresses` into the batch, in requests of up to 100. A request that isn't
   *  answered leaves its records out: those reads go to the node one by one. */
  private async read(r: Round, addresses: string[]) {
    const generation = r.generation;
    for (let i = 0; i < addresses.length; i += MAX_PER_REQUEST) {
      const chunk = addresses.slice(i, i + MAX_PER_REQUEST);
      try {
        const res = await this.inner!("getMultipleAccounts", [chunk, { encoding: "base64", commitment: r.commitment }]);
        const values = res?.result?.value;
        if (!Array.isArray(values) || values.length !== chunk.length) continue;
        this.stats.batches++;
        if (r.generation !== generation) return; // thrown away meanwhile: this is out of date
        chunk.forEach((addr, k) => r.held.set(addr, { context: res.result.context, value: values[k] }));
      } catch {
        // Not answered: this round's reads go to the node one by one, as before.
      }
    }
  }
}
