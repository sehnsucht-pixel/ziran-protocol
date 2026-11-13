// 139: seats held up by an old window - the miner and helpers finish the window at any age,
// Mine says so, and Health names the windows.
import { assert } from "chai";
import { ENTRY_SIZE, NO_WINDOW, fullHealth, newHealthCache, windowStart } from "../client/src";
import { stuckLine } from "../app/src/minerstatus";

describe("Mine says when NFTs are held up by an old window (139C)", () => {
  it("how many, which windows and what for; nothing when none", () => {
    assert.isNull(stuckLine(null));
    const line = stuckLine({ nfts: 7, windows: [{ window: 1, what: "its roll" }] })!;
    assert.include(line, "7 of your NFTs can't send proofs");
    assert.include(line, "window 2 (its roll)");
    assert.include(line, "approve in your wallet if it asks");
  });
});

describe("Health names the windows older unpaid seats are in (139D)", () => {
  /** A chain: window states by index; unpaid seats in the given windows. */
  function zStub(state: (w: number) => { closed: boolean; rolled: boolean }, unpaid: number[]) {
    const timing = { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 };
    const entry = (w: number) => {
      const d = Buffer.alloc(ENTRY_SIZE);
      const s = state(w);
      d.writeBigUInt64LE(5n, 32);
      if (s.closed) d.writeBigUInt64LE(9n, 48);
      if (s.rolled) d[74] = 1;
      return d;
    };
    const z: any = {
      timing,
      almanac: { toBase58: () => "Alm" },
      slotsIn: () => 0,
      conn: {
        async getAccountInfo(_a: any, o: any) {
          const from = (o.dataSlice.offset - 8) / ENTRY_SIZE, n = o.dataSlice.length / ENTRY_SIZE;
          return { data: Buffer.concat(Array.from({ length: n }, (_, i) => entry(from + i))) };
        },
        async getBlockTime() { return null; },
      },
      async entry(w: number) { const { decodeEntry } = await import("../client/src/accounts"); return decodeEntry(entry(w)); },
      async drawRecord() { return null; },
      acct: { nftRecord: { all: async () => unpaid.map((w, i) => ({ account: { number: i, seat: { window: w, settled: false } } })) } },
      async uncountedBurns() { return []; },
    };
    return z;
  }

  it("each older window with its seats, and whether it waits for closing, its roll, or nothing", async () => {
    // Now in window 16 (index 15): last closed 14; the look-back reaches back to 7.
    const z = zStub((w) => ({ closed: w !== 2, rolled: w !== 1 && w !== 2 }), [1, 1, 1, 2, 3, 3, 13, NO_WINDOW]);
    const now = windowStart(z.timing, 15)! + 60;
    const h = await fullHealth(z, now, 6, z, newHealthCache(), 1_000_000);
    assert.equal(h.seatsOlder, 6);
    assert.deepEqual(h.olderWindows, [
      { window: 1, seats: 3, waiting: "its roll" },
      { window: 2, seats: 1, waiting: "closing" },
      { window: 3, seats: 2, waiting: null },
    ]);
    assert.equal(h.seatsWaiting, 1, "window 14's seat, in the look-back");
  });
});

import { Keypair } from "@solana/web3.js";
import { ChoreRunner } from "../client/src";

describe("helpers find windows holding seats up, at any age (139B)", () => {
  it("unpaid seats' windows older than the passes reach, not closed or without a roll", async () => {
    const state: Record<number, { closed: boolean; rolled: boolean }> = { 1: { closed: true, rolled: false }, 2: { closed: false, rolled: false }, 3: { closed: true, rolled: true } };
    const reads: number[] = [];
    const z: any = {
      timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 },
      acct: { nftRecord: { all: async () => [1, 1, 2, 3, 13, 14].map((w, i) => ({ account: { number: i, seat: { window: w, settled: false } } })) } },
      async entry(w: number) { reads.push(w); const s = state[w] ?? { closed: true, rolled: true }; return { closedSlot: s.closed ? 9 : 0, openedSlot: 5, rollCaptured: s.rolled } as any; },
    };
    const view: any = { watch: () => () => {} };
    const r = new ChoreRunner(z, Keypair.generate(), () => {}, { view }) as any;
    await r.scanStuck(13);
    assert.deepEqual(reads, [], "staggered: not in the first passes");
    r.passes = 12; // its first run, after 11 passes
    await r.scanStuck(13); // the passes reach windows 13-15
    assert.deepEqual([...r.stuck.keys()].sort(), [1, 2]);
    assert.deepEqual(reads.sort(), [1, 2, 3], "only windows older than the passes reach are read");
    // Not again until the scan is due (every 5 minutes).
    reads.length = 0;
    await r.scanStuck(13);
    assert.deepEqual(reads, []);
  });
});
