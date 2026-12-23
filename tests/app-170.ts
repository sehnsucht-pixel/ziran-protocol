// 170A-170C: a wallet's NFTs found by number on a node without getAssetsByOwner; a node's own
// limit on batched reads learned from its refusal; the node test's words.
import { assert } from "chai";
import * as fs from "fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { Addresses, CORE_PROGRAM_ID, RECORD_NUMBER_OFFSET, accountsCap, batchLimitOf, heldByNumber, limitBatches } from "../client/src";
import { nodeTestWords } from "../app/src/ownnode";

const read = (p: string) => fs.readFileSync(p, "utf8");
const programId = new PublicKey(Buffer.alloc(32, 7));
const me = Keypair.generate().publicKey, other = Keypair.generate().publicKey;

/** A chain of `count` NFTs, `mine` held by `me`, `burned` gone; its node takes `cap` accounts a
 *  read, and answers the reads listed in `busy` (by number, from 1) with a 429. */
function chain(count: number, mine: number[], burned: number[] = [], cap = 100, busy: number[] = []) {
  const addr = new Addresses(programId);
  const assets = new Map<string, number>(), records = new Map<string, number>();
  for (let n = 1; n <= count; n++) { assets.set(addr.asset(n).toBase58(), n); records.set(addr.nftRecord(n).toBase58(), n); }
  const sizes: number[] = [];
  let calls = 0;
  const conn = new Connection("http://127.0.0.1:1");
  (conn as any).getMultipleAccountsInfo = async (keys: PublicKey[]) => {
    calls++;
    if (busy.includes(calls)) throw new Error("429 Too Many Requests");
    if (keys.length > cap) throw new Error(`403 Forbidden: A maximum of ${cap} accounts is allowed. No limit on a dedicated node`);
    sizes.push(keys.length);
    return keys.map((k) => {
      const a = assets.get(k.toBase58()), r = records.get(k.toBase58());
      if (a) return burned.includes(a) ? { owner: CORE_PROGRAM_ID, data: Buffer.from([0]) } : { owner: CORE_PROGRAM_ID, data: Buffer.concat([Buffer.from([1]), (mine.includes(a) ? me : other).toBuffer()]) };
      const d = Buffer.alloc(236 - RECORD_NUMBER_OFFSET);
      d.writeUInt32LE(r!, 0);
      d[4] = r! <= 100 ? 1 : 2; // chapter
      return { owner: programId, data: d };
    });
  };
  limitBatches(conn, 100);
  return { z: { conn, addr, ledger: async () => ({ nftCount: count }) } as any, sizes };
}
const slept: number[] = [];
const pace = { sleep: async (ms: number) => { slept.push(ms); } };

describe("170A: a wallet's NFTs by number", () => {
  it("only the wallet's own, with the chapter from each record; a burned one left out", async () => {
    const { z, sizes } = chain(250, [3, 99, 101, 240], [99]);
    const held = await heldByNumber(z, me, pace);
    assert.deepEqual(held.map((h) => [h.number, h.chapter]), [[3, 1], [101, 2], [240, 2]]);
    assert.isTrue(held.every((h) => h.asset.equals(z.addr.asset(h.number))));
    assert.deepEqual(sizes, [100, 100, 50, 3], "three reads for the owners, one for the records");
  });
  it("none held, or none minted yet: an empty list, not an error", async () => {
    assert.deepEqual(await heldByNumber(chain(20, []).z, me, pace), []);
    const { z, sizes } = chain(0, []);
    assert.deepEqual(await heldByNumber(z, me, pace), []);
    assert.deepEqual(sizes, []);
  });
  it("a node that takes only 10 a read: learned from its refusal, once, and kept to", async () => {
    const { z, sizes } = chain(45, [2, 11, 45], [], 10);
    assert.deepEqual((await heldByNumber(z, me, pace)).map((h) => h.number), [2, 11, 45]);
    assert.equal(batchLimitOf(z.conn), 10);
    assert.isTrue(sizes.every((n) => n <= 10));
    assert.equal(sizes.reduce((a, b) => a + b, 0), 45 + 3, "each read once");
  });
  it("a 429 partway is waited out, with nothing missed or doubled", async () => {
    const { z } = chain(250, [3, 150, 240], [], 100, [2]);
    assert.deepEqual((await heldByNumber(z, me, pace)).map((h) => h.number), [3, 150, 240]);
    assert.include(slept, 2_000);
  });
});

describe("170A: a node's limit on batched reads", () => {
  it("read from its refusal; anything else isn't one", () => {
    assert.equal(accountsCap(new Error("403 Forbidden: A maximum of 10 accounts is allowed.")), 10);
    assert.equal(accountsCap(new Error("failed to get info: Too many inputs provided; max 5")), 5);
    assert.isNull(accountsCap(new Error("429 Too Many Requests")));
  });
  it("other errors still pass straight through, and a cap no smaller than asked doesn't loop", async () => {
    for (const msg of ["fetch failed", "A maximum of 100 accounts is allowed"]) {
      const conn = new Connection("http://127.0.0.1:1");
      let n = 0;
      (conn as any).getMultipleAccountsInfo = async () => { n++; throw new Error(msg); };
      limitBatches(conn, 100);
      let err: any;
      await conn.getMultipleAccountsInfo([me]).catch((e) => { err = e; });
      assert.equal(err?.message, msg);
      assert.equal(n, 1);
    }
  });
});

describe("170B, 170C: the words", () => {
  it("a node without the lookup isn't called unable to mine", () => {
    assert.include(nodeTestWords(false), "finds your NFTs by number");
    assert.notMatch(nodeTestWords(false), /can't/);
    for (const f of ["app/src/chain.tsx", "app/src/nodesetup.tsx", "app/src/ownnode.ts"]) assert.notInclude(read(f), "can't mine");
  });
  it("QuickNode isn't offered as a free node; Alchemy is, since it minted and mined (172A)", () => {
    for (const f of ["app/src/nodesetup.tsx", "docs/ZIRAN-User-Guide-v3.md"]) { assert.notMatch(read(f), /QuickNode/i, f); assert.match(read(f), /Helius or Alchemy/, f); }
  });
  it("the site: by number where there's no lookup, never Core's scan off the play chain", () => {
    assert.include(read("app/src/chain.tsx"), "return scanAllowed() ? heldByScan(z, owner) : heldByNumber(z, owner, { sleep });");
  });
});
