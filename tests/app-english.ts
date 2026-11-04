// The English unfolding with the characters (91A, 92F): the site's own code
// (app/src/english.ts), checked against the data and the chapter pages.
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { CHAPTER_TITLES, englishSoFar, hiddenDots } from "../app/src/english";

const ROOT = process.cwd();
const data = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8"));

describe("the English, unfolding with the characters (92F)", () => {
  it("shows nothing, and no title, before a chapter's first character", () => {
    const u = englishSoFar(1, 0);
    assert.equal(u.text, "");
    assert.equal(u.title, "");
    assert.equal(u.hidden, data.chapters[0].english.length);
  });

  it("is whole, with its title, once every character is in (and during meditation)", () => {
    for (let c = 1; c <= 81; c++) {
      const u = englishSoFar(c, data.chapters[c - 1].length);
      assert.equal(u.text, data.chapters[c - 1].english);
      assert.equal(u.hidden, 0);
      assert.isAbove(u.title.length, 0, `chapter ${c} has a title`);
    }
  });

  it("is cut at a word, in step with the share revealed, and only ever grows", () => {
    for (let c = 1; c <= 81; c++) {
      const len = data.chapters[c - 1].length, english: string = data.chapters[c - 1].english;
      let before = -1;
      for (let n = 0; n <= len; n++) {
        const u = englishSoFar(c, n);
        assert.isTrue(english.startsWith(u.text));
        assert.equal(u.text.length + u.hidden, english.length);
        assert.isAtLeast(u.text.length, before);
        if (n < len) assert.isAtMost(u.text.length, Math.floor((english.length * n) / len));
        if (n < len && u.text.length > 0) assert.equal(english[u.text.length], " ", `chapter ${c} at ${n}: cut at a space`);
        before = u.text.length;
      }
    }
  });

  it("takes each title from its chapter's own page", () => {
    assert.equal(CHAPTER_TITLES.length, 81);
    for (let c = 1; c <= 81; c++) {
      const head = fs.readFileSync(path.join(ROOT, "app", "public", "chapters", `tao_chapter_${c}.html`), "utf8").slice(0, 4000);
      assert.equal(CHAPTER_TITLES[c - 1], head.match(/"title":\s*"([^"]+)"/)?.[1]);
    }
  });

  it("draws one dot for every four hidden letters, at most 40", () => {
    assert.equal(hiddenDots(0), "");
    assert.equal(hiddenDots(1), "·");
    assert.equal(hiddenDots(9), "···");
    assert.equal(hiddenDots(10_000).length, 40);
  });
});
