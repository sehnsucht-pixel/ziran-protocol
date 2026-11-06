// The Mint page's quote, Home's reveal line, the share links and the link preview (111I).
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { cardWords, revealLine, shareLinks } from "../app/src/collect";
import { PREVIEW_IMAGE, previewTags } from "../app/previewtags";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("Mint, Home's reveal line, sharing and the link preview (111)", () => {
  it("Mint: chapter 9 under the heading, the reward line under it, the draws before Make tickets (111A, 111B)", () => {
    const m = read("app/src/pages/Mint.tsx");
    const at = (s: string) => { const i = m.indexOf(s); assert.isAbove(i, -1, `Mint has "${s}"`); return i; };
    const heading = at("<h1>Earn a chapter NFT</h1>");
    const quote = at("To hold and fill a vessel to the brim is not as good as stopping in time.");
    const credit = at("Lao Tzu, Tao Te Ching, chapter 9");
    const reward = at("Each window's reward is shared by every NFT in existence.");
    const draws = at("Six draws a window.");
    const make = at("<h3>Make tickets</h3>");
    assert.isTrue(heading < quote && quote < credit && credit < reward, "heading, quote, credit, then the reward line");
    assert.isTrue(reward < draws && draws < make, "the draws paragraph just before Make tickets");
    assert.equal(m.split("Six draws a window.").length - 1, 1, "said once");
  });

  it("the reveal line: the last characters on the left, dots for those to come (111C, 111F)", () => {
    const l = revealLine({ kind: "window", window: 120 }, 100, 14, 12);
    assert.deepEqual(l.left, Array.from({ length: 14 }, (_, i) => 106 + i), "the 14 before the one being mined");
    assert.equal(l.right, 12);
    assert.deepEqual(revealLine({ kind: "window", window: 103 }, 100, 14, 12).left, [100, 101, 102], "only this chain's own");
    assert.deepEqual(revealLine({ kind: "window", window: 100 }, 100, 14, 12).left, [], "nothing yet");
    assert.equal(revealLine({ kind: "window", window: 5285 }, 0, 14, 12).right, 2, "only as many dots as characters left");
    // A meditation: the chapter just completed, no dots. Chapter 2 ends at character 147 (index 146).
    const m = revealLine({ kind: "meditation", next: 147 }, 0, 14, 12);
    assert.deepEqual(m.left, Array.from({ length: 14 }, (_, i) => 133 + i));
    assert.equal(m.right, 0);
    assert.deepEqual(revealLine({ kind: "meditation", next: 59 }, 50, 14, 12).left, [50, 51, 52, 53, 54, 55, 56, 57, 58], "not before Genesis's first");
    assert.deepEqual(revealLine({ kind: "complete" }, 0, 5, 3), { left: [5283, 5284, 5285, 5286, 5287], right: 0 });
    assert.deepEqual(revealLine({ kind: "countdown" }, 0, 14, 12), { left: [], right: 12 });
  });

  it("the share links carry the words and the character's link (111G)", () => {
    const url = "https://ziranprotocol.org/#/char/101";
    const w = cardWords({ glyph: "和", window: 100, seatsInWindow: 3, site: "https://ziranprotocol.org" });
    const s = shareLinks(w, url);
    const x = new URL(s.x);
    assert.equal(x.origin + x.pathname, "https://x.com/intent/post");
    assert.equal(x.searchParams.get("url"), url);
    assert.equal(x.searchParams.get("text"), "I helped reveal 和, character 101 of the Tao Te Ching's 5,288, on Ziran Protocol.", "the link not doubled in the text");
    assert.match(s.email, /^mailto:\?subject=/);
    assert.equal(decodeURIComponent(/subject=([^&]*)/.exec(s.email)![1]), "I helped reveal 和 · Ziran Protocol");
    assert.equal(decodeURIComponent(/body=(.*)$/.exec(s.email)![1]), w.text);
    assert.equal(s.sms, `sms:?&body=${encodeURIComponent(w.text)}`);
  });

  it("the link preview: one image with the site's full address when the build has it (111H)", () => {
    const pub = previewTags("https://devnet.ziranprotocol.org/");
    assert.include(pub, `<meta property="og:image" content="https://devnet.ziranprotocol.org${PREVIEW_IMAGE}" />`);
    assert.include(pub, `<meta name="twitter:card" content="summary_large_image" />`);
    assert.include(pub, `<meta property="og:url" content="https://devnet.ziranprotocol.org/" />`);
    assert.include(previewTags(), `<meta property="og:image" content="${PREVIEW_IMAGE}" />`);
    assert.notInclude(previewTags(), "og:url");
    assert.isTrue(fs.existsSync(path.join(process.cwd(), "app/public", PREVIEW_IMAGE)), "the image is there");
    const png = fs.readFileSync(path.join(process.cwd(), "app/public", PREVIEW_IMAGE));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], "1200 x 630");
    assert.include(read("app/index.html"), "<!-- preview -->");
  });
});
