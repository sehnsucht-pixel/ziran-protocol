// Whole-program searches (44C, decisions 45B-45G): what each replacement reads, and that
// it searches only when it says it will. Stand-in programs and a stand-in clock, no chain.

import { assert } from "chai";
import * as anchor from "@coral-xyz/anchor";
import * as fs from "fs";
import * as path from "path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Meter, lastDay, searchName } from "../daemons/src/meter";
import { OperatorBook, registryMark } from "../daemons/src/operators";
import { Cranks } from "../daemons/src/cranks";
import { Conduct } from "../daemons/src/conduct";

const key = () => Keypair.generate().publicKey;
const bn = (n: number) => new anchor.BN(n);

/** A stand-in record type: `.all()` (a search), `.fetchMultiple()` and `.fetch()`, counted. */
function kind(records: Map<string, any>) {
  const calls = { all: 0, multiple: 0, fetch: 0, filters: [] as any[] };
  return {
    calls,
    records,
    async all(filters?: any[]) {
      calls.all++;
      calls.filters.push(filters);
      return [...records].map(([k, account]) => ({ publicKey: new PublicKey(k), account }));
    },
    async fetchMultiple(keys: PublicKey[]) {
      calls.multiple++;
      return keys.map((k) => records.get(k.toBase58()) ?? null);
    },
    async fetch(k: PublicKey) {
      calls.fetch++;
      const r = records.get(k.toBase58());
      if (!r) throw new Error("not there");
      return r;
    },
    async fetchNullable(k: PublicKey) {
      calls.fetch++;
      return records.get(k.toBase58()) ?? null;
    },
  };
}

