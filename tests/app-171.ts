// 171A-171E: your tickets followed at their own addresses, those from elsewhere found by a
// search or in the wallet's transactions, what can't be read said, the node test's search, and
// the helper's and pages' searches on a node that doesn't do them.
import { assert } from "chai";
import * as fs from "fs";
import { createHash } from "crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Addresses, batchLimitOf, drawIndex, nftRecordsWhere, searchWorks, ticketsSentBy } from "../client/src";
import { GONE_AFTER_SECS, TicketFinder, sentKey, ticketTrouble } from "../app/src/ticketfinder";
import { nodeTestWords, testNode } from "../app/src/ownnode";
import type { Store } from "../app/src/proofstore";

const read = (p: string) => fs.readFileSync(p, "utf8");
const idl = JSON.parse(read("deploy/mainnet/ziran.json"));
const programId = new PublicKey(idl.address);
const me = Keypair.generate().publicKey, key = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
const mem = (): Store & { d: Map<string, string> } => { const d = new Map<string, string>(); return { d, getItem: (k) => d.get(k) ?? null, setItem: (k, v) => { d.set(k, v); }, removeItem: (k) => { d.delete(k); } }; };
const pace = { sleep: async () => {}, gapMs: 0 };
const mark = (name: string) => idl.instructions.find((i: any) => i.name === name).discriminator as number[];

/** A chain where `search` says how a program-wide search goes; tickets are added to `open`. */
function chain(search: "works" | "refused" | "empty" | "busy") {
  const open = new Map<string, any>();
  const txs: { signature: string; blockTime: number; err: any; tx: any }[] = []; // newest first
  const calls = { search: 0, tx: 0, accounts: 0 };
  let failTx: Error | null = null, failRead: Error | null = null;
  const all = (rows: () => any[]) => async () => {
    calls.search++;
    if (search === "refused") throw new Error("getProgramAccounts is not available on this plan");
    if (search === "busy") throw new Error("429 Too Many Requests");
    return search === "empty" ? [] : rows();
  };
  const conn: any = {
    getMultipleAccountsInfo: async (ks: PublicKey[]) => { calls.accounts++; if (failRead) throw failRead; return ks.map((k) => (open.has(k.toBase58()) ? { data: Buffer.from(k.toBase58()) } : null)); },
    getSignaturesForAddress: async (_: any, o: any) => { let l = txs; if (o.until) { const i = l.findIndex((t) => t.signature === o.until); if (i >= 0) l = l.slice(0, i); } if (o.before) l = l.slice(l.findIndex((t) => t.signature === o.before) + 1); return l.slice(0, o.limit); },
    getTransactions: async (s: string[]) => { if (failTx) throw failTx; calls.tx += s.length; return s.map((x) => txs.find((t) => t.signature === x)!.tx); },
  };
  const z: any = {
    conn, addr: new Addresses(programId), timing: { start: 7 }, ledger: async () => ({ nftCount: 3 }),
    program: { programId, idl, coder: { accounts: { decode: (_: string, d: Buffer) => { const a = open.get(d.toString()); if (!a) throw new Error("no"); return a; } } } },
    acct: {
      ledger: { all: all(() => [{}]) },
      ticket: { all: all(() => [...open].filter(([, a]) => a.owner.equals(me)).map(([k, account]) => ({ publicKey: new PublicKey(k), account }))) },
      nftRecord: { all: all(() => [{ account: { number: 1 } }]), fetchMultiple: async (ks: PublicKey[]) => ks.map((_, i) => ({ number: i + 1 })) },
    },
  };
  /** A ticket on the chain, with the transaction that sent it: by the wallet or its mining key. */
  const ticket = (n: number, o: { w?: number; d?: number; byKey?: boolean; owner?: PublicKey; err?: any; at?: number } = {}) => {
    const w = o.w ?? 175, d = o.d ?? 3, owner = o.owner ?? me, k = Keypair.generate().publicKey;
    const ix = idl.instructions.find((i: any) => i.name === (o.byKey ? "submit_ticket_by_key" : "submit_ticket"));
    const names: string[] = ix.accounts.map((a: any) => a.name);
    const accts = names.map((x) => (x === "ticket" ? k : x === "holder" || (x === "wallet" && !o.byKey) ? owner : x === "key" ? key : Keypair.generate().publicKey));
    const data = Buffer.alloc(13); Buffer.from(ix.discriminator).copy(data); data.writeUInt32LE(w, 8); data[12] = d;
    const list = [...accts, programId];
    if (!o.err) open.set(k.toBase58(), { owner, draw: { toNumber: () => drawIndex(w, d) }, number: n });
    txs.unshift({ signature: `s${n}`, blockTime: o.at ?? 1_000_000 + n, err: o.err ?? null, tx: { meta: { err: o.err ?? null, loadedAddresses: undefined }, transaction: { message: { getAccountKeys: () => ({ get: (i: number) => list[i] }), compiledInstructions: [{ programIdIndex: list.length - 1, accountKeyIndexes: accts.map((_, i) => i), data }] } } } });
    return k.toBase58();
  };
  return { z, open, calls, ticket, fail: (tx: Error | null, r: Error | null = null) => { failTx = tx; failRead = r; } };
}
const T = { now: 1_000_100, end: 1_000_050 };
const finder = (z: any, store: Store | null) => new TicketFinder(z, me, store, sentKey(z, me.toBase58()), { chainNow: () => T.now, drawEnd: () => T.end, words: (e) => String((e as Error).message), pace });
const settle = async (f: TicketFinder) => { for (let i = 0; i < 50 && (f as any).running; i++) await new Promise((r) => setTimeout(r, 1)); };

