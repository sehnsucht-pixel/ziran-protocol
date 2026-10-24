// Step 5d: the auto-pause watcher's rules (daemons/src/watcher.ts), checked on
// made-up snapshots - the real programs can't be made to break them, which is the
// point. Each rule must fire on the broken case and stay quiet on the healthy ones,
// including the legitimate things that look odd (a holder burning their own ZIRAN,
// fees piling up in a pool vault, minting retired).

import { Keypair, PublicKey } from "@solana/web3.js";
import { assert } from "chai";
import { Snapshot, TOTAL_SUPPLY, rewardFor, violations } from "../daemons/src/watcher";

const T = (n: number) => BigInt(n) * BigInt(1_000_000_000); // ZIRAN -> base units
const pda = Keypair.generate().publicKey;

function healthy(): Snapshot {
  return {
    slot: 1,
    supply: T(40_000),
    mintAuthority: pda,
    expectedMintAuthority: pda,
    ziranMinted: T(40_000),
    recordedBurns: BigInt(0),
    chapterBurns: BigInt(0),
    burnFloor: T(10_000_000),
    pools: [{ name: "ZIRAN/SOL", ziranReserve: T(100), quoteReserve: BigInt(5_000_000_000), ziranVault: T(100), quoteVault: BigInt(5_000_000_000) }],
    pendingSol: BigInt(890_880),
    pendingSolRentFloor: BigInt(890_880),
    settledWindows: [{ index: 0, minted: rewardFor(0), expected: rewardFor(0) }],
  };
}
const rules = (s: Snapshot) => violations(s).map((v) => v.rule);

describe("daemons: the auto-pause watcher's rules (5d)", () => {
  it("a healthy snapshot - and the legitimate oddities - raise nothing", () => {
    assert.deepEqual(rules(healthy()), []);
    // A holder burned some of their own ZIRAN: supply below minted is fine.
    assert.deepEqual(rules({ ...healthy(), supply: T(39_000) }), []);
    // Fees and donations make a vault hold more than its reserve: fine.
    const p = healthy().pools[0];
    assert.deepEqual(rules({ ...healthy(), pools: [{ ...p, ziranVault: p.ziranVault + BigInt(5) }] }), []);
    // Minting retired: no authority at all.
    assert.deepEqual(rules({ ...healthy(), mintAuthority: null }), []);
    // A ceremonial window mints nothing.
    assert.deepEqual(rules({ ...healthy(), settledWindows: [{ index: 5300, minted: BigInt(0), expected: BigInt(0) }] }), []);
    // Chapter burns that stop at the floor.
    assert.deepEqual(rules({ ...healthy(), ziranMinted: TOTAL_SUPPLY, supply: T(10_000_000), recordedBurns: TOTAL_SUPPLY - T(10_000_000), chapterBurns: TOTAL_SUPPLY - T(10_000_000) }), []);
  });

  it("each broken rule fires", () => {
    assert.deepEqual(rules({ ...healthy(), supply: T(40_001) }), [1], "more ZIRAN exists than was minted");
    assert.include(rules({ ...healthy(), ziranMinted: TOTAL_SUPPLY + BigInt(1), supply: BigInt(0) }), 2, "minted past 100M");
    assert.deepEqual(rules({ ...healthy(), mintAuthority: Keypair.generate().publicKey }), [3], "someone else can mint");
    assert.deepEqual(rules({ ...healthy(), settledWindows: [{ index: 7, minted: rewardFor(7) + BigInt(1), expected: rewardFor(7) }] }), [4]);
    assert.deepEqual(rules({ ...healthy(), settledWindows: [{ index: 7, minted: BigInt(-1), expected: BigInt(0) }] }), [4], "a missing window");
    const p = healthy().pools[0];
    assert.deepEqual(rules({ ...healthy(), pools: [{ ...p, quoteVault: p.quoteReserve - BigInt(1) }] }), [5], "a vault short of its books");
    assert.deepEqual(rules({ ...healthy(), pendingSol: BigInt(890_879) }), [6]);
    assert.deepEqual(
      rules({ ...healthy(), ziranMinted: TOTAL_SUPPLY, supply: T(9_999_999), recordedBurns: TOTAL_SUPPLY - T(9_999_999), chapterBurns: TOTAL_SUPPLY - T(9_999_999) }),
      [7], "burned below the floor"
    );
  });

  it("the reward table matches ziran-mining: 5,288 characters make exactly 100M ZIRAN", () => {
    let total = BigInt(0);
    for (let i = 0; i < 5288; i++) total += rewardFor(i);
    assert.equal(total, TOTAL_SUPPLY);
    assert.equal(rewardFor(0).toString(), "18910741301059");
  });
});

export { PublicKey };
