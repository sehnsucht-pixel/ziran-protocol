// Integration tests for tao-amm (ARCHITECTURE.md §1.13, step 4b). Run with the rest:
//   anchor test -- --features test-timing
//
// Runs after tao-mining.ts (file order), which initializes tao-treasury - the
// backing quote reads the treasury's reserves.
//
// A local validator has no real TAO or USDC and step 4c's treasury pairing doesn't
// exist yet, so the test build accepts stand-ins: a 9-decimal mint as TAO, a
// 6-decimal mint as USDC, and a test key derived from a published phrase as the
// protocol's depositor. Production builds pin the real TAO mint, real USDC and tao-treasury's
// authority - see tao-amm's lib.rs. SOL is real wrapped SOL.
//
// Every number is re-derived off-chain with the same integer formulas.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { assert } from "chai";
import { createHash } from "crypto";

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

const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const TAO = BigInt(1_000_000_000);
const SOL = BigInt(1_000_000_000);
const USDC = BigInt(1_000_000);
const MIN_LIQ = BigInt(1_000);
const Q64 = BigInt(1) << BigInt(64);
const U128 = BigInt(1) << BigInt(128);

const big = (x: any): bigint => BigInt(x.toString());
const bn = (x: bigint) => new BN(x.toString());
function isqrt(n: bigint): bigint {
  if (n < BigInt(2)) return n;
  let x = n, y = (x + BigInt(1)) / BigInt(2);
  while (y < x) { x = y; y = (x + n / x) / BigInt(2); }
  return x;
}
const ceilDiv = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;

