// 169A-169C: the newest transaction format read; burns found by looking at the NFTs, not at
// transactions; and the opens, closes and rolls carried through the public node while the
// helper's own node isn't answering.
import { assert } from "chai";
import * as fs from "fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { CHECK_MS, CORE_PROGRAM_ID, ChoreBackup, ChoreRunner, MAX_TX_VERSION, STALE_MS, Ziran, burnRemains, forgetBatchCap, eachTransactionPage } from "../client/src";
import { nodeOutWords } from "../app/src/words";

const read = (p: string) => fs.readFileSync(p, "utf8");

describe("169A: the newest transaction format is asked for", () => {
  it("version 1, in the one place the site looks transactions up", async () => {
    forgetBatchCap();
    assert.equal(MAX_TX_VERSION, 1);
    let asked: any;
    await eachTransactionPage({ getTransactions: async (s: string[], o: any) => { asked = o; return s.map(() => null); } } as any, ["a"], () => {});
    assert.equal(asked.maxSupportedTransactionVersion, 1);
  });
  it("nothing in the site or client looks a transaction up any other way", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : []));
    const users = [...walk("client/src"), ...walk("client/bin"), ...walk("app/src")].filter((f) => /\.get(Parsed)?Transactions?\(|\.getBlock\(/.test(read(f)));
    assert.deepEqual(users, ["client/src/pacing.ts"]);
  });
});

describe("169B: burns found by looking at the NFTs themselves", () => {
  const programId = new PublicKey(Buffer.alloc(32, 7));
  /** `minted` NFTs; `burned` gone from the chain, `counted` of those already on their records. */
  function chain(minted: number, burned: number[], counted: number[] = [], failOnce = false) {
    const sizes: number[] = [];
    let recordReads = 0;
    let fail = failOnce;
    const z = Object.create(Ziran.prototype) as any;
    const num = (kind: string) => (k: PublicKey) => { for (let n = 1; n <= minted; n++) if (z.addr[kind](n).equals(k)) return n; throw new Error("unknown"); };
    const { Addresses } = require("../client/src");
    z.addr = new Addresses(programId);
    const collection = Buffer.concat([Buffer.from([5]), Buffer.alloc(32), Buffer.alloc(8), Buffer.alloc(8)]);
    collection.writeUInt32LE(minted, collection.length - 8);
    collection.writeUInt32LE(minted - burned.length, collection.length - 4);
    const conn = {
      getAccountInfo: async () => ({ owner: CORE_PROGRAM_ID, data: collection }),
      getMultipleAccountsInfo: async (keys: PublicKey[], o: any) => {
        if (fail) { fail = false; throw new Error("429 Too Many Requests"); }
        sizes.push(keys.length);
        assert.deepEqual(o.dataSlice, { offset: 0, length: 2 });
        return keys.map((k) => ({ owner: CORE_PROGRAM_ID, data: burned.includes(num("asset")(k)) ? Buffer.from([0]) : Buffer.from([1, 9]) }));
      },
      getSignaturesForAddress: async () => { throw new Error("no transactions are read"); },
    };
    const acct = {
      ledger: { fetch: async () => ({ nftCount: minted, burned: counted.length }) },
      nftRecord: { fetchMultiple: async (ks: PublicKey[]) => { recordReads++; return ks.map((k) => ({ burnedAt: { toNumber: () => (counted.includes(num("nftRecord")(k)) ? 5 : 0) } })); } },
    };
    Object.defineProperty(z, "conn", { value: conn });
    Object.defineProperty(z, "acct", { value: acct });
    return { z, sizes, records: () => recordReads };
  }
  const pace = { sleep: async () => {} };

  it("the collection's layout as the client reads it", async () => {
    const { z } = chain(12, [3]);
    assert.deepEqual(await (require("../client/src").collectionCounts)(z.conn, z.addr.collection), { minted: 12, current: 11 });
  });
  it("none missing: no NFT is looked at", async () => {
    const { z, sizes } = chain(120, [5, 6], [5, 6]);
    assert.deepEqual(await z.uncountedBurns(pace), []);
    assert.deepEqual(sizes, []);
  });
  it("finds those burned and not counted, leaving the counted ones; stops once all are found", async () => {
    const { z, sizes } = chain(320, [7, 124, 126], [7]);
    assert.deepEqual(await z.uncountedBurns(pace), [124, 126]);
    assert.deepEqual(sizes, [100, 100], "the last 120 aren't read");
  });
  it("a 429 is waited out", async () => {
    const { z } = chain(20, [4], [], true);
    assert.deepEqual(await z.uncountedBurns(pace), [4]);
  });
  it("what a burn leaves: Core's one empty byte, or nothing", () => {
    assert.isTrue(burnRemains(null));
    assert.isTrue(burnRemains({ owner: CORE_PROGRAM_ID, data: Buffer.from([0]) }));
    assert.isFalse(burnRemains({ owner: CORE_PROGRAM_ID, data: Buffer.from([1, 2]) }));
    assert.isFalse(burnRemains({ owner: programId, data: Buffer.from([0]) }));
  });
});

