// Step 5f-ii-b: the stress run's rules (sim/src/plan.ts), away from the chain: users
// arrive by the window filling the blessing slots, the load steps up each window, and
// the run stops once misses show the ceiling (decisions C and E).

import { assert } from "chai";
import { WindowResult, attemptsInWindow, loadFactor, planUser, stressTarget, stressVerdict } from "../sim/src/plan";
import { Rng } from "../sim/src/rng";
import { loadScenario } from "../sim/src/scenario";

const s = loadScenario("stress");
const rows = (...w: [number, number][]): WindowResult[] => w.map(([counted, confirmed], i) => ({ window: i + 1, counted, confirmed }));

describe("stress run rules (5f-ii-b)", () => {
  it("users arrive by the window, 90 at a time, up to the cap", () => {
    assert.equal(stressTarget(s, -1), 0, "nobody before the first window");
    assert.equal(stressTarget(s, 0), 90);
    assert.equal(stressTarget(s, 3), 360);
    assert.equal(stressTarget(s, 7), 720);
    assert.equal(stressTarget(s, 30), 720, "capped");
  });

  it("the load steps up 25% a window from the first window anyone mines in; other runs stay at 1", () => {
    assert.equal(loadFactor(s, 5, 5), 1);
    assert.closeTo(loadFactor(s, 6, 5), 1.25, 1e-9);
    assert.closeTo(loadFactor(s, 9, 5), Math.pow(1.25, 4), 1e-9);
    assert.equal(loadFactor(loadScenario("grassroots"), 9, 5), 1);
    // A heavy user's 5-15 transactions scale with the load.
    const r = new Rng(3);
    const heavy = { ...planUser(s, r, 1, 0), type: "heavy" as const, quitDay: null, fixedCount: null };
    for (let w = 0; w < 30; w++) {
      const n = attemptsInWindow(s, r, heavy, w, 0, 2);
      assert.isAtLeast(n, 10);
      assert.isAtMost(n, 30);
    }
  });

  it("the mix: no 'hoping to lose' users (fixed counts don't scale), about 12% traders", () => {
    const r = new Rng(8);
    const users = Array.from({ length: 3000 }, (_, i) => planUser(s, r, i, 0));
    assert.equal(users.filter((u) => u.type === "hopingToLose").length, 0);
    assert.approximately(users.filter((u) => u.type === "trader").length / users.length, 0.12, 0.02);
    assert.equal(users.filter((u) => u.quitDay !== null).length, 0, "nobody drifts away in a stress run");
  });

  it("stops after 2 windows in a row with more than 1% missed, and reports the busiest clean window", () => {
    assert.isFalse(stressVerdict(s, rows([300, 300], [900, 900], [2000, 2000])).stop);
    assert.equal(stressVerdict(s, rows([300, 300], [900, 900], [2000, 2000])).ceiling, 2000);
    // One bad window isn't enough; a clean one in between resets it.
    assert.isFalse(stressVerdict(s, rows([300, 300], [900, 880], [2000, 2000])).stop);
    assert.isFalse(stressVerdict(s, rows([900, 880], [2000, 2000], [3000, 2900])).stop);
    // Exactly 1% missed doesn't count as "more than 1%".
    assert.isFalse(stressVerdict(s, rows([1000, 990], [1000, 990])).stop);
    const v = stressVerdict(s, rows([300, 300], [900, 900], [2000, 1900], [3000, 2500]));
    assert.isTrue(v.stop);
    assert.equal(v.ceiling, 900);
    assert.match(v.reason, /windows 3, 4/);
  });

  it("stops after 18 mining windows even if nothing was missed; windows nobody mined in don't count", () => {
    const clean = Array.from({ length: 17 }, (_, i) => [100 * (i + 1), 100 * (i + 1)] as [number, number]);
    assert.isFalse(stressVerdict(s, rows([0, 0], ...clean)).stop);
    const v = stressVerdict(s, rows([0, 0], ...clean, [1800, 1800]));
    assert.isTrue(v.stop);
    assert.match(v.reason, /18 windows/);
    assert.equal(v.ceiling, 1800);
  });
});
