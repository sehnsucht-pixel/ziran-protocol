// 164A-164D: the site keeps to a public node's rules - at most 10 accounts a batched read, and
// no program-wide searches.
import { assert } from "chai";
import * as fs from "fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { OWN_BATCH, PUBLIC_BATCH, limitBatches } from "../client/src";
import { fullHealth } from "../client/src/health";
import { CollectionReader } from "../app/src/collectionreader";
import { nodeProblem } from "../app/src/ownnode";

const keys = (n: number) => Array.from({ length: n }, (_, i) => { const b = Buffer.alloc(32); b.writeUInt32LE(i + 1); return new PublicKey(b); });

/** A connection whose batched reads are logged and answered with each account's own number;
 *  over 10 at once it refuses, as PublicNode does. */
function publicNodeLike() {
  const conn = new Connection("http://127.0.0.1:1");
  const sizes: number[] = [];
  const answer = (ks: PublicKey[]) => {
    sizes.push(ks.length);
    if (ks.length > 10) throw new Error("403 Forbidden: A maximum of 10 accounts is allowed. No limit on a dedicated node");
    return ks.map((k) => ({ data: Buffer.concat([k.toBuffer().subarray(0, 4), Buffer.alloc(232)]) }));
  };
  let slot = 100;
  (conn as any).getMultipleAccountsInfo = async (ks: PublicKey[]) => answer(ks);
  (conn as any).getMultipleAccountsInfoAndContext = async (ks: PublicKey[]) => ({ context: { slot: slot-- }, value: answer(ks) });
  return { conn, sizes };
}
const num = (a: any) => a.data.readUInt32LE(0);

describe("164A: batched reads split to the node's limit", () => {
  it("10 on the public node, 100 on your own", () => {
    assert.equal(PUBLIC_BATCH, 10);
    assert.equal(OWN_BATCH, 100);
    const chain = fs.readFileSync("app/src/chain.tsx", "utf8");
    assert.include(chain, "limitBatches(new Connection(rpcUrl()");
    assert.include(chain, "(canWork() ? OWN_BATCH : PUBLIC_BATCH)");
  });

  it("25 accounts go as 10, 10 and 5, answered in order", async () => {
    const { conn, sizes } = publicNodeLike();
    limitBatches(conn, 10);
    const out = await conn.getMultipleAccountsInfo(keys(25));
    assert.deepEqual(sizes, [10, 10, 5]);
    assert.deepEqual(out.map(num), Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it("with its context too: the parts joined, at the oldest part's slot", async () => {
    const { conn, sizes } = publicNodeLike();
    limitBatches(conn, 10);
    const r = await conn.getMultipleAccountsInfoAndContext(keys(12));
    assert.deepEqual(sizes, [10, 2]);
    assert.equal(r.value.length, 12);
    assert.equal(r.context.slot, 99);
  });

  it("10 or fewer pass straight through; applied twice it only changes the limit", async () => {
    const { conn, sizes } = publicNodeLike();
    limitBatches(conn, 10);
    limitBatches(conn, 5);
    await conn.getMultipleAccountsInfo(keys(10));
    assert.deepEqual(sizes, [5, 5]);
  });

  it("without it, the public node refuses the same read", async () => {
    const { conn } = publicNodeLike();
    try { await conn.getMultipleAccountsInfo(keys(11)); assert.fail("should refuse"); } catch (e) { assert.include(String(e), "maximum of 10 accounts"); }
  });
});

describe("164B: the collection read 10 NFTs at a time on a public node", () => {
  it("25 NFTs: three batches, each a records read and an owners read, none over 10", async () => {
    const { conn, sizes } = publicNodeLike();
    const k = (kind: number) => (n: number) => { const b = Buffer.alloc(32); b[0] = kind; b.writeUInt32LE(n, 1); return new PublicKey(b); };
    const z = { conn, addr: { nftRecord: k(1), asset: k(2) } } as any;
    const slept: number[] = [];
    const r = new CollectionReader(z, async () => 25, { sleep: async (ms) => { slept.push(ms); }, now: () => 0, hidden: () => false, store: null, describe: String, batch: 10 }, "k");
    assert.isTrue(await r.pass());
    assert.deepEqual(sizes, [10, 10, 10, 10, 5, 5]);
    assert.isTrue(slept.every((ms) => ms === 1_000), "a second between reads");
  });
});

describe("164C: no program-wide searches on a public node", () => {
  it("the health check skips its seat and burn searches, and says so", async () => {
    let searches = 0;
    const z: any = { timing: { start: 10_000, first: 0, windowSecs: 10_800, meditationSecs: 43_200 }, async uncountedBurns() { searches++; return [1]; } };
    const h = await fullHealth(z, 0, 6, z, null, 1_000_000, false);
    assert.equal(searches, 0);
    assert.isFalse(h.searched);
    const own = await fullHealth(z, 0, 6, z, null, 1_000_000);
    assert.equal(searches, 1);
    assert.isTrue(own.searched);
  });

  it("the Health card, the character page and the recap ask before searching", () => {
    const keep = fs.readFileSync("app/src/pages/Keep.tsx", "utf8");
    assert.include(keep, "cache.current, Date.now(), canSearch())");
    assert.include(keep, "!h.searched ? NEEDS_NODE");
    const char = fs.readFileSync("app/src/pages/Char.tsx", "utf8");
    assert.include(char, "if (!canSearch()) return { window: w!, born: null, held: null };");
    assert.include(char, "!quick.born ? NEEDS_NODE");
    const recap = fs.readFileSync("app/src/pages/Recap.tsx", "utf8");
    assert.include(recap, "const born = !canSearch() ? null :");
  });
});

describe("164D: PublicNode's refusals in plain words", () => {
  it("a batch over its limit, and a program-wide search", () => {
    assert.include(nodeProblem(new Error("403 Forbidden: A maximum of 10 accounts is allowed. No limit on a dedicated node"), false)!, "too many accounts at once");
    assert.include(nodeProblem(new Error("403 Forbidden: Indexed requests require a personal token. Get one at"), false)!, "doesn't do program-wide searches");
    assert.include(nodeProblem(new Error("403 Forbidden"), false)!, "refused the request");
  });
});
