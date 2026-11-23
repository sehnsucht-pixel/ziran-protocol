// The shared view's pace (114F): how often it reads, worked out from the rule itself over a
// day of production timing - no chain needed. Each reading is two calls (the almanac's
// entries near now, and one batched read of the draw records, the ledger and any watched
// balances), plus the chain's clock every 10 minutes (152H-C).
import { assert } from "chai";
import { boundaries, paceAt } from "../client/src/view";
import { drawTimes, windowEnd, windowStart, type Timing } from "../client/src/schedule";

const PRODUCTION: Timing = { start: 1_800_000_000, first: 0, windowSecs: 3 * 60 * 60, meditationSecs: 12 * 60 * 60 };
const PLAY: Timing = { start: 1_800_000_000, first: 0, windowSecs: 6 * 60, meditationSecs: 2 * 60 };
const PACE = { idleMs: 20_000, hiddenIdleMs: 60_000, busyMs: 2_000, busySecs: 75 };

/** Readings over `hours` from `from`, at the pace rule; and the boundaries, each with how
 *  long after it the first reading came. */
function simulate(t: Timing, from: number, hours: number, hidden: boolean, working = true) {
  let now = from;
  const until = from + hours * 3600;
  const reads: number[] = [];
  while (now < until) {
    reads.push(now);
    now += paceAt(t, now, hidden, working, PACE) / 1000;
  }
  return reads;
}

/** Every window's and draw's start and end between two times. */
function allBoundaries(t: Timing, from: number, until: number): number[] {
  const out: number[] = [];
  for (let w = 0; w < 5288; w++) {
    const s = windowStart(t, w)!;
    if (s > until) break;
    const xs = [s, windowEnd(t, w)!];
    for (let d = 0; d < 6; d++) xs.push(drawTimes(t, w, d)!.start);
    for (const x of xs) if (x >= from && x < until) out.push(x);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

describe("the shared view's pace (114F)", () => {
  // Window 10 onward: inside chapter 1 (59 characters), no meditation in the day.
  const from = windowStart(PRODUCTION, 10)! + 7;

  it("finds the last and next boundary", () => {
    const w = windowStart(PRODUCTION, 10)!;
    assert.deepEqual(boundaries(PRODUCTION, w + 10), { last: w, next: w + 30 * 60 });
    assert.deepEqual(boundaries(PRODUCTION, w + 30 * 60), { last: w + 30 * 60, next: w + 60 * 60 });
  });

  it("a page only being looked at reads about 3 times a minute in production, 1 hidden", () => {
    const visible = simulate(PRODUCTION, from, 24, false, false).length / (24 * 60);
    const hidden = simulate(PRODUCTION, from, 24, true, false).length / (24 * 60);
    console.log(`      looking: ${visible.toFixed(2)} readings a minute visible, ${hidden.toFixed(2)} hidden`);
    console.log(`      = about ${(visible * 2 + 0.1).toFixed(1)} and ${(hidden * 2 + 0.1).toFixed(1)} calls a minute`);
    assert.isBelow(visible, 3.5);
    assert.isBelow(hidden, 1.5);
  });

  it("a page doing work reads under 5 times a minute in production, under 3 hidden", () => {
    const visible = simulate(PRODUCTION, from, 24, false).length / (24 * 60);
    const hidden = simulate(PRODUCTION, from, 24, true).length / (24 * 60);
    console.log(`      working: ${visible.toFixed(2)} readings a minute visible, ${hidden.toFixed(2)} hidden`);
    console.log(`      = about ${(visible * 2 + 0.1).toFixed(1)} and ${(hidden * 2 + 0.1).toFixed(1)} calls a minute`);
    assert.isBelow(visible, 5);
    assert.isBelow(hidden, 3);
  });

  it("a page only being looked at still reads within a second of every boundary", () => {
    const reads = simulate(PRODUCTION, from, 24, true, false);
    for (const b of allBoundaries(PRODUCTION, from + 60, from + 24 * 3600 - 120)) {
      const first = reads.find((r) => r >= b)!;
      assert.isBelow(first - b, 1, `a reading soon after ${b}`);
    }
  });

  it("reads within a second of every boundary, and every 2 s for 75 s after it", () => {
    const reads = simulate(PRODUCTION, from, 24, true);
    for (const b of allBoundaries(PRODUCTION, from + 60, from + 24 * 3600 - 120)) {
      const first = reads.find((r) => r >= b)!;
      assert.isBelow(first - b, 1, `a reading soon after ${b}`);
      const after = reads.filter((r) => r >= b && r < b + 75);
      assert.isAtLeast(after.length, 36, `busy after ${b}`);
    }
  });

  it("is busy almost all the time at the play build's one-minute draws, for a page doing work", () => {
    const play = simulate(PLAY, windowStart(PLAY, 10)! + 7, 2, false).length / 120;
    const looking = simulate(PLAY, windowStart(PLAY, 10)! + 7, 2, false, false).length / 120;
    console.log(`      play build: ${play.toFixed(1)} readings a minute working, ${looking.toFixed(1)} looking`);
    assert.isAbove(play, 20);
    assert.isBelow(looking, 5);
  });
});