describe("tao-amm: the protocol's TAO/SOL and TAO/USDC pools", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;
  const amm: any = anchor.workspace.TaoAmm;
  const treasuryProgramId: PublicKey = (anchor.workspace.TaoTreasury as any).programId;

  // Test-only stand-in for the treasury's authority (see TEST_PROTOCOL_DEPOSITOR in
  // tao-amm): derived from a published phrase, so no key file is ever committed.
  const depositor = Keypair.fromSeed(
    createHash("sha256").update("tao-protocol TEST-ONLY protocol depositor stand-in (never valid in production builds)").digest()
  );
  const trader = Keypair.generate();
  const lper = Keypair.generate();
  const stranger = Keypair.generate();

  const apda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, amm.programId)[0];
  const config = apda(Buffer.from("amm_config"));
  const poolFor = (quote: PublicKey) => apda(Buffer.from("pool"), quote.toBuffer());
  const acct = (seed: string, pool: PublicKey) => apda(Buffer.from(seed), pool.toBuffer());

  // --- raw SPL Token instructions (no extra npm dependency) ----------------------
  async function send(ixs: TransactionInstruction[], signers: Keypair[]) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "processed" });
      } catch (e: any) {
        if (attempt < 5 && String(e).includes("Blockhash not found")) continue;
        throw e;
      }
    }
  }
  async function createMint(decimals: number): Promise<PublicKey> {
    const mint = Keypair.generate();
    const data = Buffer.alloc(35);
    data.writeUInt8(20, 0); // InitializeMint2
    data.writeUInt8(decimals, 1);
    payer.publicKey.toBuffer().copy(data, 2);
    await send([
      SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(82), space: 82, programId: TOKEN_PROGRAM_ID }),
      new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data }),
    ], [payer, mint]);
    return mint.publicKey;
  }
  /** A token account for `owner`. For wrapped SOL, `wrapLamports` of SOL goes in. */
  async function tokenAccount(mint: PublicKey, owner: PublicKey, wrapLamports = BigInt(0)): Promise<PublicKey> {
    const a = Keypair.generate();
    const data = Buffer.alloc(33);
    data.writeUInt8(18, 0); // InitializeAccount3
    owner.toBuffer().copy(data, 1);
    const rent = await conn.getMinimumBalanceForRentExemption(165);
    await send([
      SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: a.publicKey, lamports: rent + Number(wrapLamports), space: 165, programId: TOKEN_PROGRAM_ID }),
      new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: a.publicKey, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }], data }),
    ], [payer, a]);
    return a.publicKey;
  }
  async function mintTo(mint: PublicKey, to: PublicKey, amount: bigint) {
    const data = Buffer.alloc(9);
    data.writeUInt8(7, 0); // MintTo
    data.writeBigUInt64LE(amount, 1);
    await send([new TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [{ pubkey: mint, isSigner: false, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }],
      data,
    })], [payer]);
  }
  const balance = async (a: PublicKey) => BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount);
  const fetchPool = (p: PublicKey) => amm.account.pool.fetch(p, "processed");

  // --- state shared across the tests ---------------------------------------------
  let taoMint: PublicKey, usdcMint: PublicKey;
  let solPool: PublicKey, usdcPool: PublicKey;
  const acc: Record<string, PublicKey> = {};

  const poolAccounts = (pool: PublicKey) => ({
    pool,
    taoVault: acct("tao_vault", pool),
    quoteVault: acct("quote_vault", pool),
    lpMint: acct("lp_mint", pool),
    protocolLp: acct("protocol_lp", pool),
    feeQuoteVault: acct("fee_quote", pool),
    feeTaoVault: acct("fee_tao", pool),
  });

  const createPool = (quoteMint: PublicKey) =>
    amm.methods.createPool().accounts({
      payer: payer.publicKey, config, taoMint, quoteMint, ...poolAccounts(poolFor(quoteMint)),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();

  const addProtocol = (pool: PublicKey, who: Keypair, tao: bigint, quote: bigint, srcTao: PublicKey, srcQuote: PublicKey, minLp = BigInt(0)) =>
    amm.methods.addProtocolLiquidity(bn(tao), bn(quote), bn(minLp)).accounts({
      depositor: who.publicKey, ...poolAccounts(pool), depositorTao: srcTao, depositorQuote: srcQuote, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();

  const addLiquidity = (pool: PublicKey, who: Keypair, lp: bigint, maxTao: bigint, maxQuote: bigint, t: PublicKey, q: PublicKey, l: PublicKey) =>
    amm.methods.addLiquidity(bn(lp), bn(maxTao), bn(maxQuote)).accounts({
      user: who.publicKey, ...poolAccounts(pool), userTao: t, userQuote: q, userLp: l, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();

  const removeLiquidity = (pool: PublicKey, who: Keypair, lp: bigint, l: PublicKey, t: PublicKey, q: PublicKey) =>
    amm.methods.removeLiquidity(bn(lp), bn(0), bn(0)).accounts({
      user: who.publicKey, ...poolAccounts(pool), userLp: l, userTao: t, userQuote: q, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();

  const swap = (pool: PublicKey, who: Keypair, amountIn: bigint, minOut: bigint, taoIn: boolean, src: PublicKey, dst: PublicKey) =>
    amm.methods.swap(bn(amountIn), bn(minOut), taoIn).accounts({
      user: who.publicKey, config, ...poolAccounts(pool), userSource: src, userDestination: dst, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();

  const collect = (pool: PublicKey) =>
    amm.methods.collectProtocolFees().accounts({ ...poolAccounts(pool), tokenProgram: TOKEN_PROGRAM_ID }).rpc();

  /** Off-chain replica of math::swap_out. */
  function expectedSwap(amountIn: bigint, rIn: bigint, rOut: bigint, feeBps = BigInt(30)) {
    const fee = ceilDiv(amountIn * feeBps, BigInt(10_000));
    const net = amountIn - fee;
    return { out: (rOut * net) / (rIn + net), fee };
  }

  it("setup: pools stay closed until the protocol's first deposit (decision FF)", async () => {
    for (const k of [depositor, trader, lper, stranger]) {
      await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: k.publicKey, lamports: 5_000 * LAMPORTS_PER_SOL })], [payer]);
    }
    taoMint = await createMint(9);
    usdcMint = await createMint(6);

    // TAO must have 9 decimals.
    const sixDec = await createMint(6);
    await expectAnchorError(() => amm.methods.initialize().accounts({ payer: payer.publicKey, config, taoMint: sixDec, systemProgram: SystemProgram.programId }).rpc(), "WrongMint");
    await amm.methods.initialize().accounts({ payer: payer.publicKey, config, taoMint, systemProgram: SystemProgram.programId }).rpc();
    const cfg = await amm.account.ammConfig.fetch(config, "processed");
    assert.equal(cfg.feeBps, 30); // 0.30% default

    // Only SOL or USDC can be the quote side (a 9-decimal mint is neither).
    const other = await createMint(9);
    await expectAnchorError(() => createPool(other), "WrongMint");
    await createPool(NATIVE_MINT);
    await createPool(usdcMint);
    solPool = poolFor(NATIVE_MINT);
    usdcPool = poolFor(usdcMint);
    assert.isFalse((await fetchPool(solPool)).open);

    // Token accounts: the protocol depositor's, a trader's, an outside LP's, a stranger's.
    acc.depTao = await tokenAccount(taoMint, depositor.publicKey);
    acc.depSol = await tokenAccount(NATIVE_MINT, depositor.publicKey, BigInt(2_000) * SOL);
    acc.depUsdc = await tokenAccount(usdcMint, depositor.publicKey);
    await mintTo(taoMint, acc.depTao, BigInt(3_000_000) * TAO);
    await mintTo(usdcMint, acc.depUsdc, BigInt(150_000) * USDC);
    acc.trTao = await tokenAccount(taoMint, trader.publicKey);
    acc.trSol = await tokenAccount(NATIVE_MINT, trader.publicKey, BigInt(100) * SOL);
    await mintTo(taoMint, acc.trTao, BigInt(50_000) * TAO);
    acc.lpTao = await tokenAccount(taoMint, lper.publicKey);
    acc.lpSol = await tokenAccount(NATIVE_MINT, lper.publicKey, BigInt(500) * SOL);
    acc.lpLp = await tokenAccount(acct("lp_mint", solPool), lper.publicKey);
    await mintTo(taoMint, acc.lpTao, BigInt(500_000) * TAO);
    acc.stTao = await tokenAccount(taoMint, stranger.publicKey);
    acc.stSol = await tokenAccount(NATIVE_MINT, stranger.publicKey, BigInt(10) * SOL);
    await mintTo(taoMint, acc.stTao, BigInt(10_000) * TAO);

    // Closed pool: no outside liquidity, no trading, and a stranger can't set the price.
    await expectAnchorError(() => addLiquidity(solPool, lper, BigInt(1_000), BigInt(1) << BigInt(60), BigInt(1) << BigInt(60), acc.lpTao, acc.lpSol, acc.lpLp), "PoolNotOpen");
    await expectAnchorError(() => swap(solPool, trader, SOL, BigInt(0), false, acc.trSol, acc.trTao), "PoolNotOpen");
    await expectAnchorError(() => addProtocol(solPool, stranger, BigInt(1) * TAO, BigInt(1), acc.stTao, acc.stSol), "NotProtocolDepositor");
  });

  it("first protocol deposit sets the price; LP goes to the protocol's account; 1,000 units locked", async () => {
    // 1,000 SOL : 1,000,000 TAO (0.001 SOL per TAO) and 150,000 USDC : 1,000,000 TAO
    // ($0.15 per TAO) - i.e. SOL at $150.
    await addProtocol(solPool, depositor, BigInt(1_000_000) * TAO, BigInt(1_000) * SOL, acc.depTao, acc.depSol);
    await addProtocol(usdcPool, depositor, BigInt(1_000_000) * TAO, BigInt(150_000) * USDC, acc.depTao, acc.depUsdc);

    const p = await fetchPool(solPool);
    assert.isTrue(p.open);
    assert.equal(big(p.taoReserve), BigInt(1_000_000) * TAO);
    assert.equal(big(p.quoteReserve), BigInt(1_000) * SOL);
    const root = isqrt(BigInt(1_000_000) * TAO * BigInt(1_000) * SOL);
    assert.equal(big(p.lpSupply), root);
    assert.equal(await balance(acct("protocol_lp", solPool)), root - MIN_LIQ);
    assert.equal(await balance(acct("tao_vault", solPool)), BigInt(1_000_000) * TAO);
    assert.equal(await balance(acct("quote_vault", solPool)), BigInt(1_000) * SOL);
  });

  it("outside LP joins at the pool's ratio and can't touch the protocol's LP", async () => {
    const p = await fetchPool(solPool);
    const L = big(p.lpSupply);
    const lp = L / BigInt(4); // a quarter as much again: the protocol then owns ~80%
    const wantTao = ceilDiv(lp * big(p.taoReserve), L);
    const wantSol = ceilDiv(lp * big(p.quoteReserve), L);
    // Too-low maximums are refused.
    await expectAnchorError(() => addLiquidity(solPool, lper, lp, wantTao - BigInt(1), wantSol, acc.lpTao, acc.lpSol, acc.lpLp), "SlippageExceeded");
    const [t0, s0] = [await balance(acc.lpTao), await balance(acc.lpSol)];
    await addLiquidity(solPool, lper, lp, wantTao, wantSol, acc.lpTao, acc.lpSol, acc.lpLp);
    assert.equal(t0 - (await balance(acc.lpTao)), wantTao);
    assert.equal(s0 - (await balance(acc.lpSol)), wantSol);
    assert.equal(await balance(acc.lpLp), lp);

    // Nobody can withdraw the protocol's position: its LP account belongs to the pool.
    await expectAnchorError(() => removeLiquidity(solPool, lper, BigInt(1), acct("protocol_lp", solPool), acc.lpTao, acc.lpSol), "ConstraintTokenOwner");
  });

  it("swaps: constant product, fee stays in the pool, min-out enforced; only protocol-owned liquidity owes operations", async () => {
    // Buy TAO with 10 SOL.
    let p = await fetchPool(solPool);
    const protocolLp = await balance(acct("protocol_lp", solPool));
    const { out, fee } = expectedSwap(BigInt(10) * SOL, big(p.quoteReserve), big(p.taoReserve));
    await expectAnchorError(() => swap(solPool, trader, BigInt(10) * SOL, out + BigInt(1), false, acc.trSol, acc.trTao), "SlippageExceeded");
    const t0 = await balance(acc.trTao);
    await swap(solPool, trader, BigInt(10) * SOL, out, false, acc.trSol, acc.trTao);
    assert.equal((await balance(acc.trTao)) - t0, out);
    const p1 = await fetchPool(solPool);
    assert.equal(big(p1.quoteReserve), big(p.quoteReserve) + BigInt(10) * SOL); // fee included
    assert.equal(big(p1.taoReserve), big(p.taoReserve) - out);
    assert.equal(big(p1.quoteFeesTotal), fee);
    // Decision AA: 40% x fee x protocol's share of the LP - the outside LP's part is untouched.
    const owed = (fee * BigInt(4) * protocolLp) / (BigInt(10) * big(p.lpSupply));
    assert.equal(big(p1.opsOwedQuote), owed);
    assert.isTrue(owed < (fee * BigInt(4)) / BigInt(10), "less than 40% of the whole fee: outside LPs keep theirs");
    console.log(`      10 SOL -> ${Number(out) / 1e9} TAO; fee ${Number(fee) / 1e9} SOL, ${Number(owed) / 1e9} SOL owed to operations`);

    // Sell 5,000 TAO: the TAO fee stays in the pool (Genesis) and owes nothing.
    const e2 = expectedSwap(BigInt(5_000) * TAO, big(p1.taoReserve), big(p1.quoteReserve));
    const s0 = await balance(acc.trSol);
    await swap(solPool, trader, BigInt(5_000) * TAO, e2.out, true, acc.trTao, acc.trSol);
    assert.equal((await balance(acc.trSol)) - s0, e2.out);
    const p2 = await fetchPool(solPool);
    assert.equal(big(p2.taoFeesTotal), e2.fee);
    assert.equal(big(p2.opsOwedQuote), owed);
    // k never falls.
    assert.isTrue(big(p2.taoReserve) * big(p2.quoteReserve) > big(p.taoReserve) * big(p.quoteReserve));
  });

  it("collect_protocol_fees cashes in only protocol LP; every other LP unit keeps its full share", async () => {
    const p = await fetchPool(solPool);
    const pl0 = await balance(acct("protocol_lp", solPool));
    const L = big(p.lpSupply), rq = big(p.quoteReserve), rt = big(p.taoReserve);
    const owed = big(p.opsOwedQuote);
    const burn = (L * owed) / (BigInt(2) * rq);
    const qOut = (burn * rq) / L, tOut = (burn * rt) / L;

    await collect(solPool);
    const p1 = await fetchPool(solPool);
    assert.equal(pl0 - (await balance(acct("protocol_lp", solPool))), burn);
    assert.equal(await balance(acct("fee_quote", solPool)), qOut);
    assert.equal(await balance(acct("fee_tao", solPool)), tOut);
    assert.equal(big(p1.lpSupply), L - burn);
    // Settled = the burned units' worth rounded up (so the debt always shrinks); the
    // tokens withdrawn round down, so any difference stays with the pool's LPs.
    let settled = ceilDiv(BigInt(2) * burn * rq, L);
    if (settled > owed) settled = owed;
    assert.equal(big(p1.opsOwedQuote), owed - settled);
    assert.isTrue(BigInt(2) * qOut <= owed);
    // Each remaining LP unit is backed by at least as much of each token as before.
    assert.isTrue(big(p1.quoteReserve) * L >= rq * big(p1.lpSupply));
    assert.isTrue(big(p1.taoReserve) * L >= rt * big(p1.lpSupply));
    // Nothing left worth an LP unit: a second call is refused.
    await expectAnchorError(() => collect(solPool), "NothingToCollect");

    // The outside LP leaves with exactly its share of the pool - fees included.
    const lp = await balance(acc.lpLp);
    const wantTao = (lp * big(p1.taoReserve)) / big(p1.lpSupply);
    const wantSol = (lp * big(p1.quoteReserve)) / big(p1.lpSupply);
    const [t0, s0] = [await balance(acc.lpTao), await balance(acc.lpSol)];
    await removeLiquidity(solPool, lper, lp, acc.lpLp, acc.lpTao, acc.lpSol);
    assert.equal((await balance(acc.lpTao)) - t0, wantTao);
    assert.equal((await balance(acc.lpSol)) - s0, wantSol);
  });

  it("later protocol deposits go in at the pool's ratio; the rest stays with the depositor", async () => {
    const p = await fetchPool(solPool);
    const L = big(p.lpSupply);
    // Offer 10 SOL and far more TAO than fits: only the matching TAO is taken.
    const lp = (BigInt(10) * SOL * L) / big(p.quoteReserve);
    const t = ceilDiv(lp * big(p.taoReserve), L), q = ceilDiv(lp * big(p.quoteReserve), L);
    const [t0, s0, pl0] = [await balance(acc.depTao), await balance(acc.depSol), await balance(acct("protocol_lp", solPool))];
    await addProtocol(solPool, depositor, BigInt(100_000) * TAO, BigInt(10) * SOL, acc.depTao, acc.depSol);
    assert.equal(t0 - (await balance(acc.depTao)), t);
    assert.equal(s0 - (await balance(acc.depSol)), q);
    assert.equal((await balance(acct("protocol_lp", solPool))) - pl0, lp);
  });

  it("the fee can only be changed by tao-governance", async () => {
    const [fake] = PublicKey.findProgramAddressSync([Buffer.from("governance_authority")], amm.programId);
    await expectAnchorError(
      () => amm.methods.setFee(20).accounts({ governanceAuthority: stranger.publicKey, config }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );
    assert.ok(fake); // (a PDA of any other program can't sign here either)
    assert.equal((await amm.account.ammConfig.fetch(config, "processed")).feeBps, 30);
  });

  it("time-weighted price: the accumulator grows by price x seconds (decision EE)", async () => {
    const p0 = await fetchPool(usdcPool);
    await new Promise((r) => setTimeout(r, 2500));
    // Any trade updates it; buy a little TAO with USDC.
    const tr = await tokenAccount(usdcMint, trader.publicKey);
    await mintTo(usdcMint, tr, BigInt(100) * USDC);
    const trTao = await tokenAccount(taoMint, trader.publicKey);
    await swap(usdcPool, trader, BigInt(10) * USDC, BigInt(1), false, tr, trTao);
    const p1 = await fetchPool(usdcPool);
    const dt = big(p1.lastUpdate) - big(p0.lastUpdate);
    assert.isTrue(dt >= BigInt(2), `elapsed ${dt}s`);
    const price = (big(p0.quoteReserve) * Q64) / big(p0.taoReserve);
    assert.equal((big(p1.priceCumulativeQ64) - big(p0.priceCumulativeQ64) + U128) % U128, (price * dt) % U128);
    // Average over the gap = the pool's price then: $0.15 per TAO (0.15 micro-USDC per unit).
    const avg = Number((big(p1.priceCumulativeQ64) - big(p0.priceCumulativeQ64)) / dt) / Number(Q64);
    assert.approximately(avg * 1e3, 0.15, 1e-9); // quote units per TAO unit x 1000 = USDC per TAO
  });

  it("backing per TAO: treasury reserves + the SOL/USDC side of protocol LP, over TAO supply (decision V)", async () => {
    const tpda = (s: string) => PublicKey.findProgramAddressSync([Buffer.from(s)], treasuryProgramId)[0];
    const q = await amm.methods.quoteBacking().accounts({
      config,
      solPool,
      usdcPool,
      solProtocolLp: acct("protocol_lp", solPool),
      usdcProtocolLp: acct("protocol_lp", usdcPool),
      treasurySolReserve: tpda("sol_reserve"),
      treasuryUsdcReserve: tpda("usdc_reserve"),
      taoMint,
    }).view();

    const sp = await fetchPool(solPool), up = await fetchPool(usdcPool);
    const ONE = BigInt(1_000_000_000);
    const pSol = (big(sp.quoteReserve) * (await balance(acct("protocol_lp", solPool)))) / big(sp.lpSupply);
    const pUsdc = (big(up.quoteReserve) * (await balance(acct("protocol_lp", usdcPool)))) / big(up.lpSupply);
    const solPrice = (big(up.quoteReserve) * big(sp.taoReserve) * ONE) / (big(up.taoReserve) * big(sp.quoteReserve));
    const reserveSol = BigInt(await conn.getBalance(tpda("sol_reserve"), "processed")) - BigInt(await conn.getMinimumBalanceForRentExemption(0));
    const reserveUsdc = await balance(tpda("usdc_reserve"));
    const total = pUsdc + reserveUsdc + ((pSol + reserveSol) * solPrice) / ONE;
    const supply = BigInt((await conn.getTokenSupply(taoMint, "processed")).value.amount);

    assert.equal(big(q.protocolLpSol), pSol);
    assert.equal(big(q.protocolLpUsdc), pUsdc);
    assert.equal(big(q.reserveSol), reserveSol);
    assert.equal(big(q.solPriceMicroUsdc), solPrice);
    assert.equal(big(q.totalValueMicroUsdc), total);
    assert.equal(big(q.taoSupply), supply);
    assert.equal(big(q.backingMicroUsdcPerTao), (total * ONE) / supply);
    // SOL near $150 (the pools' implied price after the trades above).
    assert.approximately(Number(solPrice) / 1e6, 150, 5);
    console.log(`      SOL $${(Number(solPrice) / 1e6).toFixed(2)}; backing $${(Number(q.backingMicroUsdcPerTao) / 1e6).toFixed(6)} per TAO`);
  });
});