describe("171: whether a node searches", () => {
  it("asked once; a refusal and an empty answer are both no; a busy node is asked again", async () => {
    for (const [how, works, asks] of [["works", true, 1], ["refused", false, 1], ["empty", false, 1], ["busy", false, 2]] as const) {
      const c = chain(how);
      assert.equal(await searchWorks(c.z), works, how);
      assert.equal(await searchWorks(c.z), works, how);
      assert.equal(c.calls.search, asks, how);
    }
  });
});

describe("171A: the tickets this browser sends, at their own addresses", () => {
  it("found after a reload with no search and no transaction read; another wallet's left out", async () => {
    const c = chain("refused"), store = mem();
    const a = c.ticket(1), b = c.ticket(2, { owner: other });
    finder(c.z, store).remember([{ key: a, draw: 1053 }, { key: b, draw: 1053 }]);
    const f = finder(c.z, store);
    assert.deepEqual((await f.read(false)).map((t) => t.publicKey.toBase58()), [a]);
    assert.deepEqual([c.calls.search, c.calls.tx], [0, 0]);
    assert.equal(f.count, 1, "the other wallet's is forgotten");
  });
  it("one not on the chain: kept until its draw is well over, then forgotten", async () => {
    const c = chain("refused"), f = finder(c.z, mem());
    f.remember([{ key: Keypair.generate().publicKey.toBase58(), draw: 1053 }]);
    const was = T.now;
    T.now = T.end + GONE_AFTER_SECS; await f.read(false); assert.equal(f.count, 1);
    T.now++; await f.read(false); assert.equal(f.count, 0);
    T.now = was;
  });
  it("two tabs add to one list; storage off still works for the visit; junk stored is ignored", async () => {
    const c = chain("refused"), store = mem();
    const a = c.ticket(1), b = c.ticket(2);
    const one = finder(c.z, store), two = finder(c.z, store);
    one.remember([{ key: a, draw: 1053 }]); two.remember([{ key: b, draw: 1053 }]);
    assert.equal((await one.read(false)).length, 2);
    const off = finder(c.z, null); off.remember([{ key: a, draw: 1053 }]);
    assert.equal((await off.read(false)).length, 1);
    store.setItem(sentKey(c.z, me.toBase58()), "{nonsense");
    assert.equal((await finder(c.z, store).read(false)).length, 0);
  });
  it("a failed read throws, and loses nothing", async () => {
    const c = chain("refused"), f = finder(c.z, mem());
    f.remember([{ key: c.ticket(1), draw: 1053 }]);
    c.fail(null, new Error("down"));
    let err: any; await f.read(false).catch((e) => { err = e; });
    assert.equal(err.message, "down");
    c.fail(null); assert.equal((await f.read(false)).length, 1);
  });
});

