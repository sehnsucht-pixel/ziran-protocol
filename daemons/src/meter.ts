// What a daemon costs to run (operator kit, piece 1; decisions 10S and 10V): every
// lookup it makes of the chain, by kind, and every transaction it sends.
//
// An operator's real bills are two: the SOL its signing key pays in transaction fees,
// and its access to a Solana node, which providers charge for by the lookup. Nobody but
// the daemon itself knows how many lookups it makes, so it counts them here and writes
// the running totals to $TAO_HOME/costs/<name>.json once every 15 seconds. The results
// server reads those files (costs.ts) and counts the transactions that actually landed
// from the chain itself.
//
// The totals carry on across restarts (the file is read back at start), so a rate is
// always "the change between two readings", never "since the daemon last started".

import { Connection } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { homeDir } from "./chain";

export type Role = "keeper" | "indexer";

export interface MeterFile {
  name: string;
  role: Role;
  /** When counting began, and when this was written (seconds, this machine's clock). */
  since: number;
  at: number;
  /** Lookups of the chain so far, by the node's name for each kind ("getAccountInfo" ...). */
  lookups: Record<string, number>;
  /** Transactions handed to the node so far (landed or not). */
  sent: number;
}

export const costsDir = () => path.join(homeDir(), "costs");

export class Meter {
  readonly lookups: Record<string, number> = {};
  sent = 0;
  private since: number;
  private timer?: NodeJS.Timeout;

  constructor(readonly name: string, readonly role: Role, private readonly now: () => number = () => Math.floor(Date.now() / 1000), private readonly dir: string | null = costsDir()) {
    this.since = this.now();
    // Carry on from the last totals written, if there are any.
    try {
      if (this.dir) {
        const old: MeterFile = JSON.parse(fs.readFileSync(path.join(this.dir, `${name}.json`), "utf8"));
        if (old.name === name && old.role === role) {
          Object.assign(this.lookups, old.lookups);
          this.sent = old.sent;
          this.since = old.since;
        }
      }
    } catch {
      /* no file yet: counting begins now */
    }
  }

  /** One request to the node. Sending a transaction is counted apart from looking something up. */
  count(method: string) {
    if (method === "sendTransaction") this.sent++;
    else this.lookups[method] = (this.lookups[method] ?? 0) + 1;
  }

  /** Counts every request this connection makes, single or batched. */
  watch(conn: Connection): this {
    const c = conn as any;
    const single = c._rpcRequest, batch = c._rpcBatchRequest;
    if (typeof single === "function") c._rpcRequest = (method: string, args: unknown[]) => { this.count(method); return single(method, args); };
    if (typeof batch === "function") c._rpcBatchRequest = (requests: { methodName: string }[]) => { for (const r of requests) this.count(r.methodName); return batch(requests); };
    return this;
  }

  snapshot(): MeterFile {
    return { name: this.name, role: this.role, since: this.since, at: this.now(), lookups: { ...this.lookups }, sent: this.sent };
  }

  /** Writes the totals now (whole file at once, so a reader never sees half of one). */
  write() {
    if (!this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = path.join(this.dir, `${this.name}.json`);
      fs.writeFileSync(file + ".tmp", JSON.stringify(this.snapshot()));
      fs.renameSync(file + ".tmp", file);
    } catch {
      /* counting is never worth stopping a daemon for */
    }
  }

  /** Writes the totals every 15 seconds until `stop`. */
  start(): this {
    this.write();
    this.timer = setInterval(() => this.write(), 15_000);
    this.timer.unref();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.write();
  }
}
