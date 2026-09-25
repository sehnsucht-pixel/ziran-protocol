// Integration tests for tao-amm (ARCHITECTURE.md §1.13 step 4b, §1.14 step 4c-i-a).
// Run with the rest:
//   anchor test -- --features test-timing
//
// Runs after tao-mining.ts (file order). By then the treasury has paired real TAO
// and blessing SOL into the TAO/SOL pool, and the TAO/USDC pool exists but is
// closed. Traders here get TAO the real way: by buying it from the pool.
//
// Test-build stand-ins (never deployed): a 6-decimal mint as USDC (the treasury's),
// and - until step 4c-i-b's Jupiter conversion can open the TAO/USDC pool - a test
// key derived from a published phrase as the protocol's depositor for that pool.
// Production builds pin real USDC and accept only tao-treasury's authority.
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
const SOL = BigInt(1_000_000_000);
const USDC = BigInt(1_000_000);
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
  const treasuryProgram: any = anchor.workspace.TaoTreasury;
  const miningId: PublicKey = (anchor.workspace.TaoMining as any).programId;

  // Test-only stand-in for the treasury's authority on the TAO/USDC pool (see
  // TEST_PROTOCOL_DEPOSITOR in tao-amm): derived from a published phrase.
  const depositor = Keypair.fromSeed(
    createHash("sha256").update("tao-protocol TEST-ONLY protocol depositor stand-in (never valid in production builds)").digest()
  );
  const trader = Keypair.generate();
  const lper = Keypair.generate();
  const stranger = Keypair.generate();

  const apda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, amm.programId)[0];
  const tpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, treasuryProgram.programId)[0];
  const config = apda(Buffer.from("amm_config"));
  const poolFor = (quote: PublicKey) => apda(Buffer.from("pool"), quote.toBuffer());
  const acct = (seed: string, pool: PublicKey) => apda(Buffer.from(seed), pool.toBuffer());
  const taoMint = PublicKey.findProgramAddressSync([Buffer.from("tao_mint")], miningId)[0];
  const waitingRoom = PublicKey.findProgramAddressSync([Buffer.from("treasury_tao")], miningId)[0];
  const opPool = (role: string, mint: PublicKey) => tpda(Buffer.from(role), mint.toBuffer());
  const solPool = poolFor(NATIVE_MINT);
  let usdcMint: PublicKey, usdcPool: PublicKey;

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
  const acc: Record<string, PublicKey> = {};

  const poolAccounts = (pool: PublicKey) => ({
    pool,
    taoVault: acct("tao_vault", pool),
    quoteVault: acct("quote_vault", pool),
    lpMint: acct("lp_mint", pool),
    protocolLp: acct("protocol_lp", pool),
  });
  const addProtocol = (pool: PublicKey, who: Keypair, tao: bigint, quote: bigint, srcTao: PublicKey, srcQuote: PublicKey) =>
    amm.methods.addProtocolLiquidity(bn(tao), bn(quote), bn(0)).accounts({
      depositor: who.publicKey, config, ...poolAccounts(pool), depositorTao: srcTao, depositorQuote: srcQuote, tokenProgram: TOKEN_PROGRAM_ID,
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
  const collectAccounts = (pool: PublicKey, quoteMint: PublicKey) => ({
    ...poolAccounts(pool),
    treasuryQuoteReserve: tpda(Buffer.from(quoteMint.equals(NATIVE_MINT) ? "sol_reserve" : "usdc_reserve")),
    treasuryWaitingRoom: waitingRoom,
    indexerPoolQuote: opPool("indexer_pool", quoteMint),
    indexerPoolTao: opPool("indexer_pool", taoMint),
    keeperPoolQuote: opPool("keeper_pool", quoteMint),
    keeperPoolTao: opPool("keeper_pool", taoMint),
    tokenProgram: TOKEN_PROGRAM_ID,
  });
  const collect = (pool: PublicKey, quoteMint: PublicKey) =>
    amm.methods.collectProtocolFees().accounts(collectAccounts(pool, quoteMint)).rpc();

  /** Off-chain replica of math::swap_out. */
  function expectedSwap(amountIn: bigint, rIn: bigint, rOut: bigint, feeBps = BigInt(30)) {
    const fee = ceilDiv(amountIn * feeBps, BigInt(10_000));
    const net = amountIn - fee;
    return { out: (rOut * net) / (rIn + net), fee };
  }
  const split = (x: bigint) => {
    const i = (x * BigInt(40)) / BigInt(100), k = (x * BigInt(10)) / BigInt(100);
    return { treasury: x - i - k, indexers: i, keepers: k };
  };

  it("setup: the TAO/SOL pool was opened by the treasury's pairing; TAO/USDC stays closed until the protocol's first deposit", async () => {
    for (const k of [depositor, trader, lper, stranger]) {
      await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: k.publicKey, lamports: 50 * LAMPORTS_PER_SOL })], [payer]);
    }
    const cfg = await amm.account.ammConfig.fetch(config, "processed");
    assert.ok(cfg.taoMint.equals(taoMint), "the real TAO mint");
    assert.equal(cfg.feeBps, 30); // 0.30% default
    const t = await treasuryProgram.account.treasury.fetch(tpda(Buffer.from("treasury")), "processed");
    usdcMint = t.usdcMint;
    usdcPool = poolFor(usdcMint);
    assert.isTrue((await fetchPool(solPool)).open);
    assert.isFalse((await fetchPool(usdcPool)).open);

    // Only SOL or USDC can be the quote side (a 9-decimal mint is neither).
    const other = await createMint(9);
    await expectAnchorError(() => amm.methods.createPool().accounts({
      payer: payer.publicKey, config, taoMint, quoteMint: other, ...poolAccounts(poolFor(other)),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc(), "WrongMint");

    // Token accounts. Everyone who wants TAO buys it from the TAO/SOL pool.
    acc.trTao = await tokenAccount(taoMint, trader.publicKey);
    acc.trSol = await tokenAccount(NATIVE_MINT, trader.publicKey, BigInt(20) * SOL);
    acc.lpTao = await tokenAccount(taoMint, lper.publicKey);
    acc.lpSol = await tokenAccount(NATIVE_MINT, lper.publicKey, BigInt(20) * SOL);
    acc.lpLp = await tokenAccount(acct("lp_mint", solPool), lper.publicKey);
    acc.depTao = await tokenAccount(taoMint, depositor.publicKey);
    acc.depSol = await tokenAccount(NATIVE_MINT, depositor.publicKey, BigInt(20) * SOL);
    acc.depUsdc = await tokenAccount(usdcMint, depositor.publicKey);
    acc.stTao = await tokenAccount(taoMint, stranger.publicKey);
    acc.stUsdc = await tokenAccount(usdcMint, stranger.publicKey);
    await mintTo(usdcMint, acc.stUsdc, BigInt(10) * USDC);
    acc.stLp = await tokenAccount(acct("lp_mint", usdcPool), stranger.publicKey);

    // Closed pool: no outside liquidity, no trading, and a stranger can't set the price.
    await expectAnchorError(() => addLiquidity(usdcPool, stranger, BigInt(1_000), BigInt(1) << BigInt(60), BigInt(1) << BigInt(60), acc.stTao, acc.stUsdc, acc.stLp), "PoolNotOpen");
    await expectAnchorError(() => swap(usdcPool, stranger, USDC, BigInt(0), false, acc.stUsdc, acc.stTao), "PoolNotOpen");
    await expectAnchorError(() => addProtocol(usdcPool, stranger, BigInt(1), USDC, acc.stTao, acc.stUsdc), "NotProtocolDepositor");
    // ...nor add protocol liquidity to the open TAO/SOL pool.
    const stSol = await tokenAccount(NATIVE_MINT, stranger.publicKey, SOL);
    await expectAnchorError(() => addProtocol(solPool, stranger, BigInt(0), SOL, acc.stTao, stSol), "NotProtocolDepositor");
  });

  it("swaps: constant product, fee stays in the pool, min-out enforced; only protocol-owned liquidity owes operations", async () => {
    // Buy TAO with 1 SOL. (The protocol owns all of this pool so far.)
    const p = await fetchPool(solPool);
    const protocolLp = await balance(acct("protocol_lp", solPool));
    const { out, fee } = expectedSwap(SOL, big(p.quoteReserve), big(p.taoReserve));
    await expectAnchorError(() => swap(solPool, trader, SOL, out + BigInt(1), false, acc.trSol, acc.trTao), "SlippageExceeded");
    await swap(solPool, trader, SOL, out, false, acc.trSol, acc.trTao);
    assert.equal(await balance(acc.trTao), out);
    const p1 = await fetchPool(solPool);
    assert.equal(big(p1.quoteReserve), big(p.quoteReserve) + SOL); // fee included
    assert.equal(big(p1.taoReserve), big(p.taoReserve) - out);
    const owed = (fee * BigInt(4) * protocolLp) / (BigInt(10) * big(p.lpSupply));
    assert.equal(big(p1.opsOwedQuote) - big(p.opsOwedQuote), owed);
    console.log(`      1 SOL -> ${Number(out) / 1e9} TAO; fee ${Number(fee) / 1e9} SOL, ${Number(owed) / 1e9} SOL owed to operations`);

    // Sell a tenth of it back: the TAO fee stays in the pool (Genesis) and owes nothing.
    const sell = out / BigInt(10);
    const e2 = expectedSwap(sell, big(p1.taoReserve), big(p1.quoteReserve));
    const s0 = await balance(acc.trSol);
    await swap(solPool, trader, sell, e2.out, true, acc.trTao, acc.trSol);
    assert.equal((await balance(acc.trSol)) - s0, e2.out);
    const p2 = await fetchPool(solPool);
    assert.equal(big(p2.taoFeesTotal) - big(p1.taoFeesTotal), e2.fee);
    assert.equal(big(p2.opsOwedQuote), big(p1.opsOwedQuote));
    assert.isTrue(big(p2.taoReserve) * big(p2.quoteReserve) > big(p.taoReserve) * big(p.quoteReserve), "k never falls");
  });

  it("outside LP joins at the pool's ratio, keeps all its fees, and can't touch the protocol's LP", async () => {
    // Get TAO the real way, then add liquidity worth about a quarter of the pool.
    let p = await fetchPool(solPool);
    const e = expectedSwap(BigInt(4) * SOL, big(p.quoteReserve), big(p.taoReserve));
    await swap(solPool, lper, BigInt(4) * SOL, e.out, false, acc.lpSol, acc.lpTao);
    p = await fetchPool(solPool);
    const L = big(p.lpSupply);
    const taoHeld = await balance(acc.lpTao);
    const lp = (taoHeld * L) / big(p.taoReserve);
    const wantTao = ceilDiv(lp * big(p.taoReserve), L);
    const wantSol = ceilDiv(lp * big(p.quoteReserve), L);
    await expectAnchorError(() => addLiquidity(solPool, lper, lp, wantTao - BigInt(1), wantSol, acc.lpTao, acc.lpSol, acc.lpLp), "SlippageExceeded");
    const [t0, s0] = [await balance(acc.lpTao), await balance(acc.lpSol)];
    await addLiquidity(solPool, lper, lp, wantTao, wantSol, acc.lpTao, acc.lpSol, acc.lpLp);
    assert.equal(t0 - (await balance(acc.lpTao)), wantTao);
    assert.equal(s0 - (await balance(acc.lpSol)), wantSol);
    assert.equal(await balance(acc.lpLp), lp);

    // A trade now: the operations share counts only the protocol's part of the pool.
    const before = await fetchPool(solPool);
    const protocolLp = await balance(acct("protocol_lp", solPool));
    const t = expectedSwap(BigInt(2) * SOL, big(before.quoteReserve), big(before.taoReserve));
    await swap(solPool, trader, BigInt(2) * SOL, t.out, false, acc.trSol, acc.trTao);
    const after = await fetchPool(solPool);
    const owed = (t.fee * BigInt(4) * protocolLp) / (BigInt(10) * big(before.lpSupply));
    assert.equal(big(after.opsOwedQuote) - big(before.opsOwedQuote), owed);
    assert.isTrue(owed < (t.fee * BigInt(4)) / BigInt(10), "less than 40% of the whole fee: the outside LP keeps its part");

    // Nobody can withdraw the protocol's position: its LP account belongs to the pool.
    await expectAnchorError(() => removeLiquidity(solPool, lper, BigInt(1), acct("protocol_lp", solPool), acc.lpTao, acc.lpSol), "ConstraintTokenOwner");
  });

  it("collect_protocol_fees: cashes in only protocol LP and routes it 50/40/10 to the treasury, indexers and keepers", async () => {
    const p = await fetchPool(solPool);
    const pl0 = await balance(acct("protocol_lp", solPool));
    const L = big(p.lpSupply), rq = big(p.quoteReserve), rt = big(p.taoReserve);
    const owed = big(p.opsOwedQuote);
    const burn = (L * owed) / (BigInt(2) * rq);
    const qOut = (burn * rq) / L, tOut = (burn * rt) / L;
    const dest = collectAccounts(solPool, NATIVE_MINT);
    const before: Record<string, bigint> = {};
    for (const k of ["treasuryQuoteReserve", "treasuryWaitingRoom", "indexerPoolQuote", "indexerPoolTao", "keeperPoolQuote", "keeperPoolTao"]) {
      before[k] = await balance((dest as any)[k]);
    }

    await collect(solPool, NATIVE_MINT);
    const p1 = await fetchPool(solPool);
    assert.equal(pl0 - (await balance(acct("protocol_lp", solPool))), burn);
    assert.equal(big(p1.lpSupply), L - burn);
    // Decision WW: both tokens split 50/40/10; the treasury's TAO goes to the waiting room.
    const q = split(qOut), tt = split(tOut);
    const got = async (k: string) => (await balance((dest as any)[k])) - before[k];
    assert.equal(await got("treasuryQuoteReserve"), q.treasury);
    assert.equal(await got("indexerPoolQuote"), q.indexers);
    assert.equal(await got("keeperPoolQuote"), q.keepers);
    assert.equal(await got("treasuryWaitingRoom"), tt.treasury);
    assert.equal(await got("indexerPoolTao"), tt.indexers);
    assert.equal(await got("keeperPoolTao"), tt.keepers);
    console.log(`      collected ${Number(qOut) / 1e9} SOL + ${Number(tOut) / 1e9} TAO: reserve ${Number(q.treasury) / 1e9} SOL, indexers ${Number(q.indexers) / 1e9}, keepers ${Number(q.keepers) / 1e9}`);
    // Settled rounds up (the debt always shrinks); withdrawals round down.
    let settled = ceilDiv(BigInt(2) * burn * rq, L);
    if (settled > owed) settled = owed;
    assert.equal(big(p1.opsOwedQuote), owed - settled);
    // Each remaining LP unit is backed by at least as much of each token as before.
    assert.isTrue(big(p1.quoteReserve) * L >= rq * big(p1.lpSupply));
    assert.isTrue(big(p1.taoReserve) * L >= rt * big(p1.lpSupply));
    await expectAnchorError(() => collect(solPool, NATIVE_MINT), "NothingToCollect");
    // Fees can't be routed anywhere else: a stranger's account in place of the reserve.
    const fake = await tokenAccount(NATIVE_MINT, stranger.publicKey);
    await swap(solPool, trader, SOL, BigInt(1), false, acc.trSol, acc.trTao);
    await expectAnchorError(
      () => amm.methods.collectProtocolFees().accounts({ ...dest, treasuryQuoteReserve: fake }).rpc(),
      "ConstraintSeeds"
    );

    // The outside LP leaves with exactly its share of the pool - fees included.
    const p2 = await fetchPool(solPool);
    const lp = await balance(acc.lpLp);
    const wantTao = (lp * big(p2.taoReserve)) / big(p2.lpSupply);
    const wantSol = (lp * big(p2.quoteReserve)) / big(p2.lpSupply);
    const [t0, s0] = [await balance(acc.lpTao), await balance(acc.lpSol)];
    await removeLiquidity(solPool, lper, lp, acc.lpLp, acc.lpTao, acc.lpSol);
    assert.equal((await balance(acc.lpTao)) - t0, wantTao);
    assert.equal((await balance(acc.lpSol)) - s0, wantSol);
  });

  it("TAO/USDC opens with the protocol's first deposit (test stand-in until 4c-i-b), setting SOL near $150", async () => {
    // The stand-in buys TAO, then deposits it with USDC so SOL is worth ~$150.
    let p = await fetchPool(solPool);
    const e = expectedSwap(BigInt(5) * SOL, big(p.quoteReserve), big(p.taoReserve));
    await swap(solPool, depositor, BigInt(5) * SOL, e.out, false, acc.depSol, acc.depTao);
    p = await fetchPool(solPool);
    const tao = await balance(acc.depTao);
    // USDC per TAO = (SOL per TAO) x $150.
    const usdc = (tao * big(p.quoteReserve) * BigInt(150) * USDC) / (big(p.taoReserve) * SOL);
    await mintTo(usdcMint, acc.depUsdc, usdc);
    await addProtocol(usdcPool, depositor, tao, usdc, acc.depTao, acc.depUsdc);
    const u = await fetchPool(usdcPool);
    assert.isTrue(u.open);
    assert.equal(big(u.taoReserve), tao);
    assert.equal(big(u.quoteReserve), usdc);
    assert.equal(await balance(acct("protocol_lp", usdcPool)), isqrt(tao * usdc) - BigInt(1000));
  });

  it("the fee can only be changed by tao-governance", async () => {
    await expectAnchorError(
      () => amm.methods.setFee(20).accounts({ governanceAuthority: stranger.publicKey, config }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );
    assert.equal((await amm.account.ammConfig.fetch(config, "processed")).feeBps, 30);
  });

  it("time-weighted price: the accumulator grows by price x seconds (decision EE)", async () => {
    const p0 = await fetchPool(usdcPool);
    await new Promise((r) => setTimeout(r, 2500));
    await mintTo(usdcMint, acc.stUsdc, BigInt(100) * USDC);
    await swap(usdcPool, stranger, BigInt(1) * USDC, BigInt(1), false, acc.stUsdc, acc.stTao);
    const p1 = await fetchPool(usdcPool);
    const dt = big(p1.lastUpdate) - big(p0.lastUpdate);
    assert.isTrue(dt >= BigInt(2), `elapsed ${dt}s`);
    const price = (big(p0.quoteReserve) * Q64) / big(p0.taoReserve);
    assert.equal((big(p1.priceCumulativeQ64) - big(p0.priceCumulativeQ64) + U128) % U128, (price * dt) % U128);
  });

  it("backing per TAO: treasury reserves + the SOL/USDC side of protocol LP, over TAO supply (decision V)", async () => {
    const q = await amm.methods.quoteBacking().accounts({
      config, solPool, usdcPool,
      solProtocolLp: acct("protocol_lp", solPool),
      usdcProtocolLp: acct("protocol_lp", usdcPool),
      treasurySolReserve: tpda(Buffer.from("sol_reserve")),
      treasuryUsdcReserve: tpda(Buffer.from("usdc_reserve")),
      taoMint,
    }).view();

    const sp = await fetchPool(solPool), up = await fetchPool(usdcPool);
    const ONE = BigInt(1_000_000_000);
    const pSol = (big(sp.quoteReserve) * (await balance(acct("protocol_lp", solPool)))) / big(sp.lpSupply);
    const pUsdc = (big(up.quoteReserve) * (await balance(acct("protocol_lp", usdcPool)))) / big(up.lpSupply);
    const solPrice = (big(up.quoteReserve) * big(sp.taoReserve) * ONE) / (big(up.taoReserve) * big(sp.quoteReserve));
    const reserveSol = await balance(tpda(Buffer.from("sol_reserve")));
    const reserveUsdc = await balance(tpda(Buffer.from("usdc_reserve")));
    const total = pUsdc + reserveUsdc + ((pSol + reserveSol) * solPrice) / ONE;
    const supply = BigInt((await conn.getTokenSupply(taoMint, "processed")).value.amount);

    assert.isTrue(reserveSol > BigInt(0), "the treasury's share of collected fees is in the SOL reserve");
    assert.equal(big(q.protocolLpSol), pSol);
    assert.equal(big(q.protocolLpUsdc), pUsdc);
    assert.equal(big(q.reserveSol), reserveSol);
    assert.equal(big(q.solPriceMicroUsdc), solPrice);
    assert.equal(big(q.totalValueMicroUsdc), total);
    assert.equal(big(q.taoSupply), supply);
    assert.equal(big(q.backingMicroUsdcPerTao), (total * ONE) / supply);
    assert.approximately(Number(solPrice) / 1e6, 150, 5);
    console.log(`      SOL $${(Number(solPrice) / 1e6).toFixed(2)}; backing $${(Number(q.backingMicroUsdcPerTao) / 1e6).toFixed(6)} per TAO`);
  });
});
