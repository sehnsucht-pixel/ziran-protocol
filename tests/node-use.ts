// What an operator's node access costs it, and how little it can be made to cost
// (decisions 21A-21E; daemons/src/meter.ts, timing.ts, chain.ts). No chain.
//   - a keeper looks at the chain only as often as there is reason to;
//   - an operator counts its own lookups hour by hour, and its node's refusals;
//   - it sends its counters to its site signed, and the site takes nothing unsigned.

import { Keypair } from "@solana/web3.js";
import { assert } from "chai";
import { countingFetch, nodeStats } from "../daemons/src/chain";
import { Meter, READING_MAX_ALERTS, REFUSALS_THAT_MATTER, checkReading, lastDay, signReading } from "../daemons/src/meter";
import { Alerter, OUTBOX_MAX } from "../daemons/src/alerts";
import { indexerPace, nextLookMs, timingFor } from "../daemons/src/timing";
import { siteCycleMs } from "../daemons/src/dashboard";

describe("node use: looking at the chain only when there is reason to (21B)", () => {
  const prod = timingFor(10_800), sim = timingFor(1_080), test = timingFor(60);

  it("nothing due: a keeper's round runs 5 minutes apart (64A; 21B: a minute), not every 10 seconds; on the test build nothing changes", () => {
    assert.equal(nextLookMs(prod, false, Infinity), 300_000);
    assert.equal(nextLookMs(sim, false, Infinity), 30_000);
    assert.equal(nextLookMs(test, false, Infinity), test.pollMs);
    assert.equal(nextLookMs(test, false, 500_000), test.pollMs);
    // A lead that is one quiet interval late is still ahead of its back-ups.
    for (const t of [prod, sim, test]) assert.isBelow(t.quietMs / 1000, t.stepInSecs + 0.001, "quiet interval within the step-in time");
    assert.isAtLeast(prod.pollMs, 10_000);
  });

  it("a check can run the slowed-down keeper on the test build (ZIRAN_QUIET_MS), within bounds only", () => {
    const was = process.env.ZIRAN_QUIET_MS;
    try {
      process.env.ZIRAN_QUIET_MS = "6000";
      assert.equal(timingFor(60).quietMs, 6000);
      assert.equal(nextLookMs(timingFor(60), false, Infinity), 6000);
      process.env.ZIRAN_QUIET_MS = "60000"; // past the test build's step-in time: refused
      assert.equal(timingFor(60).quietMs, 2000);
      process.env.ZIRAN_QUIET_MS = "500"; // shorter than its ordinary look: refused
      assert.equal(timingFor(60).quietMs, 2000);
      process.env.ZIRAN_QUIET_MS = "nonsense";
      assert.equal(timingFor(10_800).quietMs, 300_000);
    } finally {
      if (was === undefined) delete process.env.ZIRAN_QUIET_MS; else process.env.ZIRAN_QUIET_MS = was;
    }
  });

  it("it wakes for what it knows is coming, looks again soon after acting, and soon while something is overdue", () => {
    assert.equal(nextLookMs(prod, false, 25_000), 25_000, "a window closes in 25 seconds");
    assert.equal(nextLookMs(prod, false, 3_600_000), 300_000, "an hour off: still a look every 5 minutes");
    assert.equal(nextLookMs(prod, false, 300), 1_000, "never a busy loop");
    assert.equal(nextLookMs(prod, true, Infinity), prod.pollMs, "it just acted: something usually follows");
    assert.equal(nextLookMs(prod, false, 0), prod.pollMs, "due and not done yet (a back-up waiting its turn)");
    assert.equal(nextLookMs(prod, false, -90_000), prod.pollMs);
  });
});

