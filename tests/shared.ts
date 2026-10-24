// What one test file leaves for the ones that run after it on the same chain.
//
// Since decision 13M an indexer is paid only for periods in which more than half of the
// keepers on duty marked that they reached it - and only ziran-mining, which knows who is
// on duty, can record a mark. tests/ziran-mining.ts has those keepers; it leaves this
// helper for tests/ziran-treasury-payouts.ts, which pays an indexer.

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
    (await keeperProgram.account.keeperOperator.fetch(operator(k), "processed")).listIndex < 0xfffffffe;
  /** Sends these keepers' heartbeats every 2.5 seconds until the returned function is called. */
  function keepBeating(kps: Keypair[]): () => void {
    let stopped = false;
    void (async () => {
      while (!stopped) {
        for (const kp of kps) await beat(kp).catch(() => undefined);
        // (unref: if a test fails before it stops these heartbeats, they must not keep
        // the test run from ending.)
        await new Promise((r) => setTimeout(r, 2_500).unref());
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
  /** The duty list's entries (raw layout: 16-byte header, then 32-byte keys). */
  async function listed(): Promise<PublicKey[]> {
    const info = await keeperProgram.provider.connection.getAccountInfo(keeperList, "processed");
    const count = info!.data.readUInt32LE(8);
    return Array.from({ length: count }, (_, i) => new PublicKey(info!.data.subarray(16 + 32 * i, 48 + 32 * i)));
  }
  /** `stand_down` for an absent keeper (30B; anyone may run it). `moved` is the list's
   *  last keeper, worked out here unless a test passes one to get it wrong on purpose. */
  async function standDown(k: PublicKey, moved?: PublicKey | null) {
    if (moved === undefined) {
      const l = await listed();
      const last = l[l.length - 1];
      moved = last && !last.equals(k) ? last : null;
    }
    return keeperProgram.methods.standDown().accounts({ registry, keeperList, operator: operator(k), movedOperator: moved ? operator(moved) : null }).rpc();
  }
  /** `return_to_duty` for a stood-down keeper (30B; anyone may run it). */
  const returnToDuty = (k: PublicKey) =>
    keeperProgram.methods.returnToDuty().accounts({
      payer: keeperProgram.provider.publicKey, registry, keeperList, operator: operator(k), systemProgram: SystemProgram.programId,
    }).rpc();
  return { registry, keeperList, operator, beat, season, isSeasoned, keepBeating, seasonAll, listed, standDown, returnToDuty };
}
