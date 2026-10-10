// What one test file leaves for the ones that run after it on the same chain.
//
// Since decision 13M an indexer is paid only for periods in which more than half of the
// keepers on duty marked that they reached it - and only tao-mining, which knows who is
// on duty, can record a mark. tests/tao-mining.ts has those keepers; it leaves this
// helper for tests/tao-treasury-payouts.ts, which pays an indexer.

import { Keypair, PublicKey, SystemProgram, sendAndConfirmTransaction } from "@solana/web3.js";

export const shared: {
  /** Has four of the keepers on duty in the newest window mark the indexer with this
   *  signing key, in one transaction (so all four marks fall in one period). */
  markReached?: (indexer: PublicKey) => Promise<void>;
} = {};

/** For the steps anyone may run (decision 17A): nobody asks for the transaction to be
 *  counted as a keeper's work. */
export const NO_WORKER = { worker: null, work: null };

/**
 * Seasoning (decisions 28B, 29A-29E): a keeper that registers after Genesis has started
 * isn't on the duty list until 14 days later (3 heartbeat periods - 24 seconds - on the
 * test build), with its uptime at 90%. These helpers do what a keeper's own software
 * does: send its heartbeat every period, and put it on the list as soon as the program
 * accepts it.
 */
export function seasoning(keeperProgram: any) {
  const at = (...s: Buffer[]) => PublicKey.findProgramAddressSync(s, keeperProgram.programId)[0];
  const registry = at(Buffer.from("registry"));
  const keeperList = at(Buffer.from("keeper_list"));
  const operator = (k: PublicKey) => at(Buffer.from("operator"), k.toBuffer());
  /** One heartbeat, with the keeper's own key paying the fee, as its software does (the
   *  test's wallet pays nothing: other tests check its balance to the lamport). */
  const beat = async (kp: Keypair) => {
    const tx = await keeperProgram.methods.heartbeat().accounts({ authority: kp.publicKey, operator: operator(kp.publicKey) }).transaction();
    tx.feePayer = kp.publicKey;
    return sendAndConfirmTransaction(keeperProgram.provider.connection, tx, [kp], { commitment: "confirmed" });
  };
  /** `season` for one keeper, paid for by the test's own wallet (anyone may run it). */
  const season = (k: PublicKey) =>
    keeperProgram.methods.season().accounts({
      payer: keeperProgram.provider.publicKey, registry, keeperList, operator: operator(k), systemProgram: SystemProgram.programId,
    }).rpc();
  const isSeasoned = async (k: PublicKey) =>
    (await keeperProgram.account.keeperOperator.fetch(operator(k), "processed")).listIndex !== 0xffffffff;
  /** Sends these keepers' heartbeats every 2.5 seconds until the returned function is called. */
  function keepBeating(kps: Keypair[]): () => void {
    let stopped = false;
    void (async () => {
      while (!stopped) {
        for (const kp of kps) await beat(kp).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 2_500));
      }
    })();
    return () => { stopped = true; };
  }
  /** Heartbeats for these keepers until each is on the duty list (about 30 seconds on the
   *  test build; at once for a keeper that has been heartbeating since it registered). */
  async function seasonAll(kps: Keypair[], timeoutMs = 240_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    let waiting = kps;
    for (;;) {
      const still: Keypair[] = [];
      for (const kp of waiting) {
        if (await isSeasoned(kp.publicKey)) continue;
        await beat(kp).catch(() => undefined);
        const done = await season(kp.publicKey).then(() => true, () => false);
        if (!done) still.push(kp);
      }
      waiting = still;
      if (waiting.length === 0) return;
      if (Date.now() > until) throw new Error(`${waiting.length} keeper(s) still not seasoned after ${timeoutMs / 1000} s`);
      await new Promise((r) => setTimeout(r, 2_000));
    }
  }
  return { registry, keeperList, operator, beat, season, isSeasoned, keepBeating, seasonAll };
}
