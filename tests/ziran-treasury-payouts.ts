// Integration tests for daily operator payouts (ARCHITECTURE.md §1.16, step 4c-ii-a).
// Run with the rest:  anchor test -- --features test-timing
//
// Runs after the pools tests (file order): by then the keeper and indexer fee pools hold SOL, USDC
// and ZIRAN from the pools' collected fees. Test builds use 8-second heartbeat
// periods, so a payout day (8 periods) is 64 seconds and the roll call 12 seconds.
//
// One real payout day, end to end:
//   keeper A present all 8 periods, keeper B joins mid-day (present 5 of 8),
//   keeper C present all 8 but unstakes before being paid, keeper D never sends a
//   heartbeat; indexer I present all 8.
// A and B are paid 8/21 and 5/21 of the keepers' set-aside (C's 8/21 stays in the
// pool); I gets the indexers' whole set-aside. Every amount re-derived off-chain.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { assert } from "chai";
import { coldOf } from "./cold-keys";
import { shared, seasoning } from "./shared";
import { PAY_ALLOWANCE } from "../daemons/src/cranks";

async function expectAnchorError(fn: () => Promise<unknown>, code: string) {
  try {
    await fn();
  } catch (err: any) {
    const got = err?.error?.errorCode?.code ?? String(err);
    assert.include(got, code, `expected ${code}, got: ${String(err)}`);
    return;
  }
  assert.fail(`expected ${code}, but the transaction succeeded`);
}

const PERIOD = 8; // seconds per heartbeat period in test builds
const DAY_PERIODS = 8;
const ROLL_CALL = 12;
const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
const ASSOCIATED_TOKEN_PROGRAM_ID = anchor.utils.token.ASSOCIATED_PROGRAM_ID;
const big = (x: any): bigint => BigInt(x.toString());
const le = (n: number | bigint, bytes: number) => {
  const b = Buffer.alloc(bytes);
  if (bytes === 1) b.writeUInt8(Number(n)); else b.writeBigInt64LE(BigInt(n));
  return b;
};

