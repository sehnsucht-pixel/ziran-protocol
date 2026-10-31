// Step 5f-ii-a: the simulation's decisions (sim/src/plan.ts), away from the chain.
// The seed must replay a run exactly (SSSSSSS); arrivals follow the grassroots curve
// (QQQQQQQ); the mix and each type's behavior match the settings (PPPPPPP, BBBBBBBB).

import { assert } from "chai";
import { Arrivals, PoolView, bestArb, outsideBuyChance, outsideProvidersDue, outsideTradersDue, SELLING_TYPES, WINDOWS_PER_DAY, accelerationAllowed, accelerationCost, accelerationsCost, MaturationRule, maturationAt, worthAccelerating, admit, attemptsInWindow, betterSale, buyChance, buysInWindow, dipTimes, factsVerdict, tallyVerdict, giftsUnexplained, habitOf, holdArrivals, holdBots, isExtraWallet, pairAmounts, planArb, planFollower, planUser, rhythmTimes, splitAttempts, poolPriceUsd, present, priceGap, sellOutFraction, swapOutExact, ziranToRaise } from "../sim/src/plan";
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

  it("70F: check 5 in a tally window goes wallet by wallet", () => {
    const ours = new Set(["a", "b", "c"]);
    const m = (o: Record<string, number>) => new Map(Object.entries(o));
    // Every user's tally as the simulator counted it; a practice wallet's tally is its own.
    const fine = tallyVerdict(m({ a: 5, b: 50 }), m({ a: 5, b: 50, x: 3 }), ours);
    assert.deepEqual({ ...fine, off: fine.off.length }, { ok: true, users: 55, confirmed: 58, outside: 3, missed: 0, extra: 0, off: 0 });
    // The totals agree but two wallets are off - one short, one over: both listed.
    const swapped = tallyVerdict(m({ a: 5, b: 7 }), m({ a: 6, b: 6 }), ours);
    assert.isFalse(swapped.ok);
    assert.deepEqual(swapped.off, [{ wallet: "a", sim: 5, chain: 6 }, { wallet: "b", sim: 7, chain: 6 }]);
    assert.deepEqual([swapped.missed, swapped.extra], [1, 1]);
    // A user with no confirmed tally at all, and one of ours confirmed with nothing counted.
    const lost = tallyVerdict(m({ a: 4 }), m({ c: 2 }), ours);
    assert.deepEqual(lost.off, [{ wallet: "a", sim: 4, chain: 0 }, { wallet: "c", sim: 0, chain: 2 }]);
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
    // Their accelerations (40A): 0.1 SOL, then 1.5x each - two wallets with 3 and 4 accelerations.
    assert.equal(accelerationsCost(0), BigInt(0));
    assert.equal(accelerationsCost(3), sol(0.475)); // 0.1 + 0.15 + 0.225
    assert.equal(accelerationsCost(4), sol(0.8125)); // + 0.3375
    assert.equal(accelerationsCost(3) + accelerationsCost(4), sol(1.2875));
    assert.equal(accelerationsCost(7), sol(3.2171875), "all 7");
    assert.equal(accelerationsCost(9), sol(3.2171875), "never more than 7");
    // Each step is the one before x 1.5, to the lamport, ending at 1.1390625 SOL.
    for (let k = 1; k < 7; k++) assert.equal(accelerationCost(k) * BigInt(2), accelerationCost(k - 1) * BigInt(3));
    assert.equal(accelerationCost(6), sol(1.1390625));
    // A chain with another price (read from its genesis record) is priced by that record.
    const old = { base: BigInt(10_000_000), num: BigInt(2), den: BigInt(1), max: 8 };
    assert.equal(accelerationsCost(8, old), sol(2.55), "the old rule, from its record");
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
    // (12W: in a busy window a rhythm type makes up to half as many again.)
    within("casual", 1, 3);
    within("regular", 1, 6);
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

  it("the wallet-splitter (12T, 12U): 2% of arrivals, one person on 10 wallets, a heavy user's 10 to 30 transactions spread evenly over them; it holds and stays", () => {
    const r = new Rng(61);
    const users = Array.from({ length: 10_000 }, (_, i) => planUser(s, r, i, 0));
    const splitters = users.filter((u) => u.type === "splitter");
    const total = Object.values(s.mix).reduce((x, y) => x + y, 0);
    assert.approximately(splitters.length / users.length, 2 / total, 0.006);
    assert.equal(s.types.splitter.wallets, 10);
    assert.deepEqual(s.types.splitter.attempts, s.types.heavy.attempts, "the same activity as a heavy user");
    splitters.forEach((u) => {
      assert.equal(u.group, u.id, "its first wallet names the group");
      assert.equal(u.groupIndex, 0);
      assert.isNull(u.quitDay, "a splitter stays");
      assert.isFalse(u.sellShare > 0 || u.coversCosts || u.pairs || u.sellsOut || u.buyEveryDays > 0, "and only mines and holds");
      assert.isFalse(isExtraWallet(u), "its first wallet is the person the arrival curve counts");
    });
    users.filter((u) => u.type !== "splitter").forEach((u) => assert.isNull(u.group));
    // One person, ten wallets.
    const lead = splitters[0];
    const wallets = [lead, ...Array.from({ length: 9 }, (_, k) => planFollower(lead, 20_000 + k, k + 1))];
    wallets.slice(1).forEach((w, k) => {
      assert.equal(w.type, "splitter");
      assert.equal(w.group, lead.id);
      assert.equal(w.groupIndex, k + 1);
      assert.equal(w.arrivalDay, lead.arrivalDay);
      assert.isTrue(isExtraWallet(w), "not counted as another arrival");
    });
    const gotOdd = new Set<number>();
    const totals: number[] = [];
    for (let w = 0; w < 400; w++) {
      const each = wallets.map((x) => attemptsInWindow(s, r, x, w, Math.floor(w / 8)));
      const sum = each.reduce((x, y) => x + y, 0);
      totals.push(sum);
      assert.isAtLeast(sum, 10, `window ${w}`);
      assert.isAtMost(sum, 30, `window ${w}`);
      assert.isAtMost(Math.max(...each) - Math.min(...each), 1, `window ${w}: spread evenly`);
      each.forEach((n, k) => { if (n > Math.min(...each)) gotOdd.add(k); });
    }
    assert.equal(gotOdd.size, 10, "the odd transactions move round the wallets");
    assert.approximately(totals.reduce((x, y) => x + y, 0) / totals.length, 20, 1.5, "20 a window on average, like a heavy user");
    assert.isAbove(new Set(totals).size, 12, "a different total from window to window");
    // The arithmetic of a split: 23 over 10 wallets is 2 each and 3 wallets with one more.
    const split = Array.from({ length: 10 }, (_, k) => splitAttempts(23, 10, k, 0));
    assert.deepEqual(split, [3, 3, 3, 2, 2, 2, 2, 2, 2, 2]);
    assert.deepEqual(Array.from({ length: 10 }, (_, k) => splitAttempts(23, 10, k, 4)), [2, 2, 2, 2, 2, 2, 3, 3, 3, 2], "four windows on, other wallets");
    assert.deepEqual(Array.from({ length: 4 }, (_, k) => splitAttempts(3, 4, k, 0)), [1, 1, 1, 0], "fewer transactions than wallets");
    // The stress runs have no splitters; the quick check has a small one (4 wallets).
    for (const name of ["stress", "stress-quick"]) assert.equal(loadScenario(name).mix.splitter, 0, name);
    assert.equal(loadScenario("quick").types.splitter.wallets, 4);
  });

  it("the daily rhythm (12W): quiet windows at half, busy ones at one and a half, for casual, regular, accelerator and voter users - the day's total unchanged", () => {
    assert.deepEqual(s.rhythm, { byWindow: [0.5, 0.5, 1, 1, 1, 1.5, 1.5, 1], types: ["casual", "regular", "accelerator", "voter"] });
    assert.approximately(s.rhythm!.byWindow.reduce((x, y) => x + y, 0) / 8, 1, 1e-12, "averages 1 over the day");
    assert.equal(rhythmTimes(s, 0), 0.5);
    assert.equal(rhythmTimes(s, 13), 1.5, "window 13 is the day's sixth");
    assert.equal(rhythmTimes(s, 16), 0.5, "the next day starts quiet again");
    const flat = { ...s, rhythm: undefined };
    assert.equal(rhythmTimes(flat, 5), 1);
    const r = new Rng(71);
    const all = Array.from({ length: 3000 }, (_, i) => planUser(s, r, i, 0)).filter((u) => u.quitDay === null);
    const perWindow = (sc: typeof s, type: string) => {
      const users = all.filter((u) => u.type === type).slice(0, 150);
      const sums = Array(8).fill(0);
      for (const u of users) for (let w = 0; w < 240; w++) sums[w % 8] += attemptsInWindow(sc, r, u, w, Math.floor(w / 8));
      return sums;
    };
    for (const type of ["casual", "regular", "accelerator", "voter"]) {
      const [withIt, without] = [perWindow(s, type), perWindow(flat, type)];
      const normal = (withIt[2] + withIt[3] + withIt[4] + withIt[7]) / 4;
      assert.approximately((withIt[0] + withIt[1]) / 2 / normal, 0.5, 0.06, `${type}: quiet windows`);
      assert.approximately((withIt[5] + withIt[6]) / 2 / normal, 1.5, 0.12, `${type}: busy windows`);
      const [a, b] = [withIt.reduce((x, y) => x + y, 0), without.reduce((x, y) => x + y, 0)];
      assert.approximately(a / b, 1, 0.03, `${type}: the same over the day`);
    }
    // Heavy and "hoping to lose" users, and splitters, keep their own pace.
    for (const type of ["heavy", "hopingToLose", "splitter"]) assert.deepEqual(perWindow(s, type), perWindow(flat, type), type);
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

  it("selling habits (12P): miners split about 30/30/20/20 between holding, selling half, selling all and covering their costs; the rest hold", () => {
    const r = new Rng(21);
    const users = Array.from({ length: 8000 }, (_, i) => planUser(s, r, i, 0));
    const miners = users.filter((u) => SELLING_TYPES.includes(u.type));
    const share = (h: string) => miners.filter((u) => habitOf(u) === h).length / miners.length;
    assert.approximately(share("hold"), 0.3, 0.03);
    assert.approximately(share("half"), 0.3, 0.03);
    assert.approximately(share("all"), 0.2, 0.03);
    assert.approximately(share("cover"), 0.2, 0.03);
    // One habit each: a "cover my costs" seller has no fixed share of its rewards to sell.
    miners.forEach((u) => assert.isFalse(u.coversCosts && u.sellShare > 0));
    // "Hoping to lose" users keep a fixed number of transactions a window, so they never
    // sell; traders, whales and holders aren't miners selling rewards.
    users.filter((u) => !SELLING_TYPES.includes(u.type)).forEach((u) => {
      assert.equal(u.sellShare, 0, u.type);
      assert.isFalse(u.coversCosts, u.type);
      assert.equal(habitOf(u), "-");
    });
    // Without the settings (stress runs), every miner holds, nobody buys, pairs or sells out.
    const st = loadScenario("stress");
    Array.from({ length: 300 }, (_, i) => planUser(st, r, i, 0)).forEach((u) => {
      assert.equal(u.sellShare, 0);
      assert.isFalse(u.coversCosts || u.pairs || u.sellsOut);
      assert.equal(u.buyEveryDays, 0);
    });
  });

  it("covering costs (12G): the ZIRAN to sell is just what brings the costs back, after the fee", () => {
    // A pool of 1,414,358 ZIRAN and 5.2466 SOL (the tower's, at window 210), fee 0.40%. A
    // user who has spent 0.13 SOL sells this much - and gets its 0.13 SOL, hardly more.
    const pool: PoolView = { ziran: 1_414_358, quote: 5.2466, quoteUsd: 150 };
    const ziran = ziranToRaise(0.13, pool, 40);
    const net = ziran * (1 - 40 / 10_000);
    const got = (pool.quote * net) / (pool.ziran + net);
    assert.approximately(got, 0.13, 1e-9);
    assert.isAbove(ziran, 35_000);
    assert.isBelow(ziran, 37_000);
    // Checked against the AMM's own arithmetic, in base units: never short by more than rounding.
    const [out] = swapOutExact(BigInt(Math.ceil(ziran * 1e9)), BigInt(Math.round(pool.ziran * 1e9)), BigInt(Math.round(pool.quote * 1e9)), 40);
    assert.isAtLeast(Number(out), 0.13e9 - 2);
    assert.isBelow(Number(out), 0.13e9 + 1000);
    assert.equal(ziranToRaise(0, pool, 40), 0, "nothing owed, nothing sold");
    assert.equal(ziranToRaise(6, pool, 40), Infinity, "more than the pool holds: everything it set aside goes");
    assert.equal(ziranToRaise(1, { ziran: 0, quote: 0, quoteUsd: 1 }, 40), Infinity);
  });

  it("miners who also buy (12O) and holders who keep buying (12Q): about 20% of miners, every 2 to 5 days; a holder buys double after a 15% dip", () => {
    const r = new Rng(31);
    const users = Array.from({ length: 8000 }, (_, i) => planUser(s, r, i, 0));
    const miners = users.filter((u) => SELLING_TYPES.includes(u.type));
    const buyers = miners.filter((u) => u.buyEveryDays > 0);
    assert.approximately(buyers.length / miners.length, 0.2, 0.03);
    buyers.forEach((u) => {
      assert.isAtLeast(u.buyEveryDays, 2);
      assert.isAtMost(u.buyEveryDays, 5);
    });
    // Buying is on top of the selling habit, whatever it is.
    for (const h of ["hold", "half", "all", "cover"]) assert.isAbove(buyers.filter((u) => habitOf(u) === h).length, 50, h);
    // Every holder keeps buying; traders, whales and "hoping to lose" users don't buy on a schedule.
    const holders = users.filter((u) => u.type === "holder");
    assert.approximately(holders.length / users.length, 0.1, 0.02, "holders are 10% of arrivals");
    holders.forEach((u) => {
      assert.isAtLeast(u.buyEveryDays, 2);
      assert.isAtMost(u.buyEveryDays, 5);
    });
    users.filter((u) => ["trader", "whale", "hopingToLose"].includes(u.type)).forEach((u) => assert.equal(u.buyEveryDays, 0, u.type));
    // How often: a user who buys every 3 days buys in about 1 window in 24.
    const u3 = { id: 7, buyEveryDays: 3 };
    let n = 0;
    for (let w = 0; w < 24_000; w++) if (buysInWindow(r, u3, w)) n++;
    assert.approximately(n / 24_000, 1 / 24, 0.006);
    assert.equal(buysInWindow(r, u3, 50), buysInWindow(r, u3, 50), "decided by the seed");
    assert.isFalse(buysInWindow(r, { id: 7, buyEveryDays: 0 }, 50));
    // The dip: double at 15% or more below the day's average, otherwise the usual size.
    const dip = s.types.holder.dipBuy;
    assert.deepEqual(dip, { drop: 0.15, times: 2 });
    assert.equal(dipTimes(1, 1, dip), 1);
    assert.equal(dipTimes(0.86, 1, dip), 1);
    assert.equal(dipTimes(0.85, 1, dip), 2);
    assert.equal(dipTimes(0.5, 1, dip), 2);
    assert.equal(dipTimes(1.4, 1, dip), 1, "a rise isn't a dip");
    assert.equal(dipTimes(0.5, null, dip), 1, "no average yet");
    assert.equal(dipTimes(0.5, 1, undefined), 1, "a type without the setting");
  });

  it("small liquidity providers (12R): about 10% of miners pair half of their free ZIRAN with SOL; a quarter take it out 10 to 40 days later", () => {
    const r = new Rng(41);
    const users = Array.from({ length: 12_000 }, (_, i) => planUser(s, r, i, 0));
    const miners = users.filter((u) => SELLING_TYPES.includes(u.type));
    const pairs = miners.filter((u) => u.pairs);
    assert.approximately(pairs.length / miners.length, 0.1, 0.02);
    const out = pairs.filter((u) => u.withdrawAfterWindows !== null);
    assert.approximately(out.length / pairs.length, 0.25, 0.06);
    out.forEach((u) => {
      assert.isAtLeast(u.withdrawAfterWindows!, 80);
      assert.isAtMost(u.withdrawAfterWindows!, 320);
    });
    users.filter((u) => !u.pairs).forEach((u) => assert.isNull(u.withdrawAfterWindows));
    users.filter((u) => !SELLING_TYPES.includes(u.type)).forEach((u) => assert.isFalse(u.pairs, u.type));
    // The amounts: half the free ZIRAN, and the SOL that matches it at the pool's price.
    const pool: PoolView = { ziran: 1_000_000, quote: 5, quoteUsd: 150 };
    assert.deepEqual(pairAmounts(100_000, 3, pool), { ziran: 50_000, sol: 0.25 });
    // Short of SOL: less of both, still at the pool's price.
    const short = pairAmounts(100_000, 0.1, pool);
    assert.approximately(short.sol, 0.1, 1e-12);
    assert.approximately(short.ziran, 20_000, 1e-6);
    assert.deepEqual(pairAmounts(0, 3, pool), { ziran: 0, sol: 0 });
    assert.deepEqual(pairAmounts(100_000, 0, pool), { ziran: 0, sol: 0 });
    assert.equal(s.minerPairs!.minSol, 0.2, "worth pairing from 0.2 SOL a side");
  });

  it("leaving (12S): half of those who drift away sell out over their last day - an eighth a window, all of it by the last", () => {
    const r = new Rng(51);
    const users = Array.from({ length: 12_000 }, (_, i) => planUser(s, r, i, 0));
    const leavers = users.filter((u) => u.quitDay !== null && u.type !== "hopingToLose");
    assert.approximately(leavers.filter((u) => u.sellsOut).length / leavers.length, 0.5, 0.04);
    users.filter((u) => u.quitDay === null).forEach((u) => assert.isFalse(u.sellsOut, "someone staying doesn't sell out"));
    users.filter((u) => u.type === "hopingToLose").forEach((u) => assert.isFalse(u.sellsOut, "their transactions per window are fixed"));
    for (const t of ["casual", "regular", "heavy", "accelerator", "voter", "whale", "trader", "holder"]) {
      assert.isTrue(users.some((u) => u.type === t && u.sellsOut), `${t}s can sell out`);
    }
    // 1,000 ZIRAN at the start of the last day: 125 a window, nothing left after the eighth.
    let held = 1000;
    const sold: number[] = [];
    for (let w = 40; w < 48; w++) { // a day's windows, whichever day it is
      const x = held * sellOutFraction(w);
      sold.push(x);
      held -= x;
    }
    sold.forEach((x) => assert.approximately(x, 125, 1e-9));
    assert.approximately(held, 0, 1e-9);
    assert.equal(sellOutFraction(7), 1);
    // Adding these habits left who arrives, their type and when they leave as they were:
    // each is decided by its own generator.
    const bare = { ...s, selling: undefined, minerBuys: undefined, minerPairs: undefined, leaving: undefined };
    for (let i = 0; i < 300; i++) {
      const [x, y] = [planUser(s, r, i, 3), planUser(bare, r, i, 3)];
      assert.deepEqual([x.type, x.quitDay, x.fixedCount, x.holderBuys], [y.type, y.quitDay, y.fixedCount, y.holderBuys]);
    }
  });

  it("holders buy once or twice on arriving, never mine; arbitrageurs come by their own setting, not the mix, and stay", () => {
    const r = new Rng(4);
    const users = Array.from({ length: 3000 }, (_, i) => planUser(s, r, i, 0));
    const holders = users.filter((u) => u.type === "holder");
    assert.approximately(holders.length / users.length, 0.1, 0.02);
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
    // 1 SOL into a 10 SOL : 1,000,000 ZIRAN pool at 0.30%.
    const [out, fee] = swapOutExact(BigInt(1_000_000_000), BigInt(10_000_000_000), BigInt(1_000_000) * BigInt(1_000_000_000), 30);
    assert.equal(fee, BigInt(3_000_000));
    assert.equal(out, (BigInt(1_000_000) * BigInt(1_000_000_000) * BigInt(997_000_000)) / BigInt(10_997_000_000));
    assert.equal(swapOutExact(BigInt(1), BigInt(1000), BigInt(1000), 30)[1], BigInt(1), "the smallest fee is 1 unit");
  });

  it("arbitrage: buys in the cheaper pool, sells in the dearer, and leaves the prices about two fees apart", () => {
    // The tower's screen: ZIRAN/SOL at $0.0059, ZIRAN/USDC at $0.0032 (86% apart), SOL at $150.
    const sol: PoolView = { ziran: 26_810, quote: 1.05, quoteUsd: 150 };
    const usdc: PoolView = { ziran: 7_489, quote: 23.76, quoteUsd: 1 };
    assert.approximately(priceGap(poolPriceUsd(sol), poolPriceUsd(usdc)), 0.85, 0.02);
    const plenty = { a: 1e9, b: 1e9 };
    const plan = planArb(sol, usdc, 30, 0.004, plenty)!;
    assert.equal(plan.buyIn, "b", "ZIRAN is cheaper in ZIRAN/USDC");
    assert.isAbove(plan.usdOut, plan.usdIn, "at a profit");
    // After the trade (fees stay in the pools) the prices are within about two fees.
    const after = (p: PoolView, ziranIn: number, quoteIn: number): PoolView => ({ ...p, ziran: p.ziran + ziranIn, quote: p.quote + quoteIn });
    const gapAfter = priceGap(poolPriceUsd(after(usdc, -plan.ziran, plan.quoteIn)), poolPriceUsd(after(sol, plan.ziran, -plan.quoteOut)));
    assert.isBelow(gapAfter, 0.007);
    assert.isAbove(gapAfter, 0.005, "it doesn't trade past the point the fees eat the profit");
    // The other way round is the mirror image.
    assert.equal(planArb(usdc, sol, 30, 0.004, plenty)!.buyIn, "a");
    // A larger trade would earn less: the plan is the most profitable size.
    const profit = (usd: number) => {
      const net = (x: number) => x * 0.997;
      const ziran = (usdc.ziran * net(usd)) / (usdc.quote + net(usd));
      return ((sol.quote * net(ziran)) / (sol.ziran + net(ziran))) * 150 - usd;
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
    const a: PoolView = { ziran: 100_000, quote: 10, quoteUsd: 150 }; // $0.015
    const at = (gap: number): PoolView => ({ ziran: 100_000, quote: 1500 * (1 + gap), quoteUsd: 1 });
    const plenty = { a: 1e9, b: 1e9 };
    assert.isNull(planArb(a, at(0), 30, 0.004, plenty));
    assert.isNull(planArb(a, at(0.009), 30, 0.004, plenty), "0.9% apart: under 0.6% fees + 0.4% margin");
    assert.isNotNull(planArb(a, at(0.02), 30, 0.004, plenty));
    assert.isNull(planArb(a, at(0.02), 30, 0.004, { a: 0, b: 1e9 }), "nothing to buy with in the cheaper pool");
    assert.isNull(planArb(a, { ziran: 0, quote: 0, quoteUsd: 1 }, 30, 0.004, plenty));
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
    const sol: PoolView = { ziran: 26_810, quote: 1.05, quoteUsd: 150 }; // dearer, but shallow
    const usdc: PoolView = { ziran: 7_489, quote: 23.76, quoteUsd: 1 };
    assert.equal(betterSale(100, sol, usdc, 30), "a");
    assert.equal(betterSale(100, usdc, sol, 30), "b");
    assert.equal(betterSale(100, null, usdc, 30), "b", "only one pool open");
    assert.isNull(betterSale(100, null, null, 30));
    // A sale big enough to sink the dearer pool's price gets more in the other one.
    const deep: PoolView = { ziran: 7_489_000, quote: 23_760 * 0.9, quoteUsd: 1 }; // 10% cheaper, 1000x deeper
    assert.equal(betterSale(100, sol, deep, 30), "a");
    assert.equal(betterSale(50_000, sol, deep, 30), "b");
  });

  it("an accelerator waits out the chain's cooldown instead of being refused (22G)", () => {
    const day3 = 3 * 86_400;
    assert.isTrue(accelerationAllowed(0, 0, 100, day3), "the first: no cooldown");
    assert.isFalse(accelerationAllowed(1, 1_000, 1_000 + day3 - 1, day3), "one second short");
    assert.isTrue(accelerationAllowed(1, 1_000, 1_000 + day3, day3), "on the second, as the chain counts it");
    assert.isFalse(accelerationAllowed(2, 5_000, 5_000 + 25_919, 25_920), "10x: 7.2 hours");
  });

  it("an accelerator doesn't pay to accelerate a wallet already at 100% (27C), by the chain's own rule", () => {
    const DAY = 86_400, T0 = 1_800_000_000;
    const rule: MaturationRule = { start: BigInt(500_000_000), one: BigInt(1_000_000_000), periodSecs: 70 * DAY, bonus: BigInt(50_000_000), max: 8 };
    const pct = BigInt(10_000_000);
    // The program's own unit-test values (ziran-mining maturation.rs).
    assert.equal(maturationAt(rule, T0, T0, 0), BigInt(50) * pct);
    assert.equal(maturationAt(rule, T0, T0 + 35 * DAY, 0), BigInt(75) * pct);
    assert.equal(maturationAt(rule, T0, T0 + 70 * DAY, 0), BigInt(100) * pct);
    assert.equal(maturationAt(rule, T0, T0 + DAY, 0), BigInt(50) * pct + BigInt(7_142_857));
    assert.equal(maturationAt(rule, T0, T0 - 10, 0), BigInt(50) * pct);
    assert.isTrue(worthAccelerating(rule, T0, T0 + 70 * DAY - 1, 0), "a second short of 100%");
    assert.isFalse(worthAccelerating(rule, T0, T0 + 70 * DAY, 0), "at 100%: the chain refuses (AlreadyFullyMatured)");
    // 8 boosts are +40%: 60% natural + 40% = 100% at 14 days in.
    assert.isTrue(worthAccelerating(rule, T0, T0 + 14 * DAY - 1, 8));
    assert.isFalse(worthAccelerating(rule, T0, T0 + 14 * DAY, 8));
    // At 10x the period is a tenth: the same rule, read from the chain's genesis record.
    const fast = { ...rule, periodSecs: 7 * DAY };
    assert.isFalse(worthAccelerating(fast, T0, T0 + 7 * DAY, 0));
  });

  // ---- 46A/46H: bots -------------------------------------------------------------------

  it("bots: 3% of grassroots arrivals, each keeping its own steady rate of 100-3,000 transactions a day (46A)", () => {
    const r = new Rng(7);
    const users = Array.from({ length: 4000 }, (_, i) => planUser(s, r, i, 0));
    const bots = users.filter((u) => u.type === "bot");
    const share = bots.length / users.length;
    assert.isAbove(share, 0.02);
    assert.isBelow(share, 0.04);
    for (const b of bots) {
      assert.isAtLeast(b.perDay, 100);
      assert.isAtMost(b.perDay, 3000);
      assert.equal(b.sellShare, 0, "a bot holds (it isn't one of the selling types)");
      assert.equal(b.buyEveryDays, 0);
      assert.isFalse(b.pairs);
    }
    assert.isTrue(users.filter((u) => u.type !== "bot").every((u) => u.perDay === 0), "nobody else has a bot's rate");
    // Spread over the range, not bunched at one end.
    assert.isBelow(Math.min(...bots.map((b) => b.perDay)), 600);
    assert.isAbove(Math.max(...bots.map((b) => b.perDay)), 2500);
  });

  it("a bot's day is its rate spread over the 8 windows: every window, about a day's eighth", () => {
    const r = new Rng(11);
    const bot = { ...planUser(s, r, 1, 0, "bot"), perDay: 1000, quitDay: null };
    const days = 30;
    let total = 0;
    for (let w = 0; w < days * WINDOWS_PER_DAY; w++) {
      const n = attemptsInWindow(s, r, bot, w, Math.floor(w / WINDOWS_PER_DAY));
      assert.include([125], n, "1,000 a day is exactly 125 a window");
      total += n;
    }
    assert.equal(total, 1000 * days);
    // An uneven rate: the fraction goes one way or the other, about right on average.
    const odd = { ...bot, perDay: 1001 };
    let sum = 0;
    for (let w = 0; w < 800; w++) {
      const n = attemptsInWindow(s, r, odd, w, Math.floor(w / WINDOWS_PER_DAY));
      assert.include([125, 126], n);
      sum += n;
    }
    assert.closeTo(sum / 100, 1001, 15, "about 1,001 a day over 100 days");
    // A bot that has drifted away sends nothing.
    assert.equal(attemptsInWindow(s, r, { ...bot, quitDay: 2 }, 16, 2), 0);
  });

  it("the bots' ceiling (46H): over it, each bot is cut in proportion and the window takes exactly the ceiling", () => {
    assert.deepEqual(holdBots([10, 20, 30], undefined), { counts: [10, 20, 30], wanted: 60, held: false });
    assert.deepEqual(holdBots([10, 20, 30], 60), { counts: [10, 20, 30], wanted: 60, held: false }, "at the ceiling: untouched");
    const h = holdBots([10, 20, 30], 30);
    assert.deepEqual(h, { counts: [5, 10, 15], wanted: 60, held: true });
    // Remainders: 7 shared over three equal bots -> 3, 2, 2 (the earlier bot takes the odd one).
    assert.deepEqual(holdBots([5, 5, 5], 7).counts, [3, 2, 2]);
    for (const [counts, ceiling] of [[[1200, 3000, 450, 2999], 5000], [[1, 1, 1, 1, 1], 2], [[3000], 1]] as [number[], number][]) {
      const x = holdBots(counts, ceiling);
      assert.equal(x.counts.reduce((a, b) => a + b, 0), ceiling);
      x.counts.forEach((n, k) => assert.isAtMost(n, counts[k], "nobody gets more than it asked for"));
    }
  });

  it("every scenario names the bot; grassroots holds the bots to 5,000 transactions a window", () => {
    assert.include(USER_TYPES, "bot");
    for (const name of ["grassroots", "quick", "stress", "stress-quick"]) {
      const x = loadScenario(name);
      assert.isDefined(x.types.bot.perDay, name);
    }
    assert.equal(s.mix.bot, 3);
    assert.equal(s.bots?.ceilingPerWindow, 5000);
    assert.equal(loadScenario("stress").mix.bot, 0, "stress runs keep their own load");
  });

  // ---- 47A-47F: the outside pool -------------------------------------------------------

  it("arbitrage with two fees: the gap must beat both pools' own fees, and the plan uses each (47E)", () => {
    const solUsd = 150;
    const amm: PoolView = { ziran: 1_000_000, quote: 100, quoteUsd: solUsd }; // $0.015
    const out: PoolView = { ziran: 1_000_000, quote: 100.6, quoteUsd: solUsd }; // 0.6% dearer
    // 0.30% + 0.25% + a 0.04% margin = 0.59%: worth it; with a 0.1% margin, not.
    assert.isNotNull(planArb(amm, out, 30, 0.0004, { a: 1e9, b: 1e9 }, 25));
    assert.isNull(planArb(amm, out, 30, 0.001, { a: 1e9, b: 1e9 }, 25));
    // Both fees at 0.30% (the old rule): the same gap isn't enough.
    assert.isNull(planArb(amm, out, 30, 0.0004, { a: 1e9, b: 1e9 }));
    // Walking the plan through both pools with their own fees gives what it says.
    const p = planArb(amm, out, 30, 0.0004, { a: 1e9, b: 1e9 }, 25)!;
    assert.equal(p.buyIn, "a");
    const ziranOut = (amm.ziran * p.quoteIn * 0.997) / (amm.quote + p.quoteIn * 0.997);
    assert.closeTo(p.ziran, ziranOut, 1e-6);
    assert.closeTo(p.quoteOut, (out.quote * p.ziran * 0.9975) / (out.ziran + p.ziran * 0.9975), 1e-9);
    assert.isAbove(p.usdOut, p.usdIn);
  });

  it("the arbitrageur picks the pair that leaves the most among three pools, and none when no gap pays (47E)", () => {
    const v = (quote: number, quoteUsd: number): PoolView => ({ ziran: 1_000_000, quote, quoteUsd });
    const pools = [
      { key: "sol" as const, view: v(100, 150), feeBps: 30, maxUsd: 1e9 }, // $0.0150
      { key: "usdc" as const, view: v(15_150, 1), feeBps: 30, maxUsd: 1e9 }, // $0.01515 (+1%)
      { key: "out" as const, view: v(104, 150), feeBps: 25, maxUsd: 1e9 }, // $0.0156 (+4%)
    ];
    const best = bestArb(pools, 0.004)!;
    assert.equal(best.cheap, "sol");
    assert.equal(best.dear, "out", "the widest gap pays the most");
    // Only a pair it can pay for: with no SOL, the SOL pools can't be bought in.
    const noSol = bestArb(pools.map((p) => (p.key === "usdc" ? p : { ...p, maxUsd: 0 })), 0.004);
    assert.isTrue(!noSol || noSol.cheap === "usdc");
    assert.isNull(bestArb([pools[0], { ...pools[0], key: "out" as const, feeBps: 25 }], 0.004), "same price: nothing to do");
  });

  it("outside providers come at each pool size; outside traders at their share once a provider is in (47C, 47D)", () => {
    assert.equal(outsideProvidersDue([25, 50, 100], null), 0);
    assert.equal(outsideProvidersDue([25, 50, 100], 24.9), 0);
    assert.equal(outsideProvidersDue([25, 50, 100], 25), 1);
    assert.equal(outsideProvidersDue([25, 50, 100], 99), 2);
    assert.equal(outsideProvidersDue([25, 50, 100], 1_000), 3, "three at most");
    assert.equal(outsideTradersDue(0.05, 400, 0), 0, "none before a provider");
    assert.equal(outsideTradersDue(0.05, 10, 1), 1, "at least one");
    assert.equal(outsideTradersDue(0.05, 400, 2), 20);
    const g = loadScenario("grassroots").outside!;
    assert.deepEqual(g.lpAtSol, [25, 50, 100]);
    assert.deepEqual(g.lpShare, [0.1, 0.3]);
    assert.equal(g.traderShare, 0.05);
    assert.equal(loadScenario("grassroots").mix.outsideTrader, 0, "they come by the outside setting, not the mix");
  });

  it("an outside trader leans against the price like the others, shifted by its bias (47D)", () => {
    assert.closeTo(outsideBuyChance(0.5, 1, 1), 0.5, 1e-12, "neutral at the average");
    assert.closeTo(outsideBuyChance(0.6, 1, 1), 0.6, 1e-12);
    assert.isBelow(outsideBuyChance(0.5, 1.1, 1), 0.5, "after a rise: less likely to buy");
    assert.equal(outsideBuyChance(1, 0.5, 1), 0.9, "never surer than 90/10");
    assert.equal(outsideBuyChance(0, 2, 1), 0.1);
  });
});
