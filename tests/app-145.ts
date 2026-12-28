// 145: no play-build words where a visitor can see them. The play build (a practice wallet in the
// browser, on a private address only) keeps its own; devnet and mainnet say "connect a wallet".
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { lowSol, walletFirst, walletFirstShort } from "../app/src/words";

const PLAY = { play: true, chain: "solana:devnet" };
const DEVNET = { play: false, chain: "solana:devnet" };
const MAINNET = { play: false, chain: "solana:mainnet" };

describe("the lines a public build shows (145B, 145C)", () => {
  it("no wallet: connect one - the play build's practice wallet only in the play build", () => {
    for (const b of [DEVNET, MAINNET]) {
      assert.equal(walletFirst(b), "Connect a wallet first (the wallet button, top right).");
      assert.equal(walletFirst(b, "then mint an NFT on Mint"), "Connect a wallet first (the wallet button, top right), then mint an NFT on Mint.");
      assert.equal(walletFirstShort(b), "Connect a wallet first");
    }
    assert.include(walletFirst(PLAY), "practice wallet");
  });
  it("low on SOL: a faucet on devnet, rent and fees on mainnet, Get practice SOL only in the play build", () => {
    assert.include(lowSol(DEVNET), "devnet faucet");
    assert.notInclude(lowSol(MAINNET), "faucet");
    for (const b of [DEVNET, MAINNET]) assert.notMatch(lowSol(b), /practice/i);
    assert.include(lowSol(PLAY), "Get practice SOL");
  });
});

describe("play-build words appear only where only the play build shows them (145D)", () => {
  /** Every place the site's code puts "practice" in text, with why a visitor can't see it. A new
   *  one fails here until it goes through app/src/words.ts or is added with its reason. */
  const ALLOWED: [string, string, string][] = [
    ["App.tsx", "5 practice SOL arrived.", "the play wallet panel's airdrop (practiceWalletAllowed)"],
    ["App.tsx", "No practice SOL:", "the same"],
    ["App.tsx", 'PLAY_BUILD ? "Practice wallet"', "a PLAY_BUILD choice"],
    ["App.tsx", "Make a practice wallet</button>", "the play wallet panel (practiceWalletAllowed)"],
    ["App.tsx", "Get practice SOL", "the play wallet panel"],
    ["helping.tsx", 'PLAY_BUILD ? "Make a practice wallet first."', "a PLAY_BUILD choice"],
    ["chain.tsx", "Not enough practice SOL", "a PLAY_BUILD choice in problemOf"],
    ["build.ts", "keeps practice keys", "the build guard's refusal of a play build at a public address"],
    ["wallet.ts", "This browser has no practice wallet.", "the practice wallet's own signing, play build only"],
    ["Keep.tsx", 'play ? "Put practice SOL', "a play choice"],
    ["How.tsx", "This practice chain runs faster", "shown only when the chain's clock isn't production's"],
    ["start.tsx", "{PLAY_BUILD && <Note icon=\"info\">This is a practice chain", "a PLAY_BUILD choice"],
    ["words.ts", "practice", "the one source, the play build's branch"],
  ];
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : /\.(tsx?|)$/.test(e.name) ? [path.join(dir, e.name)] : []);

  it("each one is known, with its reason", () => {
    const found: string[] = [];
    for (const f of files("app/src")) {
      if (f.includes("generated")) continue;
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
        // Text: inside quotes, backticks or between tags - not identifiers like practiceKey.
        if (!/["'`>][^"'`<]*\b[Pp]ractice\b/.test(t)) continue;
        if (/["']ziran\.practice\.key["']/.test(t)) continue; // a storage key's name, never shown
        const base = path.basename(f);
        if (!ALLOWED.some(([file, text]) => file === base && t.includes(text))) found.push(`${f}: ${t.slice(0, 120)}`);
      }
    }
    assert.deepEqual(found, [], "play-build words where a public build could show them - use app/src/words.ts");
  });
});
