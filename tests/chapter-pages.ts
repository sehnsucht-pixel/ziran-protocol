// The 81 interactive chapter pages (app/public/chapters) must show exactly the text the
// chain mines: each page's Chinese, read character by character from its
// `chinese-char` spans, must equal that chapter in data/chapters.json (decision
// YYYYYY, dev 2026-09-29). Otherwise a window could reveal one character while the
// page shows another. Also checks each page names its own chapter and loads nothing
// from outside the page.

import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";

const ROOT = process.cwd(); // the suite runs from the repo root, like tests/daemons-idl.ts
const DIR = path.join(ROOT, "app", "public", "chapters");
const data = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8"));

/** The Chinese text of a page: every `chinese-char` span inside its one `chinese-text` block. */
function pageText(html: string): string {
  const blocks = html.split('<div class="chinese-text">');
  assert.equal(blocks.length, 2, "exactly one chinese-text block");
  const block = blocks[1].slice(0, blocks[1].indexOf("</div>"));
  const chars: string[] = [];
  const re = /<span class="chinese-char">([^<]*)<\/span>/g;
  for (let m = re.exec(block); m; m = re.exec(block)) chars.push(m[1]);
  // Nothing else in the block but spans, line breaks and whitespace.
  assert.equal(block.replace(/<span class="chinese-char">[^<]*<\/span>|<br>|\s/g, ""), "", "only character spans in the block");
  chars.forEach((c) => assert.equal([...c].length, 1, `one character per span, got "${c}"`));
  return chars.join("");
}

describe("chapter pages: the text matches data/chapters.json (YYYYYY)", () => {
  it("all 81 pages exist and show exactly their chapter's text", () => {
    const files = fs.readdirSync(DIR).filter((f) => /^tao_chapter_\d+\.html$/.test(f));
    assert.equal(files.length, 81);
    let total = 0;
    for (const c of data.chapters) {
      const html = fs.readFileSync(path.join(DIR, `tao_chapter_${c.chapter_num}.html`), "utf8");
      const text = pageText(html);
      assert.equal(text, c.text, `chapter ${c.chapter_num}`);
      assert.match(html, new RegExp(`"chapter":\\s*${c.chapter_num}\\s*,`), `chapter ${c.chapter_num}'s metadata`);
      assert.notMatch(html, /(src|href)\s*=\s*["'](https?:)?\/\/|url\(\s*["']?https?:|\bfetch\(|XMLHttpRequest|WebSocket/, `chapter ${c.chapter_num} loads nothing from outside`);
      total += [...text].length;
    }
    assert.equal(total, 5288);
  });
});
