// What an operator costs to run (daemons/src/meter.ts, daemons/src/costs.ts; operator kit
// piece 1, decisions 10S and 10V): the counter, the sorting of lookups by what drives them,
// and the projection's arithmetic on worked figures. No chain.

import { assert } from "chai";
import { KEEPER_TX_PER_FACT_ALL, Reading, Stretch, bucketOf, measure, project } from "../daemons/src/costs";
import { Meter, creditsFor, creditsOf, lastDay } from "../daemons/src/meter";

const reading = (name: string, role: "keeper" | "indexer", lookups: Record<string, number>, sent: number, landed: number): Reading => ({ name, role, since: 0, at: 0, lookups, sent, landed });

describe("operator costs: what is counted, and how it is projected", () => {
  it("a daemon counts every request to the node, single or batched, and sending apart from looking up", async () => {
    const calls: string[] = [];
    const conn: any = {
      _rpcRequest: async (m: string) => { calls.push(m); return { result: 1 }; },
      _rpcBatchRequest: async (rs: { methodName: string }[]) => { calls.push(...rs.map((r) => r.methodName)); return []; },
    };
    let t = 100;
    const m = new Meter("keeper-9", "keeper", () => t, null).watch(conn);
    await conn._rpcRequest("getAccountInfo", []);
    await conn._rpcRequest("getAccountInfo", []);
    await conn._rpcRequest("sendTransaction", []);
    await conn._rpcBatchRequest([{ methodName: "getTransaction" }, { methodName: "getTransaction" }, { methodName: "getSlot" }]);
    t = 160;
    assert.deepEqual(m.snapshot(), { name: "keeper-9", role: "keeper", since: 100, at: 160, lookups: { getAccountInfo: 2, getTransaction: 2, getSlot: 1 }, sent: 1, refused: 0, hours: [{ hour: 0, lookups: 5, sent: 1, refused: 0, credits: 5 }], searches: {}, byLoop: { other: { getAccountInfo: 2, getTransaction: 2, getSlot: 1 } } });
    assert.equal(calls.length, 6, "every request still reaches the node");
    // 64A: counted by the loop that made them, when the daemon says which.
    m.loopOf = () => "votes";
    await conn._rpcRequest("getAccountInfo", []);
    assert.deepEqual(m.snapshot().byLoop, { other: { getAccountInfo: 2, getTransaction: 2, getSlot: 1 }, votes: { getAccountInfo: 1 } });
  });

  it("lookups are sorted by what drives them", () => {
    assert.equal(bucketOf("indexer", "getSignaturesForAddress"), "wallets");
    assert.equal(bucketOf("keeper", "getSignaturesForAddress"), "steady", "a keeper doesn't list wallets' transactions");
    assert.equal(bucketOf("indexer", "getTransaction"), "facts");
    assert.equal(bucketOf("keeper", "getTransaction"), "facts");
    assert.equal(bucketOf("keeper", "getLatestBlockhash"), "sending");
    assert.equal(bucketOf("keeper", "getAccountInfo"), "steady");
    assert.equal(bucketOf("indexer", "somethingNew"), "steady");
  });

  it("what a role's operators did between two readings, per operator", () => {
    const from = [reading("keeper-1", "keeper", { getAccountInfo: 100, getTransaction: 10 }, 5, 4), reading("keeper-2", "keeper", { getAccountInfo: 200 }, 0, 0), reading("indexer-1", "indexer", { getSignaturesForAddress: 50 }, 1, 1)];
    const to = [reading("keeper-1", "keeper", { getAccountInfo: 300, getTransaction: 30, getLatestBlockhash: 6 }, 11, 9), reading("keeper-2", "keeper", { getAccountInfo: 600 }, 4, 3),
      reading("indexer-1", "indexer", { getSignaturesForAddress: 250, getTransaction: 20 }, 3, 3), reading("keeper-3", "keeper", { getAccountInfo: 999 }, 9, 9)];
    // keeper-3 has no earlier reading (it started in between): left out. Two keepers: averages.
    assert.deepEqual(measure("keeper", from, to), { operators: 2, lookups: { wallets: 0, facts: 10, sending: 3, steady: 300 }, credits: { wallets: 0, facts: 10, sending: 3, steady: 300 }, sent: 5, landed: 4, searches: {} });
    assert.deepEqual(measure("indexer", from, to), { operators: 1, lookups: { wallets: 200, facts: 20, sending: 0, steady: 0 }, credits: { wallets: 200, facts: 20, sending: 0, steady: 0 }, sent: 2, landed: 2, searches: {} });
    assert.isNull(measure("indexer", [], to));
  });

  it("the projection, on figures worked by hand", () => {
    // One production day measured at production's own pace: 8,640 polls, 72 passes, 8 windows.
    // 50 blessed wallets made 400 attempts (8 each).
    const s: Stretch = { realSecs: 86_400, chainSecs: 86_400, pollMs: 10_000, quietMs: 60_000, indexerPassSecs: 1_200, windowSecs: 10_800, pace: 1, wallets: 50, facts: 400, rotation: 7 };
    const keeper = { operators: 7, lookups: { wallets: 0, facts: 400, sending: 240, steady: 86_400 }, credits: { wallets: 0, facts: 400, sending: 240, steady: 86_400 }, sent: 120, landed: 80 };
    const indexer = { operators: 1, lookups: { wallets: 3_600, facts: 400, sending: 16, steady: 8_640 }, credits: { wallets: 3_600, facts: 400, sending: 16, steady: 8_640 }, sent: 8, landed: 8 };
    // At the run's own size the projection gives back what was measured, but for the keeper's
    // transactions, which are rebuilt from the model: 80 (its chores) + 400 x 1.224 / 7 = 149.9.
    const same = project(keeper, indexer, s, 50)!;
    assert.equal(same.attemptsPerDay, 400);
    assert.deepEqual(same.indexer, { lookups: 3_600 + 400 + 16 + 8_640, by: { wallets: 3_600, facts: 400, sending: 16, steady: 8_640 }, credits: 3_600 + 400 + 16 + 8_640, creditsBy: { wallets: 3_600, facts: 400, sending: 16, steady: 8_640 }, transactions: 8, feesSol: 0.00004 });
    assert.approximately(KEEPER_TX_PER_FACT_ALL, 1.2238, 0.0001);
    assert.equal(same.keeper!.transactions, 150);
    assert.equal(same.keeper!.by.steady, 86_400);
    assert.equal(same.keeper!.by.facts, 400);
    assert.equal(same.keeper!.by.sending, 300, "2 sending lookups per transaction sent, on 149.9 transactions");
    // A hundred times the wallets: the indexer's wallet lookups and everyone's fact lookups grow
    // a hundredfold; steady watching doesn't move.
    const big = project(keeper, indexer, s, 5_000)!;
    assert.equal(big.attemptsPerDay, 40_000);
    assert.deepEqual(big.indexer!.by, { wallets: 360_000, facts: 40_000, sending: 16, steady: 8_640 });
    assert.equal(big.keeper!.by.steady, 86_400);
    assert.equal(big.keeper!.by.facts, 40_000);
    assert.equal(big.keeper!.transactions, Math.round(80 + (40_000 * KEEPER_TX_PER_FACT_ALL) / 7));
    assert.approximately(big.keeper!.feesSol, (big.keeper!.transactions * 5_000) / 1e9, 1e-6);
  });

  it("a fast build is read back at production's pace", () => {
    // The same day's work done by the 10x build in 2.4 hours of real time, polling every 5 seconds
    // (1,728 polls) with a pass every 2 minutes: steady lookups per poll are what carry over.
    const s: Stretch = { realSecs: 8_640, chainSecs: 8_640, pollMs: 5_000, quietMs: 10_000, indexerPassSecs: 120, windowSecs: 1_080, pace: 10, wallets: 50, facts: 400, rotation: 7 };
    const indexer = { operators: 1, lookups: { wallets: 3_600, facts: 400, sending: 16, steady: 1_728 }, credits: { wallets: 3_600, facts: 400, sending: 16, steady: 1_728 }, sent: 8, landed: 8 };
    const p = project(null, indexer, s, 50)!;
    assert.isNull(p.keeper);
    assert.equal(p.attemptsPerDay, 400, "8 attempts a wallet per protocol day");
    assert.deepEqual(p.indexer!.by, { wallets: 3_600, facts: 400, sending: 16, steady: 8_640 });
    assert.isNull(project(null, indexer, { ...s, realSecs: 0 }, 50));
  });

  it("a keeper's watching is read back at production's quiet interval, not its poll (22H)", () => {
    // The 10x build's keeper: a round every 10 seconds when nothing is due, 864 rounds in 2.4
    // hours, 10 lookups each. Production's round is a minute apart: 1,440 a day, so 14,400 -
    // not the 43,200 that scaling by the poll (5 seconds against 10) would give.
    const s: Stretch = { realSecs: 8_640, chainSecs: 8_640, pollMs: 5_000, quietMs: 10_000, indexerPassSecs: 120, windowSecs: 1_080, pace: 10, wallets: 50, facts: 400, rotation: 7 };
    const keeper = { operators: 7, lookups: { wallets: 0, facts: 400, sending: 0, steady: 8_640 }, credits: { wallets: 0, facts: 400, sending: 0, steady: 8_640 }, sent: 0, landed: 80 };
    const p = project(keeper, null, s, 50)!;
    assert.equal(p.keeper!.by.steady, 14_400);
    // On the test build the quiet interval is the poll (2 seconds): read back at a minute.
    assert.equal(project(keeper, null, { ...s, pollMs: 2_000, quietMs: 2_000 }, 50)!.keeper!.by.steady, 2_880);
  });

  it("credits (44D): a whole-program search costs 10, everything else 1; projected like lookups", () => {
    assert.equal(creditsOf("getProgramAccounts"), 10);
    assert.equal(creditsOf("getAccountInfo"), 1);
    assert.equal(creditsOf("getMultipleAccounts"), 1);
    assert.equal(creditsFor({ getAccountInfo: 30, getProgramAccounts: 3, getTransaction: 2 }), 30 + 30 + 2);
    // A keeper whose steady watching is 30 reads and 3 searches a round: 33 lookups, 60 credits.
    const from = [reading("keeper-1", "keeper", {}, 0, 0)];
    const to = [reading("keeper-1", "keeper", { getAccountInfo: 30, getProgramAccounts: 3, getTransaction: 2 }, 0, 0)];
    const m = measure("keeper", from, to)!;
    assert.deepEqual(m.lookups, { wallets: 0, facts: 2, sending: 0, steady: 33 });
    assert.deepEqual(m.credits, { wallets: 0, facts: 2, sending: 0, steady: 60 });
    // One round measured, at production's pace: 1,440 rounds a day.
    const s: Stretch = { realSecs: 60, chainSecs: 60, pollMs: 10_000, quietMs: 60_000, indexerPassSecs: 1_200, windowSecs: 10_800, pace: 1, wallets: 5, facts: 0, rotation: 7 };
    const p = project(m, null, s, 5)!;
    assert.equal(p.keeper!.by.steady, 33 * 1_440);
    assert.equal(p.keeper!.creditsBy.steady, 60 * 1_440);
    // The operator's own last day (status): credits hour by hour; an hour from before 44D counts its lookups.
    const hours = [{ hour: 9, lookups: 10, sent: 0, refused: 0 }, { hour: 10, lookups: 10, sent: 0, refused: 0, credits: 37 }];
    const d = lastDay({ hours }, 11 * 3600 + 5)!;
    assert.equal(d.hoursCounted, 2);
    assert.equal(d.credits, (10 + 37) * 12);
    assert.equal(d.creditsPerMonth, d.credits * 30);
  });
});
