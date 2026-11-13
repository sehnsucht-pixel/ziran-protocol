// 138: the reads behind the miner's 180 almanac reads a minute, and the genesis record's.
import { assert } from "chai";
import * as fs from "fs";
import { AnchorProvider, Program } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Ziran } from "../client/src";

/** A Ziran on a connection that records every read and answers none. */
function zOffline() {
  const reads: string[] = [];
  const conn: any = new Proxy({}, {
    get: (_t, name) => {
      if (name === "rpcEndpoint") return "http://offline";
      if (name === "commitment") return "confirmed";
      return (...args: any[]) => { reads.push(`${String(name)}(${args[0]?.toBase58?.() ?? ""})`); throw new Error(`read ${String(name)} while building`); };
    },
  });
  const idl = JSON.parse(fs.readFileSync("deploy/devnet/ziran.json", "utf8"));
  const provider = new AnchorProvider(conn, { publicKey: Keypair.generate().publicKey, signTransaction: async (t: any) => t, signAllTransactions: async (t: any) => t } as any, {});
  const z = new Ziran(new Program(idl, provider));
  Object.assign(z, { almanac: Keypair.generate().publicKey, ring: 18, timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 } });
  return { z, reads };
}

describe("building an instruction reads nothing from the chain (138E)", () => {
  it("every instruction the site and the chores send", async () => {
    const { z, reads } = zOffline();
    const me = Keypair.generate().publicKey;
    const other = Keypair.generate().publicKey;
    const built = [
      await z.openWindowIx(12),
      await z.openDrawIx(me, 12, 1),
      await z.closeDrawIx(12, 1),
      await z.captureDrawRollIx(12, 1),
      await z.submitTicketIx(me, 12, 1, new Uint8Array(8), new Uint8Array(16)),
      await z.mintNftIx(me, 12, 1, 7, Keypair.generate().publicKey),
      await z.closeTicketIx(Keypair.generate().publicKey, me, 3),
      await z.submitProofsIx(me, 12, 7, [1n, 2n]),
      await z.settleIx(me, 7, other),
      await z.burnNftIx(me, 7),
      await z.transmuteIx(me, 7),
      await z.recordBurnIx(me, 7),
    ];
    assert.lengthOf(built, 12);
    assert.deepEqual(reads, [], "no account looked up while building");
  });

  it("settle names the ZIRAN mint and the holder's ZIRAN account the program expects", async () => {
    const { z } = zOffline();
    const holder = Keypair.generate().publicKey;
    const ix = await z.settleIx(Keypair.generate().publicKey, 7, holder);
    const keys = ix.keys.map((k) => k.pubkey.toBase58());
    assert.include(keys, z.addr.ziranMint.toBase58());
    assert.include(keys, z.ziranAccount(holder).toBase58());
  });

  it("minting a win names the collection", async () => {
    const { z } = zOffline();
    const ix = await z.mintNftIx(Keypair.generate().publicKey, 12, 1, 7, Keypair.generate().publicKey);
    assert.include(ix.keys.map((k) => k.pubkey.toBase58()), z.addr.collection.toBase58());
  });
});

import { ENTRY_KEEP_MS, ENTRY_SIZE, countUnpaid, entryFinal, windowEnd } from "../client/src";
import { accountName, setAccountNames } from "../app/src/callcount";

/** A Ziran whose almanac answers with a record per window, counting reads. */
function zEntries(state: (w: number) => { closed: boolean; rolled: boolean }) {
  const reads: number[] = [];
  const conn: any = {
    async getAccountInfo(_a: PublicKey, o: any) {
      const w = (o.dataSlice.offset - 8) / ENTRY_SIZE;
      reads.push(w);
      const d = Buffer.alloc(ENTRY_SIZE);
      const s = state(w);
      d.writeBigUInt64LE(5n, 32); // opened
      if (s.closed) d.writeBigUInt64LE(9n, 48);
      if (s.rolled) d[74] = 1;
      return { data: d };
    },
  };
  const z = Object.create(Ziran.prototype) as Ziran;
  Object.assign(z, { program: { provider: { connection: conn } }, almanac: Keypair.generate().publicKey, timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 }, entryReading: new Map() });
  return { z, reads };
}

