// Integration tests for ziran-amm (ARCHITECTURE.md §1.13 step 4b, §1.14 step 4c-i-a).
// Run with the rest:
//   anchor test -- --features test-timing
//
// Runs after ziran-mining.ts (file order). By then the treasury has paired real ZIRAN
// and blessing SOL into the ZIRAN/SOL pool, and the ZIRAN/USDC pool exists but is
// closed. Traders here get ZIRAN the real way: by buying it from the pool.
//
// Test-build stand-ins (never deployed): a 6-decimal mint as USDC (the treasury's),
// and a fixture for Pyth's SOL/USD price account at its real address
// (tests/fixtures/make-pyth-fixture.cjs). The Jupiter swap inside a USDC
// conversion is played by a converter that already holds USDC - the program never
// calls Jupiter, it only checks what comes back. Production builds pin real USDC,
// and only ziran-treasury's authority can ever deposit protocol liquidity.
//
// Every number is re-derived off-chain with the same integer formulas.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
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

/** For raw transactions: expect failure, matching the error text or program logs. */
async function expectTxError(fn: () => Promise<unknown>, needle: string) {
  try {
    await fn();
  } catch (err: any) {
    const text = String(err) + " " + (err?.transactionLogs ?? err?.logs ?? []).join(" ");
    assert.include(text.toLowerCase(), needle.toLowerCase(), `expected ${needle}, got: ${text}`);
    return;
  }
  assert.fail(`expected ${needle}, but the transaction succeeded`);
}

const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
// Pyth's sponsored SOL/USD price account; locally a fixture (tests/fixtures/).
const PYTH_SOL_USD = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const SOL = BigInt(1_000_000_000);
const USDC = BigInt(1_000_000);
const Q64 = BigInt(1) << BigInt(64);
/** 39C: a conversion takes the whole queue or at least 0.1 SOL. */
const MIN_CONVERSION = BigInt(100_000_000);
/** Left in the USDC queue by the first conversion, for the 39D check after the opening. */
const KEEP_QUEUED = BigInt(500_000_000);
/** Test-timing price log: a reading at most every 3 s; the settled reference is 12 s old. */
const OBS_INTERVAL = 3, LOOKBACK = 12;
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

