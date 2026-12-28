// 118A-118F: the draw clock off Home, honest cores labels, the native miner card, and How it
// works on proofs kept, Send now and second devices.
import { assert } from "chai";
import * as fs from "fs";
import { readFileSync } from "fs";
import { MINER_FILES, minerFileUrl } from "../app/src/links";

const read = (p: string) => readFileSync(p, "utf8");

describe("Home, Mint and How it works (118A-118F)", () => {
  it("Home shows the window's time left, not the draws' clock (118A)", () => {
    const home = read("app/src/pages/Home.tsx");
    assert.notMatch(home, /draw \$\{d \+ 1\} of 6/);
    assert.notInclude(home, "drawTimes");
  });

  it("the cores choice says threads of the device's total, with Gentle explained (118B)", () => {
    const mint = read("app/src/pages/Mint.tsx");
    assert.include(mint, "Full speed ({most} of {n})");
    assert.include(mint, "Gentle ({gentle} of {n})");
    assert.include(mint, "run about as fast on Gentle");
  });

  it("Mint's list of addresses the miner trusts is the miner's own (118E, 98C)", () => {
    const rust = read("tools/ziran-miner/src/main.rs");
    const m = rust.match(/SITE_ORIGINS: \[&str; \d+\] = \[([^\]]+)\]/);
    assert.isNotNull(m, "the miner's list found");
    const miner = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort();
    const mint = read("app/src/pages/Mint.tsx").match(/const OWN_SITES = \[([^\]]+)\]/);
    assert.isNotNull(mint, "Mint's list found");
    assert.deepEqual([...mint![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort(), miner);
  });

  it("links the miner's source and the files its workflow makes, with the warning said (175C, 176)", () => {
    const mint = read("app/src/pages/Mint.tsx");
    for (const s of ["href={MINER_URL}", "href={minerFileUrl(f.file)}", "href={MINER_RELEASE_URL}", "href={MINER_STEPS_URL}", "will warn that the publisher is unknown"]) assert.include(mint, s);
    // A link's name is the workflow's own, so it can't point at a file that isn't made.
    const made = [...read(".github/workflows/miner-release.yml").matchAll(/name: (ziran-miner-[a-z0-9-]+),/g)]
      .map((x) => x[1] + (x[1].includes("windows") ? ".exe" : ".tar.gz")).sort();
    assert.lengthOf(made, 4);
    assert.deepEqual(MINER_FILES.map((f) => f.file).sort(), made);
    assert.equal(minerFileUrl("x"), "https://github.com/sehnsucht-pixel/ziran-protocol/releases/latest/download/x");
    assert.include(read("tools/ziran-miner/README.md"), "## Downloads (98I, 175)", "the steps link's heading");
    for (const p of ["README.md", "docs/ZIRAN-User-Guide-v3.md", "docs/ZIRAN-Technical-Architecture-v3.md"]) assert.notMatch(read(p), /downloads[^.]*still to come|To come:\*\* the native/);
  });

  it("nothing on the site still waits for mainnet, and what it links in the repo is there (174)", () => {
    const pages = [...fs.readdirSync("app/src/pages").map((f) => `app/src/pages/${f}`), "app/src/App.tsx", "app/src/links.ts"].map(read).join("\n");
    assert.notMatch(pages, /public at mainnet|public release at mainnet|DOCS_PUBLIC/);
    const how = read("app/src/pages/How.tsx");
    const docs = [...how.matchAll(/\["[^"]+", "([^"]+\.md)"\]/g)].map((x) => x[1]);
    assert.isAtLeast(docs.length, 4);
    for (const f of docs) assert.isTrue(fs.existsSync(`docs/${f}`), f);
    assert.isTrue(fs.existsSync("tools/ziran-miner/README.md"));
    assert.include(read("app/src/links.ts"), "github.com/sehnsucht-pixel/ziran-protocol");
  });

  it("the User Guide and the Technical Architecture say the same (118F, patch 2)", () => {
    const guide = read("docs/ZIRAN-User-Guide-v3.md");
    assert.notInclude(guide, "downloads come with devnet");
    for (const s of ["Mint links downloads for Windows, Mac and Linux", "Send what I have now", "There is no grace period", "Full speed / Gentle", "A second device"]) assert.include(guide, s);
    const tech = read("docs/ZIRAN-Technical-Architecture-v3.md");
    for (const s of ["proofstore.ts", "othertab.ts", "Mint links the newest one (176)", "no grace period"]) assert.include(tech, s);
  });

  it("How it works covers proofs kept, Send now, no grace period and second devices (118F)", () => {
    const how = read("app/src/pages/How.tsx");
    for (const s of ["Send what I have now", "There is no grace period", "kept on your device", "A second device"]) assert.include(how, s);
  });
});
