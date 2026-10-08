// What an operator's node access costs it, and how little it can be made to cost
// (decisions 21A-21E; daemons/src/meter.ts, timing.ts, chain.ts). No chain.
//   - a keeper looks at the chain only as often as there is reason to;
//   - an operator counts its own lookups hour by hour, and its node's refusals;
//   - it sends its counters to its site signed, and the site takes nothing unsigned.

import { Keypair } from "@solana/web3.js";
import { assert } from "chai";
import { countingFetch, nodeStats } from "../daemons/src/chain";
import { Meter, REFUSALS_THAT_MATTER, checkReading, lastDay, signReading } from "../daemons/src/meter";
import { nextLookMs, timingFor } from "../daemons/src/timing";

describe("node use: looking at the chain only when there is reason to (21B)", () => {
  const prod = timingFor(10_800), sim = timingFor(1_080), test = timingFor(60);

  it("nothing due: a keeper's round runs a minute apart, not every 10 seconds; on the test build nothing changes", () => {
    assert.equal(nextLookMs(prod, false, Infinity), 60_000);
    assert.equal(nextLookMs(sim, false, Infinity), 10_000);
    assert.equal(nextLookMs(test, false, Infinity), test.pollMs);
    assert.equal(nextLookMs(test, false, 500_000), test.pollMs);
    // A lead that is one quiet interval late is still ahead of its back-ups.
    for (const t of [prod, sim, test]) assert.isBelow(t.quietMs / 1000, t.stepInSecs + 0.001, "quiet interval within the step-in time");
    assert.isAtLeast(prod.pollMs, 10_000);
  });

  it("a check can run the slowed-down keeper on the test build (TAO_QUIET_MS), within bounds only", () => {
    const was = process.env.TAO_QUIET_MS;
    try {
      process.env.TAO_QUIET_MS = "6000";
      assert.equal(timingFor(60).quietMs, 6000);
      assert.equal(nextLookMs(timingFor(60), false, Infinity), 6000);
      process.env.TAO_QUIET_MS = "60000"; // past the test build's step-in time: refused
      assert.equal(timingFor(60).quietMs, 2000);
      process.env.TAO_QUIET_MS = "500"; // shorter than its ordinary look: refused
      assert.equal(timingFor(60).quietMs, 2000);
      process.env.TAO_QUIET_MS = "nonsense";
      assert.equal(timingFor(10_800).quietMs, 60_000);
    } finally {
      if (was === undefined) delete process.env.TAO_QUIET_MS; else process.env.TAO_QUIET_MS = was;
    }
  });

  it("it wakes for what it knows is coming, looks again soon after acting, and soon while something is overdue", () => {
    assert.equal(nextLookMs(prod, false, 25_000), 25_000, "a window closes in 25 seconds");
    assert.equal(nextLookMs(prod, false, 3_600_000), 60_000, "an hour off: still a look a minute");
    assert.equal(nextLookMs(prod, false, 300), 1_000, "never a busy loop");
    assert.equal(nextLookMs(prod, true, Infinity), prod.pollMs, "it just acted: something usually follows");
    assert.equal(nextLookMs(prod, false, 0), prod.pollMs, "due and not done yet (a back-up waiting its turn)");
    assert.equal(nextLookMs(prod, false, -90_000), prod.pollMs);
  });
});