describe("ziran-amm: the protocol's ZIRAN/SOL and ZIRAN/USDC pools", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;
  const amm: any = anchor.workspace.ZiranAmm;
  const treasuryProgram: any = anchor.workspace.ZiranTreasury;
  const miningId: PublicKey = (anchor.workspace.ZiranMining as any).programId;

  const trader = Keypair.generate();
  const lper = Keypair.generate();
  const stranger = Keypair.generate();

  const apda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, amm.programId)[0];
  const tpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, treasuryProgram.programId)[0];
  const config = apda(Buffer.from("amm_config"));
  const poolFor = (quote: PublicKey) => apda(Buffer.from("pool"), quote.toBuffer());
  const acct = (seed: string, pool: PublicKey) => apda(Buffer.from(seed), pool.toBuffer());
  const ziranMint = PublicKey.findProgramAddressSync([Buffer.from("ziran_mint")], miningId)[0];
  const waitingRoom = PublicKey.findProgramAddressSync([Buffer.from("treasury_ziran")], miningId)[0];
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
    ziranVault: acct("ziran_vault", pool),
    quoteVault: acct("quote_vault", pool),
    lpMint: acct("lp_mint", pool),
    protocolLp: acct("protocol_lp", pool),
  });
  const addProtocol = (pool: PublicKey, who: Keypair, ziran: bigint, quote: bigint, srcZiran: PublicKey, srcQuote: PublicKey) =>
    amm.methods.addProtocolLiquidity(bn(ziran), bn(quote), bn(0)).accounts({
      depositor: who.publicKey, config, ...poolAccounts(pool), depositorZiran: srcZiran, depositorQuote: srcQuote, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();
  const addLiquidity = (pool: PublicKey, who: Keypair, lp: bigint, maxZiran: bigint, maxQuote: bigint, t: PublicKey, q: PublicKey, l: PublicKey) =>
    amm.methods.addLiquidity(bn(lp), bn(maxZiran), bn(maxQuote)).accounts({
      user: who.publicKey, config, ...poolAccounts(pool), userZiran: t, userQuote: q, userLp: l, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();
  const removeLiquidity = (pool: PublicKey, who: Keypair, lp: bigint, l: PublicKey, t: PublicKey, q: PublicKey) =>
    amm.methods.removeLiquidity(bn(lp), bn(0), bn(0)).accounts({
      user: who.publicKey, ...poolAccounts(pool), userLp: l, userZiran: t, userQuote: q, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();
  const swap = (pool: PublicKey, who: Keypair, amountIn: bigint, minOut: bigint, ziranIn: boolean, src: PublicKey, dst: PublicKey) =>
    amm.methods.swap(bn(amountIn), bn(minOut), ziranIn).accounts({
      user: who.publicKey, config, ...poolAccounts(pool), userSource: src, userDestination: dst, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([who]).rpc();
  const burnVault = tpda(Buffer.from("burn_vault"));
  const collectAccounts = (pool: PublicKey, quoteMint: PublicKey) => ({
    ...poolAccounts(pool),
    treasuryQuoteReserve: tpda(Buffer.from(quoteMint.equals(NATIVE_MINT) ? "sol_reserve" : "usdc_reserve")),
    indexerPoolQuote: opPool("indexer_pool", quoteMint),
    keeperPoolQuote: opPool("keeper_pool", quoteMint),
    treasuryBurnVault: burnVault,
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
    const i = (x * BigInt(10)) / BigInt(100), k = (x * BigInt(40)) / BigInt(100); // decision 16A: keepers 40%, indexers 10%
    return { treasury: x - i - k, indexers: i, keepers: k };
  };

  it("setup: the ZIRAN/SOL pool was opened by the treasury's pairing; ZIRAN/USDC stays closed until the protocol's first deposit", async () => {
    for (const k of [trader, lper, stranger]) {
      await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: k.publicKey, lamports: 50 * LAMPORTS_PER_SOL })], [payer]);
    }
    const cfg = await amm.account.ammConfig.fetch(config, "processed");
    assert.ok(cfg.ziranMint.equals(ziranMint), "the real ZIRAN mint");
    assert.equal(cfg.feeBps, 30); // 0.30% default
    const t = await treasuryProgram.account.treasury.fetch(tpda(Buffer.from("treasury")), "processed");
    usdcMint = t.usdcMint;
    usdcPool = poolFor(usdcMint);
    assert.isTrue((await fetchPool(solPool)).open);
    assert.isFalse((await fetchPool(usdcPool)).open);

    // Only SOL or USDC can be the quote side (a 9-decimal mint is neither).
    const other = await createMint(9);
    await expectAnchorError(() => amm.methods.createPool().accounts({
      payer: payer.publicKey, config, ziranMint, quoteMint: other, ...poolAccounts(poolFor(other)),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc(), "WrongMint");

    // Token accounts. Everyone who wants ZIRAN buys it from the ZIRAN/SOL pool.
    acc.trZiran = await tokenAccount(ziranMint, trader.publicKey);
    acc.trSol = await tokenAccount(NATIVE_MINT, trader.publicKey, BigInt(20) * SOL);
    acc.lpZiran = await tokenAccount(ziranMint, lper.publicKey);
    acc.lpSol = await tokenAccount(NATIVE_MINT, lper.publicKey, BigInt(20) * SOL);
    acc.lpLp = await tokenAccount(acct("lp_mint", solPool), lper.publicKey);
    acc.stZiran = await tokenAccount(ziranMint, stranger.publicKey);
    acc.stUsdc = await tokenAccount(usdcMint, stranger.publicKey);
    await mintTo(usdcMint, acc.stUsdc, BigInt(10) * USDC);
    acc.stLp = await tokenAccount(acct("lp_mint", usdcPool), stranger.publicKey);

    // Closed pool: no outside liquidity, no trading, and a stranger can't set the price.
    await expectAnchorError(() => addLiquidity(usdcPool, stranger, BigInt(1_000), BigInt(1) << BigInt(60), BigInt(1) << BigInt(60), acc.stZiran, acc.stUsdc, acc.stLp), "PoolNotOpen");
    await expectAnchorError(() => swap(usdcPool, stranger, USDC, BigInt(0), false, acc.stUsdc, acc.stZiran), "PoolNotOpen");
    await expectAnchorError(() => addProtocol(usdcPool, stranger, BigInt(1), USDC, acc.stZiran, acc.stUsdc), "NotProtocolDepositor");
    // ...nor add protocol liquidity to the open ZIRAN/SOL pool.
    const stSol = await tokenAccount(NATIVE_MINT, stranger.publicKey, SOL);
    await expectAnchorError(() => addProtocol(solPool, stranger, BigInt(0), SOL, acc.stZiran, stSol), "NotProtocolDepositor");
  });

  it("swaps: constant product, fee stays in the pool, min-out enforced; only protocol-owned liquidity owes operations", async () => {
    // Buy ZIRAN with 1 SOL. (The protocol owns all of this pool so far.)
    const p = await fetchPool(solPool);
    const protocolLp = await balance(acct("protocol_lp", solPool));
    const { out, fee } = expectedSwap(SOL, big(p.quoteReserve), big(p.ziranReserve));
    await expectAnchorError(() => swap(solPool, trader, SOL, out + BigInt(1), false, acc.trSol, acc.trZiran), "SlippageExceeded");
    await swap(solPool, trader, SOL, out, false, acc.trSol, acc.trZiran);
    assert.equal(await balance(acc.trZiran), out);
    const p1 = await fetchPool(solPool);
    assert.equal(big(p1.quoteReserve), big(p.quoteReserve) + SOL); // fee included
    assert.equal(big(p1.ziranReserve), big(p.ziranReserve) - out);
    const owed = (fee * BigInt(4) * protocolLp) / (BigInt(10) * big(p.lpSupply));
    assert.equal(big(p1.opsOwedQuote) - big(p.opsOwedQuote), owed);
    console.log(`      1 SOL -> ${Number(out) / 1e9} ZIRAN; fee ${Number(fee) / 1e9} SOL, ${Number(owed) / 1e9} SOL owed to operations`);

    // Sell a tenth of it back: the ZIRAN fee stays in the pool (Genesis) and owes nothing.
    const sell = out / BigInt(10);
    const e2 = expectedSwap(sell, big(p1.ziranReserve), big(p1.quoteReserve));
    const s0 = await balance(acc.trSol);
    await swap(solPool, trader, sell, e2.out, true, acc.trZiran, acc.trSol);
    assert.equal((await balance(acc.trSol)) - s0, e2.out);
    const p2 = await fetchPool(solPool);
    assert.equal(big(p2.ziranFeesTotal) - big(p1.ziranFeesTotal), e2.fee);
    assert.equal(big(p2.opsOwedQuote), big(p1.opsOwedQuote));
    assert.isTrue(big(p2.ziranReserve) * big(p2.quoteReserve) > big(p.ziranReserve) * big(p.quoteReserve), "k never falls");
  });

  it("outside LP joins at the pool's ratio, keeps all its fees, and can't touch the protocol's LP", async () => {
    // Get ZIRAN the real way, then add liquidity worth about a quarter of the pool.
    let p = await fetchPool(solPool);
    const e = expectedSwap(BigInt(4) * SOL, big(p.quoteReserve), big(p.ziranReserve));
    await swap(solPool, lper, BigInt(4) * SOL, e.out, false, acc.lpSol, acc.lpZiran);
    p = await fetchPool(solPool);
    const L = big(p.lpSupply);
    const ziranHeld = await balance(acc.lpZiran);
    const lp = (ziranHeld * L) / big(p.ziranReserve);
    const wantZiran = ceilDiv(lp * big(p.ziranReserve), L);
    const wantSol = ceilDiv(lp * big(p.quoteReserve), L);
    await expectAnchorError(() => addLiquidity(solPool, lper, lp, wantZiran - BigInt(1), wantSol, acc.lpZiran, acc.lpSol, acc.lpLp), "SlippageExceeded");
    const [t0, s0] = [await balance(acc.lpZiran), await balance(acc.lpSol)];
    await addLiquidity(solPool, lper, lp, wantZiran, wantSol, acc.lpZiran, acc.lpSol, acc.lpLp);
    assert.equal(t0 - (await balance(acc.lpZiran)), wantZiran);
    assert.equal(s0 - (await balance(acc.lpSol)), wantSol);
    assert.equal(await balance(acc.lpLp), lp);

    // A trade now: the operations share counts only the protocol's part of the pool.
    const before = await fetchPool(solPool);
    const protocolLp = await balance(acct("protocol_lp", solPool));
    const t = expectedSwap(BigInt(2) * SOL, big(before.quoteReserve), big(before.ziranReserve));
    await swap(solPool, trader, BigInt(2) * SOL, t.out, false, acc.trSol, acc.trZiran);
    const after = await fetchPool(solPool);
    const owed = (t.fee * BigInt(4) * protocolLp) / (BigInt(10) * big(before.lpSupply));
    assert.equal(big(after.opsOwedQuote) - big(before.opsOwedQuote), owed);
    assert.isTrue(owed < (t.fee * BigInt(4)) / BigInt(10), "less than 40% of the whole fee: the outside LP keeps its part");

    // Nobody can withdraw the protocol's position: its LP account belongs to the pool.
    await expectAnchorError(() => removeLiquidity(solPool, lper, BigInt(1), acct("protocol_lp", solPool), acc.lpZiran, acc.lpSol), "ConstraintTokenOwner");
  });

  it("collect_protocol_fees: the SOL carve-out is paid as SOL, 50/40/10 to the treasury, keepers and indexers, by burning protocol LP only (25A, 25D, 26A)", async () => {
    // Sells in Genesis owe nothing: ZIRAN fees stay in the pool (25B).
    const g0 = await fetchPool(solPool);
    await swap(solPool, trader, (await balance(acc.trZiran)) / BigInt(4), BigInt(1), true, acc.trZiran, acc.trSol);
    assert.equal(big((await fetchPool(solPool)).burnOwedZiran), BigInt(0), "Genesis: a sell owes nothing to burn");
    assert.equal(big((await fetchPool(solPool)).opsOwedQuote), big(g0.opsOwedQuote), "and nothing to operations");
    const p = await fetchPool(solPool);
    const pl0 = await balance(acct("protocol_lp", solPool));
    const L = big(p.lpSupply), rq = big(p.quoteReserve), rt = big(p.ziranReserve);
    const owed = big(p.opsOwedQuote);
    const dest = collectAccounts(solPool, NATIVE_MINT);
    const before: Record<string, bigint> = {};
    for (const k of ["treasuryQuoteReserve", "indexerPoolQuote", "keeperPoolQuote"]) before[k] = await balance((dest as any)[k]);
    const waiting0 = await balance(waitingRoom), kZiran0 = await balance(opPool("keeper_pool", ziranMint)), iZiran0 = await balance(opPool("indexer_pool", ziranMint));

    await collect(solPool, NATIVE_MINT);
    const p1 = await fetchPool(solPool);
    const burn = pl0 - (await balance(acct("protocol_lp", solPool)));
    assert.isTrue(burn > BigInt(0));
    assert.equal(big(p1.lpSupply), L - burn, "only the protocol's own units were burned");
    // All that was owed came out, as SOL only - the ZIRAN side of the pool untouched.
    assert.equal(big(p1.opsOwedQuote), BigInt(0));
    assert.equal(big(p1.quoteReserve), rq - owed);
    assert.equal(big(p1.ziranReserve), rt);
    const q = split(owed);
    const got = async (k: string) => (await balance((dest as any)[k])) - before[k];
    assert.equal(await got("treasuryQuoteReserve"), q.treasury);
    assert.equal(await got("indexerPoolQuote"), q.indexers);
    assert.equal(await got("keeperPoolQuote"), q.keepers);
    assert.equal(await balance(waitingRoom), waiting0, "no ZIRAN to the treasury (25D)");
    assert.equal(await balance(opPool("keeper_pool", ziranMint)), kZiran0, "no ZIRAN to keepers (25D)");
    assert.equal(await balance(opPool("indexer_pool", ziranMint)), iZiran0, "no ZIRAN to indexers (25D)");
    console.log(`      collected ${Number(owed) / 1e9} SOL for ${burn} protocol LP units: reserve ${Number(q.treasury) / 1e9} SOL, keepers ${Number(q.keepers) / 1e9}, indexers ${Number(q.indexers) / 1e9}`);
    // No other LP unit lost: sqrt(ZIRAN x SOL) per unit didn't go down - (rq - owed) x L^2 >= rq x L1^2.
    const L1 = big(p1.lpSupply);
    assert.isTrue((rq - owed) * L * L >= rq * L1 * L1, "every other LP unit is at least as well off");
    // And the protocol didn't pay more than needed: the exact fair burn is L x (1 - sqrt((rq - owed) / rq));
    // allow the 32-bit rounding of the square root (at most L / 2^31) and a couple of units.
    const isqrt = (n: bigint) => { if (n < BigInt(2)) return n; let x = BigInt(1) << BigInt(Math.ceil(n.toString(2).length / 2)); for (;;) { const y = (x + n / x) / BigInt(2); if (y >= x) return x; x = y; } };
    const fair = L - isqrt((L * L * (rq - owed)) / rq);
    assert.isTrue(burn >= fair - BigInt(1) && burn <= fair + L / BigInt(2 ** 31) + BigInt(2), `burned ${burn}, the fair burn is ${fair}`);
    await expectAnchorError(() => collect(solPool, NATIVE_MINT), "NothingToCollect");
    // Fees can't be routed anywhere else: a stranger's account in place of the reserve.
    const fake = await tokenAccount(NATIVE_MINT, stranger.publicKey);
    await swap(solPool, trader, SOL, BigInt(1), false, acc.trSol, acc.trZiran);
    await expectAnchorError(
      () => amm.methods.collectProtocolFees().accounts({ ...dest, treasuryQuoteReserve: fake }).rpc(),
      "ConstraintSeeds"
    );

    // The outside LP leaves with exactly its share of the pool - fees included.
    const p2 = await fetchPool(solPool);
    const lp = await balance(acc.lpLp);
    const wantZiran = (lp * big(p2.ziranReserve)) / big(p2.lpSupply);
    const wantSol = (lp * big(p2.quoteReserve)) / big(p2.lpSupply);
    const [t0, s0] = [await balance(acc.lpZiran), await balance(acc.lpSol)];
    await removeLiquidity(solPool, lper, lp, acc.lpLp, acc.lpZiran, acc.lpSol);
    assert.equal((await balance(acc.lpZiran)) - t0, wantZiran);
    assert.equal((await balance(acc.lpSol)) - s0, wantSol);
  });

  it("USDC conversion (flash-fill): queued SOL is lent and at least 99% of its Pyth value must come back as USDC in the same transaction", async () => {
    const conv = Keypair.generate();
    await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: conv.publicKey, lamports: LAMPORTS_PER_SOL })], [payer]);
    const convSol = await tokenAccount(NATIVE_MINT, conv.publicKey);
    const convUsdc = await tokenAccount(usdcMint, conv.publicKey);
    const queueSol = tpda(Buffer.from("usdc_queue_sol"));
    const queueUsdc = tpda(Buffer.from("usdc_queue_usdc"));
    const L = await balance(queueSol);
    assert.isTrue(L > BigInt(0), "40% of the first pairing's SOL is queued");
    // Pyth fixture: SOL = $150 (exponent -8). Minimum = value x 99%, rounded down.
    const minUsdc = (((L * BigInt(15_000_000_000)) / BigInt(100_000_000_000)) * BigInt(9_900)) / BigInt(10_000);

    const begin = (amount: bigint, pyth = PYTH_SOL_USD) => treasuryProgram.methods.beginUsdcConversion(bn(amount)).accounts({
      converter: conv.publicKey, treasury: tpda(Buffer.from("treasury")), authority: tpda(Buffer.from("authority")),
      usdcQueueSol: queueSol, converterSol: convSol, pythSolUsd: pyth, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, ammConfig: config, tokenProgram: TOKEN_PROGRAM_ID,
    });
    const finish = () => treasuryProgram.methods.finishUsdcConversion().accounts({
      converter: conv.publicKey, treasury: tpda(Buffer.from("treasury")), converterUsdc: convUsdc, usdcQueueUsdc: queueUsdc, tokenProgram: TOKEN_PROGRAM_ID,
    });

    // Without the finishing step in the same transaction, nothing is lent.
    await expectAnchorError(() => begin(L).signers([conv]).rpc(), "FinishMissing");
    // Only Pyth's pinned SOL/USD account, owned by Pyth's receiver, is accepted as
    // the price (an account anywhere else fails the owner or address pin).
    const fakePrice = Keypair.generate().publicKey;
    await expectAnchorError(() => begin(L, fakePrice).signers([conv]).rpc(), "Constraint");
    // Finishing with nothing started is refused.
    await expectAnchorError(() => finish().signers([conv]).rpc(), "NoConversion");
    // A converter who doesn't deliver the USDC: the whole transaction is undone.
    await expectTxError(async () => send([await begin(L).instruction(), await finish().instruction()], [payer, conv]), "insufficient funds");
    assert.equal(await balance(queueSol), L, "the loan was undone with the transaction");
    assert.equal(await balance(convSol), BigInt(0));

    // 39C: a conversion takes the whole queue or at least 0.1 SOL - a token one can't
    // stand as a counted chore, or unlock a ZIRAN/USDC pairing (39D).
    await expectTxError(async () => send([await begin(BigInt(14)).instruction(), await finish().instruction()], [payer, conv]), "ConversionTooSmall");
    await expectTxError(async () => send([await begin(MIN_CONVERSION - BigInt(1)).instruction(), await finish().instruction()], [payer, conv]), "ConversionTooSmall");

    // Success. (Locally, "the Jupiter swap" is the converter already holding USDC -
    // the program never calls Jupiter, it only checks what comes back.) Half a SOL stays
    // queued, converted after the opening (39D, below).
    const part = L - KEEP_QUEUED;
    const minPart = (((part * BigInt(15_000_000_000)) / BigInt(100_000_000_000)) * BigInt(9_900)) / BigInt(10_000);
    await mintTo(usdcMint, convUsdc, minPart + BigInt(1_000_000)); // $1 more than due
    await send([await begin(part).instruction(), await finish().instruction()], [payer, conv]);
    assert.equal(await balance(queueSol), KEEP_QUEUED);
    assert.equal(await balance(convSol), part, "the SOL went to the converter");
    assert.equal(await balance(queueUsdc), minPart, "exactly the minimum came back");
    assert.equal(await balance(convUsdc), BigInt(1_000_000), "any surplus is the converter's pay");
    const t = await treasuryProgram.account.treasury.fetch(tpda(Buffer.from("treasury")), "processed");
    assert.isFalse(t.conversionActive);
    assert.equal(big(t.solConverted), part);
    assert.equal(big(t.usdcReceived), minPart);
    console.log(`      converted ${Number(part) / 1e9} SOL -> ${Number(minPart) / 1e6} USDC (99% of $150/SOL); ${Number(KEEP_QUEUED) / 1e9} SOL stays queued`);
    assert.isTrue(minUsdc > minPart);
  });

  it("pair_usdc_liquidity opens ZIRAN/USDC at ZIRAN/SOL's settled time-weighted price x Pyth (FFF, 39A); its pairings after wait for a settled reading of their own (39D)", async () => {
    const queueSol = tpda(Buffer.from("usdc_queue_sol"));
    const queueUsdc = tpda(Buffer.from("usdc_queue_usdc"));
    const queueZiran = tpda(Buffer.from("usdc_queue_ziran"));
    const priceLog = (pool: PublicKey) => tpda(Buffer.from("price_log"), pool.toBuffer());
    const [U, T] = [await balance(queueUsdc), await balance(queueZiran)];
    const pair = () => treasuryProgram.methods.pairUsdcLiquidity().accounts({
      treasury: tpda(Buffer.from("treasury")), authority: tpda(Buffer.from("authority")), usdcQueueUsdc: queueUsdc, usdcQueueZiran: queueZiran,
      ammConfig: config, usdcPool, ...poolAccounts(usdcPool), usdcPriceLog: priceLog(usdcPool), solPool, solPriceLog: priceLog(solPool),
      pythSolUsd: PYTH_SOL_USD, ammProgram: amm.programId, tokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();
    const observe = (pool: PublicKey) => treasuryProgram.methods.observePrice().accounts({
      payer: payer.publicKey, treasury: tpda(Buffer.from("treasury")), pool, priceLog: priceLog(pool), systemProgram: SystemProgram.programId,
    }).rpc();
    const chainNow = async () => (await conn.getBlockTime(await conn.getSlot("processed")))!;
    /** Price readings of `pool` for `secs` seconds of chain time, one per interval. */
    const readFor = async (pool: PublicKey, secs: number) => {
      const end = (await chainNow()) + secs;
      while ((await chainNow()) < end) {
        try { await observe(pool); } catch (e: any) { if (!String(e?.error?.errorCode?.code ?? e).includes("TooSoon")) throw e; }
        await new Promise((r) => setTimeout(r, 1000));
      }
    };

    // 39C: a pool that isn't open has nothing to read - no reading, so no counted chore.
    await expectAnchorError(() => observe(usdcPool), "PoolNotOpen");
    // 39A: with no ZIRAN/SOL reading at least the lookback old, the opening waits - it
    // never falls back to spot, nor to "since the last pairing".
    await expectAnchorError(pair, "NoSettledPrice");
    await readFor(solPool, LOOKBACK + 2 * OBS_INTERVAL);
    // A push on ZIRAN/SOL just before the opening: refused (more than 5% off the average).
    const ziran0 = await balance(acc.trZiran);
    await swap(solPool, trader, (SOL * BigInt(3)) / BigInt(2), BigInt(0), false, acc.trSol, acc.trZiran);
    await expectAnchorError(pair, "PriceDeviates");
    await swap(solPool, trader, (await balance(acc.trZiran)) - ziran0, BigInt(0), true, acc.trZiran, acc.trSol);
    // Readings carry on until the settled reference is past the push.
    await readFor(solPool, LOOKBACK + 2 * OBS_INTERVAL);

    const sp = await fetchPool(solPool);
    const log = await treasuryProgram.account.priceLog.fetch(priceLog(solPool), "processed");
    const sig = await pair();

    // Re-derive the opening price for the transaction's on-chain time: ZIRAN/SOL's average
    // from its log's settled reference (the newest reading at least the lookback old) x
    // $150 (Pyth fixture).
    let txInfo: any = null;
    for (let i = 0; i < 60 && !txInfo; i++) {
      txInfo = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!txInfo) await new Promise((r) => setTimeout(r, 500));
    }
    const logged = (txInfo!.meta!.logMessages ?? []).join("\n").match(/Opening ZIRAN\/USDC at (\d+)/);
    assert.ok(logged, "opening price logged");
    const target = BigInt(logged![1]);
    const spot = (big(sp.quoteReserve) * Q64) / big(sp.ziranReserve);
    const readings = (log.obs as any[]).slice(0, log.count).map((o) => ({ at: Number(o.at), cum: big(o.cumulative) }));
    const expectedAt = (now: bigint) => {
      const ref = readings.filter((o) => Number(now) - o.at >= LOOKBACK).sort((x, y) => y.at - x.at)[0];
      const cum = (big(sp.priceCumulativeQ64) + spot * (now - big(sp.lastUpdate))) % U128;
      const twap = ((cum - ref.cum + U128) % U128) / (now - BigInt(ref.at));
      return (twap * BigInt(15_000_000_000)) / BigInt(100_000_000_000);
    };
    const bt = BigInt(txInfo!.blockTime!);
    const candidates = [BigInt(-2), BigInt(-1), BigInt(0), BigInt(1), BigInt(2)].map((d) => expectedAt(bt + d));
    assert.include(candidates.map(String), target.toString(), "opening price = ZIRAN/SOL's settled average x Pyth");

    // Only what fits that price went in; the other side's remainder waits.
    const ziranForAllUsdc = (U * Q64) / target;
    const [t, u] = ziranForAllUsdc <= T ? [ziranForAllUsdc, U] : [T, (T * target) / Q64];
    const pool = await fetchPool(usdcPool);
    assert.isTrue(pool.open);
    assert.equal(big(pool.ziranReserve), t);
    assert.equal(big(pool.quoteReserve), u);
    assert.equal(await balance(acct("protocol_lp", usdcPool)), isqrt(t * u) - BigInt(1000));
    assert.equal(await balance(queueUsdc), U - u);
    assert.equal(await balance(queueZiran), T - t);
    // The leftover waits for the next conversion (once per conversion after opening).
    await expectAnchorError(() => pair(), "NothingToPair");
    const usdcPerZiran = Number((target * BigInt(1_000_000_000)) / Q64) / 1e6;
    console.log(`      opened ZIRAN/USDC at $${usdcPerZiran.toFixed(6)} per ZIRAN: ${Number(t) / 1e9} ZIRAN + ${Number(u) / 1e6} USDC; ${Number(T - t) / 1e9} ZIRAN waits`);

    // 39D: the next conversion (the half SOL left queued) can't be paired at once - the
    // new pool's own log has nothing old enough to compare with yet.
    const conv = Keypair.generate();
    await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: conv.publicKey, lamports: LAMPORTS_PER_SOL })], [payer]);
    const convSol = await tokenAccount(NATIVE_MINT, conv.publicKey);
    const convUsdc = await tokenAccount(usdcMint, conv.publicKey);
    const L2 = await balance(queueSol);
    assert.equal(L2, KEEP_QUEUED);
    const min2 = (((L2 * BigInt(15_000_000_000)) / BigInt(100_000_000_000)) * BigInt(9_900)) / BigInt(10_000);
    await mintTo(usdcMint, convUsdc, min2);
    await send([
      await treasuryProgram.methods.beginUsdcConversion(bn(L2)).accounts({
        converter: conv.publicKey, treasury: tpda(Buffer.from("treasury")), authority: tpda(Buffer.from("authority")),
        usdcQueueSol: queueSol, converterSol: convSol, pythSolUsd: PYTH_SOL_USD, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, ammConfig: config, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction(),
      await treasuryProgram.methods.finishUsdcConversion().accounts({
        converter: conv.publicKey, treasury: tpda(Buffer.from("treasury")), converterUsdc: convUsdc, usdcQueueUsdc: queueUsdc, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction(),
    ], [payer, conv]);
    await expectAnchorError(pair, "NoSettledPrice");
    await readFor(usdcPool, LOOKBACK + 2 * OBS_INTERVAL);
    await pair();
    const tr = await treasuryProgram.account.treasury.fetch(tpda(Buffer.from("treasury")), "processed");
    assert.equal(tr.conversionsPaired, tr.conversionsDone, "paired once the new pool's reading was old enough");
  });

  it("the fee can only be changed by ziran-governance", async () => {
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
    await swap(usdcPool, stranger, BigInt(1) * USDC, BigInt(1), false, acc.stUsdc, acc.stZiran);
    const p1 = await fetchPool(usdcPool);
    const dt = big(p1.lastUpdate) - big(p0.lastUpdate);
    assert.isTrue(dt >= BigInt(2), `elapsed ${dt}s`);
    const price = (big(p0.quoteReserve) * Q64) / big(p0.ziranReserve);
    assert.equal((big(p1.priceCumulativeQ64) - big(p0.priceCumulativeQ64) + U128) % U128, (price * dt) % U128);
  });

  it("backing per ZIRAN: treasury reserves + the SOL/USDC side of protocol LP, over ZIRAN supply (decision V)", async () => {
    const q = await amm.methods.quoteBacking().accounts({
      config, solPool, usdcPool,
      solProtocolLp: acct("protocol_lp", solPool),
      usdcProtocolLp: acct("protocol_lp", usdcPool),
      treasurySolReserve: tpda(Buffer.from("sol_reserve")),
      treasuryUsdcReserve: tpda(Buffer.from("usdc_reserve")),
      ziranMint,
    }).view();

    const sp = await fetchPool(solPool), up = await fetchPool(usdcPool);
    const ONE = BigInt(1_000_000_000);
    const pSol = (big(sp.quoteReserve) * (await balance(acct("protocol_lp", solPool)))) / big(sp.lpSupply);
    const pUsdc = (big(up.quoteReserve) * (await balance(acct("protocol_lp", usdcPool)))) / big(up.lpSupply);
    const solPrice = (big(up.quoteReserve) * big(sp.ziranReserve) * ONE) / (big(up.ziranReserve) * big(sp.quoteReserve));
    const reserveSol = await balance(tpda(Buffer.from("sol_reserve")));
    const reserveUsdc = await balance(tpda(Buffer.from("usdc_reserve")));
    const total = pUsdc + reserveUsdc + ((pSol + reserveSol) * solPrice) / ONE;
    const supply = BigInt((await conn.getTokenSupply(ziranMint, "processed")).value.amount);

    assert.isTrue(reserveSol > BigInt(0), "the treasury's share of collected fees is in the SOL reserve");
    assert.equal(big(q.protocolLpSol), pSol);
    assert.equal(big(q.protocolLpUsdc), pUsdc);
    assert.equal(big(q.reserveSol), reserveSol);
    assert.equal(big(q.solPriceMicroUsdc), solPrice);
    assert.equal(big(q.totalValueMicroUsdc), total);
    assert.equal(big(q.ziranSupply), supply);
    assert.equal(big(q.backingMicroUsdcPerZiran), (total * ONE) / supply);
    console.log(`      SOL $${(Number(solPrice) / 1e6).toFixed(2)}; backing $${(Number(q.backingMicroUsdcPerZiran) / 1e6).toFixed(6)} per ZIRAN`);
  });
});
