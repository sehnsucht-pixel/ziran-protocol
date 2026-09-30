// Step 5f-ii-a: the simulation's decisions (sim/src/plan.ts), away from the chain.
// The seed must replay a run exactly (SSSSSSS); arrivals follow the grassroots curve
// (QQQQQQQ); the mix and each type's behavior match the settings (PPPPPPP, BBBBBBBB).

import { assert } from "chai";
import { Arrivals, attemptsInWindow, planUser, present } from "../sim/src/plan";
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

  it("grassroots arrivals: 5 on day one, roughly doubling each month, never past the cap", () => {
    // Without "word got out" days (no spikes) the curve is exact.
    const calm = { ...s, arrivals: { ...s.arrivals, spikeChance: 0 } };
    const a = new Arrivals(calm, new Rng(1));
    assert.equal(a.targetBy(0), 5);
    const month = a.targetBy(30);
    assert.isAtLeast(month, 9, "about double after 30 days");
    assert.isAtMost(month, 10);
    assert.equal(a.targetBy(400), 300, "capped");
    // With spikes: never below the calm curve, never over the cap, and never shrinking.
    const b = new Arrivals(s, new Rng(7));
    let last = 0;
    for (let d = 0; d <= 400; d++) {
      const t = b.targetBy(d);
      assert.isAtLeast(t, last);
      assert.isAtMost(t, 300);
      last = t;
    }
    assert.isTrue(b.history.some((h) => h.spike), "some 'word got out' days in 400");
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
});
