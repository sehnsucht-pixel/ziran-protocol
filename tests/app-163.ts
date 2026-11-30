// 163A-163C: every NFT's totals and holders read by number, in batches, in the background -
// never a scan of all of Core, which public mainnet nodes refuse.
import { assert } from "chai";
import * as fs from "fs";
import { PublicKey } from "@solana/web3.js";
import { BATCH, RECORD_NUMBER_OFFSET, RECORD_TOTALS_OFFSET, batches, nftTotalsFor, ownersOf, spreadFrom } from "../client/src";
import { COLLECTION_KEEP_MS, COLLECTION_PACE_MS, COLLECTION_RETRY_MS, CollectionReader, type CollectionDeps } from "../app/src/collectionreader";

const SLICE = RECORD_TOTALS_OFFSET + 28 - RECORD_NUMBER_OFFSET;
const key = (kind: number, n: number) => { const b = Buffer.alloc(32); b[0] = kind; b.writeUInt32LE(n, 1); return new PublicKey(b); };
const owner = (i: number) => key(9, i).toBase58();

/** A stand-in chain of `count` NFTs: NFT n is held by `holderOf(n)`, or burned (null). */
function chain(count: number, holderOf: (n: number) => number | null, opts: { failAt?: number } = {}) {
  const calls: { keys: PublicKey[]; slice: any }[] = [];
  let n = 0;
  const conn = {
    async getMultipleAccountsInfo(keys: PublicKey[], cfg: any) {
      n++;
      if (opts.failAt === n) throw new Error("403 Forbidden: Access forbidden");
      calls.push({ keys, slice: cfg?.dataSlice });
      return keys.map((k) => {
        const b = k.toBuffer(), kind = b[0], num = b.readUInt32LE(1);
        if (num < 1 || num > count) return null;
        if (kind === 1) {
          // A record's slice: number, chapter, then its totals.
          const d = Buffer.alloc(SLICE);
          d.writeUInt32LE(num, 0); d[4] = 1 + (num % 81);
          const t = RECORD_TOTALS_OFFSET - RECORD_NUMBER_OFFSET;
          d.writeBigUInt64LE(BigInt(num) * 1_000_000_000n, t); d.writeUInt32LE(num, t + 8);
          return { data: d };
        }
        const h = holderOf(num);
        if (h === null) return { data: Buffer.from([0]) }; // Core leaves a burned asset a single byte
        return { data: Buffer.concat([Buffer.from([1]), key(9, h).toBuffer()]) };
      });
    },
  };
  const z = { conn, addr: { nftRecord: (n: number) => key(1, n), asset: (n: number) => key(2, n) } } as any;
  return { z, calls };
}

function deps(over: Partial<CollectionDeps> = {}) {
  const slept: number[] = [];
  const kept = new Map<string, string>();
  let clock = 1_000_000;
  const d: CollectionDeps & { slept: number[]; kept: Map<string, string>; advance(ms: number): void } = {
    slept, kept,
    advance(ms) { clock += ms; },
    sleep: async (ms) => { slept.push(ms); clock += ms; },
    now: () => clock,
    hidden: () => false,
    store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); } } as any,
    describe: (e) => String((e as Error).message),
    batch: 100,
    ...over,
  };
  return d;
}

