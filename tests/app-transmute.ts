// Transmuting (116A-116L), the site's side: when a chapter is complete (as the program
// decides it), the cost, what the page says, and where the opened art is.
import { assert } from "chai";
import { CHAPTER_LENGTHS, SUPPLY_CEILING_UNITS, TRANSMUTE_COST_UNITS, chapterComplete, chapterLastWindow, chapterOf, windowEnd } from "../client/src";
import type { Timing } from "../client/src";
import { TRANSMUTE_COST_WORDS, transmuteState, transmutedPage, transmutedStill } from "../app/src/transmute";

const PRODUCTION: Timing = { start: 1_800_000_000, first: 0, windowSecs: 3 * 60 * 60, meditationSecs: 12 * 60 * 60 };

describe("transmuting (116)", () => {
  it("costs an 81st of a window's reward: 233.465941988 ZIRAN (116K)", () => {
    assert.equal(TRANSMUTE_COST_UNITS, 233_465_941_988n, "as the program's constant");
    assert.equal(TRANSMUTE_COST_UNITS, SUPPLY_CEILING_UNITS / 5_288n / 81n);
    assert.equal(TRANSMUTE_COST_WORDS, "about 233.47 ZIRAN");
  });

  it("finds each chapter's last window, as the program does", () => {
    assert.equal(chapterLastWindow(1), 58);
    assert.equal(chapterLastWindow(81), 5_287);
    assert.equal(CHAPTER_LENGTHS.reduce((a, b) => a + b, 0), 5_288);
    for (let c = 1; c <= 81; c++) assert.deepEqual(chapterOf(chapterLastWindow(c)!), { chapter: c, last: true });
    for (const c of [0, 82, 1.5, -1]) assert.isNull(chapterLastWindow(c));
  });

  it("calls a chapter complete from the second its last window ends (116J)", () => {
    for (const c of [1, 2, 40, 81]) {
      const end = windowEnd(PRODUCTION, chapterLastWindow(c)!)!;
      assert.isFalse(chapterComplete(PRODUCTION, c, end - 1), `chapter ${c} a second before`);
      assert.isTrue(chapterComplete(PRODUCTION, c, end), `chapter ${c} at its end`);
    }
    // A test build starting in chapter 2: chapter 1 never ran, and counts as complete.
    const later = { ...PRODUCTION, first: 59 };
    assert.isTrue(chapterComplete(later, 1, later.start));
    assert.isFalse(chapterComplete(later, 2, later.start));
  });

  it("says why an NFT can't be transmuted, in order: burned, done, chapter, ZIRAN", () => {
    const ok = { chapter: 7, transmuted: false, burned: false, complete: true, balance: TRANSMUTE_COST_UNITS };
    assert.isTrue(transmuteState(ok).can, "exactly the cost is enough");
    assert.match(transmuteState({ ...ok, balance: TRANSMUTE_COST_UNITS - 1n }).line, /burns about 233\.47 ZIRAN; this wallet has less/);
    assert.match(transmuteState({ ...ok, complete: false, balance: 0n }).line, /after chapter 7 is complete/);
    assert.match(transmuteState({ ...ok, transmuted: true }).line, /^Transmuted/);
    assert.match(transmuteState({ ...ok, burned: true, transmuted: true }).line, /^Burned/);
    for (const f of [{ complete: false }, { transmuted: true }, { burned: true }, { balance: 0n }]) assert.isFalse(transmuteState({ ...ok, ...f }).can);
  });

  it("finds the opened art in the transmuted folder, or nothing before it's uploaded", () => {
    assert.equal(transmutedStill(12, "https://arweave.net/abc\n"), "https://arweave.net/abc/12.jpg");
    assert.equal(transmutedPage(12, "https://arweave.net/abc/"), "https://arweave.net/abc/12.html");
    assert.isNull(transmutedStill(12, ""));
    assert.isNull(transmutedPage(12, ""));
  });
});
