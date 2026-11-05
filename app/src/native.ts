// The native miner (88A, 98A-98F): `ziran-miner` running on this same computer, solving
// ticket puzzles at full speed. The site gives it the puzzle and takes its answers; the
// wallet still signs every ticket here. It listens on 127.0.0.1 only and answers only
// Ziran's own site addresses (and any it was started with), so a page elsewhere can't use it.
import { limit } from "./timer";

export const NATIVE_URL = "http://127.0.0.1:47681";

export interface NativeStatus {
  rate: number;
  threads: number;
  version: string;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g)!.map((h) => parseInt(h, 16)));

async function call(path: string, init?: RequestInit): Promise<any> {
  // text/plain keeps the request simple for the browser; the miner reads the JSON anyway.
  const r = await limit(fetch(`${NATIVE_URL}${path}`, { ...init, headers: { "Content-Type": "text/plain" } }), "the native miner", 3000);
  if (r.status === 410) throw new Error("job over");
  if (!r.ok) throw new Error(`the native miner answered ${r.status}`);
  return r.json();
}

/** The miner's state, or null when it isn't running (or won't answer this site). */
export async function nativeStatus(): Promise<NativeStatus | null> {
  try {
    const s = await call("/status");
    return s?.miner === "ziran-miner" ? { rate: Number(s.rate) || 0, threads: Number(s.threads) || 0, version: String(s.version) } : null;
  } catch {
    return null;
  }
}

/** Ticket answers from the native miner, one puzzle at a time. `next` gives the next answer
 *  for the puzzle, waiting for one until `deadlineMs` (then null); it throws if the miner
 *  stops answering, so the caller can fall back to the browser. */
export class NativeTickets {
  private job = -1;
  private key = "";
  private from = 0;
  private queue: { nonce: Uint8Array; digest: Uint8Array }[] = [];

  async next(challenge: Uint8Array, bits: number, deadlineMs: number, wait: (ms: number) => Promise<void>, stopped: () => boolean) {
    const key = `${hex(challenge)}:${bits}`;
    if (key !== this.key) {
      const r = await call("/job", { method: "POST", body: JSON.stringify({ challenge: hex(challenge), bits }) });
      this.job = Number(r.job);
      this.key = key;
      this.from = 0;
      this.queue = [];
    }
    while (!this.queue.length) {
      if (stopped() || Date.now() >= deadlineMs) return null;
      const r = await call(`/solutions?job=${this.job}&from=${this.from}`);
      for (const [n, d] of r.solutions as [string, string][]) this.queue.push({ nonce: unhex(n), digest: unhex(d) });
      this.from = Number(r.next);
      if (!this.queue.length) await wait(400);
    }
    return this.queue.shift()!;
  }

  async stop() {
    this.key = "";
    try { await call("/stop", { method: "POST", body: "{}" }); } catch { /* not running */ }
  }
}