describe("169B, 169C: the runner", () => {
  // 100 s into window 2 (windows 0 and 1 past): window 2 not open, window 1 not closed.
  function chain(calls: string[], opts: { burnsFail?: boolean } = {}) {
    const timing = { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 };
    const e = (w: number) => ({ openedSlot: w === 2 ? 0 : 5, closedSlot: w === 0 ? 9 : 0, rollCaptured: w === 0, pace: 4_600, seats: 0 });
    const z: any = {
      timing, addr: { collection: new PublicKey(Buffer.alloc(32, 3)) },
      entry: async (w: number) => e(w), slotsIn: () => 0, openDraw: async () => null, drawRecord: async () => null,
      openWindowIx: async (w: number) => `open ${w}`, closeWindowIx: async (w: number) => `close ${w}`,
      send: async (ixs: any[]) => { calls.push(`send ${await ixs[0]}`); }, sendAs: async (_: any, ixs: any[]) => { calls.push(`sendAs ${await ixs[0]}`); },
      uncountedBurns: async () => { calls.push("burns"); if (opts.burnsFail) throw new Error("the node said no"); return []; },
      acct: { nftRecord: { all: async () => { calls.push("search"); return []; } } },
      conn: { getAccountInfo: async () => null },
    };
    const view: any = { snap: { slot: 1 }, watch: () => () => {}, now: () => 2 * 10_800 + 100, entry: e, openDraw: () => null, drawRecord: () => null, noBurnsWaiting: () => false, hurry() {}, setWorking() {} };
    return { z, view };
  }
  it("basics: opens and closes, sent without a websocket, with no look for burns or seats", async () => {
    const calls: string[] = [];
    const { z, view } = chain(calls);
    const r = new ChoreRunner(z, Keypair.generate(), () => {}, { view, basics: true, turnMs: 0 });
    for (let i = 0; i < 12; i++) await r.tick({ fresh: false });
    assert.includeMembers(calls, ["sendAs open 2", "sendAs close 1"]);
    assert.isTrue(calls.every((c) => c.startsWith("sendAs")), calls.join());
  });
  it("a look for burns that fails is said, and the looks after it still run", async () => {
    const calls: string[] = [], said: string[] = [];
    const { z, view } = chain(calls, { burnsFail: true });
    const r = new ChoreRunner(z, Keypair.generate(), (s) => said.push(s), { view, turnMs: 0 });
    let seats = 0;
    (r as any).scanSeats = async () => { seats++; };
    await r.tick({ fresh: false });
    assert.include(said, "looking for burns: the node said no");
    assert.equal(seats, 1);
  });
});

describe("169C: the way round a node that isn't answering", () => {
  function rig() {
    const s = { now: 1_000_000, good: 1_000_000 as number | null, reading: null as number | null, made: 0, stopped: 0, makeFails: false, states: [] as string[] };
    const b = new ChoreBackup(() => s.good, async () => {
      if (s.makeFails) throw new Error("down too");
      s.made++;
      return { lastReading: () => s.reading, stop: () => { s.stopped++; } };
    }, (x) => s.states.push(x), () => s.now);
    return { s, b };
  }
  it("an answering node, even at its slowest pace: nothing", async () => {
    const { s, b } = rig();
    for (let i = 0; i < 40; i++) { s.now += CHECK_MS; if (i % 4 === 3) s.good = s.now; await b.check(); }
    assert.equal(s.made, 0);
    assert.isAbove(STALE_MS, 60_000 + CHECK_MS, "longer than a hidden tab's minute between readings");
  });
  it("out: started on the second check in a row, on once the public node answers, off when yours is back", async () => {
    const { s, b } = rig();
    s.now += STALE_MS; await b.check();
    assert.equal(s.made, 0, "one old reading may be a computer waking up");
    s.now += CHECK_MS; await b.check();
    assert.equal(s.made, 1);
    assert.equal(b.state, "starting");
    s.now += CHECK_MS; s.reading = s.now; await b.check();
    assert.equal(b.state, "on");
    s.now += CHECK_MS; s.good = s.now; await b.check();
    assert.equal(b.state, "off");
    assert.equal(s.stopped, 1);
    assert.deepEqual(s.states, ["starting", "on", "off"]);
    s.now += STALE_MS; await b.check(); s.now += CHECK_MS; await b.check();
    assert.equal(s.made, 2, "out again: started again");
  });
  it("a computer just woken: its first reading ends it before it starts", async () => {
    const { s, b } = rig();
    s.now += 8 * 3_600_000; await b.check();
    s.now += CHECK_MS; s.good = s.now - 2_000; await b.check();
    assert.equal(s.made, 0);
  });
  it("a page opened while the node is already out: counted from when it opened", async () => {
    const { s, b } = rig();
    s.good = null;
    await b.check(); assert.equal(s.made, 0);
    s.now += STALE_MS; await b.check(); s.now += CHECK_MS; await b.check();
    assert.equal(s.made, 1);
  });
  it("the public node down too: tried again at each check; it stopping later isn't called on", async () => {
    const { s, b } = rig();
    s.makeFails = true; s.now += STALE_MS;
    for (let i = 0; i < 3; i++) { await b.check(); s.now += CHECK_MS; }
    assert.equal(b.state, "starting");
    s.makeFails = false; s.reading = s.now; await b.check();
    assert.equal(b.state, "on");
    s.now += STALE_MS; await b.check();
    assert.equal(b.state, "starting");
  });
  it("switched off while the public node is being reached: the runner made is stopped", async () => {
    let made!: (r: any) => void, stopped = 0, now = 0;
    const b = new ChoreBackup(() => null, () => new Promise((r) => { made = r; }), () => {}, () => now);
    now = STALE_MS; await b.check();
    const p = b.check();
    b.end();
    made({ lastReading: () => null, stop: () => { stopped++; } });
    await p;
    assert.equal(stopped, 1);
    assert.equal(b.state, "off");
  });
  it("the site: basics only, the warning on every page, and only where there's another node to turn to", () => {
    const h = read("app/src/helping.tsx");
    assert.include(h, "{ view: c.view, basics: true }");
    assert.include(read("app/src/App.tsx"), "<NodeOut />");
    assert.include(read("app/src/chain.tsx"), "if (play || !own) return null;");
    assert.include(nodeOutWords("on"), "through the public node");
    assert.include(nodeOutWords("on"), "out of credits");
  });
});
