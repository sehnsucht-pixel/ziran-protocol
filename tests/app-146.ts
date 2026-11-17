// 146C: the quick reference is written from the rules the genesis record states. At
// production's rules it reads as the docs do; a genesis record as Anchor reads it gives those
// rules; and a different chain's record (the play build's) shows its own numbers.
import { assert } from "chai";
import BN from "bn.js";
import { PRODUCTION_RULES, referenceLines, rulesFromGenesis } from "../client/src/rules";

/** A genesis record as Anchor reads it, at production's numbers (146C's fields included). */
function productionGenesis(over: Record<string, unknown> = {}) {
  return {
    supplyCeilingUnits: new BN("100000000000000000"), ziranDecimals: 9, totalCharacters: 5_288, totalChapters: 81,
    windowSecs: new BN(10_800), meditationSecs: new BN(43_200), finalClaimSecs: new BN(90 * 86_400), nftSlotBase: 82,
    totalNftSlots: 215_859, drawsPerWindow: 6, ticketsPerNft: 10, ticketsPerSlotCap: 81, walletMintsPerWindow: 1,
    seatProofCap: 50, seatDifficultyBits: 25, hashOdds: 64, paySplitBps: [6_000, 3_500, 500],
    maturationStart: new BN(500_000_000), maturationPeriodSecs: new BN(70 * 86_400), transmuteCostUnits: new BN("233465941988"),
    ...over,
  };
}

describe("146C: the reference from the chain's rules", () => {
  it("at production's rules, it says what the docs say", () => {
    const lines = Object.fromEntries(referenceLines(PRODUCTION_RULES));
    assert.equal(lines["Supply"], "at most 100,000,000 ZIRAN, all mined; the mint is closed after Genesis");
    assert.equal(lines["Windows"], "3 hours each, one character; a 12-hour meditation after each chapter; about 701 days in all");
    assert.equal(lines["Offered per window"], "about 18,910.74 ZIRAN");
    assert.equal(lines["NFTs"], "at most 215,859: 82 − chapter per window, from 81 (chapter 1) to 1 (chapter 81)");
    assert.equal(lines["Draws"], "6 draws a window; at most 1 NFT per 10 tickets; at most 81 tickets per NFT slot; at most 1 NFT per wallet per window");
    assert.equal(lines["Seat"], "up to 50 proofs per NFT per window; each proof's hash matches the character's in its first 25 bits");
    assert.equal(lines["Pay split"], "60% hash wins (1 in 64 per proof, a pool shared by the window's winning proofs), 35% participation, 5% lottery");
    assert.equal(lines["Maturation"], "50% to 100% over 70 days, again from 50% with each new holder");
    assert.equal(lines["After Genesis"], "90 days to claim, then the mint is closed for good");
    assert.include(lines["Upgrades"], "by the dev, for 12 months after mainnet");
    assert.include(lines["Upgrades"], "waits 7 days in public");
    assert.notInclude(lines["Upgrades"], "multisig");
  });

  it("a genesis record read by Anchor gives those rules", () => {
    assert.deepEqual(rulesFromGenesis(productionGenesis()), PRODUCTION_RULES);
  });

  it("a record from before 146C keeps production's for the newer rules", () => {
    const old: any = productionGenesis();
    for (const k of ["totalNftSlots", "ticketsPerSlotCap", "walletMintsPerWindow", "transmuteCostUnits"]) delete old[k];
    assert.deepEqual(rulesFromGenesis(old), PRODUCTION_RULES);
  });

  it("the play chain's record shows its own numbers", () => {
    const play = Object.fromEntries(referenceLines(rulesFromGenesis(productionGenesis({ windowSecs: new BN(360), meditationSecs: new BN(120), finalClaimSecs: new BN(600), maturationPeriodSecs: new BN(7_200) }))));
    assert.match(play["Windows"], /^6 minutes each, one character; a 2-minute meditation/);
    assert.equal(play["After Genesis"], "10 minutes to claim, then the mint is closed for good");
    assert.match(play["Maturation"], /over 2 hours/);
  });
});
