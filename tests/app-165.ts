// 165A-165D: transactions read at a pace a node's per-second limit allows - 10 a page with a
// pause between, a 429 waited out and the same page tried again, and a wallet's history kept
// after each page so a read that fails partway carries on rather than starts over.
import { assert } from "chai";
import * as fs from "fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { RETRY_WAITS_MS, TX_GAP_MS, TX_PAGE, eachTransactionPage, isRateLimit, retryOnLimit } from "../client/src/pacing";
import { type WalletHistory, walletHistory } from "../client/src/history";

const limit = () => Object.assign(new Error("429 Too Many Requests: {\"jsonrpc\":\"2.0\",\"error\":{\"code\":-32429}}"), {});
const sigsOf = (n: number) => Array.from({ length: n }, (_, i) => `sig${i + 1}`);

/** A node with `n` transactions for the wallet, newest first, that logs each lookup's size,
 *  and refuses the lookups listed in `fail` (by call number, from 1) with a 429 or `other`. */
function node(n: number, fail: number[] = [], other?: Error) {
  const conn = new Connection("http://127.0.0.1:1");
  const sizes: number[] = [];
  let call = 0;
  const all = sigsOf(n).reverse(); // newest first, as the node gives them
  (conn as any).getSignaturesForAddress = async (_w: PublicKey, o: { before?: string; until?: string; limit: number }) => {
    let list = all;
    if (o.until) list = list.slice(0, list.indexOf(o.until));
    if (o.before) list = list.slice(list.indexOf(o.before) + 1);
    return list.slice(0, o.limit).map((signature) => ({ signature, blockTime: null }));
  };
  (conn as any).getTransactions = async (s: string[]) => {
    call++;
    if (fail.includes(call)) throw other ?? limit();
    sizes.push(s.length);
    return s.map(() => null);
  };
  return { conn, sizes };
}

function fakeZ(conn: Connection) {
  const programId = new PublicKey(Buffer.alloc(32, 7));
  const idl = { address: programId.toBase58(), metadata: { name: "z", version: "0.0.0", spec: "0.1.0" }, instructions: [], accounts: [], events: [], types: [] };
  return { conn, program: { programId, idl } } as any;
}

function clock() {
  const slept: number[] = [];
  return { slept, sleep: async (ms: number) => { slept.push(ms); } };
}

const wallet = new PublicKey(Buffer.alloc(32, 9));

describe("165A: transactions looked up 10 a page, with a pause between", () => {
  it("10 a page, 1.5 s apart: about 7 a second, under Helius's free 10", () => {
    assert.equal(TX_PAGE, 10);
    assert.equal(TX_GAP_MS, 1_500);
    assert.isBelow((TX_PAGE * 1000) / TX_GAP_MS, 10);
  });

  it("25 signatures go as 10, 10 and 5, with a pause between each and none before the first", async () => {
    const { conn, sizes } = node(25);
    const c = clock();
    const seen: number[] = [];
    await eachTransactionPage(conn, sigsOf(25), (txs, offset) => { seen.push(offset); }, { sleep: c.sleep });
    assert.deepEqual(sizes, [10, 10, 5]);
    assert.deepEqual(seen, [0, 10, 20]);
    assert.deepEqual(c.slept, [1_500, 1_500]);
  });

  it("returning true stops early: no more lookups", async () => {
    const { conn, sizes } = node(40);
    const c = clock();
    await eachTransactionPage(conn, sigsOf(40), (_t, offset) => offset === 10, { sleep: c.sleep });
    assert.deepEqual(sizes, [10, 10]);
  });
});

