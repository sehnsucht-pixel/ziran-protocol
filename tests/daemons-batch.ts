// Batch voting (piece 4, decisions XXXXXXXX-ZZZZZZZZ): how many facts fit in one of a
// keeper's transactions, measured on the real instructions against Solana's 1,232-byte
// limit - and that the keeper's packing fills each transaction and no further. No chain needed.

import * as anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { assert } from "chai";
import { MOST, PAY_ALLOWANCE, TX_LIMIT, VOTE_ALLOWANCE, fitBatches, reportsFirst, txSize } from "../daemons/src/batch";
import { connect, pdas } from "../daemons/src/chain";

describe("daemons: reward payments - several to a transaction (65C)", () => {
  const me = Keypair.generate();
  const { programs: p } = connect(me);
  const a = pdas(p);
  const W = 7;
  const payIx = () => {
    const wallet = Keypair.generate().publicKey;
    return p.mining.methods.distributeReward().accounts({
      payer: me.publicKey, config: a.config, window: a.window(W), participation: a.participation(W, wallet),
      rentPayer: a.depositFloat, wallet, walletZiran: a.ziranAccountOf(wallet), ziranMint: a.ziranMint,
      treasuryZiran: a.treasuryZiran, mintAuthority: a.mintAuthority, tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
      treasury: a.treasury, treasuryNotifier: a.treasuryNotifier, treasuryProgram: p.treasury.programId,
      worker: me.publicKey, work: a.keeperWork(me.publicKey),
    }).instruction();
  };
  it("payments to different wallets, with their computing allowance: how many fit, and the keeper packs to it", async () => {
    let n = 0;
    while (txSize([PAY_ALLOWANCE, ...(await Promise.all(Array.from({ length: n + 1 }, payIx)))], me.publicKey) <= TX_LIMIT) n++;
    console.log(`      payments in one transaction: ${n}`);
    assert.isAtLeast(n, 3, "several to a transaction");
    assert.isAtMost(n, MOST.payments, "the most tried is no fewer than fit");
    const items = Array.from({ length: 10 }, (_, k) => k);
    const ixs = await Promise.all(items.map(payIx));
    const groups = await fitBatches(items, MOST.payments, me.publicKey, async (g) => [PAY_ALLOWANCE, ...g.map((k) => ixs[k])]);
    assert.deepEqual(groups.map((g) => g.length).slice(0, 2), [n, n].slice(0, Math.min(2, groups.length)));
  });
});