describe("ziran-treasury: daily operator payouts (step 4c-ii-a)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;
  const treasury: any = anchor.workspace.ZiranTreasury;
  const keeperProg: any = anchor.workspace.ZiranKeeper;
  const indexerProg: any = anchor.workspace.ZiranIndexer;
  const miningId: PublicKey = (anchor.workspace.ZiranMining as any).programId;

  const tpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, treasury.programId)[0];
  const treasuryState = tpda(Buffer.from("treasury"));
  const ziranMint = PublicKey.findProgramAddressSync([Buffer.from("ziran_mint")], miningId)[0];
  let usdcMint: PublicKey;
  const opPda = (prog: any, kp: Keypair) => PublicKey.findProgramAddressSync([Buffer.from("operator"), kp.publicKey.toBuffer()], prog.programId)[0];
  const registryOf = (prog: any) => PublicKey.findProgramAddressSync([Buffer.from("registry")], prog.programId)[0];
  const keeperList = PublicKey.findProgramAddressSync([Buffer.from("keeper_list")], keeperProg.programId)[0];
  const payoutDay = (role: number, day: bigint) => tpda(Buffer.from("payout_day"), le(role, 1), le(day, 8));
  const entryOf = (pd: PublicKey, kp: Keypair) => tpda(Buffer.from("payout_entry"), pd.toBuffer(), kp.publicKey.toBuffer());
  const pools = (role: number) => {
    const seed = Buffer.from(role === 0 ? "keeper_pool" : "indexer_pool");
    return { poolSol: tpda(seed, NATIVE_MINT.toBuffer()), poolUsdc: tpda(seed, usdcMint.toBuffer()), poolZiran: tpda(seed, ziranMint.toBuffer()) };
  };
  const ata = (mint: PublicKey, owner: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner });
  const balance = async (a: PublicKey) => {
    const info = await conn.getAccountInfo(a, "processed");
    return info ? BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount) : BigInt(0);
  };
  const balances = async (role: number) => {
    const p = pools(role);
    return [await balance(p.poolSol), await balance(p.poolUsdc), await balance(p.poolZiran)];
  };

  async function chainTime(): Promise<number> {
    const t = await conn.getBlockTime(await conn.getSlot("processed"));
    if (t === null) throw new Error("no block time");
    return t;
  }
  async function waitForTime(ts: number) {
    while ((await chainTime()) < ts) await new Promise((r) => setTimeout(r, 250));
  }
  async function fund(kps: Keypair[], sol: number) {
    const tx = new Transaction();
    for (const k of kps) tx.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: k.publicKey, lamports: sol * LAMPORTS_PER_SOL }));
    await sendAndConfirmTransaction(conn, tx, [payer], { commitment: "processed" });
  }

  const A = Keypair.generate(), B = Keypair.generate(), C = Keypair.generate(), D = Keypair.generate();
  const I = Keypair.generate();
  /** A second indexer: heartbeats like I, but no keeper ever marks it reached (13M). */
  const J = Keypair.generate();
  /** A keeper that registers in the day's last period: still seasoning at the roll call (28B). */
  const E = Keypair.generate();
  /** Has the keepers on duty mark an indexer reached this period (tests/shared.ts). */
  const reached = (kp: Keypair) => {
    if (!shared.markReached) throw new Error("tests/ziran-mining.ts must run first: it has the keepers on duty who mark an indexer reached");
    return shared.markReached(kp.publicKey);
  };

  const registerKeeper = (kp: Keypair) =>
    keeperProg.methods.register(new BN(1 * LAMPORTS_PER_SOL), coldOf(kp).publicKey).accounts({
      authority: kp.publicKey, registry: registryOf(keeperProg), keeperList, operator: opPda(keeperProg, kp), systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const registerIndexer = (kp: Keypair) =>
    indexerProg.methods.register(new BN(0.5 * LAMPORTS_PER_SOL), coldOf(kp).publicKey).accounts({
      authority: kp.publicKey, registry: registryOf(indexerProg), operator: opPda(indexerProg, kp), systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const heartbeat = (prog: any, kp: Keypair) =>
    prog.methods.heartbeat().accounts({ authority: kp.publicKey, operator: opPda(prog, kp) }).signers([kp]).rpc();

  const open = (role: number, day: bigint) =>
    treasury.methods.openPayoutDay(role, new BN(day.toString())).accounts({
      payer: payer.publicKey, treasury: treasuryState, payoutDay: payoutDay(role, day), ...pools(role), systemProgram: SystemProgram.programId,
    }).rpc();
  const rollCall = (role: number, day: bigint, kp: Keypair) => {
    const pd = payoutDay(role, day);
    return treasury.methods.rollCall(role, new BN(day.toString())).accounts({
      payer: payer.publicKey, treasury: treasuryState, payoutDay: pd, operatorAuthority: kp.publicKey,
      operator: opPda(role === 0 ? keeperProg : indexerProg, kp), entry: entryOf(pd, kp),
      work: PublicKey.findProgramAddressSync([Buffer.from("work"), kp.publicKey.toBuffer()], miningId)[0], chores: choreTally(kp),
      systemProgram: SystemProgram.programId,
    }).rpc();
  };
  // Every chore counts (32B): a keeper's chore tally in the treasury, and a transaction
  // the keeper signs and pays for itself, as its software does.
  const choreTally = (kp: Keypair) => tpda(Buffer.from("chores"), kp.publicKey.toBuffer());
  const countIx = (kp: Keypair) =>
    treasury.methods.countChore().accounts({ keeper: kp.publicKey, tally: choreTally(kp), instructions: SYSVAR_INSTRUCTIONS_PUBKEY }).instruction();
  const seasonIx = (kp: Keypair) =>
    keeperProg.methods.season().accounts({ payer: kp.publicKey, registry: registryOf(keeperProg), keeperList, operator: opPda(keeperProg, kp), systemProgram: SystemProgram.programId }).instruction();
  const sendAs = async (kp: Keypair, ixs: TransactionInstruction[]) => {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = kp.publicKey;
    try {
      return await sendAndConfirmTransaction(conn, tx, [kp], { commitment: "processed" });
    } catch (e: any) {
      throw anchor.AnchorError.parse(e.logs ?? e.transactionLogs ?? []) ?? e;
    }
  };
  // Pay goes to the operator's cold key (decision JJJJJ); `payee` overrides it to
  // check that nobody else can be paid.
  const pay = (role: number, day: bigint, kp: Keypair, payee: Keypair = coldOf(kp), operator?: PublicKey) => {
    const pd = payoutDay(role, day);
    return treasury.methods.payOperator(role, new BN(day.toString())).accounts({
      payer: payer.publicKey, treasury: treasuryState, authority: tpda(Buffer.from("authority")), payoutDay: pd,
      entry: entryOf(pd, kp), rentPayer: payer.publicKey, operator: operator ?? opPda(role === 0 ? keeperProg : indexerProg, kp),
      payee: payee.publicKey, signingKey: kp.publicKey, unwrap: tpda(Buffer.from("unwrap"), entryOf(pd, kp).toBuffer()),
      ...pools(role), nativeMint: NATIVE_MINT, usdcMint, ziranMint,
      destSol: ata(NATIVE_MINT, payee.publicKey), destUsdc: ata(usdcMint, payee.publicKey), destZiran: ata(ziranMint, payee.publicKey),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).preInstructions([PAY_ALLOWANCE]).rpc(); // as the keeper's software sends it (room to make the payee's accounts)
  };
  const close = (role: number, day: bigint) =>
    treasury.methods.closePayoutDay(role, new BN(day.toString())).accounts({
      treasury: treasuryState, payoutDay: payoutDay(role, day), opener: payer.publicKey,
    }).rpc();
  async function unstakeKeeper(kp: Keypair) {
    const info = await conn.getAccountInfo(keeperList, "processed");
    const count = (await keeperProg.account.keeperList.fetch(keeperList, "processed")).count;
    const last = new PublicKey(info!.data.subarray(16 + 32 * (count - 1), 48 + 32 * (count - 1)));
    const moved = last.equals(kp.publicKey) ? null : PublicKey.findProgramAddressSync([Buffer.from("operator"), last.toBuffer()], keeperProg.programId)[0];
    return keeperProg.methods.beginUnstake().accounts({
      withdrawAuthority: coldOf(kp).publicKey, registry: registryOf(keeperProg), operator: opPda(keeperProg, kp), keeperList, movedOperator: moved,
    }).signers([coldOf(kp)]).rpc();
  }

  let day: bigint;
  let keeperPool0: bigint[], indexerPool0: bigint[];

  it("a payout day: operators send heartbeats through 8 periods (B joins mid-day, D never shows up)", async () => {
    usdcMint = (await treasury.account.treasury.fetch(treasuryState, "processed")).usdcMint;
    const t0 = await treasury.account.treasury.fetch(treasuryState, "processed");
    assert.deepEqual(t0.keeperCommitted.map(String), ["0", "0", "0"]);
    await fund([A, B, C, D, E, I, J], 7);

    // Start in the last period of a day, so the next day is observed whole.
    let now = await chainTime();
    let p = Math.floor(now / PERIOD);
    if (p % DAY_PERIODS !== DAY_PERIODS - 1 || now % PERIOD > 3) {
      const target = (Math.floor(p / DAY_PERIODS) * DAY_PERIODS + DAY_PERIODS - 1) + (p % DAY_PERIODS === DAY_PERIODS - 1 ? DAY_PERIODS : 0);
      await waitForTime(target * PERIOD);
      p = target;
    }
    await Promise.all([registerKeeper(A), registerKeeper(C), registerKeeper(D), registerIndexer(I), registerIndexer(J)]);
    // I is reached by the keepers on duty in every period; J heartbeats just as often,
    // but no keeper ever marks it - an indexer nobody can read (13M).
    await Promise.all([heartbeat(keeperProg, A), heartbeat(keeperProg, C), heartbeat(indexerProg, I), heartbeat(indexerProg, J), reached(I)]);
    day = BigInt(Math.floor(p / DAY_PERIODS) + 1);

    for (let k = 0; k < DAY_PERIODS; k++) {
      await waitForTime((Number(day) * DAY_PERIODS + k) * PERIOD);
      const beats = [heartbeat(keeperProg, A), heartbeat(keeperProg, C), heartbeat(indexerProg, I), heartbeat(indexerProg, J), reached(I)];
      if (k === 3) await registerKeeper(B);
      if (k >= 3) beats.push(heartbeat(keeperProg, B));
      // E registers in the day's last period: present, but still seasoning at the roll call.
      if (k === DAY_PERIODS - 1) {
        await registerKeeper(E);
        beats.push(heartbeat(keeperProg, E));
      }
      await Promise.all(beats);
      // A and C registered more than 24 seconds ago (14 days in production) and have
      // sent every heartbeat: they go onto the duty list (28B). Pay follows duty.
      if (k === 4) {
        // Every chore counts (32B). A opens its chore tally; only a keeper can.
        const stranger = Keypair.generate();
        await fund([stranger], 1);
        const openTally = (kp: Keypair) => treasury.methods.openChoreTally().accounts({
          keeper: kp.publicKey, keeperOperator: opPda(keeperProg, kp), tally: choreTally(kp), systemProgram: SystemProgram.programId,
        }).signers([kp]).rpc();
        await expectAnchorError(() => openTally(stranger), "NotEligible");
        await openTally(A);
        // A count stands only beside a chore: not alone, not beside a heartbeat (which
        // is counted by presence already), and only once in a transaction.
        await expectAnchorError(async () => sendAs(A, [await countIx(A)]), "NoChoreToCount");
        const beatIx = await keeperProg.methods.heartbeat().accounts({ authority: A.publicKey, operator: opPda(keeperProg, A) }).instruction();
        await expectAnchorError(async () => sendAs(A, [beatIx, await countIx(A)]), "NoChoreToCount");
        // (the second count differs by one harmless extra account, or the two would be
        // the same instruction twice - which the chain itself would also run twice)
        const again = await countIx(A);
        again.keys.push({ pubkey: SystemProgram.programId, isSigner: false, isWritable: false });
        await expectAnchorError(async () => sendAs(A, [await seasonIx(A), await countIx(A), again]), "ChoreCountedTwice");
        // A puts ITSELF on the duty list (anyone may run `season`) and counts that chore.
        const key0 = await conn.getBalance(A.publicKey, "processed");
        await sendAs(A, [await seasonIx(A), await countIx(A)]);
        const t1 = await treasury.account.choreTally.fetch(choreTally(A), "processed");
        assert.deepEqual([big(t1.day), t1.now, t1.prev], [day, 1, 0], "one transaction of chores counted, in this payout day");
        assert.isBelow(await conn.getBalance(A.publicKey, "processed"), key0, "paid for by A's signing key");
        // The same chore again has nothing to do (A is on the list): it fails, and the count with it.
        await expectAnchorError(async () => sendAs(A, [await seasonIx(A), await countIx(A)]), "AlreadySeasoned");
        assert.equal((await treasury.account.choreTally.fetch(choreTally(A), "processed")).now, 1);
        // The tally stays open while A is a keeper.
        await expectAnchorError(() => treasury.methods.closeChoreTally().accounts({ keeper: A.publicKey, keeperOperator: opPda(keeperProg, A), tally: choreTally(A) }).signers([A]).rpc(), "StillAKeeper");
        await seasoning(keeperProg).seasonAll([C]);
      }
    }
    const a = await keeperProg.account.keeperOperator.fetch(opPda(keeperProg, A), "processed");
    assert.equal(big(a.lastHeartbeatPeriod), day * BigInt(DAY_PERIODS) + BigInt(7), "heartbeats landed in the day's periods");
  });

  it("after the day: open it (80% of each pool set aside), roll call, then pay by periods present", async () => {
    await waitForTime((Number(day) + 1) * DAY_PERIODS * PERIOD);
    keeperPool0 = await balances(0);
    indexerPool0 = await balances(1);
    assert.isTrue(keeperPool0[0] > BigInt(0), "fees reached the keeper pool (as SOL)");
    assert.equal(keeperPool0[2], BigInt(0), "and no ZIRAN: operators are paid in SOL/USDC only (25D)");

    // Only the day that just ended can be opened.
    await expectAnchorError(() => open(0, day - BigInt(1)), "NotPayoutDay");
    await open(0, day);
    await open(1, day);
    const pd = await treasury.account.payoutDay.fetch(payoutDay(0, day), "processed");
    const want = keeperPool0.map((b) => (b * BigInt(80)) / BigInt(100));
    assert.deepEqual(pd.available.map(String), want.map(String), "80% set aside; 20% rolls on");
    assert.deepEqual((await treasury.account.treasury.fetch(treasuryState, "processed")).keeperCommitted.map(String), want.map(String));

    // Roll call: A 8/8, B 5/8 (joined at period 3), C 8/8; D has no uptime at all.
    // B has served its seasoning by now too. E, which registered in the day's last
    // period, hasn't: it was present, but a keeper still seasoning isn't paid (28B).
    await seasoning(keeperProg).seasonAll([B]);
    await expectAnchorError(() => rollCall(0, day, E), "NotSeasoned");
    await rollCall(0, day, A);
    await rollCall(0, day, B);
    await rollCall(0, day, C);
    await expectAnchorError(() => rollCall(0, day, D), "NotEligible");
    await rollCall(1, day, I);
    // J sent every heartbeat I did - 100% by heartbeats alone - but was never reached by
    // the keepers on duty: it is not present for pay (13M).
    const [iRec, jRec] = await Promise.all([I, J].map((k) => indexerProg.account.indexerOperator.fetch(opPda(indexerProg, k), "processed")));
    assert.equal(big(jRec.lastHeartbeatPeriod), big(iRec.lastHeartbeatPeriod));
    assert.equal(jRec.presenceBits.toString(), iRec.presenceBits.toString(), "the same heartbeats");
    assert.isTrue(jRec.reachedBits.isZero() && !iRec.reachedBits.isZero());
    await expectAnchorError(() => rollCall(1, day, J), "NotEligible");
    const weights = await Promise.all([A, B, C].map(async (k) => (await treasury.account.payoutEntry.fetch(entryOf(payoutDay(0, day), k), "processed")).weight));
    assert.deepEqual(weights, [8, 5, 8]);
    assert.equal((await treasury.account.payoutDay.fetch(payoutDay(0, day), "processed")).totalWeight, 21);
    // Counted work (17A, 32B): none of these keepers has a work record in ziran-mining, so
    // B's and C's counted transactions are their periods' heartbeats; A's are its 8
    // heartbeats and the one chore transaction in its chore tally. The day was opened
    // with the refund at its launch value.
    const works = await Promise.all([A, B, C].map(async (k) => (await treasury.account.payoutEntry.fetch(entryOf(payoutDay(0, day), k), "processed")).work));
    assert.deepEqual(works, [9, 5, 8]);
    const rolled = await treasury.account.payoutDay.fetch(payoutDay(0, day), "processed");
    assert.equal(rolled.workTotal.toString(), "22");
    assert.equal(rolled.refundLamports.toString(), "5000");
    assert.equal((await treasury.account.treasury.fetch(treasuryState, "processed")).keeperRefundLamports.toString(), "5000");
    // An indexer's day has no refunds.
    assert.equal((await treasury.account.payoutDay.fetch(payoutDay(1, day), "processed")).refundLamports.toString(), "0");

    // Payouts only after the roll call closes.
    await expectAnchorError(() => pay(0, day, A), "RollCallNotOver");
    // C stops operating before it's paid (JJJ).
    await unstakeKeeper(C);

    await waitForTime((Number(day) + 1) * DAY_PERIODS * PERIOD + ROLL_CALL);
    await expectAnchorError(() => rollCall(0, day, D), "NotRollCall");

    // SOL: the fees come back first - 5,000 lamports a counted transaction, up to all of
    // the day's SOL (32C) - and go to the SIGNING key as plain SOL (32A, 35A); the rest
    // is shared by periods present and goes to the cold key, as do USDC and ZIRAN.
    const owed = BigInt(22 * 5000);
    const refunds = owed < want[0] ? owed : want[0];
    const refundOf = (work: number) => (refunds * BigInt(work)) / BigInt(22);
    const shareOf = (w: number) => want.map((v, i) => ((i === 0 ? v - refunds : v) * BigInt(w)) / BigInt(21));
    console.log(`      keepers' SOL set aside ${Number(want[0]) / 1e9}; fee refunds ${Number(refunds) / 1e9} of ${Number(owed) / 1e9} owed`);
    // The program review (2026-10-12): the registration passed must be the operator's own.
    // Before, any other account read as "no registration" and forfeited the whole day.
    await expectAnchorError(() => pay(0, day, A, coldOf(A), SystemProgram.programId), "WrongOperator");
    await expectAnchorError(() => pay(0, day, A, coldOf(A), opPda(keeperProg, B)), "WrongOperator");
    // 39B: someone sends SOL to B's refund pass-through address before it is made. A plain
    // create_account refused such an address for good; now it is adopted, and the stray
    // SOL ends up with whoever runs the payout.
    const STRAY = BigInt(1_000_000);
    const unwrapB = tpda(Buffer.from("unwrap"), entryOf(payoutDay(0, day), B).toBuffer());
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: unwrapB, lamports: Number(STRAY) })), [payer], { commitment: "processed" });
    const keys0 = await Promise.all([A, B, C].map((k) => conn.getBalance(k.publicKey, "processed")));
    const payer0 = await conn.getBalance(payer.publicKey, "processed");
    let newAtas = 0;
    for (const kp of [A, B, C]) for (const mint of [NATIVE_MINT, usdcMint, ziranMint]) if (!(await conn.getAccountInfo(ata(mint, coldOf(kp).publicKey), "processed"))) newAtas++;
    // Pay goes only to the cold key (JJJJJ): not to the signing key, not to anyone else.
    await expectAnchorError(() => pay(0, day, A, A), "WrongPayee");
    await expectAnchorError(() => pay(0, day, A, B), "WrongPayee");
    await pay(0, day, A);
    await pay(0, day, B);
    await pay(0, day, C);
    for (const [kp, w] of [[A, 8], [B, 5]] as [Keypair, number][]) {
      const c = coldOf(kp).publicKey;
      const got = [await balance(ata(NATIVE_MINT, c)), await balance(ata(usdcMint, c)), await balance(ata(ziranMint, c))];
      assert.deepEqual(got.map(String), shareOf(w).map(String), `keeper paid ${w}/21 of each token`);
    }
    // The fee refunds arrived at the signing keys, as plain SOL, to the lamport: A's for
    // 9 counted transactions (its chore among them), B's for 5. Nothing is left behind
    // of the accounts they passed through, and whoever ran the payouts is out only the
    // transactions' own fees and the cold keys' new token accounts - never the refunds.
    const keys1 = await Promise.all([A, B, C].map((k) => conn.getBalance(k.publicKey, "processed")));
    assert.deepEqual([keys1[0] - keys0[0], keys1[1] - keys0[1], keys1[2] - keys0[2]].map(String), [refundOf(9), refundOf(5), BigInt(0)].map(String), "refunds, to the signing keys");
    assert.isTrue(refundOf(9) === BigInt(45000) && refundOf(5) === BigInt(25000), "every fee, in full");
    for (const kp of [A, B, C]) assert.isNull(await conn.getAccountInfo(tpda(Buffer.from("unwrap"), entryOf(payoutDay(0, day), kp).toBuffer()), "processed"));
    const ataRent = await conn.getMinimumBalanceForRentExemption(165), entryRent = await conn.getMinimumBalanceForRentExemption(8 + 32 + 32 + 1 + 32 + 1 + 4);
    // (The test wallet holds so much SOL that its balance, as a JavaScript number, is only
    // good to the nearest 64 lamports: hence "within 200". The refunds were 70,000.)
    const cost = payer0 - (await conn.getBalance(payer.publicKey, "processed"));
    assert.approximately(cost, 3 * 5000 + newAtas * ataRent - 3 * entryRent - Number(STRAY), 200, "the cranker lent the refunds nothing it didn't get back (and kept the stray SOL)");
    // C was inactive at payout: paid nothing; its share stayed in the pool.
    assert.equal(await balance(ata(ziranMint, coldOf(C).publicKey)), BigInt(0));
    const paid = [0, 1, 2].map((i) => shareOf(8)[i] + shareOf(5)[i] + (i === 0 ? refundOf(9) + refundOf(5) : BigInt(0)));
    const after = await balances(0);
    assert.deepEqual(after.map(String), keeperPool0.map((b, i) => b - paid[i]).map(String));
    // Entries are closed (rent refunded to whoever ran the roll call).
    assert.isNull(await conn.getAccountInfo(entryOf(payoutDay(0, day), A), "processed"));

    // Closing the day releases what wasn't paid back to the pool's free balance.
    await close(0, day);
    assert.deepEqual((await treasury.account.treasury.fetch(treasuryState, "processed")).keeperCommitted.map(String), ["0", "0", "0"]);
    assert.isNull(await conn.getAccountInfo(payoutDay(0, day), "processed"));
    console.log(`      keepers: A ${Number(shareOf(8)[0]) / 1e9} SOL (8/21), B ${Number(shareOf(5)[0]) / 1e9} SOL (5/21); C inactive, share kept`);

    // Indexers: I alone, present all day, gets the whole 80%.
    await pay(1, day, I);
    const iWant = indexerPool0.map((b) => (b * BigInt(80)) / BigInt(100));
    const iGot = [await balance(ata(NATIVE_MINT, coldOf(I).publicKey)), await balance(ata(usdcMint, coldOf(I).publicKey)), await balance(ata(ziranMint, coldOf(I).publicKey))];
    assert.deepEqual(iGot.map(String), iWant.map(String));
    assert.deepEqual((await balances(1)).map(String), indexerPool0.map((b, i) => b - iWant[i]).map(String), "20% stays as the runway");
    await close(1, day);
  });

  it("stake requirement: once a day, protocol assets x Pyth's averaged SOL price; registration and grace follow it (step 4c-ii-b)", async () => {
    const accounts = async () => {
      const amm: any = anchor.workspace.ZiranAmm;
      const apda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, amm.programId)[0];
      const solPool = apda(Buffer.from("pool"), NATIVE_MINT.toBuffer());
      const usdcPool = apda(Buffer.from("pool"), usdcMint.toBuffer());
      return {
        amm, solPool, usdcPool,
        acc: {
          treasury: treasuryState, authority: tpda(Buffer.from("authority")),
          solReserve: tpda(Buffer.from("sol_reserve")), usdcReserve: tpda(Buffer.from("usdc_reserve")),
          solPool, usdcPool,
          solProtocolLp: apda(Buffer.from("protocol_lp"), solPool.toBuffer()), usdcProtocolLp: apda(Buffer.from("protocol_lp"), usdcPool.toBuffer()),
          solPriceLog: tpda(Buffer.from("price_log"), solPool.toBuffer()), usdcPriceLog: tpda(Buffer.from("price_log"), usdcPool.toBuffer()),
          pythSolUsd: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
          keeperRegistry: registryOf(keeperProg), indexerRegistry: registryOf(indexerProg),
          keeperProgram: keeperProg.programId, indexerProgram: indexerProg.programId,
        },
      };
    };
    const { amm, acc } = await accounts();
    const refresh = () => treasury.methods.refreshStakeRequirements().accounts(acc).rpc();
    // Off-chain replica: assets (micro-USDC) = USDC side + SOL side x $150 (fixture EMA).
    // 39E: the protocol's LP is valued at each pool's settled average price - sqrt(k x
    // average) for its quote side - or at spot while its log has no reading old enough.
    // The average depends on the second the refresh lands, so `expected` takes it.
    const Q64 = BigInt(1) << BigInt(64), U128 = BigInt(1) << BigInt(128), LOOKBACK = 12;
    const isqrt = (n: bigint) => { if (n < BigInt(2)) return n; let x = n, y = (x + BigInt(1)) / BigInt(2); while (y < x) { x = y; y = (x + n / x) / BigInt(2); } return x; };
    const snapshot = async () => {
      const one = async (pool: PublicKey, log: PublicKey, lp: PublicKey) => ({
        p: await amm.account.pool.fetch(pool, "processed"),
        log: await treasury.account.priceLog.fetchNullable(log, "processed"),
        lp: await balance(lp),
      });
      return {
        sol: await one(acc.solPool, acc.solPriceLog, acc.solProtocolLp), usdc: await one(acc.usdcPool, acc.usdcPriceLog, acc.usdcProtocolLp),
        solReserve: await balance(acc.solReserve), usdcReserve: await balance(acc.usdcReserve),
      };
    };
    const sideAt = (x: any, now: number) => {
      const p = x.p;
      if (!p.open || big(p.lpSupply) === BigInt(0)) return BigInt(0);
      const readings = x.log ? (x.log.obs as any[]).slice(0, x.log.count).map((o) => ({ at: Number(o.at), cum: big(o.cumulative) })) : [];
      const ref = readings.filter((o) => now - o.at >= LOOKBACK).sort((a, b) => b.at - a.at)[0];
      let side = big(p.quoteReserve);
      if (ref) {
        const spot = (big(p.quoteReserve) * Q64) / big(p.ziranReserve);
        const cum = (big(p.priceCumulativeQ64) + spot * BigInt(Math.max(0, now - Number(p.lastUpdate)))) % U128;
        const avg = ((cum - ref.cum + U128) % U128) / BigInt(now - ref.at);
        side = isqrt((big(p.ziranReserve) * big(p.quoteReserve) * avg) / Q64);
      }
      return (side * x.lp) / big(p.lpSupply);
    };
    const expectedAt = (snap: any, now: number) => {
      const sol = snap.solReserve + sideAt(snap.sol, now);
      const usdc = snap.usdcReserve + sideAt(snap.usdc, now);
      const assets = usdc + (sol * BigInt(150_000_000)) / BigInt(1_000_000_000);
      const req = (rate: bigint, floor: bigint, cap: bigint) => {
        let l = (assets * rate * BigInt(1_000_000_000)) / (BigInt(150_000_000) * BigInt(10_000));
        if (l > cap) l = cap;
        return l < floor ? floor : l;
      };
      const SOL = BigInt(LAMPORTS_PER_SOL);
      // 31A: keepers 0.10% within 1-5 SOL, indexers 0.05% within 0.5-2.5 SOL.
      return { assets, keeper: req(BigInt(10), SOL, SOL * BigInt(5)), indexer: req(BigInt(5), SOL / BigInt(2), (SOL * BigInt(5)) / BigInt(2)) };
    };
    /** Refreshes, and works out what it should have computed, for the second it landed. */
    const refreshAndExpect = async () => {
      const snap = await snapshot();
      const sig = await refresh();
      let tx: any = null;
      for (let i = 0; i < 60 && !tx; i++) {
        tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        if (!tx) await new Promise((r) => setTimeout(r, 500));
      }
      const got = big((await treasury.account.treasury.fetch(treasuryState, "processed")).protocolAssetsMicroUsdc);
      const options = [-2, -1, 0, 1, 2].map((d) => expectedAt(snap, tx.blockTime + d));
      const match = options.find((o) => o.assets === got);
      assert.ok(match, `protocol assets ${got} match the replica (39E) for one of ${options.map((o) => o.assets).join(", ")}`);
      return match!;
    };

    // Today: the protocol is small, so both requirements sit at their floors.
    let want = await refreshAndExpect();
    let t = await treasury.account.treasury.fetch(treasuryState, "processed");
    assert.equal(big(t.protocolAssetsMicroUsdc), want.assets);
    assert.equal(big(t.keeperRequiredStake), want.keeper);
    assert.equal(big(t.keeperRequiredStake), BigInt(LAMPORTS_PER_SOL), "keeper floor: 1 SOL");
    assert.equal(big(t.indexerRequiredStake), BigInt(LAMPORTS_PER_SOL / 2), "indexer floor: 0.5 SOL");
    assert.equal(big((await keeperProg.account.keeperRegistry.fetch(registryOf(keeperProg), "processed")).requiredStakeLamports), want.keeper);
    assert.equal(big((await indexerProg.account.indexerRegistry.fetch(registryOf(indexerProg), "processed")).requiredStakeLamports), want.indexer);
    await expectAnchorError(() => refresh(), "AlreadyRefreshed");
    // Only the treasury can set a requirement.
    const stranger = Keypair.generate();
    await expectAnchorError(
      () => keeperProg.methods.setRequiredStake(new BN(1)).accounts({ treasuryAuthority: stranger.publicKey, registry: registryOf(keeperProg) }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );

    // The protocol grows: $10M lands in the USDC reserve. Next day's refresh hits the caps.
    const data = Buffer.alloc(9);
    data.writeUInt8(7, 0); // MintTo (the test USDC's mint authority is the test wallet)
    data.writeBigUInt64LE(BigInt(10_000_000) * BigInt(1_000_000), 1);
    await sendAndConfirmTransaction(conn, new Transaction().add(new anchor.web3.TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [{ pubkey: usdcMint, isSigner: false, isWritable: true }, { pubkey: acc.usdcReserve, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }],
      data,
    })), [payer], { commitment: "processed" });
    const today = Math.floor(Math.floor((await chainTime()) / PERIOD) / DAY_PERIODS);
    await waitForTime((today + 1) * DAY_PERIODS * PERIOD);
    want = await refreshAndExpect();
    t = await treasury.account.treasury.fetch(treasuryState, "processed");
    assert.equal(big(t.keeperRequiredStake), BigInt(5 * LAMPORTS_PER_SOL), "keeper cap: 5 SOL");
    assert.equal(big(t.indexerRequiredStake), BigInt(2.5 * LAMPORTS_PER_SOL), "indexer cap: 2.5 SOL");
    assert.equal(big(t.keeperRequiredStake), want.keeper);

    // New keepers must meet it.
    const E = Keypair.generate();
    await fund([E], 3);
    await expectAnchorError(() => registerKeeper(E), "StakeBelowRequirement");
    // A (1 SOL) is now short: the crank starts its 14-day grace (10 s in test builds).
    const checkStake = (kp: Keypair) => keeperProg.methods.checkStake().accounts({ registry: registryOf(keeperProg), operator: opPda(keeperProg, kp) }).rpc();
    await checkStake(A);
    const marked = big((await keeperProg.account.keeperOperator.fetch(opPda(keeperProg, A), "processed")).underfundedSince);
    assert.isTrue(marked > BigInt(0));
    await checkStake(A);
    assert.equal(big((await keeperProg.account.keeperOperator.fetch(opPda(keeperProg, A), "processed")).underfundedSince), marked, "the grace doesn't restart");
    // Topping up clears it.
    await keeperProg.methods.addStake(new BN(4 * LAMPORTS_PER_SOL)).accounts({
      funder: A.publicKey, registry: registryOf(keeperProg), operator: opPda(keeperProg, A), systemProgram: SystemProgram.programId,
    }).signers([A]).rpc();
    assert.equal(big((await keeperProg.account.keeperOperator.fetch(opPda(keeperProg, A), "processed")).underfundedSince), BigInt(0));
    console.log(`      assets $${(Number(want.assets) / 1e6).toLocaleString()} -> keeper stake ${Number(t.keeperRequiredStake) / 1e9} SOL, indexer ${Number(t.indexerRequiredStake) / 1e9} SOL`);
  });
});