describe("163A: the collection read by number, in batches", () => {
  it("batches of 100, numbers from 1", () => {
    assert.equal(BATCH, 100);
    assert.deepEqual(batches(0), []);
    const b = batches(250);
    assert.deepEqual(b.map((x) => [x[0], x[x.length - 1], x.length]), [[1, 100, 100], [101, 200, 100], [201, 250, 50]]);
  });

  it("owners from each asset's kind and owner bytes; a burned one is null", async () => {
    const { z, calls } = chain(5, (n) => (n === 3 ? null : n % 2));
    const o = await ownersOf(z, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(o, [owner(1), owner(0), null, owner(0), owner(1), null]);
    assert.deepEqual(calls[0].slice, { offset: 0, length: 33 });
    assert.isTrue(calls[0].keys[0].equals(z.addr.asset(1)));
  });

  it("totals from each record's slice", async () => {
    const { z, calls } = chain(3, () => 0);
    const t = await nftTotalsFor(z, [1, 2, 3, 4]);
    assert.deepEqual(t.map((x) => [x.number, x.paid, x.seats]), [[1, 1_000_000_000n, 1], [2, 2_000_000_000n, 2], [3, 3_000_000_000n, 3]]);
    assert.deepEqual(calls[0].slice, { offset: RECORD_NUMBER_OFFSET, length: SLICE });
  });

  it("the spread from owners: burned ones left out", () => {
    const s = spreadFrom([owner(1), owner(1), owner(1), owner(2), null]);
    assert.equal(s.nfts, 4);
    assert.equal(s.holders, 2);
    assert.equal(s.largest, 0.75);
    assert.equal(s.most, 3);
  });

  it("the site no longer scans all of Core, or every record at once", () => {
    const page = fs.readFileSync("app/src/pages/Community.tsx", "utf8");
    const reader = fs.readFileSync("app/src/collectionreader.ts", "utf8");
    for (const src of [page, reader]) {
      assert.notInclude(src, "holderSpread(");
      assert.notInclude(src, "allNftTotals(");
      assert.notInclude(src, "getProgramAccounts");
    }
  });
});

describe("163B, 163C: in the background from soon after the site opens", () => {
  it("one full reading: records then owners, a batch at a time, paced", async () => {
    const { z, calls } = chain(250, (n) => (n <= 200 ? 7 : n));
    const d = deps();
    const r = new CollectionReader(z, async () => 250, d, "k");
    const seen: number[] = [];
    r.subscribe((s) => seen.push(s.read));
    assert.isTrue(await r.pass());
    assert.equal(calls.length, 6, "3 batches, a records read and an owners read each");
    assert.deepEqual(calls.map((c) => c.keys.length), [100, 100, 100, 100, 50, 50]);
    assert.isTrue(d.slept.length >= 6 && d.slept.every((ms) => ms === COLLECTION_PACE_MS), "a pause between reads");
    assert.includeMembers(seen, [100, 200, 250]);
    const done = r.state.done!;
    assert.equal(done.nfts.length, 250);
    assert.equal(done.spread.holders, 51);
    assert.equal(done.spread.most, 200);
  });

  it("kept in the browser for 10 minutes: a new visit has it at once, a later one reads again", async () => {
    const { z } = chain(3, () => 1);
    const d = deps();
    await new CollectionReader(z, async () => 3, d, "k").pass();
    const again = new CollectionReader(z, async () => 3, d, "k");
    assert.equal(again.state.done?.nfts.length, 3);
    assert.equal(again.state.done?.nfts[2].paid, 3_000_000_000n, "the big numbers come back whole");
    d.advance(COLLECTION_KEEP_MS);
    assert.isNull(new CollectionReader(z, async () => 3, d, "k").state.done);
  });

  it("nothing read while the tab is hidden", async () => {
    const { z, calls } = chain(3, () => 1);
    let hiddenFor = 2;
    const d = deps({ hidden: () => hiddenFor-- > 0 });
    await new CollectionReader(z, async () => 3, d, "k").pass();
    assert.deepEqual(d.slept.slice(0, 2), [5_000, 5_000]);
    assert.equal(calls.length, 2);
  });

  it("a refused read is said, and tried again 30 seconds later", async () => {
    const { z } = chain(3, () => 1, { failAt: 1 });
    const d = deps();
    const r = new CollectionReader(z, async () => 3, d, "k");
    let problem: string | null = null;
    r.subscribe((s) => { if (s.problem) problem = s.problem; if (s.done) r.stop(); });
    await r.run(0);
    assert.include(problem!, "403");
    assert.include(d.slept, COLLECTION_RETRY_MS);
    assert.equal(r.state.done?.nfts.length, 3, "the second try read it all");
  });

  it("started by the chain provider once the program loads; Show reveals what's read", () => {
    const chainSrc = fs.readFileSync("app/src/chain.tsx", "utf8");
    assert.include(chainSrc, "return startCollection(z, {");
    const page = fs.readFileSync("app/src/pages/Community.tsx", "utf8");
    assert.include(page, "const c = useCollection();");
    assert.include(page, "onClick={() => setShown(true)}");
    assert.include(page, "It tries again in 30 seconds.");
  });
});