describe("a window's record read at most every 10 s per page, a final one kept (138A, 138B)", () => {
  const realNow = Date.now;
  let clock = 0;
  beforeEach(() => { Date.now = () => clock; });
  afterEach(() => { Date.now = realNow; });

  it("off (the chain tests, the tower's chores): every ask is a read, as before", async () => {
    const { z, reads } = zEntries(() => ({ closed: false, rolled: false }));
    clock = 1_000;
    await z.entry(3); await z.entry(3);
    assert.deepEqual(reads, [3, 3]);
  });

  it("on: asked again within 10 s, the last answer; after, read again", async () => {
    const { z, reads } = zEntries(() => ({ closed: false, rolled: false }));
    z.entryCache = new Map();
    clock = 1_000_000;
    await z.entry(3);
    clock += ENTRY_KEEP_MS - 1;
    await z.entry(3);
    assert.deepEqual(reads, [3]);
    clock += 1;
    await z.entry(3);
    assert.deepEqual(reads, [3, 3]);
  });

  it("asked many times at once, one read", async () => {
    const { z, reads } = zEntries(() => ({ closed: false, rolled: false }));
    z.entryCache = new Map();
    clock = 1_000_000;
    await Promise.all([z.entry(4), z.entry(4), z.entry(4)]);
    assert.deepEqual(reads, [4]);
  });

  it("the check before a chore reads fresh, whatever is kept", async () => {
    const { z, reads } = zEntries(() => ({ closed: false, rolled: false }));
    z.entryCache = new Map();
    clock = 1_000_000;
    await z.entry(3);
    await z.entry(3, { fresh: true });
    assert.deepEqual(reads, [3, 3]);
  });

  it("a final record - closed, rolled, two draws past its end - is kept for good", async () => {
    const { z, reads } = zEntries(() => ({ closed: true, rolled: true }));
    z.entryCache = new Map();
    const end = windowEnd(z.timing, 2)! * 1000;
    clock = end + 2 * 1_800_000 + 1;
    await z.entry(2);
    clock += 24 * 3_600_000;
    await z.entry(2);
    assert.deepEqual(reads, [2], "an hour on, a day on: no read");
  });

  it("what isn't final yet: open, not rolled, or its last draw maybe not closed", () => {
    const t = { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 };
    const e = (closed: boolean, rolled: boolean, aged = false) => ({ closedSlot: closed ? 9 : 0, rollCaptured: rolled, agedOut: aged }) as any;
    const end = windowEnd(t, 2)!;
    const later = end + 2 * 1_800 + 1;
    assert.isTrue(entryFinal(t, 2, e(true, true), later));
    assert.isTrue(entryFinal(t, 2, e(true, false, true), later), "aged out counts as done");
    assert.isFalse(entryFinal(t, 2, e(false, false), later));
    assert.isFalse(entryFinal(t, 2, e(true, false), later));
    assert.isFalse(entryFinal(t, 2, e(true, true), end + 60), "its last draw may still close");
  });
});

describe("the panel names which windows an almanac read asked for (138C)", () => {
  it("one window, or a run of them, shown from 1", () => {
    setAccountNames({ fixed: new Map([["Alm", "the almanac"]]), kinds: new Map(), owners: new Map(), program: "P", almanac: "Alm", entrySize: ENTRY_SIZE });
    assert.equal(accountName("Alm@2-2"), "the almanac, window 3");
    assert.equal(accountName("Alm@10-12"), "the almanac, windows 11-13");
    assert.equal(accountName("Alm"), "the almanac");
  });
});

describe("unpaid seats counted by how long they've waited, older ones too (138D)", () => {
  it("matches the old look-back, and counts what it missed", () => {
    const lastClosed = 12, lookback = 8, after = 2;
    const seats = [13, 12, 11, 10, 9, 5, 4, 3, 1, 0].map((window) => ({ window }));
    // The old rule, window by window over the look-back.
    let waiting = 0, long = 0;
    for (let w = lastClosed; w > lastClosed - lookback; w--) {
      const n = seats.filter((s) => s.window === w).length;
      waiting += n;
      if (w <= lastClosed - after) long += n;
    }
    const u = countUnpaid(seats, lastClosed, lookback, after);
    assert.equal(u.waiting, waiting);
    assert.equal(u.waitingLong, long);
    assert.equal(u.older, 4, "windows 5, 4, 2 and 1 (shown from 1) - past the look-back");
  });
});
