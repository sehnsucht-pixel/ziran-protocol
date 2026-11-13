// The site's side of 120: when a wallet may be asked again (120B), a slow approval built
// again on a fresh block (120C), the slice the Community page reads (120D), and the helper's
// check that a holder's ZIRAN account is a live token account (120A).
import { assert } from "chai";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Asking, DECLINED_QUIET_MS, FIRST_WAIT_MS, MOST_WAIT_MS, isBusy, isDeclined } from "../app/src/asking";
import { setConfirmEvery, RECORD_NUMBER_OFFSET, RECORD_TOTALS_OFFSET, STALE_MARGIN_BLOCKS, Ziran, decodeTotals, isTokenAccount, type Signer } from "../client/src";

// Batches confirm in rounds (135A): the checks don't wait 2 s a round.
setConfirmEvery(1);

describe("when the site may ask a wallet again (120B)", () => {
  it("waits a minute after a failure, then two, four... at most ten", () => {
    let t = 0;
    const a = new Asking(true, () => t);
    assert.isTrue(a.may("mint"));
    a.failed("mint");
    assert.isFalse(a.may("mint"));
    assert.isTrue(a.may("tickets"), "other work isn't held up");
    t += FIRST_WAIT_MS;
    assert.isTrue(a.may("mint"));
    a.failed("mint");
    t += FIRST_WAIT_MS;
    assert.isFalse(a.may("mint"), "the second wait is two minutes");
    t += FIRST_WAIT_MS;
    assert.isTrue(a.may("mint"));
    for (let i = 0; i < 10; i++) a.failed("mint");
    t += MOST_WAIT_MS - 1;
    assert.isFalse(a.may("mint"));
    t += 1;
    assert.isTrue(a.may("mint"), "never more than ten minutes");
    a.ok("mint");
    a.failed("mint");
    t += FIRST_WAIT_MS;
    assert.isTrue(a.may("mint"), "a success starts the waits over");
  });

  it("a decline quiets everything for a minute; an open draw that failed isn't asked again every pass", () => {
    let t = 0;
    const a = new Asking(true, () => t);
    a.threw("open draw", new Error("You declined it in your wallet. Nothing was sent."));
    for (const w of ["seat #1", "tickets", "mint", "refund", "open draw"]) assert.isFalse(a.may(w), w);
    t += DECLINED_QUIET_MS;
    assert.isTrue(a.may("seat #1"));
    a.threw("open draw", new Error("insufficient funds for rent"));
    assert.isFalse(a.may("open draw"));
    assert.isTrue(a.may("seat #1"), "a refusal holds up only its own work");
    assert.isTrue(isDeclined(new Error("You declined it in your wallet.")));
    assert.isFalse(isDeclined(new Error("Blockhash not found")));
  });

  it("while an approval is open nothing else asks, and being refused for that isn't a failure (120M)", () => {
    let t = 0, open = true;
    const a = new Asking(true, () => t, () => open);
    assert.isFalse(a.may("seat #1"), "waits while the ticket approval is open");
    open = false;
    assert.isTrue(a.may("seat #1"), "asks the moment it closes");
    a.threw("seat #1", new Error("Another approval is already open in your wallet - nothing more is asked until it's done."));
    assert.isTrue(a.may("seat #1"), "no minute's wait for that");
    assert.isTrue(isBusy(new Error("Another approval is already open in your wallet")));
    assert.isFalse(isBusy(new Error("You declined it in your wallet.")));
  });

  it("a key in the page asks nobody, so it never waits", () => {
    const a = new Asking(false, () => 0);
    a.failed("mint");
    a.declined();
    assert.isTrue(a.may("mint"));
  });
});