describe("171B: tickets sent from elsewhere", () => {
  it("a node that searches: found by the search, and remembered; no transactions read", async () => {
    const c = chain("works"), f = finder(c.z, mem());
    c.ticket(1); c.ticket(2, { byKey: true });
    assert.equal((await f.read(true)).length, 2);
    assert.equal(f.count, 2);
    assert.equal(c.calls.tx, 0);
  });
  for (const how of ["refused", "empty"] as const) it(`a node whose search is ${how}: found in the wallet's transactions, its own and its mining key's`, async () => {
    const c = chain(how), store = mem(), f = finder(c.z, store);
    const a = c.ticket(1), b = c.ticket(2, { byKey: true });
    c.ticket(3, { owner: other }); c.ticket(4, { err: { x: 1 } });
    await f.read(true); await settle(f);
    assert.isTrue(f.news, "told to read again");
    assert.sameMembers((await f.read(false)).map((t) => t.publicKey.toBase58()), [a, b]);
    assert.isNull(f.problem);
    // The next look reads only what's new, and not what this page sent.
    const before = c.calls.tx;
    c.ticket(5); c.ticket(6); f.sent("s6");
    await f.fromTransactions();
    assert.equal(c.calls.tx - before, 1);
  });
  it("the draw is read from the transaction; older than two days isn't looked at", async () => {
    const c = chain("refused");
    c.ticket(1, { at: 10 }); c.ticket(2, { w: 170, d: 5, at: 500_000 });
    const got: any[] = [];
    const newest = await ticketsSentBy(c.z, me, { ...pace, since: 400_000, onPage: (f) => { got.push(...f); } });
    assert.deepEqual(got.map((g) => g.draw), [drawIndex(170, 5)]);
    assert.equal(newest, "s2");
    assert.equal(c.calls.tx, 1);
  });
  it("a read that fails is said, isn't marked done, and works next time", async () => {
    const c = chain("refused"), store = mem(), f = finder(c.z, store);
    c.ticket(1); c.fail(new Error("no history here"));
    await f.fromTransactions();
    assert.include(f.problem!, "no history here");
    assert.notInclude(store.getItem(sentKey(c.z, me.toBase58())) ?? "", "s1");
    c.fail(null); await f.fromTransactions();
    assert.isNull(f.problem);
    assert.equal((await f.read(false)).length, 1);
  });
});

describe("171C: said on Mint", () => {
  it("unread comes first, then another tab, then tickets from elsewhere; nothing when all's well", () => {
    assert.isNull(ticketTrouble({ unread: null, elsewhere: null, otherTab: false }));
    assert.match(ticketTrouble({ unread: "x", elsewhere: "y", otherTab: true })!, /can't be read.*x$/);
    assert.match(ticketTrouble({ unread: null, elsewhere: "y", otherTab: true })!, /Another tab/);
    assert.equal(ticketTrouble({ unread: null, elsewhere: "y", otherTab: false }), "y");
    assert.include(read("app/src/pages/Mint.tsx"), "{act.ticketTrouble && <Note");
  });
  it("tickets are remembered before they're sent", () => {
    const a = read("app/src/activity.tsx");
    assert.isBelow(a.indexOf("finderRef.current?.remember("), a.indexOf("z.sendBatch(signer, items)", a.indexOf("const sendTickets = async")));
  });
});

describe("171D: the node test", () => {
  const node = (search: any) => (async (_: any, init: any) => { const { method } = JSON.parse(init.body); return new Response(JSON.stringify(method === "getSlot" ? { result: 1 } : method === "getProgramAccounts" ? search : { error: { code: -32601 } })); }) as typeof fetch;
  it("a search that finds the ledger; refused or empty is a no", async () => {
    const p = { id: "p", mark: "m" };
    assert.isTrue((await testNode("https://n.example", node({ result: [{}] }), p)).search);
    assert.isFalse((await testNode("https://n.example", node({ result: [] }), p)).search);
    assert.isFalse((await testNode("https://n.example", node({ error: { message: "paid plans" } }), p)).search);
  });
  it("only what was seen is claimed", () => {
    assert.match(nodeTestWords(true, true), /everything/);
    for (const w of [nodeTestWords(false, true), nodeTestWords(true, false), nodeTestWords(false, false)]) assert.notMatch(w, /everything|all work/);
    assert.include(nodeTestWords(false, false), "getProgramAccounts");
    assert.include(nodeTestWords(false, false), "getAssetsByOwner");
  });
  it("the ledger's mark is the program's own", () => {
    assert.deepEqual([...createHash("sha256").update("account:Ledger").digest().subarray(0, 8)], idl.accounts.find((a: any) => a.name === "Ledger").discriminator);
    assert.equal(mark("submit_ticket").length, 8);
  });
});

describe("171E: the helper, the Health card and the character pages", () => {
  it("records by a search where it works, by number where it doesn't, one reading shared", async () => {
    assert.equal((await nftRecordsWhere(chain("works").z, [])).length, 1);
    const c = chain("refused");
    let reads = 0; const f = c.z.acct.nftRecord.fetchMultiple; c.z.acct.nftRecord.fetchMultiple = (...a: any[]) => { reads++; return f(...a); };
    const [a, b] = await Promise.all([nftRecordsWhere(c.z, [], pace), nftRecordsWhere(c.z, [], pace)]);
    assert.deepEqual([a.length, b.length, reads], [3, 3, 1]);
    assert.equal(batchLimitOf(c.z.conn), 100);
  });
  it("no NFT-record search goes around it", () => {
    for (const f of ["client/src/chores.ts", "client/src/windowreads.ts", "client/src/health.ts", ...fs.readdirSync("app/src").filter((x) => /\.tsx?$/.test(x)).map((x) => `app/src/${x}`)]) assert.notMatch(read(f), /nftRecord\.all\(|ticket\.all\(.*activity/, f);
    assert.notInclude(read("app/src/activity.tsx"), "ticket.all(");
  });
});
