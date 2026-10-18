// 51F: the site's reading of a public network in fewer requests (daemons/src/passreads.ts).
// No chain: a stand-in connection counts what is asked of it.

import { Keypair, PublicKey } from "@solana/web3.js";
import { assert } from "chai";
import { BATCH, FORGET_AFTER_PASSES, PassReads } from "../daemons/src/passreads";

/** A connection that knows some accounts and counts every request. */
function standIn(accounts: Map<string, { lamports: number; data: Buffer }>) {
  const asked = { single: 0, withContext: 0, balance: 0, batches: 0, batchSizes: [] as number[] };
  const info = (k: PublicKey) => {
    const a = accounts.get(k.toBase58());
    return a ? { lamports: a.lamports, data: a.data, owner: PublicKey.default, executable: false, rentEpoch: 0 } : null;
  };
  const conn: any = {
    getAccountInfo: async (k: PublicKey) => { asked.single++; return info(k); },
    getAccountInfoAndContext: async (k: PublicKey) => { asked.withContext++; return { context: { slot: 7 }, value: info(k) }; },
    getBalance: async (k: PublicKey) => { asked.balance++; return accounts.get(k.toBase58())?.lamports ?? 0; },
    getMultipleAccountsInfoAndContext: async (ks: PublicKey[]) => { asked.batches++; asked.batchSizes.push(ks.length); return { context: { slot: 9 }, value: ks.map(info) }; },
  };
  return { conn, asked };
}

describe("51F: the site's reading in one batch (passreads.ts)", () => {
  const keys = Array.from({ length: 3 }, () => Keypair.generate().publicKey);
  const missing = Keypair.generate().publicKey;
  const accounts = new Map(keys.map((k, i) => [k.toBase58(), { lamports: 1000 * (i + 1), data: Buffer.from([i]) }]));

  it("asks once for each new account, then reads every remembered one in one batch", async () => {
    const { conn, asked } = standIn(accounts);
    const reads = new PassReads(conn);
    const pass = () => reads.run(async () => ({
      a: (await conn.getAccountInfo(keys[0]))?.data[0],
      b: (await conn.getAccountInfoAndContext(keys[1])).value?.data[0],
      c: await conn.getBalance(keys[2]),
      none: await conn.getAccountInfo(missing),
      noBalance: await conn.getBalance(missing),
    }));
    const first = await pass();
    assert.deepEqual(first, { a: 0, b: 1, c: 3000, none: null, noBalance: 0 });
    assert.deepEqual([asked.single, asked.withContext, asked.balance, asked.batches], [2, 1, 1, 0], "the first pass knows nothing yet (the missing account's balance comes from its read just before)");
    const second = await pass();
    assert.deepEqual(second, first, "the same answers");
    assert.deepEqual([asked.single, asked.withContext, asked.balance, asked.batches], [2, 1, 1, 1], "the second pass: one batch and nothing else");
    assert.deepEqual(asked.batchSizes, [4]);
    assert.equal(reads.remembered, 4);
  });

  it("answers Anchor's read with the batch's slot, and puts the connection back afterwards", async () => {
    const { conn } = standIn(accounts);
    const plain = conn.getAccountInfo, withContext = conn.getAccountInfoAndContext, balance = conn.getBalance;
    const reads = new PassReads(conn);
    await reads.run(async () => conn.getAccountInfoAndContext(keys[0]));
    const got = await reads.run(async () => conn.getAccountInfoAndContext(keys[0]));
    assert.equal(got.context.slot, 9);
    assert.equal(conn.getAccountInfo, plain);
    assert.equal(conn.getAccountInfoAndContext, withContext);
    assert.equal(conn.getBalance, balance);
    // ...also when the pass fails.
    try { await reads.run(async () => { throw new Error("x"); }); } catch { /* expected */ }
    assert.equal(conn.getAccountInfo, plain);
  });

  it(`asks for at most ${BATCH} accounts a request, and forgets an account unasked for ${FORGET_AFTER_PASSES} passes`, async () => {
    const many = Array.from({ length: 250 }, () => Keypair.generate().publicKey);
    const { conn, asked } = standIn(new Map());
    const reads = new PassReads(conn);
    await reads.run(async () => { for (const k of many) await conn.getBalance(k); });
    await reads.run(async () => conn.getBalance(many[0]));
    assert.deepEqual(asked.batchSizes, [100, 100, 50]);
    for (let i = 0; i < FORGET_AFTER_PASSES; i++) await reads.run(async () => conn.getBalance(many[0]));
    assert.equal(reads.remembered, 1, "only the account still asked for is kept");
  });
});
