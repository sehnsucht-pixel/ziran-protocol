// daemons/src/tally.ts builds the same fingerprint as ziran-mining's merkle.rs (66A, 67A).
// No chain needed.

import { assert } from "chai";
import { Keypair } from "@solana/web3.js";
import { MAX_COUNTED, leaf, proof, root, tallyOf } from "../daemons/src/tally";

// merkle.rs's own test signatures: byte 0 = k, byte 63 = k * 7 (mod 256), slot 1000 + k.
const sig = (k: number) => { const s = Buffer.alloc(64); s[0] = k; s[63] = (k * 7) & 0xff; return s; };

describe("wallet tallies: the fingerprint (66A, 67A)", () => {
  it("builds the same 3-entry root as merkle.rs (fixed_vector_the_daemons_must_match)", () => {
    const leaves = [0, 1, 2].map((k) => leaf({ signature: sig(k), slot: 1000 + k }));
    assert.equal(root(leaves).toString("hex"), "758c054fabaa61f1bcce7aa84857dade2660a7c0607b21cdab4299d507d96d14");
  });

  it("proofs stay within 6 siblings up to the cap", () => {
    for (let n = 1; n <= MAX_COUNTED; n++) {
      const leaves = Array.from({ length: n }, (_, k) => leaf({ signature: sig(k), slot: 1000 + k }));
      for (let i = 0; i < n; i++) assert.isAtMost(proof(leaves, i).length, 6);
    }
  });

  it("counts the first 50 by slot, ties by signature, whatever order they come in", () => {
    const att = Array.from({ length: 55 }, (_, k) => ({ signature: Keypair.generate().secretKey.subarray(0, 64) as Buffer, slot: 2000 + (k % 20) }));
    const a = tallyOf(att), b = tallyOf([...att].reverse());
    assert.equal(a.attempts, 50);
    assert.equal(a.root.toString("hex"), b.root.toString("hex"));
    assert.equal(a.firstSlot, 2000);
    for (let i = 1; i < a.counted.length; i++) assert.isAtMost(a.counted[i - 1].slot, a.counted[i].slot);
  });
});
