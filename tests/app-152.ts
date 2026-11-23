// 152H, 152I-A: fewer calls to the node. The Community page's supply rides on the shared
// reading; closed windows are read again every 10 minutes, the newest always the shared
// reading's; Health does the same; the helper's look for unpaid seats is one scan, not one a
// window; a wallet's NFTs are kept 5 minutes; the chain's clock is read every 10 minutes; and
// the reads of every NFT happen only when asked.
import { assert } from "chai";
import * as fs from "fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MINT_SIZE, MintLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { BN } from "@coral-xyz/anchor";
import { ChainView, ChoreRunner, ENTRY_SIZE, HEALTH_ENTRIES_MS, decodeEntry, fullHealth, newHealthCache, windowStart } from "../client/src";
import { supplyFrom, withLatest } from "../app/src/communityreads";

const MINT = new PublicKey("9Qwx5PjARoHDztt7wto2uedUj97cxGAC9MnhEtnTPBdx");
const ledger = { nftCount: 40, burned: 3, transmuted: 2, transmuteBurned: new BN("5000000000") };

function mintAccount(supply: bigint) {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: Keypair.generate().publicKey, supply, decimals: 9, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
  return { data, owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false, rentEpoch: 0 };
}
const snapOf = (accounts: [string, any][], entries: [number, any][] = [], l: any = ledger): any =>
  ({ slot: 1, readAt: 0, from: 0, to: 0, entries: new Map(entries), draws: new Map(), ledger: l, accounts: new Map(accounts) });

/** An almanac entry's bytes: opened, and closed and rolled if asked; `seats` seats. */
function entryBytes(o: { closed?: boolean; rolled?: boolean; seats?: number } = {}) {
  const d = Buffer.alloc(ENTRY_SIZE);
  d.writeBigUInt64LE(5n, 32);
  if (o.closed) d.writeBigUInt64LE(9n, 48);
  d.writeUInt32LE(o.seats ?? 0, 60);
  if (o.rolled) d[74] = 1;
  return d;
}

describe("152H-A: Community's supply from the shared reading", () => {
  it("ZIRAN's supply from the mint the reading carries, the NFT counts from its ledger", () => {
    const s = supplyFrom(MINT, snapOf([[MINT.toBase58(), mintAccount(1_234_500_000_000n)]]))!;
    assert.equal(s.supply, 1234.5);
    assert.deepEqual([s.nfts, s.minted, s.burned, s.transmuted, s.transmuteBurned], [37, 40, 3, 2, 5]);
  });
  it("nothing until the reading carries both", () => {
    assert.isNull(supplyFrom(MINT, null));
    assert.isNull(supplyFrom(MINT, snapOf([])), "the mint not in it yet");
    assert.isNull(supplyFrom(MINT, snapOf([[MINT.toBase58(), mintAccount(1n)]], [], null)), "no ledger");
  });
  it("the page reads neither for itself any more, and asks the shared reading to carry the mint", () => {
    const page = fs.readFileSync("app/src/pages/Community.tsx", "utf8");
    assert.notInclude(page, "getMint(");
    assert.notInclude(page, "z.ledger()");
    assert.include(page, "useViewSnap(z ? [z.addr.ziranMint] : [])");
  });
  it("a watched account rides in the shared reading's one batched call", async () => {
    let batched: string[] = [];
    const z: any = {
      timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 },
      almanac: new PublicKey("11111111111111111111111111111111"),
      addr: { ledger: Keypair.generate().publicKey, drawRecord: () => Keypair.generate().publicKey },
      position: (w: number, d: number) => w * 6 + d,
      program: { coder: { accounts: { decode: () => ({}) } } },
      conn: {
        async getSlot() { return 1; },
        async getBlockTime() { return 1; },
        async getAccountInfoAndContext(_a: any, o: any) { return { context: { slot: 1 }, value: { data: Buffer.alloc(o.dataSlice.length) } }; },
        async getMultipleAccountsInfo(keys: PublicKey[]) { batched = keys.map((k) => k.toBase58()); return keys.map(() => null); },
      },
    };
    const v = new ChainView(z);
    const un = v.watch(MINT);
    await v.refresh();
    assert.include(batched, MINT.toBase58());
    assert.equal(v.calls, 4, "the clock (2), the almanac and the one batch: no read of the mint alone");
    un();
  });
});

