// The documents' numbers against the program (104D): each number the four core documents
// state is worked out here from the program's own constants (production's) and the text,
// and each document that states it must state it that way. A change to a rule that leaves
// a document behind fails here.
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";

const ROOT = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
const constants = read("programs/ziran/src/constants.rs");

/** A constant's value in production's block, or a shared one. */
function constant(name: string): number {
  const production = constants.slice(constants.indexOf('#[cfg(not(any(feature = "test-timing", feature = "play-timing")))]'), constants.indexOf('#[cfg(feature = "test-timing")]'));
  const find = (src: string) => new RegExp(`pub const ${name}: [a-z0-9]+ = ([^;]+);`).exec(src);
  const m = find(production) ?? find(constants);
  if (!m) throw new Error(`no ${name} in constants.rs`);
  const expr = m[1]
    .replace(/super::/g, "")
    .replace(/ as u\d+/g, "")
    .replace(/(\d)_(?=\d)/g, "$1")
    .replace(/\b([A-Z][A-Z0-9_]+)\b/g, (k) => String(constant(k)))
    .replace(/1\s*<<\s*(\d+)/, (_s, b) => String(2 ** Number(b)));
  // eslint-disable-next-line no-new-func
  return Number(Function(`return (${expr});`)());
}

const fmt = (n: number) => n.toLocaleString("en-US");
const chapters: { length: number }[] = JSON.parse(read("data/chapters.json")).chapters;

const DOCS = {
  whitepaper: "docs/ZIRAN-Vision-Whitepaper-v3.md",
  tokenomics: "docs/ZIRAN-Tokenomics-v3.md",
  guide: "docs/ZIRAN-User-Guide-v3.md",
  technical: "docs/ZIRAN-Technical-Architecture-v3.md",
  // The site's How it works page (108D): its numbers are checked the same way.
  site: "app/src/pages/How.tsx",
};
type Doc = keyof typeof DOCS;

