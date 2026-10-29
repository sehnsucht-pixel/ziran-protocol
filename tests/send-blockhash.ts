// 65B: a recent blockhash kept and reused for every transaction sent within 20 seconds, let
// go after a send that never landed or was called stale; the same signed bytes sent twice
// are answered with how the first went. No chain.

import { assert } from "chai";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { BLOCKHASH_KEEP_MS, NeverLanded, dropBlockhash, recentBlockhash, sendRawUntilLanded, sendTiming, sendTx, signatureOf, stamp } from "../daemons/src/send";

function fakeConn(opts: { alreadyProcessed?: boolean } = {}) {
  const calls: string[] = [];
  let n = 0;
  const conn: any = {
    calls,
    async getLatestBlockhash() { calls.push("getLatestBlockhash"); n++; return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1000 + n }; },
    async sendRawTransaction(raw: Buffer) {
      calls.push("sendRawTransaction");
      if (opts.alreadyProcessed) throw new Error("failed to send transaction: Transaction simulation failed: This transaction has already been processed");
      return signatureOf(raw);
    },
    async getSignatureStatuses() { calls.push("getSignatureStatuses"); return { value: [{ confirmationStatus: "confirmed", err: null }] }; },
    async getBlockHeight() { return 0; },
  };
  return conn;
}
const transfer = (from: Keypair) => new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));

describe("sending: a recent blockhash kept and reused (65B)", () => {
  const was = { ...sendTiming };
  before(() => { sendTiming.pollMs = 1; });
  after(() => { Object.assign(sendTiming, was); });

  it("transactions sent within 20 seconds share one blockhash: one lookup, not one each", async () => {
    const conn = fakeConn();
    const me = Keypair.generate();
    for (let i = 0; i < 5; i++) await sendTx(conn, transfer(me), [me]);
    assert.equal(conn.calls.filter((c: string) => c === "getLatestBlockhash").length, 1);
    assert.equal(BLOCKHASH_KEEP_MS, 20_000);
  });

  it("the same message twice (the next period's heartbeat, say) never goes out with the same blockhash - it would be the same transaction", async () => {
    const conn = fakeConn();
    const me = Keypair.generate();
    const to = Keypair.generate().publicKey;
    const same = () => { const t = new Transaction().add(SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: to, lamports: 1 })); t.feePayer = me.publicKey; return t; };
    const a = await stamp(conn, same());
    const b = await stamp(conn, same());
    assert.notEqual(a.blockhash, b.blockhash);
    // A different message still shares the kept one.
    const other = new Transaction().add(SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
    other.feePayer = me.publicKey;
    assert.equal((await stamp(conn, other)).blockhash, b.blockhash);
  });

  it("asking the node again in the same block gives the same blockhash back: a repeated message still waits for a newer one (found by e2e-sim)", async () => {
    const conn = fakeConn();
    const stuck = Keypair.generate().publicKey.toBase58();
    let asked = 0;
    conn.getLatestBlockhash = async () => { asked++; return { blockhash: asked <= 3 ? stuck : Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 2000 }; };
    const me = Keypair.generate();
    const to = Keypair.generate().publicKey;
    const same = () => { const t = new Transaction().add(SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: to, lamports: 1 })); t.feePayer = me.publicKey; return t; };
    const a = await stamp(conn, same());
    const b = await stamp(conn, same());
    assert.equal(a.blockhash, stuck);
    assert.notEqual(b.blockhash, stuck, "not sent again with the blockhash it already went with");
  });

  it("let go after a send that never landed or was called stale - not after a refusal in simulation", async () => {
    const conn = fakeConn();
    const a = await recentBlockhash(conn);
    dropBlockhash(conn, new Error("Transaction simulation failed: custom program error: 0x1771"));
    assert.equal((await recentBlockhash(conn)).blockhash, a.blockhash, "a refusal keeps it");
    dropBlockhash(conn, new NeverLanded("x", 3));
    const b = await recentBlockhash(conn);
    assert.notEqual(b.blockhash, a.blockhash, "never landed: a new one");
    dropBlockhash(conn, new Error("Blockhash not found"));
    assert.notEqual((await recentBlockhash(conn)).blockhash, b.blockhash, "stale: a new one");
  });

  it("the same signed bytes sent again are answered with how the first went, not called a failure", async () => {
    const conn = fakeConn({ alreadyProcessed: true });
    const me = Keypair.generate();
    const tx = transfer(me);
    tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
    tx.feePayer = me.publicKey;
    tx.sign(me);
    const sig = await sendRawUntilLanded(conn, tx.serialize(), 1000);
    assert.equal(sig, signatureOf(tx.serialize()));
    assert.include(conn.calls, "getSignatureStatuses");
  });
});