describe("152H-C: closed windows read again every 10 minutes; the newest from the shared reading", () => {
  it("the shared reading's copy replaces what was read; other windows stay as read", () => {
    const read = [0, 1, 2].map((w) => ({ ...decodeEntry(entryBytes({ closed: true })), window: w }));
    const fresh = decodeEntry(entryBytes({ closed: true, rolled: true, seats: 7 }));
    const got = withLatest(read, snapOf([], [[2, fresh]]));
    assert.isFalse(got[0].rollCaptured);
    assert.isTrue(got[2].rollCaptured);
    assert.equal(got[2].seats, 7);
    assert.equal(got[2].window, 2);
    assert.strictEqual(withLatest(read, null), read);
  });
  it("Community reads every closed window at most every 10 minutes (and when a window closes)", () => {
    const page = fs.readFileSync("app/src/pages/Community.tsx", "utf8");
    assert.match(page, /readEntries\(z, z\.timing\.first, lastClosed\) : null, 600_000, \[lastClosed\]\)/);
  });

  /** A chain whose almanac reads are counted; now in window 16 (index 15). */
  function healthStub() {
    const z: any = {
      almanacReads: 0,
      blockTimes: 0,
      timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 },
      slotsIn: () => 0,
      conn: {
        async getAccountInfo(_a: any, o: any) {
          z.almanacReads++;
          const from = (o.dataSlice.offset - 8) / ENTRY_SIZE, n = o.dataSlice.length / ENTRY_SIZE;
          return { data: Buffer.concat(Array.from({ length: n }, () => entryBytes({ closed: true, rolled: true }))) };
        },
        async getBlockTime() { z.blockTimes++; return 1_000; },
      },
      async entry() { return decodeEntry(entryBytes({ closed: true, rolled: true })); },
      async drawRecord() { return null; },
      acct: { nftRecord: { all: async () => [] } },
      async uncountedBurns() { return []; },
    };
    return z;
  }
  // The shared reading holds windows 13-15 (index), as it does near now.
  const reader = (z: any) => ({
    entry: (w: number) => z.entry(w),
    drawRecord: async () => null,
    held: (w: number) => (w >= 13 && w <= 15 ? decodeEntry(entryBytes({ closed: w < 15, rolled: w < 15 })) : undefined),
  });

  it("Health: the older of the last windows read once in 10 minutes, not every minute", async () => {
    const z = healthStub();
    const cache = newHealthCache();
    const now = windowStart(z.timing, 15)! + 600;
    for (let m = 0; m < 10; m++) await fullHealth(z, now + m * 60, 6, reader(z), cache, 1_000_000 + m * 60_000);
    assert.equal(z.almanacReads, 1, "ten minutes of checks: one read");
    await fullHealth(z, now + 600, 6, reader(z), cache, 1_000_000 + HEALTH_ENTRIES_MS);
    assert.equal(z.almanacReads, 2, "then read again");
    assert.isAtMost(z.blockTimes, 6, "a close's block time is asked once");
  });
  it("Health: the newest windows are the shared reading's, so a roll shows at once", async () => {
    const z = healthStub();
    const cache = newHealthCache();
    const now = windowStart(z.timing, 15)! + 600;
    let held = (w: number) => (w >= 13 && w <= 15 ? decodeEntry(entryBytes({ closed: true, rolled: w === 13 })) : undefined);
    const r: any = { entry: (w: number) => z.entry(w), drawRecord: async () => null, held: (w: number) => held(w) };
    let h = await fullHealth(z, now, 6, r, cache, 1_000_000);
    assert.isFalse(h.windows[0].rollCaptured, "window 15 (index 14): roll waiting");
    held = (w: number) => (w >= 13 && w <= 15 ? decodeEntry(entryBytes({ closed: true, rolled: true })) : undefined);
    h = await fullHealth(z, now + 60, 6, r, cache, 1_060_000);
    assert.isTrue(h.windows[0].rollCaptured, "rolled, a minute later, with no read of its own");
    assert.equal(z.almanacReads, 1);
  });
  it("without a cache, read every time, as before", async () => {
    const z = healthStub();
    const now = windowStart(z.timing, 15)! + 600;
    await fullHealth(z, now, 6, reader(z));
    await fullHealth(z, now, 6, reader(z));
    assert.equal(z.almanacReads, 2);
  });
  it("the chain's clock is read every 10 minutes by default", () => {
    const v = new ChainView({ timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 } } as any);
    assert.equal(v.o.clockEveryMs, 600_000);
  });
});

