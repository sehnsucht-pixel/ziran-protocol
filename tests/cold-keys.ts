// Decision JJJJJ (dev, 2026-09-27): every keeper and indexer has two keys - the
// signing ("hot") key its daemon holds, and a cold key that alone can unstake,
// withdraw the stake, receive daily pay, or name a new cold key.
//
// Tests derive each operator's cold key from its signing key, so every test file
// agrees on it without sharing state. (Real operators generate an unrelated key and
// keep it offline.)

import { Keypair, PublicKey } from "@solana/web3.js";
import { createHash } from "crypto";

const cache = new Map<string, Keypair>();

/** The test cold key belonging to an operator's signing key. */
export function coldOf(hot: Keypair | PublicKey): Keypair {
  const pk = hot instanceof Keypair ? hot.publicKey : hot;
  const id = pk.toBase58();
  let k = cache.get(id);
  if (!k) {
    k = Keypair.fromSeed(createHash("sha256").update("ziran-test-cold-key").update(pk.toBuffer()).digest());
    cache.set(id, k);
  }
  return k;
}