describe("daemons: batch voting - what fits in a transaction (XXXXXXXX-ZZZZZZZZ)", () => {
  const me = Keypair.generate();
  const { programs: p } = connect(me);
  const a = pdas(p);
  const W = 7; // a window index
  const key = () => Keypair.generate().publicKey;
  const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });

  /** A vote on `reports` first reports and `agrees` agreeing votes, every fact from a different wallet. */
  const voteIx = (reports: number, agrees: number): Promise<TransactionInstruction> =>
    p.mining.methods
      .submitFacts(new anchor.BN(W), Array.from({ length: reports }, () => ({ txSignature: Array.from(Buffer.alloc(64, 1)), landingSlot: new anchor.BN(123_456_789) })))
      .accounts({
        payer: me.publicKey, keeper: me.publicKey, keeperOperator: a.keeperOperator(me.publicKey), config: a.config, window: a.window(W),
        treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook, treasuryProgram: p.treasury.programId,
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(Array.from({ length: (reports + agrees) * 3 }, () => writable(key())))
      .instruction();
  /** As the keeper sends the steps anyone may run: signed as the worker, so they count (17A). */
  const worker = { worker: me.publicKey, work: a.keeperWork(me.publicKey) };
  const resolveIx = (n: number) =>
    p.mining.methods.resolveOutcomes(new anchor.BN(W)).accounts({ ...worker, window: a.window(W) }).remainingAccounts(Array.from({ length: n * 2 }, () => writable(key()))).instruction();
  /** Closings: every fact's rent payer is the float (the usual case), or all different payers. */
  const closeIx = (n: number, samePayer: boolean) =>
    p.mining.methods.closeFacts(new anchor.BN(W)).accounts({ ...worker, window: a.window(W) })
      .remainingAccounts(Array.from({ length: n }, () => [writable(key()), writable(samePayer ? a.depositFloat : key())]).flat()).instruction();
  /** Votes go out with their computing allowance (as the keeper sends them). */
  const mostVotes = async (build: (n: number) => Promise<TransactionInstruction>) => {
    let n = 0;
    while (txSize([VOTE_ALLOWANCE, await build(n + 1)], me.publicKey) <= TX_LIMIT) n++;
    return n;
  };
  const most = async (build: (n: number) => Promise<TransactionInstruction>) => {
    let n = 0;
    while (txSize([await build(n + 1)], me.publicKey) <= TX_LIMIT) n++;
    return n;
  };

  it("one transaction carries 4 first reports, or 7 agreeing votes; 14 outcomes; 27 closings refunding the float", async () => {
    const fits = {
      reports: await mostVotes((n) => voteIx(n, 0)),
      agrees: await mostVotes((n) => voteIx(0, n)),
      outcomes: await most(resolveIx),
      closingsToFloat: await most((n) => closeIx(n, true)),
      closingsToKeepers: await most((n) => closeIx(n, false)),
    };
    console.log(`      fits in one transaction: ${JSON.stringify(fits)}`);
    assert.deepEqual(fits, EXPECTED);
    // Votes are packed up to the size limit; outcomes and closings stop short of it (they
    // stay well inside a transaction's computing allowance).
    assert.isAtLeast(MOST.votes, fits.agrees);
    assert.isAtMost(MOST.outcomes, fits.outcomes);
    assert.isAtMost(MOST.closings, fits.closingsToFloat);
  });

  it("the keeper's packing fills each transaction, keeps every fact once and in order, first reports ahead", async () => {
    // 6 first reports and 9 agreeing votes waiting.
    const ballots = Array.from({ length: 15 }, (_, k) => ({ id: k, report: k % 5 < 2 ? {} : null }));
    const ordered = reportsFirst(ballots);
    assert.deepEqual(ordered.map((b) => b.id), [0, 1, 5, 6, 10, 11, 2, 3, 4, 7, 8, 9, 12, 13, 14]);
    const build = async (g: typeof ballots) => [VOTE_ALLOWANCE, await voteIx(g.filter((b) => b.report).length, g.filter((b) => !b.report).length)];
    const groups = await fitBatches(ordered, MOST.votes, me.publicKey, build);
    assert.deepEqual(groups.flat().map((b) => b.id), ordered.map((b) => b.id), "every fact once, in order");
    for (const g of groups) assert.isAtMost(txSize(await build(g), me.publicKey), TX_LIMIT);
    // Each group but the last is full: one more fact wouldn't have fitted.
    for (let k = 0; k + 1 < groups.length; k++) {
      const more = [...groups[k], groups[k + 1][0]];
      assert.isTrue(more.length > MOST.votes || txSize(await build(more), me.publicKey) > TX_LIMIT, `group ${k} could have taken one more`);
    }
    assert.isBelow(groups.length, 15 / 3, "15 votes in far fewer than 15 transactions");
    console.log(`      15 votes (6 first reports, 9 agreeing) went out as ${groups.length} transactions of ${groups.map((g) => g.length).join(", ")}`);
  });

  it("a transaction that can't be built at all counts as too big; one fact alone is still sent", async () => {
    assert.equal(txSize([await resolveIx(200)], me.publicKey), Infinity);
    const groups = await fitBatches([1, 2, 3], 5, me.publicKey, async (g) => [await resolveIx(g.length * 100)]);
    assert.deepEqual(groups, [[1], [2], [3]]);
  });
});

// With the keeper's work record riding along (17A): the votes fit as before; the room
// for outcomes and closings is one less, and still above what the keeper sends (MOST).
const EXPECTED = { reports: 4, agrees: 7, outcomes: 14, closingsToFloat: 27, closingsToKeepers: 14 };
