// 126E (127A, 127B) the diagnostics after it (128A, 128D), and the wallet batch cap (129A, 129B): every transaction the site builds carries our own compute-unit price,
// so a wallet has no priority fee of its own to add; and the compute limit asked for is
// still there, ahead of the work.
import { assert } from "chai";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { walletWords } from "../app/src/asking";
import { setConfirmEvery, PRIORITY_MICRO_LAMPORTS, WALLET_BATCH_MAX, Ziran, computeBudget, type Signer } from "../client/src";

// Batches confirm in rounds (135A): the checks don't wait 2 s a round.
setConfirmEvery(1);

/** A compute-budget instruction's kind and figure: 2 is the limit, 3 the price. */
function budgetOf(tx: Transaction) {
  return tx.instructions
    .filter((ix) => ix.programId.equals(ComputeBudgetProgram.programId))
    .map((ix) => ({ kind: ix.data[0], value: ix.data[0] === 3 ? Number(ix.data.readBigUInt64LE(1)) : ix.data.readUInt32LE(1) }));
}

describe("our own priority fee (126E)", () => {
  function fakeChain() {
    const c = {
      sent: [] as Transaction[],
      async getLatestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1_150 }; },
      async getBlockHeight() { return 1_000; },
      async sendRawTransaction(b: Buffer) { c.sent.push(Transaction.from(b)); return `sig${c.sent.length}`; },
      async confirmTransaction() { return { value: { err: null } }; },
      async getSignatureStatuses(sigs: string[]) { return { value: sigs.map(() => ({ confirmationStatus: "confirmed", err: null })) }; },
    };
    return c;
  }
  function wallet(): Signer & { signed: Transaction[] } {
    const k = Keypair.generate();
    const w = {
      publicKey: k.publicKey,
      kind: "wallet" as const,
      signed: [] as Transaction[],
      async signAll(txs: Transaction[]) {
        for (const t of txs) { t.partialSign(k); w.signed.push(t); }
        return txs;
      },
    };
    return w;
  }
  const zOn = (chain: unknown) => Object.assign(Object.create(Ziran.prototype), { program: { provider: { connection: chain } } }) as Ziran;
  const item = (to: PublicKey, units?: number) => ({ ixs: [SystemProgram.transfer({ fromPubkey: to, toPubkey: to, lamports: 1 })], units });

  it("a ticket's transaction asks for its compute limit and sets our price, before the work", async () => {
    const chain = fakeChain();
    const w = wallet();
    await zOn(chain).sendBatch(w, [item(w.publicKey, 600_000)]);
    const tx = chain.sent[0];
    assert.deepEqual(budgetOf(tx), [{ kind: 2, value: 600_000 }, { kind: 3, value: PRIORITY_MICRO_LAMPORTS }]);
    assert.isTrue(tx.instructions[2].programId.equals(SystemProgram.programId), "the work comes after the budget");
  });

  it("a transaction with no limit (chores, a seat with nothing to settle) still sets the price", async () => {
    const chain = fakeChain();
    const w = wallet();
    await zOn(chain).sendBatch(w, [item(w.publicKey), item(w.publicKey, 400_000)]);
    assert.deepEqual(budgetOf(chain.sent[0]), [{ kind: 3, value: PRIORITY_MICRO_LAMPORTS }]);
    assert.deepEqual(budgetOf(chain.sent[1]), [{ kind: 2, value: 400_000 }, { kind: 3, value: PRIORITY_MICRO_LAMPORTS }]);
  });

  it("the price is the same one instruction, wherever it's built", () => {
    assert.deepEqual(computeBudget().map((ix) => ix.data.toString("hex")), [
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }).data.toString("hex"),
    ]);
    assert.lengthOf(computeBudget(200_000), 2);
  });

  it("costs a ticket under a thousandth of a cent's worth of SOL: 600 lamports at 600,000 units", () => {
    const lamports = (600_000 * PRIORITY_MICRO_LAMPORTS) / 1_000_000;
    assert.equal(lamports, 600);
    assert.isBelow(lamports, 5_000, "below the base fee itself");
  });
});

