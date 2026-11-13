// 126E (127A, 127B): every transaction the site builds carries our own compute-unit price,
// so a wallet has no priority fee of its own to add; and the compute limit asked for is
// still there, ahead of the work.
import { assert } from "chai";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { PRIORITY_MICRO_LAMPORTS, Ziran, computeBudget, type Signer } from "../client/src";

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