describe("the documents' numbers agree with the program (104D)", () => {
  const text = Object.fromEntries(Object.entries(DOCS).map(([k, p]) => [k, read(p)])) as Record<Doc, string>;
  const states = (docs: Doc[], what: string, ...forms: string[]) => {
    for (const d of docs) {
      assert.isTrue(forms.some((f) => text[d].includes(f)), `${DOCS[d]} should state ${what} as ${forms.map((f) => `"${f}"`).join(" or ")}`);
    }
  };

  it("the hash share is a pool for the window, and the ceiling counts everything minted (120J)", () => {
    states(["whitepaper", "tokenomics", "technical", "site", "guide"], "the hash pool", "pool");
    states(["whitepaper", "tokenomics", "site"], "the ceiling on everything ever minted", "everything ever minted");
  });

  it("the supply ceiling and each window's offer", () => {
    const ceiling = constant("SUPPLY_CEILING_UNITS") / 10 ** constant("ZIRAN_DECIMALS");
    assert.equal(ceiling, 100_000_000);
    states(["whitepaper", "tokenomics", "site"], "the ceiling", fmt(ceiling));
    const perWindow = (constant("REWARD_NUMERATOR") / constant("REWARD_DENOMINATOR")).toFixed(2);
    assert.equal(perWindow, "18910.74");
    states(["whitepaper", "tokenomics", "site"], "each window's offer", "18,910.74");
  });

  it("the text and the windows", () => {
    const characters = constant("TOTAL_CHARACTERS");
    assert.equal(characters, chapters.reduce((a, c) => a + c.length, 0));
    states(["whitepaper", "tokenomics", "technical", "site"], "the characters", fmt(characters));
    assert.equal(constant("TOTAL_CHAPTERS"), 81);
    states(["whitepaper", "site"], "the chapters", "81 chapters");
    assert.equal(constant("WINDOW_SECS"), 3 * 3600);
    states(["whitepaper", "site"], "a window's length", "three hours", "3 hours");
    assert.equal(constant("MEDITATION_SECS"), 12 * 3600);
    states(["whitepaper", "guide", "site"], "a meditation's length", "twelve-hour", "12-hour");
    const days = (characters * constant("WINDOW_SECS") + 81 * constant("MEDITATION_SECS")) / 86400;
    assert.equal(Math.floor(days), 701);
    states(["whitepaper", "site"], "Genesis's length", "701 days");
  });

  it("the NFTs and the draws", () => {
    const base = constant("NFT_SLOT_BASE");
    const nfts = chapters.reduce((a, c, i) => a + c.length * (base - (i + 1)), 0);
    assert.equal(nfts, 215_859);
    states(["whitepaper", "tokenomics", "site"], "the NFT ceiling", fmt(nfts));
    states(["whitepaper", "tokenomics", "technical", "site"], "slots per window", `${base} − c`, `${base} − chapter`);
    assert.equal(constant("DRAWS_PER_WINDOW"), 6);
    states(["whitepaper", "guide", "site"], "draws a window", "six draws", "6 draws");
    assert.equal(constant("TICKETS_PER_NFT"), 10);
    states(["whitepaper", "tokenomics", "guide", "site"], "one NFT per ten tickets", "every ten tickets", "1 per 10 tickets", "every 10 tickets");
    assert.equal(constant("TICKETS_PER_SLOT_CAP"), 81);
    states(["whitepaper", "tokenomics", "guide", "technical", "site"], "the cap per slot", "81 tickets per NFT slot", "81 tickets per slot", "81 per NFT slot", "81 tickets per slot");
    assert.equal(constant("TICKET_DIFFICULTY_FLOOR"), 8);
    states(["tokenomics", "technical"], "the difficulty floor", "8 bits");
    assert.equal(constant("RETARGET_MAX_CLIMB"), 8);
  });

  it("seats and pay", () => {
    assert.equal(constant("SEAT_PROOF_CAP"), 50);
    states(["whitepaper", "tokenomics", "guide", "technical", "site"], "the seat", "50 proofs");
    assert.equal(constant("SEAT_DIFFICULTY_BITS"), 25);
    states(["whitepaper", "guide", "technical", "site"], "a proof's bits", "25 bits");
    assert.equal(constant("HASH_ODDS"), 64);
    states(["whitepaper", "tokenomics", "guide", "site"], "the hash odds", "1 in 64", "1-in-64");
    const split = /PAY_SPLIT_BPS: \[u16; 3\] = \[([\d_]+), ([\d_]+), ([\d_]+)\]/.exec(constants)!.slice(1).map((x) => Number(x.replace(/_/g, "")) / 100);
    assert.deepEqual(split, [60, 35, 5]);
    states(["whitepaper", "tokenomics", "site"], "the split", "60%");
    states(["whitepaper", "tokenomics", "site"], "the split", "35%");
    states(["whitepaper", "tokenomics", "site"], "the split", "5%");
  });

  it("transmuting's cost (116K)", () => {
    const cost = Math.floor(constant("TRANSMUTE_COST_UNITS")) / 10 ** constant("ZIRAN_DECIMALS");
    assert.equal(cost.toFixed(2), "233.47");
    states(["whitepaper", "tokenomics", "guide", "technical", "site"], "transmuting's cost", "233.47 ZIRAN");
  });

  it("maturation and the end", () => {
    assert.equal(constant("MATURATION_PERIOD_SECS") / 86400, 70);
    states(["whitepaper", "tokenomics", "guide", "technical", "site"], "the maturation period", "70 days");
    assert.equal(constant("MATURATION_START") / constant("MATURATION_ONE"), 0.5);
    states(["whitepaper", "tokenomics", "guide", "site"], "maturation's start", "50%");
    assert.equal(constant("FINAL_CLAIM_SECS") / 86400, 90);
    states(["whitepaper", "tokenomics", "guide", "technical", "site"], "the final claim period", "90 days");
  });
});