describe("our own check before asking a wallet (128A)", () => {
  const zOn = (conn: unknown) => Object.assign(Object.create(Ziran.prototype), { program: { provider: { connection: conn } } }) as Ziran;
  function node(answer: { err: unknown; unitsConsumed?: number; logs?: string[] }) {
    const seen: { tx?: VersionedTransaction; config?: any } = {};
    const conn = {
      async getLatestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }; },
      async simulateTransaction(tx: VersionedTransaction, config: any) { seen.tx = tx; seen.config = config; return { context: { slot: 1 }, value: answer }; },
    };
    return { conn, seen };
  }
  const payer = Keypair.generate().publicKey;
  const item = { ixs: [SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 1 })], units: 600_000 };

  it("runs the transaction as it would be sent - same budget, unsigned, on a fresh block - and reports its compute", async () => {
    const { conn, seen } = node({ err: null, unitsConsumed: 421_350, logs: ["Program log: Instruction: SubmitTicket"] });
    const r = await zOn(conn).simulateItem(payer, item);
    assert.deepEqual(r, { ok: true, units: 421_350, error: null, said: ["Program log: Instruction: SubmitTicket"] });
    assert.isFalse(seen.config.sigVerify, "no signature is needed for the check");
    assert.isTrue(seen.config.replaceRecentBlockhash);
    const keys = seen.tx!.message.staticAccountKeys;
    const progs = seen.tx!.message.compiledInstructions.map((ix) => keys[ix.programIdIndex].toBase58());
    assert.deepEqual(progs, [ComputeBudgetProgram.programId.toBase58(), ComputeBudgetProgram.programId.toBase58(), SystemProgram.programId.toBase58()]);
    assert.isTrue(keys[0].equals(payer), "the miner pays, as when sent");
  });

  it("a failing one says why, with the program's last words", async () => {
    const { conn } = node({ err: { InstructionError: [2, { Custom: 6012 }] }, unitsConsumed: 3_000, logs: ["Program log: AnchorError occurred. Error Code: DrawFull.", "Program B2AN failed: custom program error: 0x177c"] });
    const r = await zOn(conn).simulateItem(payer, item);
    assert.isFalse(r.ok);
    assert.include(r.error!, "6012");
    assert.lengthOf(r.said, 2);
    assert.include(r.said[0], "DrawFull");
  });
});

describe("a wallet's own words (128D)", () => {
  it("names the wallet, its code and its message", () => {
    assert.equal(walletWords("Phantom", { code: 4001, message: "User rejected the request." }), 'Phantom code 4001: "User rejected the request."');
    assert.equal(walletWords("Solflare", new Error("Transaction simulation failed")), 'Solflare: "Transaction simulation failed"');
    assert.equal(walletWords("Backpack", undefined), 'Backpack: "no message"');
  });
});

describe("never more than eight to an approval (129A, 129B)", () => {
  function fakeChain() {
    const c = {
      sent: 0,
      async getLatestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1_150 }; },
      async getBlockHeight() { return 1_000; },
      async sendRawTransaction() { c.sent++; return `sig${c.sent}`; },
      async confirmTransaction() { return { value: { err: null } }; },
      async getSignatureStatuses(sigs: string[]) { return { value: sigs.map(() => ({ confirmationStatus: "confirmed", err: null })) }; },
    };
    return c;
  }
  function signer(kind: "wallet" | "key", refuseAt = -1): Signer & { approvals: number[] } {
    const k = Keypair.generate();
    const s = {
      publicKey: k.publicKey,
      kind,
      approvals: [] as number[],
      async signAll(txs: Transaction[]) {
        if (s.approvals.length === refuseAt) throw new Error("You declined it in your wallet. Nothing was sent.");
        s.approvals.push(txs.length);
        for (const t of txs) t.partialSign(k);
        return txs;
      },
    };
    return s;
  }
  const zOn = (chain: unknown) => Object.assign(Object.create(Ziran.prototype), { program: { provider: { connection: chain } } }) as Ziran;
  const items = (to: PublicKey, n: number) => Array.from({ length: n }, (_, i) => ({ ixs: [SystemProgram.transfer({ fromPubkey: to, toPubkey: to, lamports: i + 1 })] }));

  it("the cap is eight, under Solflare's ten", () => assert.equal(WALLET_BATCH_MAX, 8));

  it("twenty for a real wallet go as approvals of 8, 8 and 4, the results in order", async () => {
    const chain = fakeChain();
    const w = signer("wallet");
    const r = await zOn(chain).sendBatch(w, items(w.publicKey, 20));
    assert.deepEqual(w.approvals, [8, 8, 4]);
    assert.lengthOf(r, 20);
    assert.deepEqual(r.map((x) => (x.ok ? x.signature : "x")), Array.from({ length: 20 }, (_, i) => `sig${i + 1}`));
  });

  it("eight or fewer is one approval, as before; a key in the page signs any number at once", async () => {
    const w = signer("wallet");
    await zOn(fakeChain()).sendBatch(w, items(w.publicKey, 8));
    assert.deepEqual(w.approvals, [8]);
    const k = signer("key");
    await zOn(fakeChain()).sendBatch(k, items(k.publicKey, 20));
    assert.deepEqual(k.approvals, [20]);
  });

  it("a later approval declined: the ones sent stand, the rest carry the refusal", async () => {
    const chain = fakeChain();
    const w = signer("wallet", 1);
    const r = await zOn(chain).sendBatch(w, items(w.publicKey, 20));
    assert.deepEqual(w.approvals, [8]);
    assert.equal(chain.sent, 8);
    assert.deepEqual(r.map((x) => x.ok), [...Array(8).fill(true), ...Array(12).fill(false)]);
    assert.include(String((r[8] as any).error.message), "declined");
  });

  it("the first approval declined is thrown, as before, so the page's back-off sees it", async () => {
    const w = signer("wallet", 0);
    let threw: unknown = null;
    try { await zOn(fakeChain()).sendBatch(w, items(w.publicKey, 20)); } catch (e) { threw = e; }
    assert.include(String((threw as Error)?.message), "declined");
  });
});
