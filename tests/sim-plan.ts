// Step 5f-ii-a: the simulation's decisions (sim/src/plan.ts), away from the chain.
// The seed must replay a run exactly (SSSSSSS); arrivals follow the grassroots curve
// (QQQQQQQ); the mix and each type's behavior match the settings (PPPPPPP, BBBBBBBB).

import { assert } from "chai";
import { Arrivals, PoolView, SELLING_TYPES, WINDOWS_PER_DAY, accelerationsCost, admit, attemptsInWindow, betterSale, buyChance, factsVerdict, giftsUnexplained, holdArrivals, planArb, planUser, poolPriceUsd, present, priceGap, swapOutExact } from "../sim/src/plan";
import { Rng } from "../sim/src/rng";
import { USER_TYPES, loadScenario } from "../sim/src/scenario";

const s = loadScenario("grassroots");

describe("simulation plan (5f-ii-a)", () => {
  it("the same seed replays the same run; a different seed doesn't", () => {
    const run = (seed: number) => {
      const r = new Rng(seed);
      const arr = new Arrivals(s, r);
      const users = Array.from({ length: 50 }, (_, i) => planUser(s, r, i, 0));
      return JSON.stringify({ a: [0, 30, 60, 120].map((d) => arr.targetBy(d)), users, w: users.map((u) => attemptsInWindow(s, r, u, 7, 0)) });
    };
    assert.equal(run(42), run(42));
    assert.notEqual(run(42), run(43));
  });

  it("grassroots arrivals: 5 on day one, roughly doubling each month, and no limit on users (12A)", () => {
    // Without "word got out" days (no spikes) the curve is exact.
    const calm = { ...s, arrivals: { ...s.arrivals, spikeChance: 0 } };
    const a = new Arrivals(calm, new Rng(1));
    assert.equal(a.targetBy(0), 5);
    const month = a.targetBy(30);
    assert.isAtLeast(month, 9, "about double after 30 days");
    assert.isAtMost(month, 10);
    assert.isUndefined(s.arrivals.cap, "grassroots has no user limit");
    assert.equal(a.targetBy(400), Math.floor(5 * Math.pow(1.023, 400)), "still on the curve at day 400 (the old limit was 300)");
    assert.isAbove(a.targetBy(400), 40_000);
    // With spikes: never below the calm curve, and never shrinking.
    const b = new Arrivals(s, new Rng(7));
    let last = 0;
    for (let d = 0; d <= 400; d++) {
      const t = b.targetBy(d);
      assert.isAtLeast(t, last);
      assert.isAtLeast(t, a.targetBy(d));
      last = t;
    }
    assert.isTrue(b.history.some((h) => h.spike), "some 'word got out' days in 400");
    // A scenario that sets a limit still has one (the quick check: 40).
    const q = loadScenario("quick");
    const c = new Arrivals(q, new Rng(7));
    for (let d = 0; d <= 60; d++) assert.isAtMost(c.targetBy(d), q.arrivals.cap!);
    assert.equal(c.targetBy(60), 40);
  });

  it("arrivals by the window (12C): a day's ordinary newcomers are spread over its windows; a jump lands inside one or two", () => {
    const a = new Arrivals(s, new Rng(7));
    const days = 330;
    let last = 0;
    const firstWindowShare: number[] = [];
    let jumps = 0;
    for (let d = 0; d <= days; d++) {
      const end = a.targetBy(d);
      const byWindow = Array.from({ length: WINDOWS_PER_DAY }, (_, k) => a.targetByWindow(d * WINDOWS_PER_DAY + k));
      byWindow.forEach((t) => {
        assert.isAtLeast(t, last, `day ${d}: never shrinking`);
        last = t;
      });
      assert.equal(byWindow[WINDOWS_PER_DAY - 1], end, `day ${d} ends on the day's total`);
      if (d === 0) {
        assert.deepEqual(byWindow, Array(WINDOWS_PER_DAY).fill(5), "day one's users are all there from the start");
        continue;
      }
      const prev = a.targetBy(d - 1);
      const came = byWindow.map((t, k) => t - (k === 0 ? prev : byWindow[k - 1]));
      const h = a.history[d];
      if (h.spike) {
        // What the jump brought (beyond an ordinary day's newcomers) came inside its 1 or 2 windows.
        jumps++;
        const [start, len] = h.spikeAt!;
        assert.isAtMost(len, 2);
        assert.isAtLeast(len, 1);
        const jump = end - Math.max(prev, h.calm);
        const ordinary = Math.max(prev, h.calm) - prev;
        const inside = came.slice(start, start + len).reduce((x, y) => x + y, 0);
        assert.isAtLeast(inside, jump, `day ${d}: the jump's ${jump} newcomers within windows ${start}..${start + len - 1}`);
        assert.isAtMost(inside, jump + ordinary);
        const outside = came.reduce((x, y) => x + y, 0) - inside;
        assert.isAtMost(outside, ordinary, `day ${d}: only ordinary newcomers outside the jump's windows`);
      } else if (end - prev >= 16) {
        // An ordinary day: nobody's whole day arrives in its first window.
        firstWindowShare.push(came[0] / (end - prev));
        assert.isAtMost(Math.max(...came), Math.ceil((end - prev) / WINDOWS_PER_DAY) + 1, `day ${d}: spread evenly`);
      }
    }
    assert.isAbove(jumps, 3);
    assert.isAbove(firstWindowShare.length, 50);
    firstWindowShare.forEach((x) => assert.isBelow(x, 0.25));
    // A day with one newcomer: which window they come in varies from day to day.
    const lone = new Arrivals({ ...s, arrivals: { ...s.arrivals, spikeChance: 0 } }, new Rng(3));
    const seen = new Set<number>();
    for (let d = 1; d <= 60; d++) {
      if (lone.targetBy(d) - lone.targetBy(d - 1) !== 1) continue;
      seen.add(Array.from({ length: WINDOWS_PER_DAY }, (_, k) => lone.targetByWindow(d * WINDOWS_PER_DAY + k)).findIndex((t) => t === lone.targetBy(d)));
    }
    assert.isAbove(seen.size, 3, "not always the same window");
    // The same seed gives the same windows.
    const again = new Arrivals(s, new Rng(7));
    for (const w of [9, 100, 801, 2000]) assert.equal(again.targetByWindow(w), new Arrivals(s, new Rng(7)).targetByWindow(w));
  });

  it("the blessing slots are the limit (12A): newcomers come in until the line is two windows of slots long, the rest wait outside", () => {
    assert.equal(s.arrivals.waitingWindows, 2);
    assert.equal(admit(10, 5, 0, 81, 2), 5, "room for everyone owed");
    assert.equal(admit(1000, 5, 0, 81, 2), 162, "a line of two windows' slots");
    assert.equal(admit(1000, 500, 150, 81, 2), 12);
    assert.equal(admit(1000, 500, 162, 81, 2), 0, "the line is full");
    assert.equal(admit(1000, 500, 400, 81, 2), 0);
    assert.equal(admit(5, 5, 0, 81, 2), 0, "nobody owed");
    assert.equal(admit(1000, 5, 0, 1, 2), 2, "chapter 81: one slot a window");
    // A jump of 300 into chapter 1 (81 slots a window): every window's slots fill, nobody
    // is blessed beyond them, and everyone gets in over the next windows.
    let have = 100, waiting = 0, blessedTotal = 0;
    const target = 400;
    const perWindow: number[] = [];
    for (let w = 0; w < 6; w++) {
      const n = admit(target, have, waiting, 81, 2);
      have += n;
      waiting += n;
      const blessed = Math.min(81, waiting); // the protocol takes no more than the window's slots
      waiting -= blessed;
      blessedTotal += blessed;
      perWindow.push(blessed);
    }
    assert.deepEqual(perWindow, [81, 81, 81, 57, 0, 0]);
    assert.equal(blessedTotal, 300);
    assert.equal(have, target);
  });

  it("the safety (12A): new users are held when transactions stop being confirmed, and let go after a clean day", () => {
    const h = s.arrivals.hold!;
    assert.deepEqual(h, { missShare: 0.01, windows: 2, resumeAfter: 8 });
    const ok = { counted: 1000, missed: 0 };
    const bad = { counted: 1000, missed: 30 };
    const slight = { counted: 1000, missed: 5 };
    assert.isFalse(holdArrivals([ok, ok, ok], h, false));
    assert.isFalse(holdArrivals([ok, bad, ok], h, false), "one bad window isn't enough");
    assert.isFalse(holdArrivals([ok, bad], h, false));
    assert.isTrue(holdArrivals([ok, bad, bad], h, false), "two in a row");
    assert.isFalse(holdArrivals([slight, slight, slight], h, false), "under 1% missed: not held");
    assert.isFalse(holdArrivals([bad, { counted: 0, missed: 0 }, ok], h, false));
    assert.isTrue(holdArrivals([bad, { counted: 0, missed: 0 }, bad], h, false), "windows nobody mined in are passed over");
    // Once held: stays held until 8 windows in a row miss nothing.
    assert.isTrue(holdArrivals([bad, bad, ...Array(7).fill(ok)], h, true));
    assert.isFalse(holdArrivals([bad, bad, ...Array(8).fill(ok)], h, true));
    assert.isTrue(holdArrivals([...Array(7).fill(ok), slight], h, true), "any miss keeps the hold");
    assert.isTrue(holdArrivals([ok, ok], h, true), "not enough windows yet");
  });

  it("checks 4 and 5 leave out wallets the simulator doesn't run (12L)", () => {
    // Check 5. The tower's window 101: the users made 75 transactions, 78 facts were
    // confirmed, 3 of them a practice wallet's.
    assert.deepEqual(factsVerdict(75, 78, 3), { ok: true, missed: 0, extra: 0, unsure: false });
    assert.deepEqual(factsVerdict(75, 75, 0), { ok: true, missed: 0, extra: 0, unsure: false });
    // A real miss still shows, also behind someone else's facts: 75 made, 73 of them confirmed.
    assert.deepEqual(factsVerdict(75, 76, 3), { ok: false, missed: 2, extra: 0, unsure: false });
    assert.deepEqual(factsVerdict(75, 73, 0), { ok: false, missed: 2, extra: 0, unsure: false });
    // More facts for the simulated users than they made: the simulator under-counted.
    assert.deepEqual(factsVerdict(75, 78, 1), { ok: false, missed: 0, extra: 2, unsure: false });
    // The others' facts couldn't be counted: a shortfall is still certain, extras aren't.
    assert.deepEqual(factsVerdict(75, 73, null), { ok: false, missed: 2, extra: 0, unsure: false });
    assert.deepEqual(factsVerdict(75, 78, null), { ok: true, missed: 0, extra: 0, unsure: true });
    // Check 4. The tower: 1.3 SOL of gifts recorded, 1.1 from simulated users, 0.2 from two practice wallets.
    const sol = (x: number) => BigInt(Math.round(x * 1e9));
    assert.equal(giftsUnexplained(sol(1.3), sol(1.1), sol(0.2)), BigInt(0));
    assert.equal(giftsUnexplained(sol(1.3), sol(1.1), BigInt(0)), sol(0.2), "unexplained without them");
    assert.equal(giftsUnexplained(sol(1.2), sol(1.1), sol(0.2)), -sol(0.1), "a gift that never arrived still shows");
    // Their accelerations: 0.01 SOL doubling - the tower's two wallets, 3 and 4 accelerations, 0.22 SOL.
    const base = BigInt(10_000_000);
    assert.equal(accelerationsCost(0, base), BigInt(0));
    assert.equal(accelerationsCost(3, base), sol(0.07));
    assert.equal(accelerationsCost(4, base), sol(0.15));
    assert.equal(accelerationsCost(3, base) + accelerationsCost(4, base), sol(0.22));
    assert.equal(accelerationsCost(8, base), sol(2.55), "all 8");
  });

  it("the mix follows the settings, and about 20% drift away within a month", () => {
    const r = new Rng(99);
    const users = Array.from({ length: 4000 }, (_, i) => planUser(s, r, i, 10));
    const total = Object.values(s.mix).reduce((x, y) => x + y, 0);
    for (const t of USER_TYPES) {
      const share = users.filter((u) => u.type === t).length / users.length;
      assert.approximately(share, s.mix[t] / total, 0.025, t);
    }
    const quitters = users.filter((u) => u.quitDay !== null);
    assert.approximately(quitters.length / users.length, s.churn.share, 0.03);
    quitters.forEach((u) => {
      assert.isAbove(u.quitDay!, 10);
      assert.isAtMost(u.quitDay!, 10 + s.churn.withinDays);
    });
  });

  it("each type's activity per window stays within its settings", () => {
    const r = new Rng(5);
    const users = Array.from({ length: 800 }, (_, i) => planUser(s, r, i, 0));
    const seen: Record<string, number[]> = {};
    for (const u of users.filter((x) => x.quitDay === null)) {
      for (let w = 0; w < 40; w++) (seen[u.type] ??= []).push(attemptsInWindow(s, r, u, w, Math.floor(w / 8)));
    }
    const within = (t: string, lo: number, hi: number) => seen[t].forEach((n) => assert.isTrue(n === 0 || (n >= lo && n <= hi), `${t}: ${n}`));
    within("casual", 1, 2);
    within("regular", 1, 4);
    within("heavy", 10, 30);
    assert.isTrue(seen.heavy.every((n) => n >= 10), "heavy users act every window");
    assert.deepEqual([...new Set(seen.trader)], [0], "traders never mine");
    // Casual users are active roughly 40% of windows, less their days off.
    const casualActive = seen.casual.filter((n) => n > 0).length / seen.casual.length;
    assert.isAbove(casualActive, 0.2);
    assert.isBelow(casualActive, 0.45);
    // "Hoping to lose" users each keep one fixed count, and all counts are used.
    const hl = users.filter((u) => u.type === "hopingToLose");
    assert.sameMembers([...new Set(hl.map((u) => u.fixedCount))], s.types.hopingToLose.fixedCounts!);
    hl.forEach((u) => assert.equal(attemptsInWindow(s, r, u, 3, 0), u.fixedCount));
  });

  it("users who drift away stop acting, and nobody acts before arriving", () => {
    const r = new Rng(11);
    const u = { ...planUser(s, r, 1, 5), type: "heavy" as const, quitDay: 9, fixedCount: null };
    assert.isFalse(present(u, 4));
    assert.isTrue(present(u, 5));
    assert.isFalse(present(u, 9));
    assert.equal(attemptsInWindow(s, r, u, 80, 9), 0);
    assert.isAbove(attemptsInWindow(s, r, u, 50, 6), 0);
  });

  // ---- piece 3: realistic users (RRRRRRRR-WWWWWWWW) ----------------------------------

  it("selling habits: miners split about 40/40/20 between holding, selling half and selling all; the rest hold", () => {
    const r = new Rng(21);
    const users = Array.from({ length: 6000 }, (_, i) => planUser(s, r, i, 0));
    const miners = users.filter((u) => SELLING_TYPES.includes(u.type));
    const share = (x: number) => miners.filter((u) => u.sellShare === x).length / miners.length;
    assert.approximately(share(0), 0.4, 0.03);
    assert.approximately(share(0.5), 0.4, 0.03);
    assert.approximately(share(1), 0.2, 0.03);
    // "Hoping to lose" users keep a fixed number of transactions a window, so they never
    // sell; traders, whales and holders aren't miners selling rewards.
    users.filter((u) => !SELLING_TYPES.includes(u.type)).forEach((u) => assert.equal(u.sellShare, 0, u.type));
    // Without the setting (stress runs), every miner holds.
    const st = loadScenario("stress");
    Array.from({ length: 300 }, (_, i) => planUser(st, r, i, 0)).forEach((u) => assert.equal(u.sellShare, 0));
  });

  it("holders buy once or twice, never mine; arbitrageurs come by their own setting, not the mix, and stay", () => {
    const r = new Rng(4);
    const users = Array.from({ length: 3000 }, (_, i) => planUser(s, r, i, 0));
    const holders = users.filter((u) => u.type === "holder");
    assert.approximately(holders.length / users.length, 0.05, 0.015);
    assert.sameMembers([...new Set(holders.map((u) => u.holderBuys))], [1, 2]);
    holders.forEach((u) => assert.equal(attemptsInWindow(s, r, u, 3, 0), 0));
    users.filter((u) => u.type !== "holder").forEach((u) => assert.equal(u.holderBuys, 0));
    assert.equal(users.filter((u) => u.type === "arbitrageur").length, 0);
    for (let i = 0; i < 200; i++) {
      const arb = planUser(s, r, i, 0, "arbitrageur");
      assert.equal(arb.type, "arbitrageur");
      assert.isNull(arb.quitDay);
    }
    // Forcing a type leaves everyone else's plan as it was.
    assert.deepEqual(planUser(s, r, 7, 0), users[7]);
    for (const name of ["grassroots", "quick", "stress", "stress-quick"]) {
      const sc = loadScenario(name);
      assert.isAtMost(sc.types.trader.swapPoolShare![1], 0.03, `${name}: a trader's swap is at most 3% of the pool`);
      assert.isAtMost(sc.types.whale.swapPoolShare![1], 0.15, `${name}: a whale's at most 15%`);
      assert.notProperty(sc.types.trader, "swapSol", `${name}: no fixed-size swaps`);
    }
  });

  it("the simulator's swap arithmetic is the AMM's: fee rounded up and kept in the pool, output rounded down", () => {
    // 1 SOL into a 10 SOL : 1,000,000 TAO pool at 0.30%.
    const [out, fee] = swapOutExact(BigInt(1_000_000_000), BigInt(10_000_000_000), BigInt(1_000_000) * BigInt(1_000_000_000), 30);
    assert.equal(fee, BigInt(3_000_000));
    assert.equal(out, (BigInt(1_000_000) * BigInt(1_000_000_000) * BigInt(997_000_000)) / BigInt(10_997_000_000));
    assert.equal(swapOutExact(BigInt(1), BigInt(1000), BigInt(1000), 30)[1], BigInt(1), "the smallest fee is 1 unit");
  });

  it("arbitrage: buys in the cheaper pool, sells in the dearer, and leaves the prices about two fees apart", () => {
    // The tower's screen: TAO/SOL at $0.0059, TAO/USDC at $0.0032 (86% apart), SOL at $150.
    const sol: PoolView = { tao: 26_810, quote: 1.05, quoteUsd: 150 };
    const usdc: PoolView = { tao: 7_489, quote: 23.76, quoteUsd: 1 };
    assert.approximately(priceGap(poolPriceUsd(sol), poolPriceUsd(usdc)), 0.85, 0.02);
    const plenty = { a: 1e9, b: 1e9 };
    const plan = planArb(sol, usdc, 30, 0.004, plenty)!;
    assert.equal(plan.buyIn, "b", "TAO is cheaper in TAO/USDC");
    assert.isAbove(plan.usdOut, plan.usdIn, "at a profit");
    // After the trade (fees stay in the pools) the prices are within about two fees.
    const after = (p: PoolView, taoIn: number, quoteIn: number): PoolView => ({ ...p, tao: p.tao + taoIn, quote: p.quote + quoteIn });
    const gapAfter = priceGap(poolPriceUsd(after(usdc, -plan.tao, plan.quoteIn)), poolPriceUsd(after(sol, plan.tao, -plan.quoteOut)));
    assert.isBelow(gapAfter, 0.007);
    assert.isAbove(gapAfter, 0.005, "it doesn't trade past the point the fees eat the profit");
    // The other way round is the mirror image.
    assert.equal(planArb(usdc, sol, 30, 0.004, plenty)!.buyIn, "a");
    // A larger trade would earn less: the plan is the most profitable size.
    const profit = (usd: number) => {
      const net = (x: number) => x * 0.997;
      const tao = (usdc.tao * net(usd)) / (usdc.quote + net(usd));
      return ((sol.quote * net(tao)) / (sol.tao + net(tao))) * 150 - usd;
    };
    assert.approximately(profit(plan.usdIn), plan.usdOut - plan.usdIn, 1e-6);
    assert.isBelow(profit(plan.usdIn * 1.2), profit(plan.usdIn));
    assert.isBelow(profit(plan.usdIn * 0.8), profit(plan.usdIn));
    // Short of money, it trades what it has (still at a profit).
    const small = planArb(sol, usdc, 30, 0.004, { a: 1e9, b: 2 })!;
    assert.approximately(small.usdIn, 2, 1e-6);
    assert.isAbove(small.usdOut, small.usdIn);
  });

  it("arbitrage leaves a gap alone when it's within both fees plus its margin, or a pool is empty", () => {
    const a: PoolView = { tao: 100_000, quote: 10, quoteUsd: 150 }; // $0.015
    const at = (gap: number): PoolView => ({ tao: 100_000, quote: 1500 * (1 + gap), quoteUsd: 1 });
    const plenty = { a: 1e9, b: 1e9 };
    assert.isNull(planArb(a, at(0), 30, 0.004, plenty));
    assert.isNull(planArb(a, at(0.009), 30, 0.004, plenty), "0.9% apart: under 0.6% fees + 0.4% margin");
    assert.isNotNull(planArb(a, at(0.02), 30, 0.004, plenty));
    assert.isNull(planArb(a, at(0.02), 30, 0.004, { a: 0, b: 1e9 }), "nothing to buy with in the cheaper pool");
    assert.isNull(planArb(a, { tao: 0, quote: 0, quoteUsd: 1 }, 30, 0.004, plenty));
  });

  it("traders lean against the price: even at the recent average, buying after a dip, selling after a rise", () => {
    assert.equal(buyChance(1, 1), 0.5);
    assert.closeTo(buyChance(1.1, 1), 0.3, 1e-9);
    assert.closeTo(buyChance(0.9, 1), 0.7, 1e-9);
    assert.equal(buyChance(5, 1), 0.1, "never surer than 90/10");
    assert.equal(buyChance(0.1, 1), 0.9);
    assert.equal(buyChance(1, 0), 0.5, "no average yet");
  });

  it("a seller picks the pool that pays more dollars for the sale", () => {
    const sol: PoolView = { tao: 26_810, quote: 1.05, quoteUsd: 150 }; // dearer, but shallow
    const usdc: PoolView = { tao: 7_489, quote: 23.76, quoteUsd: 1 };
    assert.equal(betterSale(100, sol, usdc, 30), "a");
    assert.equal(betterSale(100, usdc, sol, 30), "b");
    assert.equal(betterSale(100, null, usdc, 30), "b", "only one pool open");
    assert.isNull(betterSale(100, null, null, 30));
    // A sale big enough to sink the dearer pool's price gets more in the other one.
    const deep: PoolView = { tao: 7_489_000, quote: 23_760 * 0.9, quoteUsd: 1 }; // 10% cheaper, 1000x deeper
    assert.equal(betterSale(100, sol, deep, 30), "a");
    assert.equal(betterSale(50_000, sol, deep, 30), "b");
  });
});