describe("a slow approval is built again on a fresh block (120C)", () => {
  /** A stand-in chain: block heights and hashes on demand, transactions taken and confirmed. */
  function fakeChain() {
    const c = {
      height: 1_000,
      hashes: 0,
      sent: [] as Transaction[],
      async getLatestBlockhash() { c.hashes++; return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: c.height + 150 }; },
      async getBlockHeight() { return c.height; },
      async sendRawTransaction(b: Buffer) { c.sent.push(Transaction.from(b)); return `sig${c.sent.length}`; },
      async confirmTransaction() { return { value: { err: null } }; },
      async getSignatureStatuses(sigs: string[]) { return { value: sigs.map(() => ({ confirmationStatus: "confirmed", err: null })) }; },
    };
    return c;
  }
  function wallet(chain: ReturnType<typeof fakeChain>, takes: number): Signer & { asked: number } {
    const k = Keypair.generate();
    const w = {
      publicKey: k.publicKey,
      kind: "wallet" as const,
      asked: 0,
      async signAll(txs: Transaction[]) {
        w.asked++;
        chain.height += takes; // the owner takes this many blocks to approve
        for (const t of txs) t.partialSign(k);
        return txs;
      },
    };
    return w;
  }
  const zOn = (chain: unknown) => Object.assign(Object.create(Ziran.prototype), { program: { provider: { connection: chain } } }) as Ziran;
  const item = (to: PublicKey) => ({ ixs: [SystemProgram.transfer({ fromPubkey: to, toPubkey: to, lamports: 1 })] });

  it("an approval in good time is sent as it is, asked once", async () => {
    const chain = fakeChain();
    const w = wallet(chain, 20);
    const r = await zOn(chain).sendBatch(w, [item(w.publicKey), item(w.publicKey)]);
    assert.deepEqual(r.map((x) => x.ok), [true, true]);
    assert.equal(w.asked, 1);
    assert.equal(chain.hashes, 1);
  });

  it("one that took longer than its block allows is built again and asked once more", async () => {
    const chain = fakeChain();
    const w = wallet(chain, 150 - STALE_MARGIN_BLOCKS + 1);
    let told = 0;
    const r = await zOn(chain).sendBatch(w, [item(w.publicKey)], { onStale: () => told++ });
    assert.deepEqual(r.map((x) => x.ok), [true]);
    assert.equal(w.asked, 2, "asked once more, not again and again");
    assert.equal(told, 1);
    assert.equal(chain.hashes, 2, "on a fresh block");
    assert.equal(chain.sent.length, 1, "only the fresh one is sent");
  });
});

describe("the Community page's slice of each NFT record (120D)", () => {
  it("reads the number, chapter and lifetime totals where the program keeps them", () => {
    // Offsets checked against the program's own encoding of a record (252 bytes).
    assert.equal(RECORD_NUMBER_OFFSET, 40);
    assert.equal(RECORD_TOTALS_OFFSET, 208);
    const d = Buffer.alloc(RECORD_TOTALS_OFFSET + 28 - RECORD_NUMBER_OFFSET);
    d.writeUInt32LE(4321, 0);
    d[4] = 17;
    const t = RECORD_TOTALS_OFFSET - RECORD_NUMBER_OFFSET;
    d.writeBigUInt64LE(123_456_789_012n, t);
    d.writeUInt32LE(11, t + 8);
    d.writeBigUInt64LE(550n, t + 12);
    d.writeUInt32LE(9, t + 20);
    d.writeUInt32LE(1, t + 24);
    assert.deepEqual(decodeTotals(d), { number: 4321, chapter: 17, paid: 123_456_789_012n, seats: 11, proofs: 550, hashWins: 9, lotteryWins: 1 });
  });
});

describe("a holder's ZIRAN account, as the helpers check it (120A)", () => {
  it("is a live token account - not an address someone only sent SOL to", () => {
    assert.isTrue(isTokenAccount({ owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(165) }));
    assert.isFalse(isTokenAccount({ owner: SystemProgram.programId, data: Buffer.alloc(0) }), "SOL sent to the address");
    assert.isFalse(isTokenAccount({ owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(82) }), "a mint, not an account");
    assert.isFalse(isTokenAccount(null));
  });
});
