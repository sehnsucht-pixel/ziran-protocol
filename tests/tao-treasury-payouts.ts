// Integration tests for daily operator payouts (ARCHITECTURE.md §1.16, step 4c-ii-a).
// Run with the rest:  anchor test -- --features test-timing
//
// Runs last (file order): by then the keeper and indexer fee pools hold SOL, USDC
// and TAO from the pools' collected fees. Test builds use 8-second heartbeat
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
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { assert } from "chai";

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

describe("tao-treasury: daily operator payouts (step 4c-ii-a)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;
  const treasury: any = anchor.workspace.TaoTreasury;
  const keeperProg: any = anchor.workspace.TaoKeeper;
  const indexerProg: any = anchor.workspace.TaoIndexer;
  const miningId: PublicKey = (anchor.workspace.TaoMining as any).programId;

  const tpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, treasury.programId)[0];
  const treasuryState = tpda(Buffer.from("treasury"));
  const taoMint = PublicKey.findProgramAddressSync([Buffer.from("tao_mint")], miningId)[0];
  let usdcMint: PublicKey;
  const opPda = (prog: any, kp: Keypair) => PublicKey.findProgramAddressSync([Buffer.from("operator"), kp.publicKey.toBuffer()], prog.programId)[0];
  const registryOf = (prog: any) => PublicKey.findProgramAddressSync([Buffer.from("registry")], prog.programId)[0];
  const keeperList = PublicKey.findProgramAddressSync([Buffer.from("keeper_list")], keeperProg.programId)[0];
  const payoutDay = (role: number, day: bigint) => tpda(Buffer.from("payout_day"), le(role, 1), le(day, 8));
  const entryOf = (pd: PublicKey, kp: Keypair) => tpda(Buffer.from("payout_entry"), pd.toBuffer(), kp.publicKey.toBuffer());
  const pools = (role: number) => {
    const seed = Buffer.from(role === 0 ? "keeper_pool" : "indexer_pool");
    return { poolSol: tpda(seed, NATIVE_MINT.toBuffer()), poolUsdc: tpda(seed, usdcMint.toBuffer()), poolTao: tpda(seed, taoMint.toBuffer()) };
  };
  const ata = (mint: PublicKey, owner: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner });
  const balance = async (a: PublicKey) => {
    const info = await conn.getAccountInfo(a, "processed");
    return info ? BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount) : BigInt(0);
  };
  const balances = async (role: number) => {
    const p = pools(role);
    return [await balance(p.poolSol), await balance(p.poolUsdc), await balance(p.poolTao)];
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

  const registerKeeper = (kp: Keypair) =>
    keeperProg.methods.register(new BN(0.5 * LAMPORTS_PER_SOL)).accounts({
      authority: kp.publicKey, registry: registryOf(keeperProg), keeperList, operator: opPda(keeperProg, kp), systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const registerIndexer = (kp: Keypair) =>
    indexerProg.methods.register(new BN(1 * LAMPORTS_PER_SOL)).accounts({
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
      payer: payer.publicKey, payoutDay: pd, operatorAuthority: kp.publicKey,
      operator: opPda(role === 0 ? keeperProg : indexerProg, kp), entry: entryOf(pd, kp), systemProgram: SystemProgram.programId,
    }).rpc();
  };
  const pay = (role: number, day: bigint, kp: Keypair) => {
    const pd = payoutDay(role, day);
    return treasury.methods.payOperator(role, new BN(day.toString())).accounts({
      payer: payer.publicKey, treasury: treasuryState, authority: tpda(Buffer.from("authority")), payoutDay: pd,
      entry: entryOf(pd, kp), rentPayer: payer.publicKey, operator: opPda(role === 0 ? keeperProg : indexerProg, kp),
      operatorAuthority: kp.publicKey, ...pools(role), nativeMint: NATIVE_MINT, usdcMint, taoMint,
      destSol: ata(NATIVE_MINT, kp.publicKey), destUsdc: ata(usdcMint, kp.publicKey), destTao: ata(taoMint, kp.publicKey),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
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
      authority: kp.publicKey, registry: registryOf(keeperProg), operator: opPda(keeperProg, kp), keeperList, movedOperator: moved,
    }).signers([kp]).rpc();
  }

  let day: bigint;
  let keeperPool0: bigint[], indexerPool0: bigint[];

  it("a payout day: operators send heartbeats through 8 periods (B joins mid-day, D never shows up)", async () => {
    usdcMint = (await treasury.account.treasury.fetch(treasuryState, "processed")).usdcMint;
    const t0 = await treasury.account.treasury.fetch(treasuryState, "processed");
    assert.deepEqual(t0.keeperCommitted.map(String), ["0", "0", "0"]);
    await fund([A, B, C, D, I], 3);

    // Start in the last period of a day, so the next day is observed whole.
    let now = await chainTime();
    let p = Math.floor(now / PERIOD);
    if (p % DAY_PERIODS !== DAY_PERIODS - 1 || now % PERIOD > 3) {
      const target = (Math.floor(p / DAY_PERIODS) * DAY_PERIODS + DAY_PERIODS - 1) + (p % DAY_PERIODS === DAY_PERIODS - 1 ? DAY_PERIODS : 0);
      await waitForTime(target * PERIOD);
      p = target;
    }
    await Promise.all([registerKeeper(A), registerKeeper(C), registerKeeper(D), registerIndexer(I)]);
    await Promise.all([heartbeat(keeperProg, A), heartbeat(keeperProg, C), heartbeat(indexerProg, I)]);
    day = BigInt(Math.floor(p / DAY_PERIODS) + 1);

    for (let k = 0; k < DAY_PERIODS; k++) {
      await waitForTime((Number(day) * DAY_PERIODS + k) * PERIOD);
      const beats = [heartbeat(keeperProg, A), heartbeat(keeperProg, C), heartbeat(indexerProg, I)];
      if (k === 3) await registerKeeper(B);
      if (k >= 3) beats.push(heartbeat(keeperProg, B));
      await Promise.all(beats);
    }
    const a = await keeperProg.account.keeperOperator.fetch(opPda(keeperProg, A), "processed");
    assert.equal(big(a.lastHeartbeatPeriod), day * BigInt(DAY_PERIODS) + BigInt(7), "heartbeats landed in the day's periods");
  });

  it("after the day: open it (80% of each pool set aside), roll call, then pay by periods present", async () => {
    await waitForTime((Number(day) + 1) * DAY_PERIODS * PERIOD);
    keeperPool0 = await balances(0);
    indexerPool0 = await balances(1);
    assert.isTrue(keeperPool0[0] > BigInt(0) && keeperPool0[2] > BigInt(0), "fees reached the keeper pool");

    // Only the day that just ended can be opened.
    await expectAnchorError(() => open(0, day - BigInt(1)), "NotPayoutDay");
    await open(0, day);
    await open(1, day);
    const pd = await treasury.account.payoutDay.fetch(payoutDay(0, day), "processed");
    const want = keeperPool0.map((b) => (b * BigInt(80)) / BigInt(100));
    assert.deepEqual(pd.available.map(String), want.map(String), "80% set aside; 20% rolls on");
    assert.deepEqual((await treasury.account.treasury.fetch(treasuryState, "processed")).keeperCommitted.map(String), want.map(String));

    // Roll call: A 8/8, B 5/8 (joined at period 3), C 8/8; D has no uptime at all.
    await rollCall(0, day, A);
    await rollCall(0, day, B);
    await rollCall(0, day, C);
    await expectAnchorError(() => rollCall(0, day, D), "NotEligible");
    await rollCall(1, day, I);
    const weights = await Promise.all([A, B, C].map(async (k) => (await treasury.account.payoutEntry.fetch(entryOf(payoutDay(0, day), k), "processed")).weight));
    assert.deepEqual(weights, [8, 5, 8]);
    assert.equal((await treasury.account.payoutDay.fetch(payoutDay(0, day), "processed")).totalWeight, 21);

    // Payouts only after the roll call closes.
    await expectAnchorError(() => pay(0, day, A), "RollCallNotOver");
    // C stops operating before it's paid (JJJ).
    await unstakeKeeper(C);

    await waitForTime((Number(day) + 1) * DAY_PERIODS * PERIOD + ROLL_CALL);
    await expectAnchorError(() => rollCall(0, day, D), "NotRollCall");

    const shareOf = (w: number) => want.map((v) => (v * BigInt(w)) / BigInt(21));
    await pay(0, day, A);
    await pay(0, day, B);
    await pay(0, day, C);
    for (const [kp, w] of [[A, 8], [B, 5]] as [Keypair, number][]) {
      const got = [await balance(ata(NATIVE_MINT, kp.publicKey)), await balance(ata(usdcMint, kp.publicKey)), await balance(ata(taoMint, kp.publicKey))];
      assert.deepEqual(got.map(String), shareOf(w).map(String), `keeper paid ${w}/21 of each token`);
    }
    // C was inactive at payout: paid nothing; its share stayed in the pool.
    assert.equal(await balance(ata(taoMint, C.publicKey)), BigInt(0));
    const paid = [0, 1, 2].map((i) => shareOf(8)[i] + shareOf(5)[i]);
    const after = await balances(0);
    assert.deepEqual(after.map(String), keeperPool0.map((b, i) => b - paid[i]).map(String));
    // Entries are closed (rent refunded to whoever ran the roll call).
    assert.isNull(await conn.getAccountInfo(entryOf(payoutDay(0, day), A), "processed"));

    // Closing the day releases what wasn't paid back to the pool's free balance.
    await close(0, day);
    assert.deepEqual((await treasury.account.treasury.fetch(treasuryState, "processed")).keeperCommitted.map(String), ["0", "0", "0"]);
    assert.isNull(await conn.getAccountInfo(payoutDay(0, day), "processed"));
    console.log(`      keepers: A ${Number(shareOf(8)[0]) / 1e9} SOL + ${Number(shareOf(8)[2]) / 1e9} TAO (8/21), B ${Number(shareOf(5)[0]) / 1e9} SOL (5/21); C inactive, share kept`);

    // Indexers: I alone, present all day, gets the whole 80%.
    await pay(1, day, I);
    const iWant = indexerPool0.map((b) => (b * BigInt(80)) / BigInt(100));
    const iGot = [await balance(ata(NATIVE_MINT, I.publicKey)), await balance(ata(usdcMint, I.publicKey)), await balance(ata(taoMint, I.publicKey))];
    assert.deepEqual(iGot.map(String), iWant.map(String));
    assert.deepEqual((await balances(1)).map(String), indexerPool0.map((b, i) => b - iWant[i]).map(String), "20% stays as the runway");
    await close(1, day);
  });
});
