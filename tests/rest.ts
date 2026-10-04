// The meditation between chapters, as the app works it out (app/src/rest.ts; step 6b-iii,
// decisions 10M and 10N), against the real text's chapter lengths. No chain.

import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { appModule } from "../daemons/src/appcode";

const { REST_GLYPH, restOf, restElapsed } = appModule("rest");
const data = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "chapters.json"), "utf8"));
const chapters = (data.chapters as any[]).map((c) => ({ chapter: c.chapter_num as number, start: c.start_position as number, length: [...(c.text as string)].length }));
const win = (characterIndex: number | null, chapter: number, status = "closed", closedAt = 1_000) => ({ status, chapter, characterIndex, closedAt });

describe("the meditation between chapters, as the app shows it", () => {
  it("the ring's resting glyph is not a character of the text", () => {
    assert.equal(REST_GLYPH, "息");
    assert.isFalse((data.full_text as string).includes(REST_GLYPH), "息 would be mistaken for a revealed character");
    assert.equal(chapters.length, 81);
    assert.equal(chapters[0].length, 59);
  });

  it("begins when a chapter's last window closes and ends when the next window may open", () => {
    // Chapter 1 is characters 0-58. Its last window closed at 1,000; the next may open at 5,320.
    const r = restOf(win(58, 1), chapters, false, 5_320, 1_010);
    assert.deepEqual(r, { chapter: 1, from: 1_000, until: 5_320, next: 2 });
    assert.equal(restElapsed(r, 1_000), 0);
    assert.equal(restElapsed(r, 3_160), 0.5);
    assert.equal(restElapsed(r, 9_999), 1);
    // It holds whether or not the last window has been paid out yet.
    assert.isNotNull(restOf(win(58, 1, "settled"), chapters, false, 5_320, 4_000));
    // Over once the time has passed (the next window is opening), and once one is open.
    assert.isNull(restOf(win(58, 1), chapters, false, 5_320, 5_320));
    assert.isNull(restOf(win(58, 1), chapters, true, 5_320, 2_000));
  });

  it("is not the ordinary gap between two windows of one chapter", () => {
    assert.isNull(restOf(win(57, 1), chapters, false, 1_005, 1_002), "one character before the chapter's end");
    assert.isNull(restOf(win(59, 2), chapters, false, 1_005, 1_002), "chapter 2's first character");
    assert.isNull(restOf(win(null, 1, "open"), chapters, true, 0, 1_002), "a window is open");
    assert.isNull(restOf(null, chapters, false, 5_000, 1_002), "before Genesis");
  });

  it("every chapter's last character starts one, the 81st included; in the Eternal Journey the text comes round again", () => {
    let count = 0;
    for (const c of chapters) {
      const r = restOf(win(c.start + c.length - 1, c.chapter), chapters, false, 9_000, 2_000);
      assert.equal(r?.chapter, c.chapter);
      assert.equal(r?.next, c.chapter === 81 ? null : c.chapter + 1);
      count++;
    }
    assert.equal(count, 81);
    const total = chapters.reduce((sum, c) => sum + c.length, 0);
    assert.equal(total, 5_288);
    // A ceremonial window on the second walk through the text, at chapter 1's last character.
    assert.equal(restOf(win(total + 58, 1), chapters, false, 9_000, 2_000)?.chapter, 1);
    assert.isNull(restOf(win(total + 57, 1), chapters, false, 9_000, 2_000));
  });
});