describe("165B: a 429 is waited out and the same page tried again", () => {
  it("knows a 429 by its status or its words, and nothing else", () => {
    assert.isTrue(isRateLimit(limit()));
    assert.isTrue(isRateLimit({ status: 429 }));
    assert.isTrue(isRateLimit(new Error("Too Many Requests")));
    assert.isFalse(isRateLimit(new Error("403 Forbidden")));
    assert.isFalse(isRateLimit(new Error("failed to fetch")));
  });

  it("two refusals: waits 2 s then 4 s, saying so, and the page is still read", async () => {
    const { conn, sizes } = node(15, [1, 2]);
    const c = clock();
    const waits: number[] = [];
    await eachTransactionPage(conn, sigsOf(15), () => {}, { sleep: c.sleep, onWait: (ms) => waits.push(ms) });
    assert.deepEqual(waits, [2_000, 4_000]);
    assert.deepEqual(c.slept, [2_000, 4_000, 1_500]);
    assert.deepEqual(sizes, [10, 5]);
  });

  it("gives up after five tries, with the node's own error", async () => {
    const { conn } = node(5, [1, 2, 3, 4, 5]);
    const c = clock();
    let err: any;
    try { await eachTransactionPage(conn, sigsOf(5), () => {}, { sleep: c.sleep }); } catch (e) { err = e; }
    assert.match(String(err?.message), /429/);
    assert.deepEqual(c.slept, RETRY_WAITS_MS);
  });

  it("any other error isn't retried", async () => {
    const { conn } = node(5, [1], new Error("403 Forbidden"));
    const c = clock();
    let err: any;
    try { await eachTransactionPage(conn, sigsOf(5), () => {}, { sleep: c.sleep }); } catch (e) { err = e; }
    assert.match(String(err?.message), /403/);
    assert.deepEqual(c.slept, []);
  });

  it("retryOnLimit on its own: the signature list is retried too", async () => {
    let n = 0;
    const c = clock();
    const out = await retryOnLimit(async () => { if (++n < 3) throw limit(); return "ok"; }, { sleep: c.sleep });
    assert.equal(out, "ok");
    assert.equal(n, 3);
  });
});

describe("165C: a wallet's history kept after each page", () => {
  it("reads oldest first, 10 a page, handing over the history after each", async () => {
    const { conn, sizes } = node(23);
    const c = clock();
    const pages: WalletHistory[] = [];
    const h = await walletHistory(fakeZ(conn), wallet, undefined, { sleep: c.sleep, onPage: (p) => pages.push(p) });
    assert.deepEqual(sizes, [10, 10, 3]);
    assert.deepEqual(pages.map((p) => p.newest), ["sig10", "sig20", "sig23"]);
    assert.equal(h.newest, "sig23");
  });

  it("fails on the third page: what's kept carries on from sig20, not from the start", async () => {
    const first = node(30, [3], new Error("failed to fetch"));
    const c = clock();
    let kept: WalletHistory | undefined;
    let err: any;
    try {
      await walletHistory(fakeZ(first.conn), wallet, undefined, { sleep: c.sleep, onPage: (p) => { kept = p; } });
    } catch (e) { err = e; }
    assert.match(String(err?.message), /failed to fetch/);
    assert.equal(kept?.newest, "sig20");

    const again = node(30);
    const h = await walletHistory(fakeZ(again.conn), wallet, kept, { sleep: c.sleep });
    assert.deepEqual(again.sizes, [10]); // only sig21..sig30
    assert.equal(h.newest, "sig30");
  });

  it("a page handed over is a copy: later pages don't change it", async () => {
    const { conn } = node(20);
    const c = clock();
    const pages: WalletHistory[] = [];
    await walletHistory(fakeZ(conn), wallet, undefined, { sleep: c.sleep, onPage: (p) => pages.push(p) });
    assert.equal(pages[0].newest, "sig10");
  });

  it("the You page keeps each page and, on an error, carries on from it", () => {
    const you = fs.readFileSync("app/src/pages/You.tsx", "utf8");
    assert.include(you, "onPage: (p) => { sofar = p; keep(key, p); }");
    assert.include(you, "return sofar;");
    assert.include(you, "the node is busy - waiting");
    assert.include(you, "Still reading this wallet's transactions");
  });
});

describe("165D: every transaction read goes through the pacing", () => {
  it("no lookups of transactions anywhere but pacing.ts", () => {
    const files = [
      ...fs.readdirSync("client/src").map((f) => `client/src/${f}`),
      ...fs.readdirSync("app/src").map((f) => `app/src/${f}`),
      ...fs.readdirSync("app/src/pages").map((f) => `app/src/pages/${f}`),
    ].filter((f) => /\.tsx?$/.test(f) && !f.endsWith("pacing.ts"));
    for (const f of files) assert.notMatch(fs.readFileSync(f, "utf8"), /\.getTransactions\(|\.getParsedTransactions\(/, f);
  });

  it("an NFT's pay history uses it; the burn check reads no transactions since 169B", () => {
    const z = fs.readFileSync("client/src/ziran.ts", "utf8");
    assert.equal(z.match(/eachTransactionPage\(this\.conn/g)?.length, 1);
    assert.equal(z.match(/retryOnLimit\(\(\) => this\.conn\.getSignaturesForAddress/g)?.length, 1);
  });

  it("the window's part pauses between one NFT's pay lookup and the next", () => {
    const m = fs.readFileSync("app/src/mypart.ts", "utf8");
    assert.include(m, "if (lookedUp++ > 0) await new Promise((r) => setTimeout(r, TX_GAP_MS));");
  });
});