describe("whole-program searches (44C)", () => {
  // --- 45B ----------------------------------------------------------------------------
  it("45B: the meter counts each search by what it looked for", () => {
    const idl = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "daemons", "idl", "ziran_indexer.json"), "utf8"));
    const tag = anchor.utils.bytes.bs58.encode(Buffer.from(idl.accounts.find((a: any) => a.name === "IndexerOperator").discriminator));
    const search = (bytes: string) => ["prog", { encoding: "base64", filters: [{ memcmp: { offset: 0, bytes } }] }];
    assert.equal(searchName(search(tag)), "IndexerOperator");
    assert.equal(searchName(["prog", {}]), "Other", "no type filter");
    assert.equal(searchName(search("1111")), "Other", "a tag no interface file knows");
    let t = 3600 * 1000;
    const m = new Meter("k", "keeper", () => t, null);
    m.count("getProgramAccounts", search(tag));
    m.count("getProgramAccounts", search(tag));
    m.count("getProgramAccounts", ["prog", {}]);
    m.count("getAccountInfo", ["x"]);
    assert.deepEqual(m.searches, { IndexerOperator: 2, Other: 1 });
    t += 3600; // the next hour, so the first one is whole
    const day = lastDay(m.snapshot(), t);
    assert.deepEqual(day!.searches, { IndexerOperator: 48, Other: 24 }, "scaled to a day like the other counts");
    assert.equal(day!.credits, 31 * 24);
  });

  // --- 45C ----------------------------------------------------------------------------
  describe("45C: the operator book", () => {
    function setup() {
      const ops = kind(new Map([[key().toBase58(), { authority: key(), endpoint: "http://a" }], [key().toBase58(), { authority: key(), endpoint: "http://b" }]]));
      const reg = { activeCount: 2, totalStakedLamports: bn(2e9) };
      const p: any = { indexer: { account: { indexerOperator: ops, indexerRegistry: { fetch: async () => reg } } } };
      let now = 0;
      const book = new OperatorBook(p, { indexerRegistry: key() } as any, "indexer", () => 100_000, () => 30_000, () => now);
      return { ops, reg, book, at: (t: number) => { now = t; } };
    }

    it("searches once, then reads the known operators by address - fresh, and gone ones dropped", async () => {
      const { ops, book, at } = setup();
      assert.lengthOf(await book.all(), 2);
      assert.equal(ops.calls.all, 1);
      at(10_000);
      await book.all();
      assert.equal(ops.calls.all + ops.calls.multiple, 1, "inside freshMs: nothing more read");
      // An indexer changes its address (the registry doesn't count that): the re-read sees it.
      const [first] = [...ops.records.keys()];
      ops.records.set(first, { ...ops.records.get(first), endpoint: "http://new" });
      at(40_000);
      const list = await book.all();
      assert.equal(ops.calls.all, 1, "no second search");
      assert.equal(ops.calls.multiple, 1, "one read by address");
      assert.include(list.map((x) => x.account.endpoint), "http://new");
      // One withdraws (its record closes) - without the counters showing it yet: dropped.
      ops.records.delete(first);
      at(80_000);
      assert.lengthOf(await book.all(), 1);
      assert.equal(ops.calls.all, 1);
    });

    it("searches again when the registry's counters move, and once a safety period anyway", async () => {
      const { ops, reg, book, at } = setup();
      await book.all();
      ops.records.set(key().toBase58(), { authority: key(), endpoint: "http://c" });
      reg.activeCount = 3; // a newcomer joined
      at(1_000);
      assert.lengthOf(await book.all(), 3, "found at once");
      assert.equal(ops.calls.all, 2);
      at(50_000);
      await book.all();
      assert.equal(ops.calls.all, 2, "counters unchanged: no search");
      at(101_000);
      await book.all();
      assert.equal(ops.calls.all, 3, "the safety net");
    });

    it("the keepers' mark moves with the duty list and the stakes", () => {
      const r = { activeCount: 3, seasonedCount: 3, listVersion: bn(4), totalStakedLamports: bn(3e9) };
      const m = registryMark("keeper", r);
      assert.notEqual(registryMark("keeper", { ...r, listVersion: bn(5) }), m);
      assert.notEqual(registryMark("keeper", { ...r, seasonedCount: 2 }), m);
      assert.notEqual(registryMark("keeper", { ...r, totalStakedLamports: bn(4e9) }), m);
    });
  });

  // --- 45D ----------------------------------------------------------------------------
  it("45D: payout days are read at their addresses after one search a day; days past for good are passed by", async () => {
    const pda = new Map<number, PublicKey>();
    const dayPda = (d: number) => { if (!pda.has(d)) pda.set(d, key()); return pda.get(d)!; };
    const days = kind(new Map());
    const open = (d: number) => days.records.set(dayPda(d).toBase58(), { day: bn(d) });
    open(3); open(5);
    const c: any = { p: { treasury: { account: { payoutDay: days } } } };
    const cr: any = new Cranks();
    const over = (d: number) => d <= 5; // roll calls over for days up to 5
    assert.lengthOf(await cr.openDays(c, 0, 7, dayPda, over), 2);
    assert.equal(days.calls.all, 1, "first time: one search");
    assert.equal(cr.dayFrom.get(0), 3);
    // Same day: by address only, from day 3.
    days.records.delete(dayPda(3).toBase58()); // day 3 closed
    const found = await cr.openDays(c, 0, 7, dayPda, over);
    assert.deepEqual(found.map((x: any) => x.account.day.toNumber()), [5]);
    assert.equal(days.calls.all, 1);
    assert.equal(days.calls.multiple, 1);
    assert.equal(cr.dayFrom.get(0), 5, "day 3 closed and day 4 never opened: passed by");
    // Day 6's roll call isn't over: it's kept in view even though it isn't open yet.
    days.records.delete(dayPda(5).toBase58());
    await cr.openDays(c, 0, 7, dayPda, over);
    assert.equal(cr.dayFrom.get(0), 6);
    // A new day: searched once more.
    await cr.openDays(c, 0, 8, dayPda, over);
    assert.equal(days.calls.all, 2);
  });

  // --- 45E ----------------------------------------------------------------------------
  it("45E: proposals are read by number; receipts are searched only for ended votes with voters, until none are left", async () => {
    const gid = key();
    const proposals = kind(new Map());
    const receipts = kind(new Map());
    const at = (id: number) => PublicKey.findProgramAddressSync([Buffer.from("proposal"), Buffer.from(bn(id).toArray("le", 8))], gid)[0];
    proposals.records.set(at(2).toBase58(), { id: bn(2), votingEndsAt: bn(100), voters: 2 });
    proposals.records.set(at(3).toBase58(), { id: bn(3), votingEndsAt: bn(500), voters: 1 });
    receipts.records.set(key().toBase58(), { proposalId: bn(1), votingEndsAt: bn(50) });
    const kv = new Map<string, any>();
    const c: any = {
      now: 200, timing: { heartbeatPeriodSecs: 60 },
      p: { governance: { programId: gid, account: { proposal: proposals, voteRecord: receipts } } },
      store: { get: (k: string) => kv.get(k), set: (k: string, v: any) => kv.set(k, String(v)) },
    };
    const cr: any = new Cranks();
    const list = await cr.openProposals(c, 4);
    assert.deepEqual(list.map((x: any) => x.account.id.toNumber()), [2, 3]);
    assert.equal(proposals.calls.all, 0, "never searched");
    assert.equal(cr.proposalsFrom, 2, "proposal 1 is closed for good");
    // Receipts, the first time ever: one search of all of them.
    const first = await cr.endedReceipts(c, 4);
    assert.lengthOf(first, 1);
    assert.equal(receipts.calls.all, 1);
    assert.isDefined(kv.get("votesDone:2"), "proposal 2's vote ended and none of its receipts are left");
    assert.isUndefined(kv.get("votesDone:3"), "proposal 3 is still voting");
    // Proposal 1's receipt is closed; next time only proposal 1 is searched (by its number).
    receipts.records.clear();
    await cr.endedReceipts(c, 4);
    assert.equal(receipts.calls.all, 2, "proposal 1 only; not 3 (still voting)");
    assert.equal(receipts.calls.filters.at(-1)[0].memcmp.offset, 8, "searched by proposal number");
    assert.equal(kv.get("votesFrom"), "3", "1 and 2 are done for good");
    await cr.endedReceipts(c, 4);
    assert.equal(receipts.calls.all, 2, "nothing more until proposal 3's vote ends");
    c.now = 600;
    await cr.endedReceipts(c, 4);
    assert.equal(receipts.calls.all, 3);
    await cr.endedReceipts(c, 4);
    assert.equal(receipts.calls.all, 3, "proposal 3 found empty: done");
  });

  // --- 45F ----------------------------------------------------------------------------
  it("45F: accusations are searched first, while a report is suspect, and while maybe judging - at most every so often", () => {
    const me = Keypair.generate();
    const other = key();
    const mining = { programId: key() };
    let every = 1_000_000;
    const c: any = new Conduct({
      conn: {} as any, p: { mining }, a: {} as any, hot: me, log: () => {}, alert: () => {},
      recheckSecs: () => 6, judgingMaxSecs: () => 900, freshMs: () => 1000, stepSecs: () => 1, searchEveryMs: () => every,
    });
    assert.isTrue(c.searchDue(10, [other], me.publicKey), "the first time");
    c.searchedAt = Date.now();
    assert.isFalse(c.searchDue(10, [other], me.publicKey), "searched just now");
    every = 0;
    // Not on duty for windows 10-12 (and seen): no committee seat possible.
    c.searchDue(11, [other], me.publicKey);
    assert.isFalse(c.searchDue(12, [other], me.publicKey));
    // On duty for 13: it may judge until 15.
    assert.isTrue(c.searchDue(13, [me.publicKey], me.publicKey));
    c.searchDue(14, [other], me.publicKey);
    assert.isTrue(c.searchDue(15, [other], me.publicKey));
    assert.isFalse(c.searchDue(16, [other], me.publicKey));
    // A window whose duty isn't drawn yet counts as maybe.
    assert.isTrue(c.searchDue(17, [], me.publicKey));
    // A suspect report: always, whatever the interval.
    every = 1_000_000;
    c.searchedAt = Date.now();
    c.suspect(other.toBase58(), 17, 1, { wallet: other.toBase58(), signature: "x", slot: 1, sig: "" });
    assert.isTrue(c.searchDue(17, [other], me.publicKey));
  });
});
