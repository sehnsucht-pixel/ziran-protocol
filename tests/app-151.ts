// 151: official links - the Discord invite on every page, and the protocol's addresses worked
// out from the connected program (here, devnet's run for testers, 2026-11-17).
import { assert } from "chai";
import * as fs from "fs";
import { PublicKey } from "@solana/web3.js";
import { DISCORD_URL, explorerUrl, officialAddresses } from "../app/src/links";

describe("151: official links", () => {
  it("the addresses come from the program: devnet's testers' run", () => {
    const got = Object.fromEntries(officialAddresses(new PublicKey("ELDm1wRmfa9Widz6VkMvQGjSvjJoNorH9LsVELm3HG1")).map((o) => [o.label, o.address]));
    assert.equal(got["Program"], "ELDm1wRmfa9Widz6VkMvQGjSvjJoNorH9LsVELm3HG1");
    assert.equal(got["ZIRAN (token mint)"], "9Qwx5PjARoHDztt7wto2uedUj97cxGAC9MnhEtnTPBdx");
    assert.equal(got["NFT collection"], "5eU4o99hiKg1dpDH6LdWFFyaoR2PfsLz4aKi6zv9x6g1");
    assert.equal(got["Genesis record"], "99Uqmt58x78FkG2yXY8JLeohhtMqWGHRgVnUW4JYTUqr");
  });

  it("explorer links name the chain: devnet's carry the cluster, mainnet's don't", () => {
    assert.equal(explorerUrl("abc", "solana:devnet"), "https://explorer.solana.com/address/abc?cluster=devnet");
    assert.equal(explorerUrl("abc", "solana:mainnet"), "https://explorer.solana.com/address/abc");
  });

  it("the Discord invite, in the footer of every page and on How it works", () => {
    assert.equal(DISCORD_URL, "https://discord.gg/WNVHTUjv8M");
    const app = fs.readFileSync("app/src/App.tsx", "utf8");
    const foot = app.slice(app.indexOf("function Foot()"));
    assert.include(foot, "href={DISCORD_URL}");
    assert.include(foot, 'href="#/how/links"');
    assert.include(fs.readFileSync("app/src/pages/How.tsx", "utf8"), '<Part id="links">');
  });
});
