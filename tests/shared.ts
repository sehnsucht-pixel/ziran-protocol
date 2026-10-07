// What one test file leaves for the ones that run after it on the same chain.
//
// Since decision 13M an indexer is paid only for periods in which more than half of the
// keepers on duty marked that they reached it - and only tao-mining, which knows who is
// on duty, can record a mark. tests/tao-mining.ts has those keepers; it leaves this
// helper for tests/tao-treasury-payouts.ts, which pays an indexer.

import { PublicKey } from "@solana/web3.js";

export const shared: {
  /** Has four of the keepers on duty in the newest window mark the indexer with this
   *  signing key, in one transaction (so all four marks fall in one period). */
  markReached?: (indexer: PublicKey) => Promise<void>;
} = {};

/** For the steps anyone may run (decision 17A): nobody asks for the transaction to be
 *  counted as a keeper's work. */
export const NO_WORKER = { worker: null, work: null };