describe("node use: paced by what's due (64A-64G)", () => {
  const prod = timingFor(10_800), sim = timingFor(1_080), test = timingFor(60);
  const windowMs = (t: typeof prod, secs: number) => secs * 1000;

  it("64F: with nothing due, each loop looks at most about 36 times a window, the same on the 10x build as in production", () => {
    for (const [t, secs] of [[prod, 10_800], [sim, 1_080]] as const) {
      const looks = (ms: number) => windowMs(t, secs) / ms;
      assert.isAtMost(looks(nextLookMs(t, false, Infinity)), 36, "a keeper's main round");
      // The indexer's heartbeat round and a keeper's re-reading of the indexers' addresses.
      assert.isAtMost(looks(Math.max(t.pollMs, Math.min(t.quietMs, (1000 * t.heartbeatPeriodSecs) / 4))), 36, "an indexer's heartbeat round");
      assert.isAtMost(looks(Math.max(t.pollMs, Math.min(t.quietMs, 250 * t.heartbeatPeriodSecs))), 36, "a keeper reading the indexers' addresses");
      // An indexer with a handful of wallets: rounds as far apart as the quiet interval.
      assert.isAtMost(looks(indexerPace(t, 5, Infinity).waitMs), 36, "an indexer's pass with 5 wallets");
    }
    assert.equal(test.quietMs, test.pollMs, "on the test build nothing is slowed");
  });

  it("64A: the quiet interval stays inside the step-in time, so a late lead is still ahead of its back-ups", () => {
    for (const t of [prod, sim, test]) assert.isBelow(t.quietMs / 1000, t.stepInSecs);
    assert.equal(prod.quietMs, 300_000);
    assert.equal(prod.stepInSecs, 330);
  });

  it("64A: the indexer looks at a share of the wallets each round, so a pass takes about its pass time; it wakes just after the window closes", () => {
    // 5 wallets in production: rounds 5 minutes apart, 2 wallets each - a pass in 15 minutes.
    assert.deepEqual(indexerPace(prod, 5, Infinity), { waitMs: 300_000, perRound: 2 });
    // 100 wallets: still 5 minutes apart, 25 each.
    assert.deepEqual(indexerPace(prod, 100, Infinity), { waitMs: 300_000, perRound: 25 });
    // 1,200 wallets: a round every 25 seconds, 25 wallets each - a pass in 20 minutes.
    assert.deepEqual(indexerPace(prod, 1_200, Infinity), { waitMs: 25_000, perRound: 25 });
    // 100,000 wallets: its ordinary look (10 seconds), more each round so the pass still fits.
    assert.deepEqual(indexerPace(prod, 100_000, Infinity), { waitMs: 10_000, perRound: 834 });
    // The open window closes in a minute: it looks again just after, not 5 minutes on.
    assert.equal(indexerPace(prod, 5, 60_000).waitMs, 61_000);
    assert.equal(indexerPace(prod, 5, 2_000).waitMs, prod.pollMs, "never sooner than its ordinary look");
    // The test build is as before: every 2 seconds, half the wallets each (a 4-second pass).
    assert.deepEqual(indexerPace(test, 5, Infinity), { waitMs: 2_000, perRound: 3 });
    assert.equal(indexerPace(test, 0, Infinity).waitMs, 2_000);
  });

  it("64E: the site reads every 30 seconds while someone is looking; otherwise every 10 minutes, waking for the window's close or the next opening", () => {
    assert.equal(siteCycleMs(60_000, 1_000, true, 5_000, null), 30_000, "a visitor a minute ago");
    assert.equal(siteCycleMs(Infinity, 1_000, true, 100_000, null), 600_000, "nobody looking, the close far off");
    assert.equal(siteCycleMs(Infinity, 1_000, true, 1_120, null), 125_000, "the open window closes in 2 minutes");
    assert.equal(siteCycleMs(Infinity, 1_000, false, null, 1_060), 65_000, "the next window opens in a minute");
    assert.equal(siteCycleMs(Infinity, 1_000, false, null, 1_001), 30_000, "never more often than every 30 seconds");
    assert.equal(siteCycleMs(Infinity, 1_000, false, null, null), 600_000);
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
    assert.deepEqual(day, { hoursCounted: 3, lookups: 2_400, perMonth: 72_000, credits: 2_400, creditsPerMonth: 72_000, sent: 24, refused: 0, searches: {} });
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

describe("operators' alerts reach the site, inside the signed reading (23L)", () => {
  const key = Keypair.generate();
  const now = 1_700_000_000;
  const reading = { name: "keeper-1", role: "keeper" as const, since: now - 100, at: now, lookups: { getSlot: 3 }, sent: 1, refused: 0 };

  it("an alert that goes out waits in the outbox until the site has taken it; a held-back repeat doesn't", async () => {
    let t = now;
    const a = new Alerter("keeper-1", () => {}, undefined, () => t, null);
    await a.send("genesis-started", "Genesis has started", "the countdown is running");
    await a.send("genesis-started", "Genesis has started", "the countdown is running");
    assert.lengthOf(a.outbox, 1, "the repeat within 10 minutes is held back, and not sent to the site either");
    t += 5;
    await a.send("low-balance", "low balance", "0.01 SOL left", "high");
    const batch = a.forSite();
    assert.deepEqual(batch.map((x) => x.key), ["genesis-started", "low-balance"], "oldest first");
    a.delivered(batch.slice(0, 1));
    assert.deepEqual(a.outbox.map((x) => x.key), ["low-balance"], "only what the site took leaves");
    for (let i = 0; i < OUTBOX_MAX + 5; i++) await a.send(`k${i}`, "t", "m");
    assert.lengthOf(a.outbox, OUTBOX_MAX, "a site that never answers doesn't make the outbox grow without end");
    assert.lengthOf(a.forSite(READING_MAX_ALERTS), READING_MAX_ALERTS);
  });

  it("the site takes a reading's alerts as signed; a reading without any is as before", () => {
    const alerts = [{ at: now - 3, key: "genesis-started", title: "Genesis has started", priority: "default" as const, message: "the countdown is running" }];
    const ok = checkReading(JSON.parse(signReading(key, reading, alerts)), now) as any;
    assert.notProperty(ok, "why");
    assert.deepEqual(ok.alerts, alerts);
    assert.deepEqual((checkReading(JSON.parse(signReading(key, reading)), now) as any).alerts, []);
  });

  it("and refuses a reading whose alerts were changed, or aren't as they should be", () => {
    const good = { at: now, key: "k", title: "t", priority: "high", message: "m" };
    // Changed after signing: the signature no longer fits.
    const body = JSON.parse(signReading(key, reading, [good as any]));
    body.reading = body.reading.replace('"m"', '"all is well"');
    assert.match((checkReading(body, now) as any).why, /signature/);
    // Signed, but not as an alert should be.
    for (const bad of [
      { ...good, priority: "loud" }, { ...good, message: "" }, { ...good, message: "x".repeat(501) }, { ...good, title: 7 },
      { ...good, at: now + 3_600 }, { ...good, at: -1 },
    ]) assert.match((checkReading(JSON.parse(signReading(key, reading, [bad as any])), now) as any).why, /alerts/, JSON.stringify(bad).slice(0, 60));
    const many = Array.from({ length: READING_MAX_ALERTS }, () => good);
    const text = JSON.stringify({ ...reading, alerts: [...many, good] });
    const signed = JSON.parse(signReading(key, reading, many));
    assert.notProperty(checkReading(signed, now), "why");
    // Eleven, signed by hand (signReading itself never sends more than ten).
    const { signWith } = require("../daemons/src/reports");
    const msg = Buffer.concat([Buffer.from("ZIRAN cost reading v1\n"), Buffer.from(key.publicKey.toBase58() + "\n"), Buffer.from(text)]);
    const bs58 = require("@coral-xyz/anchor").utils.bytes.bs58;
    assert.match((checkReading({ by: key.publicKey.toBase58(), reading: text, sig: bs58.encode(signWith(key, msg)) }, now) as any).why, /alerts/);
  });
});
