// 153: the English in step with the characters - a clause at a time, each once all of its
// characters are revealed (153A), from a map drafted for all 81 chapters (153B), with dots,
// not part of a clause, in between (153C).
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { STEPS, englishSoFar } from "../app/src/english";

const ROOT = process.cwd();
const data = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8"));
const align = JSON.parse(fs.readFileSync(path.join(ROOT, "app", "src", "english-align.json"), "utf8"));

describe("153: the English, a clause at a time", () => {
  it("every chapter's map joins to its text and its English, exactly", () => {
    assert.equal(align.chapters.length, 81);
    for (let c = 1; c <= 81; c++) {
      const steps: [string, string][] = align.chapters[c - 1];
      assert.equal(steps.map((s) => s[0]).join(""), data.chapters[c - 1].text, `chapter ${c}: the characters`);
      assert.equal(steps.map((s) => s[1]).filter(Boolean).join(" "), data.chapters[c - 1].english, `chapter ${c}: the English`);
      for (const [zh] of steps) assert.isAbove(zh.length, 0, `chapter ${c}: a step with no characters`);
      assert.isTrue(steps.some((s) => s[1] !== ""), `chapter ${c}: some English`);
    }
  });

  it("never ahead: a clause's English shows only once all its characters are in", () => {
    for (let c = 1; c <= 81; c++) {
      const len = data.chapters[c - 1].length;
      const steps = STEPS[c - 1];
      for (let n = 0; n < len; n++) {
        const shown = englishSoFar(c, n).text.length;
        // The English shown is exactly what the steps fully revealed bring - no more.
        const due = steps.filter((s) => s.chars <= n).reduce((a, s) => Math.max(a, s.cut), 0);
        assert.equal(shown, due, `chapter ${c} at ${n}`);
      }
      assert.equal(steps[steps.length - 1].chars, len, `chapter ${c}: the map reaches its last character`);
    }
  });

  it("the first character of chapter 1 is the Way", () => {
    assert.equal(englishSoFar(1, 0).text, "");
    assert.equal(englishSoFar(1, 1).text, "The Way");
    assert.equal(englishSoFar(1, 2).text, "The Way", "可 alone: the clause isn't in yet");
    assert.equal(englishSoFar(1, 3).text, "The Way that can be spoken");
    assert.equal(englishSoFar(1, 6).text, "The Way that can be spoken is not the eternal Way.");
    assert.equal(englishSoFar(1, 24).text.slice(-38), "The named is the mother of all things.");
  });

  it("the screenshot's case: 54 of chapter 1's 59 shows through 'Mystery of mysteries' only once 玄之又玄 is in", () => {
    assert.isTrue(englishSoFar(1, 52).text.endsWith("both are called mystery."));
    assert.isTrue(englishSoFar(1, 54).text.endsWith("both are called mystery."), "玄之又 isn't the whole clause");
    assert.isTrue(englishSoFar(1, 55).text.endsWith("Mystery of mysteries,"));
    assert.equal(englishSoFar(1, 59).hidden, 0);
  });

  it("between steps, dots - never part of a clause", () => {
    for (let c = 1; c <= 81; c++) {
      const cuts = new Set([0, ...STEPS[c - 1].map((s) => s.cut), data.chapters[c - 1].english.length]);
      for (let n = 0; n <= data.chapters[c - 1].length; n++) assert.isTrue(cuts.has(englishSoFar(c, n).text.length), `chapter ${c} at ${n}`);
    }
  });
});