describe("152H-B: the helper's look for unpaid seats is one scan", () => {
  it("one scan of every unpaid seat, kept to the rolled windows with seats in the look-back", async () => {
    const scans: number[] = [];
    // Windows 2-9 (index) in the look-back; 5 isn't rolled, 6 has no seats.
    const entry = (w: number) => entryBytes({ closed: true, rolled: w !== 5, seats: w === 6 ? 0 : 3 });
    const holders = new Map<number, PublicKey>();
    const unpaid = [[2, 0], [3, 1], [5, 2], [9, 3], [9, 4], [1, 5], [10, 6]].map(([w, n]) => {
      const holder = Keypair.generate().publicKey;
      holders.set(n, holder);
      return { account: { number: n, seat: { window: w, settled: false, holder } } };
    });
    const z: any = {
      timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 },
      almanac: new PublicKey("11111111111111111111111111111111"),
      conn: {
        async getAccountInfo(_a: any, o: any) {
          const from = (o.dataSlice.offset - 8) / ENTRY_SIZE, n = o.dataSlice.length / ENTRY_SIZE;
          return { data: Buffer.concat(Array.from({ length: n }, (_, i) => entry(from + i))) };
        },
        // Every holder has a ZIRAN account.
        async getMultipleAccountsInfo(keys: PublicKey[]) { return keys.map(() => ({ owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(165) })); },
      },
      ziranAccount: (h: PublicKey) => h,
      acct: { nftRecord: { all: async (f: any[]) => { scans.push(f.length); return unpaid; } } },
    };
    const view: any = { watch: () => () => {} };
    const r = new ChoreRunner(z, Keypair.generate(), () => {}, { view }) as any;
    r.passes = 8; // its first run
    await r.scanSeats(11); // last closed 11: the newest it settles is 9, back to 2
    assert.deepEqual(scans, [1], "one scan, filtered by unpaid alone - not one a window");
    assert.deepEqual([...r.seats.keys()].sort(), [0, 1, 3, 4], "windows 2, 3 and 9; not 5 (no roll), 1 or 10 (outside the look-back)");
    assert.isTrue(r.seats.get(3).holder.equals(holders.get(3)!));
    assert.equal([...r.seats.values()][0].window, 9, "newest first, as before");
  });
});

describe("152H-D: a wallet's NFTs kept 5 minutes", () => {
  it("kept 5 minutes, and dropped at once after your own mint, burn or send", () => {
    const chain = fs.readFileSync("app/src/chain.tsx", "utf8");
    assert.include(chain, "export const HELD_KEEP_MS = 5 * 60_000;");
    assert.include(chain, "Date.now() - hit.at < HELD_KEEP_MS");
    const detail = fs.readFileSync("app/src/pages/NftDetail.tsx", "utf8");
    assert.isAtLeast((detail.match(/forgetHeld\(\)/g) ?? []).length, 4, "the NFT page's burn, transmute and sends drop it");
  });
});

describe("152I-A: the reads of every NFT only when asked", () => {
  const page = fs.readFileSync("app/src/pages/Community.tsx", "utf8");
  it("not polled: read from the Show button, kept for the visit", () => {
    assert.notMatch(page, /usePoll\(z \? \(\) => allNftTotals/);
    assert.notMatch(page, /usePoll\(z \? \(\) => holderSpread/);
    assert.include(page, "Promise.all([allNftTotals(z), holderSpread(z)])");
    assert.include(page, 'onClick={() => void show()}');
  });
  it("says plainly when the node refuses", () => {
    assert.include(page, "Some nodes refuse reads of every NFT at once.");
    assert.include(page, '"Try again"');
  });
});