describe("node use: an operator's own counters (21C, 21D)", () => {
  let now = 500 * 3600 + 5;
  const clock = () => now;

  it("lookups in the last 24 hours, from whole hours only; scaled up when it has run for less", () => {
    const m = new Meter("keeper-1", "keeper", clock, null);
    assert.isNull(lastDay(m.snapshot(), now), "nothing to go on yet");
    for (let h = 0; h < 3; h++) {
      for (let i = 0; i < 100; i++) m.count("getAccountInfo");
      m.count("sendTransaction");
      now += 3600;
    }
    for (let i = 0; i < 7; i++) m.count("getSlot"); // the hour under way: not counted yet
    const day = lastDay(m.snapshot(), now)!;
    assert.deepEqual(day, { hoursCounted: 3, lookups: 2_400, perMonth: 72_000, sent: 24, refused: 0 });
    // A full day: no scaling. Hours older than a day drop out.
    for (let h = 0; h < 30; h++) { for (let i = 0; i < 10; i++) m.count("getSlot"); now += 3600; }
    const full = lastDay(m.snapshot(), now)!;
    assert.equal(full.hoursCounted, 24);
    assert.equal(full.lookups, 240);
    assert.isAtMost(m.snapshot().hours!.length, 48, "two days are kept, no more");
    // Totals still run on from the beginning, as the site's readings need.
    assert.equal(m.snapshot().lookups.getAccountInfo, 300);
  });

  it("the node's refusals are counted where every request passes, and said once an hour when they pile up", async () => {
    const before = nodeStats.refused;
    const answers = [200, 429, 429, 200];
    const f = countingFetch((async () => ({ status: answers.shift() })) as any);
    for (let i = 0; i < 4; i++) await f("http://node.example", {});
    assert.equal(nodeStats.refused - before, 2);

    const m = new Meter("indexer-1", "indexer", clock, null);
    m.countRefused(REFUSALS_THAT_MATTER - 1);
    assert.isNull(m.refusalAlertDue(), "a few refusals: no alarm");
    m.countRefused(1);
    assert.equal(m.refusalAlertDue(), REFUSALS_THAT_MATTER);
    m.countRefused(40);
    assert.isNull(m.refusalAlertDue(), "said already this hour");
    now += 3601;
    assert.isNull(m.refusalAlertDue(), "an hour on, but the refusals stopped long ago");
    m.countRefused(REFUSALS_THAT_MATTER);
    assert.isNotNull(m.refusalAlertDue());
    // Spread thinly, they are not an alarm: 4 now, 4 eleven minutes later.
    const slow = new Meter("keeper-2", "keeper", clock, null);
    slow.countRefused(4); now += 660; slow.countRefused(4);
    assert.isNull(slow.refusalAlertDue());
    assert.equal(slow.snapshot().refused, 8, "all counted, alarm or not");
  });
});

describe("node use: counters sent to the site, signed (21A)", () => {
  const key = Keypair.generate();
  const now = 1_800_000_000;
  const meter = new Meter("keeper-1", "keeper", () => now, null);
  meter.count("getAccountInfo"); meter.count("getSlot"); meter.count("sendTransaction");
  const sent = () => JSON.parse(signReading(key, meter.snapshot()));

  it("the site takes a reading signed by the operator's key, as that operator's", () => {
    const got: any = checkReading(sent(), now + 20);
    assert.equal(got.by, key.publicKey.toBase58());
    assert.deepEqual(got.reading.lookups, { getAccountInfo: 1, getSlot: 1 });
    assert.equal(got.reading.sent, 1);
    assert.equal(got.reading.role, "keeper");
    assert.notProperty(got.reading, "hours", "the hourly history stays on the operator's machine");
  });

  it("and nothing else: not unsigned, not altered, not another's, not stale, not oversized, not nonsense", () => {
    const why = (b: any, t = now) => (checkReading(b, t) as any).why as string;
    assert.match(why({}), /not a signed reading/);
    assert.match(why(null), /not a signed reading/);
    const altered = sent(); altered.reading = altered.reading.replace('"sent":1', '"sent":0');
    assert.match(why(altered), /signature isn't that operator's/);
    const stolen = sent(); stolen.by = Keypair.generate().publicKey.toBase58();
    assert.match(why(stolen), /signature isn't that operator's/);
    const unsigned = sent(); unsigned.sig = "";
    assert.match(why(unsigned), /signature isn't that operator's/);
    assert.match(why(sent(), now + 301), /too old/);
    assert.match(why(sent(), now - 301), /too old/);
    // Properly signed nonsense is still nonsense.
    const signs = (reading: any) => { const m2: any = { snapshot: () => reading }; return JSON.parse(signReading(key, m2.snapshot())); };
    assert.match(why(signs({ name: "k", role: "admin", since: 1, at: now, lookups: {}, sent: 0 })), /not a reading/);
    assert.match(why(signs({ name: "k", role: "keeper", since: 1, at: now, lookups: { "x; DROP": 1 }, sent: 0 })), /not a reading/);
    assert.match(why(signs({ name: "k", role: "keeper", since: 1, at: now, lookups: { getSlot: -5 }, sent: 0 })), /not a reading/);
    assert.match(why(signs({ name: "k", role: "keeper", since: 1, at: now, lookups: { getSlot: 1.5 }, sent: 0 })), /not a reading/);
    assert.match(why(signs({ name: "k", role: "keeper", since: 1, at: now, lookups: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`m${"a".repeat(8)}${String.fromCharCode(97 + (i % 26))}${"b".repeat(i % 20)}x${i}`.replace(/\d/g, "q"), 1])), sent: 0 })), /too large|not a reading/);
  });
});
