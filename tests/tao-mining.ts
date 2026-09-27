// Integration tests for tao-mining, run against solana-test-validator via
// `anchor test` (see docs/WALKTHROUGHS.md).
//
// MUST be run with short test timings (3-hour windows are 60 seconds):
//   anchor test -- --features test-timing
//
// Covers, the way it will run for real:
//   initialize -> keepers (x3) and an indexer stake in tao-keeper / tao-indexer ->
//   start_genesis -> countdown -> open_window (window 0 = character 0) ->
//   the blessed wallet sends an ORDINARY transaction (passive mining,
//   ARCHITECTURE.md §1.2 - there is no mine() instruction) ->
//   submit_fact (2 of 3 keepers, reaching 2/3 consensus) ->
//   wait out RESOLUTION_DELAY_SLOTS -> resolve_outcome ->
//   window duration elapses -> close_window (character revealed) -> next window
// plus the guards: facts about unblessed wallets, about transactions sent before a
// wallet was blessed, or about transactions outside the window's open period are
// refused on-chain; windows can't open during the countdown, overlap, or close
// early. Blessing (step 2b): the wallet signs and pays exactly 0.1 SOL into the
// liquidity vault, only while a window is open, up to the window's 82 - chapter
// slots. Acceleration (step 2c): the wallet pays 0.01 SOL doubling each time into
// the same vault, no cooldown before the first, cooldown after, refused at 100%.
// (Under test-timing, maturation takes 30 s instead of 70 days and the cooldown is
// 4 s instead of 3 days; the production values are unit-tested in maturation.rs.)
// Settlement (step 2d): finalize_window -> draw_lottery -> automatic per-wallet
// distribute_reward; every payout re-derived off-chain from the spec formulas, and
// each window's reward minted exactly (reward math unit-tested in rewards.rs). (The chapter-end meditation rule is covered by Rust unit tests in
// timing.rs - chapter 1 alone is 59 windows.) Step 3c: double-reporting is slashed
// from on-chain evidence; 2/3 of keepers can pause and resume the protocol.
// Step 4a: tao-treasury owns the treasury's TAO (tao-mining can mint into it, never
// move it), opens SOL and USDC reserves, and has no instruction that moves anything
// out; tao-mining's per-source totals add up to the treasury's balance exactly.
// Step 4c-i-a: blessing SOL lands in the treasury's pending SOL; each settled window
// lets the treasury pair ALL of it with ALL waiting TAO into the TAO/SOL pool (60%)
// and queue 40% for TAO/USDC - including a TAO-only window, zapped in whole.
// Step 4d-i-a: tao-governance - blessed wallets propose bounded changes with a 2 SOL
// bond, vote once with time-weighted power, and finalize (pass, honest loss, no quorum).
//
// and independently re-derives the outcome off-chain from the SlotHashes sysvar
// and data/chapters.json, so the test proves the on-chain result is the correct
// one - not merely that the instruction ran.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_SLOT_HASHES_PUBKEY,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { assert } from "chai";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";



const sha256 = (data: Buffer): Buffer =>
  createHash("sha256").update(data).digest();

const u64Le = (n: number | BN): Buffer =>
  new BN(n.toString()).toArrayLike(Buffer, "le", 8);

/** Expected hex nibble for character `index`, straight from data/chapters.json. */
function expectedHexFromChaptersJson(index: number): number {
  // `anchor test` always runs from the workspace root. (Not __dirname, which newer
  // Node versions don't define when loading test files as ES modules.)
  const file = path.join(process.cwd(), "data", "chapters.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const chars = Array.from(data.full_text as string);
  return parseInt(data.hex_mappings[chars[index]], 16);
}

/** Read one entry of the SlotHashes sysvar off-chain (u64 len, then [u64 slot, 32-byte hash]...). */
async function readSlotHash(conn: Connection, slot: number): Promise<Buffer> {
  const info = await conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY, "confirmed");
  if (!info) throw new Error("SlotHashes sysvar not found");
  const d = info.data;
  const len = Number(d.readBigUInt64LE(0));
  for (let i = 0; i < len; i++) {
    const off = 8 + i * 40;
    if (Number(d.readBigUInt64LE(off)) === slot) {
      return Buffer.from(d.subarray(off + 8, off + 40));
    }
  }
  throw new Error(`slot ${slot} not present in SlotHashes`);
}

/** On-chain clock time (the same clock Clock::unix_timestamp reads). */
async function chainTime(conn: Connection): Promise<number> {
  const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
  if (t === null) throw new Error("no block time");
  return t;
}

async function waitForChainTime(conn: Connection, ts: number): Promise<void> {
  while ((await chainTime(conn)) < ts) {
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function waitForSlotAbove(conn: Connection, slot: number): Promise<void> {
  while ((await conn.getSlot("confirmed")) <= slot) {
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Run `fn`, expect it to fail with the named Anchor error code. */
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

describe("tao-mining", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;

  // Deliberately untyped so this file doesn't depend on target/types existing (and
  // because `Program<any>` makes the TS compiler choke on Anchor's generic types).
  const program: any = anchor.workspace.TaoMining;

  // --- Operator registries (tao-keeper / tao-indexer, step 3a) -------------------
  const keeperProgram: any = anchor.workspace.TaoKeeper;
  const indexerProgram: any = anchor.workspace.TaoIndexer;
  const keeperRegistry = PublicKey.findProgramAddressSync([Buffer.from("registry")], keeperProgram.programId)[0];
  const indexerRegistry = PublicKey.findProgramAddressSync([Buffer.from("registry")], indexerProgram.programId)[0];
  const operatorPda = (prog: any, authority: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("operator"), authority.toBuffer()], prog.programId)[0];
  const keeperOperator = (k: Keypair) => operatorPda(keeperProgram, k.publicKey);
  const keeperList = PublicKey.findProgramAddressSync([Buffer.from("keeper_list")], keeperProgram.programId)[0];
  const isKeeperProgram = (prog: any) => prog.programId.equals(keeperProgram.programId);

  /** Creates a registry (and, for tao-keeper, the keeper list) unless another test
   *  file already did. */
  async function ensureRegistry(prog: any, registry: PublicKey) {
    if (await conn.getAccountInfo(registry, "processed")) return;
    await prog.methods
      .initializeRegistry()
      .accounts({
        payer: provider.wallet.publicKey,
        registry,
        ...(isKeeperProgram(prog) ? { keeperList } : {}),
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  }
  /** Stakes and registers `kp` as an operator in tao-keeper or tao-indexer. */
  function registerOperator(prog: any, registry: PublicKey, kp: Keypair, stakeSol: number) {
    return prog.methods
      .register(new BN(stakeSol * LAMPORTS_PER_SOL))
      .accounts({
        authority: kp.publicKey,
        registry,
        ...(isKeeperProgram(prog) ? { keeperList } : {}),
        operator: operatorPda(prog, kp.publicKey),
        systemProgram: SystemProgram.programId,
      })
      .signers([kp])
      .rpc();
  }
  /** The keeper list's entries (raw layout: 16-byte header, then 32-byte keys). */
  async function listedKeepers(): Promise<PublicKey[]> {
    const info = await conn.getAccountInfo(keeperList, "processed");
    const count = (await keeperProgram.account.keeperList.fetch(keeperList)).count;
    return Array.from({ length: count }, (_, i) =>
      new PublicKey(info!.data.subarray(16 + 32 * i, 48 + 32 * i))
    );
  }
  /** Unstakes a keeper; if it isn't last in the list, the last keeper moves into its slot. */
  async function unstakeKeeper(kp: Keypair) {
    const list = await listedKeepers();
    const last = list[list.length - 1];
    await keeperProgram.methods
      .beginUnstake()
      .accounts({
        authority: kp.publicKey,
        registry: keeperRegistry,
        keeperList,
        operator: keeperOperator(kp),
        movedOperator: last.equals(kp.publicKey) ? null : operatorPda(keeperProgram, last),
      })
      .signers([kp])
      .rpc();
  }
  /** Permissionless: draw a window's keeper rotation once its future slot exists. */
  const drawRotation = (index: BN | number) =>
    program.methods.drawRotation().accounts({ window: windowPdaFor(index), keeperList }).rpc();

  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    program.programId
  );

  // Shared across tests: the keeper set and the blessed wallet that mines.
  const keepers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  // A keeper that registered and then began unstaking: off duty.
  const retiredKeeper = Keypair.generate();
  const indexer = Keypair.generate();
  const wallet = Keypair.generate();
  let windowIndex: BN; // window 0, where the mining tests run
  let windowPda: PublicKey;
  // A transaction the blessed wallet sends before window 0 opens.
  let earlyTx: { sigBytes: Buffer; landingSlot: number };
  // A fact with one keeper vote that landed inside window 0; voted on again after close.
  let pendingFact: { wallet: PublicKey; sigBytes: Buffer; landingSlot: number };
  // Wallets blessed moments ago in window 1 (by the blessing-slots test).
  let freshlyBlessed: Keypair[] = [];
  // The wallet's real mining transaction in window 0 (evidence for the slashing test).
  let minedSigBytes: Buffer;
  // The six keepers that join in window 1.
  let extraKeepers: Keypair[] = [];
  // Blessed just before window 0 closed; mines once (partially matured payout).
  let ripe: Keypair;

  const windowPdaFor = (index: BN | number) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("window"), u64Le(index)],
      program.programId
    )[0];

  function openWindow(keeper: Keypair, index: BN | number) {
    return program.methods
      .openWindow()
      .accounts({
        payer: provider.wallet.publicKey,
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        previousWindow: Number(index.toString()) > 0 ? windowPdaFor(Number(index.toString()) - 1) : null,
        window: windowPdaFor(index),
        systemProgram: SystemProgram.programId,
      })
      .signers([keeper])
      .rpc();
  }

  function closeWindow(keeper: Keypair, index: BN | number) {
    return program.methods
      .closeWindow()
      .accounts({
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        window: windowPdaFor(index),
      })
      .signers([keeper])
      .rpc();
  }

  function startGenesis(keeper: Keypair) {
    return program.methods
      .startGenesis()
      .accounts({
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        keeperRegistry,
        indexerRegistry,
        config: configPda,
      })
      .signers([keeper])
      .rpc();
  }

  const fetchConfig = () => program.account.protocolConfig.fetch(configPda);

  // --- TAO token --------------------------------------------------------------------
  const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
  const ASSOCIATED_TOKEN_PROGRAM_ID = anchor.utils.token.ASSOCIATED_PROGRAM_ID;
  const pda = (seed: string) =>
    PublicKey.findProgramAddressSync([Buffer.from(seed)], program.programId)[0];
  const taoMint = pda("tao_mint");
  const mintAuthority = pda("mint_authority");
  const treasuryTao = pda("treasury_tao");
  // --- tao-treasury (step 4a): owns the treasury's TAO; SOL and USDC reserves ------
  const treasuryProgram: any = anchor.workspace.TaoTreasury;
  const tpda = (seed: string) =>
    PublicKey.findProgramAddressSync([Buffer.from(seed)], treasuryProgram.programId)[0];
  const treasuryAuthority = tpda("authority");
  const treasuryState = tpda("treasury");
  const solReserve = tpda("sol_reserve");
  const usdcReserve = tpda("usdc_reserve");
  const pendingSol = tpda("pending_sol");
  const pairingSol = tpda("pairing_sol");
  const usdcQueueSol = tpda("usdc_queue_sol");
  const usdcQueueTao = tpda("usdc_queue_tao");
  const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
  const opPool = (role: string, mint: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from(role), mint.toBuffer()], treasuryProgram.programId)[0];
  const treasuryNotifier = pda("treasury_notifier");
  // Accounts every settling instruction passes, for the treasury's settlement notice.
  const notice = () => ({ treasury: treasuryState, treasuryNotifier, treasuryProgram: treasuryProgram.programId });

  // --- tao-amm (step 4b; wired to the treasury in 4c-i-a) -------------------------
  const amm: any = anchor.workspace.TaoAmm;
  const apda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, amm.programId)[0];
  const ammConfig = apda(Buffer.from("amm_config"));
  const poolFor = (quote: PublicKey) => apda(Buffer.from("pool"), quote.toBuffer());
  const solPool = poolFor(NATIVE_MINT);
  const poolAcct = (seed: string, pool: PublicKey) => apda(Buffer.from(seed), pool.toBuffer());
  let usdcMintForTests: PublicKey;
  const pairLiquidity = () =>
    treasuryProgram.methods.pairLiquidity().accounts({
      treasury: treasuryState, authority: treasuryAuthority, pendingSol, pairingSol, usdcQueueSol, usdcQueueTao,
      waitingRoom: treasuryTao, ammConfig, solPool,
      taoVault: poolAcct("tao_vault", solPool), quoteVault: poolAcct("quote_vault", solPool),
      lpMint: poolAcct("lp_mint", solPool), protocolLp: poolAcct("protocol_lp", solPool),
      ammProgram: amm.programId, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
  const lamports = async (a: PublicKey) => BigInt(await conn.getBalance(a, "processed"));
  const tokenAmount = async (a: PublicKey) => BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount);
  function isqrt(n: bigint): bigint {
    if (n < BigInt(2)) return n;
    let x = n, y = (x + BigInt(1)) / BigInt(2);
    while (y < x) { x = y; y = (x + n / x) / BigInt(2); }
    return x;
  }

  /** A classic SPL mint built from raw instructions (no extra npm dependency):
   *  the local validator has no real USDC, so the test build accepts a stand-in. */
  async function createMint(decimals: number): Promise<PublicKey> {
    const mint = Keypair.generate();
    const payer = (provider.wallet as any).payer as Keypair;
    const data = Buffer.alloc(35);
    data.writeUInt8(20, 0); // InitializeMint2
    data.writeUInt8(decimals, 1);
    payer.publicKey.toBuffer().copy(data, 2);
    data.writeUInt8(0, 34); // no freeze authority
    const tx = new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        lamports: await conn.getMinimumBalanceForRentExemption(82),
        space: 82,
        programId: TOKEN_PROGRAM_ID,
      }),
      new anchor.web3.TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }],
        data,
      })
    );
    await sendAndConfirmTransaction(conn, tx, [payer, mint], { commitment: "processed" });
    return mint.publicKey;
  }

  const initializeTreasury = (usdcMint: PublicKey) =>
    treasuryProgram.methods
      .initialize()
      .accounts({
        payer: provider.wallet.publicKey,
        treasury: treasuryState,
        authority: treasuryAuthority,
        taoAccount: treasuryTao,
        usdcMint,
        nativeMint: NATIVE_MINT,
        usdcReserve,
        solReserve,
        pendingSol,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  const taoAccountOf = (owner: PublicKey) =>
    anchor.utils.token.associatedAddress({ mint: taoMint, owner });
  const taoBalance = async (account: PublicKey): Promise<bigint> =>
    BigInt((await conn.getTokenAccountBalance(account, "processed")).value.amount);
  const taoSupply = async () => BigInt((await conn.getTokenSupply(taoMint, "processed")).value.amount);

  const participationPdaFor = (index: BN | number, w: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("participation"), u64Le(index), w.toBuffer()],
      program.programId
    )[0];

  const BLESSING_COST = 100_000_000; // lamports (0.1 SOL)
  // Blessing gifts, accelerations and slashed stake land in tao-treasury's pending
  // SOL (step 4c-i-a), to be paired into the pools at each window's settlement.
  const vaultPda = pendingSol;
  // "processed" to match the commitment `.rpc()` confirms at (AnchorProvider default).
  const vaultBalance = () => conn.getBalance(vaultPda, "processed");

  /** Fund many wallets from the test provider, a batch of transfers per transaction.
   *  Retries on "Blockhash not found" - a known local-validator race when a fresh
   *  blockhash hasn't reached the bank that simulates the transaction yet. */
  async function fundAll(kps: Keypair[], lamports: number) {
    const payer = (provider.wallet as any).payer as Keypair;
    for (let i = 0; i < kps.length; i += 15) {
      for (let attempt = 1; ; attempt++) {
        const tx = new Transaction();
        for (const kp of kps.slice(i, i + 15)) {
          tx.add(
            SystemProgram.transfer({
              fromPubkey: payer.publicKey,
              toPubkey: kp.publicKey,
              lamports,
            })
          );
        }
        try {
          await sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed" });
          break;
        } catch (e: any) {
          if (attempt >= 5 || !String(e).includes("Blockhash not found")) throw e;
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    }
  }

  /** Fund `kp` and have it send an ordinary 1-lamport transfer to itself - a
   *  passive mining attempt. Returns what an indexer would observe. */
  async function sendOrdinaryTx(kp: Keypair) {
    const airdrop = await conn.requestAirdrop(kp.publicKey, LAMPORTS_PER_SOL);
    const bh = await conn.getLatestBlockhash();
    await conn.confirmTransaction({ signature: airdrop, ...bh }, "confirmed");

    const sig = await sendAndConfirmTransaction(
      conn,
      new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: kp.publicKey,
          toPubkey: kp.publicKey,
          lamports: 1,
        })
      ),
      [kp],
      { commitment: "confirmed" }
    );
    const tx = await conn.getTransaction(sig, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    assert.ok(tx, "mining transaction not found");
    const sigBytes = Buffer.from(anchor.utils.bytes.bs58.decode(sig));
    assert.equal(sigBytes.length, 64);
    return { sigBytes, landingSlot: tx!.slot };
  }

  const blessingPdaFor = (w: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("blessing"), w.toBuffer()],
      program.programId
    )[0];

  const factPdaFor = (index: BN | number, seed: Buffer) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("fact"), u64Le(index), seed],
      program.programId
    )[0];

  /** A keeper attests to (wallet, signature, landing slot). */
  function submitFact(
    keeper: Keypair,
    w: PublicKey,
    sigBytes: Buffer,
    landingSlot: number,
    seed: Buffer = sha256(sigBytes),
    index: BN | number = windowIndex
  ) {
    const idx = new BN(index.toString());
    return program.methods
      .submitFact(
        idx,
        w,
        Array.from(sigBytes),
        new BN(landingSlot),
        Array.from(seed)
      )
      .accounts({
        payer: provider.wallet.publicKey,
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        window: windowPdaFor(idx),
        blessingRecord: blessingPdaFor(w),
        fact: factPdaFor(idx, seed),
        participation: participationPdaFor(idx, w),
        systemProgram: SystemProgram.programId,
      })
      .signers([keeper])
      .rpc();
  }

  /** The wallet blesses itself (signs and pays) in window `index`. */
  function bless(kp: Keypair, index: BN | number = windowIndex) {
    return program.methods
      .blessWallet()
      .accounts({
        wallet: kp.publicKey,
        config: configPda,
        window: windowPdaFor(index),
        blessingRecord: blessingPdaFor(kp.publicKey),
        pendingSol: vaultPda,
        taoMint,
        walletTao: taoAccountOf(kp.publicKey),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([kp])
      .rpc();
  }

  /** Permissionless: resolve a fact's outcome. */
  function resolveFact(factPda: PublicKey, w: PublicKey, index: BN | number = windowIndex) {
    return program.methods
      .resolveOutcome()
      .accounts({
        fact: factPda,
        window: windowPdaFor(index),
        participation: participationPdaFor(index, w),
      })
      .rpc();
  }

  it("initializes the protocol", async () => {
    await program.methods
      .initialize()
      .accounts({
        payer: provider.wallet.publicKey,
        config: configPda,
        taoMint,
        mintAuthority,
        treasuryTao,
        treasuryAuthority,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const config = await fetchConfig();
    assert.equal(config.charactersRevealed, 0);
    assert.equal(config.blessedWalletCount, 0);
    assert.property(config.phase, "preGenesis");
    assert.isFalse(config.windowOpen);
    // The TAO mint exists, 9 decimals, and nothing has been minted.
    assert.ok(config.taoMint.equals(taoMint));
    const mintInfo = await conn.getParsedAccountInfo(taoMint, "processed");
    const parsed = (mintInfo.value!.data as any).parsed.info;
    assert.equal(parsed.decimals, 9);
    assert.equal(parsed.mintAuthority, mintAuthority.toBase58());
    assert.isNull(parsed.freezeAuthority);
    assert.equal(await taoSupply(), BigInt(0));
    // The durations the program was built with are public on-chain. This suite
    // needs the short test ones.
    assert.isAtMost(
      config.windowDurationSecs.toNumber(),
      120,
      "production timing build - run: anchor test -- --features test-timing"
    );
  });

  it("tao-treasury + tao-amm setup: reserves, pending SOL, operator pools, the protocol's pools", async () => {
    // The waiting room (created by tao-mining) belongs to tao-treasury's authority
    // PDA - not to anything tao-mining can sign for (decision Q).
    const taoInfo = await conn.getParsedAccountInfo(treasuryTao, "processed");
    const tao = (taoInfo.value!.data as any).parsed.info;
    assert.equal(tao.owner, treasuryAuthority.toBase58());
    assert.equal(tao.mint, taoMint.toBase58());

    // USDC must have USDC's 6 decimals. (The production build also pins the real
    // mainnet USDC mint; a test-timing build can't, see tao-treasury's lib.rs.)
    const notUsdc = await createMint(9);
    await expectAnchorError(() => initializeTreasury(notUsdc), "NotUsdc");

    const usdcMint = await createMint(6);
    usdcMintForTests = usdcMint;
    await initializeTreasury(usdcMint);
    const t = await treasuryProgram.account.treasury.fetch(treasuryState);
    assert.ok(t.taoMint.equals(taoMint));
    assert.ok(t.taoAccount.equals(treasuryTao));
    assert.ok(t.usdcMint.equals(usdcMint));
    assert.ok(t.usdcReserve.equals(usdcReserve));
    assert.ok(t.solReserve.equals(solReserve));
    assert.ok(t.pendingSol.equals(pendingSol));

    // Reserves: empty token accounts owned by the authority PDA - USDC, and SOL as
    // wrapped SOL (decision UU).
    for (const [acct, mint] of [[usdcReserve, usdcMint], [solReserve, NATIVE_MINT]] as [PublicKey, PublicKey][]) {
      const info = (((await conn.getParsedAccountInfo(acct, "processed")).value!.data) as any).parsed.info;
      assert.equal(info.owner, treasuryAuthority.toBase58());
      assert.equal(info.mint, mint.toBase58());
      assert.equal(info.tokenAmount.amount, "0");
    }
    // Pending SOL (decision TT): exists, holding only its rent floor.
    const floor = await conn.getMinimumBalanceForRentExemption(0);
    assert.equal(t.pendingSolRentFloor.toNumber(), floor);
    assert.equal(await conn.getBalance(pendingSol, "processed"), floor);

    // Setup happens once; nobody can run it again (no admin, no re-pointing).
    let again = false;
    try { await initializeTreasury(usdcMint); again = true; } catch (_) {}
    assert.isFalse(again, "a second initialize must fail");

    // Operator fee pools (decision VV) and the pairing accounts.
    await treasuryProgram.methods.initializeOperatorPools().accounts({
      payer: provider.wallet.publicKey, treasury: treasuryState, authority: treasuryAuthority,
      taoMint, usdcMint, nativeMint: NATIVE_MINT,
      keeperPoolSol: opPool("keeper_pool", NATIVE_MINT), keeperPoolUsdc: opPool("keeper_pool", usdcMint), keeperPoolTao: opPool("keeper_pool", taoMint),
      indexerPoolSol: opPool("indexer_pool", NATIVE_MINT), indexerPoolUsdc: opPool("indexer_pool", usdcMint), indexerPoolTao: opPool("indexer_pool", taoMint),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    await treasuryProgram.methods.initializePairingAccounts().accounts({
      payer: provider.wallet.publicKey, treasury: treasuryState, authority: treasuryAuthority, taoMint, usdcMint, nativeMint: NATIVE_MINT,
      usdcQueueUsdc: tpda("usdc_queue_usdc"), pairingSol, usdcQueueSol, usdcQueueTao, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    for (const role of ["keeper_pool", "indexer_pool"]) {
      for (const mint of [NATIVE_MINT, usdcMint, taoMint]) {
        const info = (((await conn.getParsedAccountInfo(opPool(role, mint), "processed")).value!.data) as any).parsed.info;
        assert.equal(info.owner, treasuryAuthority.toBase58());
        assert.equal(info.mint, mint.toBase58());
      }
    }

    // Every way anything leaves the treasury is a coded rule: pairing into the
    // protocol's own pools, the atomic USDC conversion (step 4c-i-b), and daily
    // operator payouts (step 4c-ii-a). The rest is setup and the settlement notice.
    // (The TS client camel-cases IDL names; normalise to snake_case either way.)
    const snake = (n: string) => n.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
    const ixs = treasuryProgram.idl.instructions.map((i: any) => snake(i.name)).sort();
    assert.deepEqual(ixs, [
      "begin_usdc_conversion", "close_payout_day", "finish_usdc_conversion", "initialize", "initialize_operator_pools",
      "initialize_pairing_accounts", "open_payout_day", "pair_liquidity", "pair_usdc_liquidity", "pay_operator",
      "record_settlement", "refresh_stake_requirements", "roll_call",
    ]);
    // Only tao-mining can send a settlement notice; nothing to pair yet.
    const stranger = Keypair.generate();
    await expectAnchorError(
      () => treasuryProgram.methods.recordSettlement().accounts({ notifier: stranger.publicKey, treasury: treasuryState }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );

    // tao-amm: the real TAO mint only (tests included), then both pools (closed).
    const sixDec = await createMint(6);
    await expectAnchorError(
      () => amm.methods.initialize().accounts({ payer: provider.wallet.publicKey, config: ammConfig, taoMint: sixDec, systemProgram: SystemProgram.programId }).rpc(),
      "WrongMint"
    );
    await amm.methods.initialize().accounts({ payer: provider.wallet.publicKey, config: ammConfig, taoMint, systemProgram: SystemProgram.programId }).rpc();
    for (const quoteMint of [NATIVE_MINT, usdcMint]) {
      const pool = poolFor(quoteMint);
      await amm.methods.createPool().accounts({
        payer: provider.wallet.publicKey, config: ammConfig, taoMint, quoteMint, pool,
        taoVault: poolAcct("tao_vault", pool), quoteVault: poolAcct("quote_vault", pool),
        lpMint: poolAcct("lp_mint", pool), protocolLp: poolAcct("protocol_lp", pool),
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      }).rpc();
      assert.isFalse((await amm.account.pool.fetch(pool, "processed")).open);
    }
    await expectAnchorError(() => pairLiquidity(), "NoNewSettlement");
  });

  it("keepers stake in tao-keeper (one retires); no blessing before any window exists", async () => {
    await ensureRegistry(keeperProgram, keeperRegistry);
    await ensureRegistry(indexerProgram, indexerRegistry);
    const before = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).activeCount;

    await fundAll([...keepers, retiredKeeper], LAMPORTS_PER_SOL);
    for (const k of [...keepers, retiredKeeper]) {
      await registerOperator(keeperProgram, keeperRegistry, k, 0.5); // the 0.5 SOL floor
    }
    await unstakeKeeper(retiredKeeper);
    const reg = await keeperProgram.account.keeperRegistry.fetch(keeperRegistry);
    assert.equal(reg.activeCount - before, 3);
    // The keeper list holds exactly the active keepers.
    const listed = await listedKeepers();
    for (const k of keepers) assert.isTrue(listed.some((x) => x.equals(k.publicKey)));
    assert.isFalse(listed.some((x) => x.equals(retiredKeeper.publicKey)));

    // No window has ever opened, so there is no window slot to take.
    await fundAll([wallet], LAMPORTS_PER_SOL);
    await expectAnchorError(() => bless(wallet, 0), "AccountNotInitialized");
    assert.equal((await fetchConfig()).blessedWalletCount, 0);
  });

  it("genesis: countdown gates the first window; windows can't overlap", async () => {
    // A transaction the blessed wallet sends before any window exists.
    earlyTx = await sendOrdinaryTx(wallet);

    await expectAnchorError(() => openWindow(keepers[0], 0), "NotInGenesis");

    // Genesis needs a staked indexer as well as keepers.
    const idxBefore = (await indexerProgram.account.indexerRegistry.fetch(indexerRegistry)).activeCount;
    if (idxBefore === 0) {
      await expectAnchorError(() => startGenesis(keepers[0]), "NoIndexers");
    }
    await fundAll([indexer], 2 * LAMPORTS_PER_SOL);
    await registerOperator(indexerProgram, indexerRegistry, indexer, 1.0); // the 1.0 SOL floor

    // Only an active, staked keeper can start it: not a stranger, not a retired keeper.
    await expectAnchorError(() => startGenesis(Keypair.generate()), "AccountNotInitialized");
    await expectAnchorError(() => startGenesis(retiredKeeper), "NotAKeeper");

    await startGenesis(keepers[0]);
    let config = await fetchConfig();
    assert.property(config.phase, "genesis");
    const startsAt = config.genesisStartsAt.toNumber();
    assert.equal(config.nextWindowEarliestAt.toNumber(), startsAt);
    await expectAnchorError(() => startGenesis(keepers[0]), "GenesisAlreadyStarted");

    // Countdown still running.
    if ((await chainTime(conn)) < startsAt - 1) {
      await expectAnchorError(() => openWindow(keepers[0], 0), "NextWindowNotYetDue");
    }
    await waitForChainTime(conn, startsAt);

    await expectAnchorError(() => openWindow(Keypair.generate(), 0), "AccountNotInitialized");
    await expectAnchorError(() => openWindow(retiredKeeper, 0), "NotAKeeper");
    await openWindow(keepers[0], 0);
    windowIndex = new BN(0);
    windowPda = windowPdaFor(0);

    const win = await program.account.miningWindow.fetch(windowPda);
    assert.equal(win.windowIndex.toNumber(), 0);
    assert.equal(win.targetCharacterIndex, 0);
    assert.equal(win.chapter, 1);
    assert.property(win.status, "open");
    config = await fetchConfig();
    assert.equal(
      win.closesAt.toNumber() - win.openedAt.toNumber(),
      config.windowDurationSecs.toNumber()
    );
    assert.isTrue(config.windowOpen);

    // Only one window at a time.
    await expectAnchorError(() => openWindow(keepers[0], 1), "WindowAlreadyOpen");

    // --- blessing (step 2b): the wallet signs and pays exactly 0.1 SOL -------------
    assert.equal(win.blessingSlots, 81); // chapter 1: 82 - 1
    assert.equal(win.blessingsUsed, 0);
    const vaultBefore = await vaultBalance();
    const walletBefore = await conn.getBalance(wallet.publicKey, "processed");
    await bless(wallet);
    assert.equal((await vaultBalance()) - vaultBefore, BLESSING_COST);
    assert.isAtLeast(walletBefore - (await conn.getBalance(wallet.publicKey, "processed")), BLESSING_COST);

    const record = await program.account.blessingRecord.fetch(blessingPdaFor(wallet.publicKey));
    assert.ok(record.wallet.equals(wallet.publicKey));
    assert.equal(record.blessedInWindow.toNumber(), 0);
    // Blessing also created the wallet's TAO account, where its rewards will land.
    assert.equal(await taoBalance(taoAccountOf(wallet.publicKey)), BigInt(0));
    assert.isNotNull(await conn.getAccountInfo(taoAccountOf(wallet.publicKey), "processed"));
    assert.isAtLeast(record.blessedAt.toNumber(), win.openedAt.toNumber());
    assert.equal((await program.account.miningWindow.fetch(windowPda)).blessingsUsed, 1);
    config = await fetchConfig();
    assert.equal(config.blessedWalletCount, 1);
    assert.equal(config.blessingLamportsCollected.toNumber(), BLESSING_COST);
    // One blessing per wallet, ever.
    await expectAnchorError(() => bless(wallet), "already in use");

    // The transaction from before the window opened doesn't count for it.
    await expectAnchorError(
      () => submitFact(keepers[0], wallet.publicKey, earlyTx.sigBytes, earlyTx.landingSlot),
      "FactOutsideWindow"
    );

    // --- keeper rotation (step 3b) -------------------------------------------------
    // Window 0 has no previous keepers to carry over, so nobody is on duty until its
    // rotation is drawn from a slot that didn't exist when it opened.
    let w0 = await program.account.miningWindow.fetch(windowPda);
    assert.equal(w0.inheritedLen, 0);
    assert.isFalse(w0.rotationDrawn);
    const t = await sendOrdinaryTx(wallet);
    if ((await conn.getSlot("processed")) < w0.rotationTargetSlot.toNumber() - 2) {
      await expectAnchorError(
        () => submitFact(keepers[0], wallet.publicKey, t.sigBytes, t.landingSlot),
        "RotationNotDrawn"
      );
      await expectAnchorError(() => drawRotation(0), "RotationNotYetDue");
    }
    await waitForSlotAbove(conn, w0.rotationTargetSlot.toNumber());
    await drawRotation(0);
    await expectAnchorError(() => drawRotation(0), "RotationAlreadyDrawn");
    w0 = await program.account.miningWindow.fetch(windowPda);
    assert.isTrue(w0.rotationDrawn);
    // 3 active keepers (7 or fewer): all of them serve; the retired one doesn't.
    const duty = w0.rotation.slice(0, w0.rotationLen).map((k: PublicKey) => k.toBase58()).sort();
    assert.deepEqual(duty, keepers.map((k) => k.publicKey.toBase58()).sort());
  });

  it("win/loss engine: passive tx -> submit_fact -> resolve_outcome", async () => {
    const win = await program.account.miningWindow.fetch(windowPda);

    // --- the blessed wallet transacts normally (passive mining) ----------------
    // A plain 1-lamport transfer to itself. Nothing TAO-specific is called.
    const { sigBytes, landingSlot } = await sendOrdinaryTx(wallet);
    minedSigBytes = sigBytes;

    // What an indexer observes and keepers attest to: (wallet, signature, slot).
    const factPda = factPdaFor(windowIndex, sha256(sigBytes));
    const vote = (keeper: Keypair, seed?: Buffer) =>
      submitFact(keeper, wallet.publicKey, sigBytes, landingSlot, seed);
    const resolve = () => resolveFact(factPda, wallet.publicKey);

    // A fact_seed that isn't sha256(signature) is rejected on-chain, even when the
    // fact address is consistently derived from that bogus seed.
    await expectAnchorError(
      () => vote(keepers[0], Buffer.alloc(32, 7)),
      "InvalidFactSeed"
    );
    // A non-keeper can't vote.
    await expectAnchorError(() => vote(Keypair.generate()), "AccountNotInitialized");
    await expectAnchorError(() => vote(retiredKeeper), "NotAKeeper");

    // --- keeper consensus: 1 of 3 is not enough ---------------------------------
    await vote(keepers[0]);
    let fact = await program.account.miningFact.fetch(factPda);
    assert.isTrue(fact.initialized);
    assert.isFalse(fact.consensusFinalized);
    assert.equal(fact.votes.length, 1);
    assert.equal(fact.landingSlot.toNumber(), landingSlot);
    await expectAnchorError(() => vote(keepers[0]), "DuplicateVote");
    await expectAnchorError(resolve, "ConsensusNotReached");

    // --- 2 of 3 reaches 2/3 consensus -------------------------------------------
    await vote(keepers[1]);
    fact = await program.account.miningFact.fetch(factPda);
    assert.isTrue(fact.consensusFinalized);
    assert.equal(fact.votes.length, 2);
    // The confirmed attempt counts toward the wallet's participation in the window.
    const part = await program.account.participation.fetch(participationPdaFor(0, wallet.publicKey));
    assert.isTrue(part.counted);
    assert.equal(part.attempts, 1);
    assert.equal(part.participantIndex, 0);
    assert.equal((await program.account.miningWindow.fetch(windowPda)).participants, 1);
    assert.equal(fact.targetCharacterIndex, win.targetCharacterIndex);

    // --- outcome can't be resolved before the future slot exists ----------------
    // The delay the program was built with (150 slots in production, 40 under
    // test-timing) is public in the config.
    const delay = (await fetchConfig()).resolutionDelaySlots.toNumber();
    const targetSlot = landingSlot + delay;
    if ((await conn.getSlot("processed")) < targetSlot - 2) {
      await expectAnchorError(resolve, "ResolutionNotYetDue");
    }

    // --- wait out the delay, then anyone may resolve ------------------------------
    await waitForSlotAbove(conn, targetSlot);
    await resolve();

    fact = await program.account.miningFact.fetch(factPda);
    assert.isTrue(fact.outcomeResolved);

    // --- independently re-derive the outcome off-chain ----------------------------
    // No skipped slots on a local validator, so the resolving slot is exactly the
    // target. (Skipped-target handling is covered by the Rust unit tests in
    // resolve_outcome.rs.)
    assert.equal(fact.outcomeSlot.toNumber(), targetSlot);
    const futureHash = await readSlotHash(conn, fact.outcomeSlot.toNumber());
    const outcomeHash = sha256(Buffer.concat([sigBytes, futureHash]));
    const nibble = outcomeHash[outcomeHash.length - 1] & 0x0f;
    const expected = expectedHexFromChaptersJson(fact.targetCharacterIndex);
    console.log(
      `      landing slot ${landingSlot}, target slot ${targetSlot}: ` +
        `got nibble ${nibble.toString(16)}, character ${fact.targetCharacterIndex} ` +
        `needs ${expected.toString(16)} -> ${nibble === expected ? "WIN" : "no match"}`
    );
    assert.equal(fact.won, nibble === expected, "on-chain outcome disagrees with off-chain re-derivation");

    // Resolution is one-shot.
    await expectAnchorError(resolve, "OutcomeAlreadyResolved");
  });

  it("refuses facts about unblessed wallets and pre-blessing transactions", async () => {
    // A wallet that was never blessed: its transaction is not a mining attempt,
    // and the chain refuses it even with every keeper vouching for it.
    const outsider = Keypair.generate();
    const o = await sendOrdinaryTx(outsider);
    await expectAnchorError(
      () => submitFact(keepers[0], outsider.publicKey, o.sigBytes, o.landingSlot),
      "AccountNotInitialized"
    );

    // A wallet that transacted first and was blessed afterwards: that earlier
    // transaction doesn't count either.
    const late = Keypair.generate();
    const l = await sendOrdinaryTx(late);
    await bless(late);
    const record = await program.account.blessingRecord.fetch(blessingPdaFor(late.publicKey));
    assert.isAtLeast(record.blessedAtSlot.toNumber(), l.landingSlot);
    await expectAnchorError(
      () => submitFact(keepers[0], late.publicKey, l.sigBytes, l.landingSlot),
      "NotBlessedAtLandingSlot"
    );

    // ...but once blessed, its next ordinary transaction is a valid attempt.
    const next = await sendOrdinaryTx(late);
    await submitFact(keepers[0], late.publicKey, next.sigBytes, next.landingSlot);
    const fact = await program.account.miningFact.fetch(
      factPdaFor(windowIndex, sha256(next.sigBytes))
    );
    assert.isTrue(fact.wallet.equals(late.publicKey));
    pendingFact = { wallet: late.publicKey, ...next };
  });

  it("close_window: after the window's duration, reveals the character; next window opens", async () => {
    const win = await program.account.miningWindow.fetch(windowPda);
    const closesAt = win.closesAt.toNumber();

    if ((await chainTime(conn)) < closesAt - 1) {
      await expectAnchorError(() => closeWindow(keepers[1], 0), "WindowStillOpen");
    }

    // A wallet blessed shortly before the window closes mines once: its maturation is
    // still well under 100%, so part of its reward will go to the treasury.
    await waitForChainTime(conn, closesAt - 15);
    ripe = Keypair.generate();
    await fundAll([ripe], LAMPORTS_PER_SOL);
    await bless(ripe);
    const r = await sendOrdinaryTx(ripe);
    await submitFact(keepers[0], ripe.publicKey, r.sigBytes, r.landingSlot);
    await submitFact(keepers[2], ripe.publicKey, r.sigBytes, r.landingSlot);

    await waitForChainTime(conn, closesAt);

    await expectAnchorError(() => closeWindow(Keypair.generate(), 0), "AccountNotInitialized");
    await expectAnchorError(() => closeWindow(retiredKeeper, 0), "NotAKeeper");
    await closeWindow(keepers[1], 0);

    const closed = await program.account.miningWindow.fetch(windowPda);
    assert.property(closed.status, "closed");
    assert.isAbove(closed.closedAtSlot.toNumber(), closed.openedAtSlot.toNumber());
    let config = await fetchConfig();
    assert.equal(config.charactersRevealed, 1);
    assert.isFalse(config.windowOpen);
    // Character 0 isn't the end of chapter 1: no meditation, next window may open now.
    assert.equal(config.nextWindowEarliestAt.toNumber(), closed.closedAt.toNumber());
    await expectAnchorError(() => closeWindow(keepers[1], 0), "WindowNotOpen");

    // Facts that landed while the window was open are still accepted after close
    // (keepers report with a lag)...
    await submitFact(keepers[1], pendingFact.wallet, pendingFact.sigBytes, pendingFact.landingSlot);
    const fact = await program.account.miningFact.fetch(
      factPdaFor(windowIndex, sha256(pendingFact.sigBytes))
    );
    assert.isTrue(fact.consensusFinalized);

    // ...but a transaction that landed after close doesn't count for this window.
    const after = await sendOrdinaryTx(wallet);
    await expectAnchorError(
      () => submitFact(keepers[0], wallet.publicKey, after.sigBytes, after.landingSlot),
      "FactOutsideWindow"
    );

    // No blessing between windows (or during meditation): no window is open.
    const between = Keypair.generate();
    await fundAll([between], LAMPORTS_PER_SOL);
    await expectAnchorError(() => bless(between, 0), "WindowNotOpen");

    // The next window (character 1) opens right away, by a different keeper.
    // Opened by one of window 0's on-duty keepers, who carry over into window 1
    // until its own rotation is drawn (the handover, §1.9 K).
    await openWindow(keepers[2], 1);
    const w1 = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.equal(w1.inheritedLen, 3);
    assert.isFalse(w1.rotationDrawn);
    const next = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.equal(next.targetCharacterIndex, 1);
    assert.equal(next.chapter, 1);
    config = await fetchConfig();
    assert.isTrue(config.windowOpen);
    assert.equal(config.nextWindowIndex.toNumber(), 2);
  });

  it("blessing slots: a chapter-1 window takes exactly 81, then refuses", async () => {
    const win1 = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.equal(win1.blessingSlots, 81);
    const before = await fetchConfig();
    const vaultBefore = await vaultBalance();

    // 82 fresh wallets, each with enough for the blessing + its record's rent + fees.
    const crowd = Array.from({ length: 82 }, () => Keypair.generate());
    await fundAll(crowd, 0.2 * LAMPORTS_PER_SOL);

    // The first 81 bless (concurrently - order doesn't matter), filling the window.
    await Promise.all(crowd.slice(0, 81).map((kp) => bless(kp, 1)));
    freshlyBlessed = crowd.slice(0, 81);
    const full = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.equal(full.blessingsUsed, 81);

    // The 82nd is refused: it has to wait for the next window.
    await expectAnchorError(() => bless(crowd[81], 1), "BlessingSlotsFull");

    const after = await fetchConfig();
    assert.equal(after.blessedWalletCount - before.blessedWalletCount, 81);
    assert.equal((await vaultBalance()) - vaultBefore, 81 * BLESSING_COST);
    assert.equal(
      after.blessingLamportsCollected.toNumber() - before.blessingLamportsCollected.toNumber(),
      81 * BLESSING_COST
    );
  });

  it("accelerate: 0.01 SOL doubling, no wait for the first, cooldown after, refused at 100%", async () => {
    function accelerate(kp: Keypair, recordOwner: PublicKey = kp.publicKey) {
      return program.methods
        .accelerate()
        .accounts({
          wallet: kp.publicKey,
          config: configPda,
          blessingRecord: blessingPdaFor(recordOwner),
          pendingSol: vaultPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([kp])
        .rpc();
    }

    // Not blessed: nothing to accelerate.
    const stranger = Keypair.generate();
    await fundAll([stranger], LAMPORTS_PER_SOL);
    await expectAnchorError(() => accelerate(stranger), "AccountNotInitialized");

    // `wallet` was blessed in window 0, more than a (test-timing) maturation period
    // ago: it's at 100%, so the protocol refuses to take its SOL.
    await expectAnchorError(() => accelerate(wallet), "AlreadyFullyMatured");

    const kp = freshlyBlessed[0];
    const vault0 = await vaultBalance();
    const cfg0 = await fetchConfig();

    // First acceleration: immediately, 0.01 SOL.
    await accelerate(kp);
    let rec = await program.account.blessingRecord.fetch(blessingPdaFor(kp.publicKey));
    assert.equal(rec.accelerations, 1);
    assert.equal((await vaultBalance()) - vault0, 10_000_000);

    // Second one right away: cooldown.
    await expectAnchorError(() => accelerate(kp), "AccelerationCooldown");

    // A wallet can only accelerate its own blessing.
    await expectAnchorError(() => accelerate(freshlyBlessed[1], kp.publicKey), "ConstraintSeeds");

    // After the cooldown: second acceleration costs double, 0.02 SOL.
    await waitForChainTime(conn, rec.lastAccelerationAt.toNumber() + 4);
    await accelerate(kp);
    rec = await program.account.blessingRecord.fetch(blessingPdaFor(kp.publicKey));
    assert.equal(rec.accelerations, 2);
    assert.equal((await vaultBalance()) - vault0, 30_000_000);

    const cfg1 = await fetchConfig();
    assert.equal(
      cfg1.accelerationLamportsCollected.toNumber() - cfg0.accelerationLamportsCollected.toNumber(),
      30_000_000
    );
    // Blessing money and acceleration money are tracked separately.
    assert.equal(
      cfg1.blessingLamportsCollected.toNumber(),
      cfg0.blessingLamportsCollected.toNumber()
    );
  });

  // --- Settlement (step 2d) -----------------------------------------------------------

  const ONE = BigInt(1_000_000_000); // maturation 100%
  const Q32 = BigInt(2) ** BigInt(32); // participation score of 1 attempt

  /** Off-chain mirror of rewards.rs::split_reward. */
  function splitReward(r: bigint, winners: number, nonWinners: number, participants: number) {
    let treasury = (r * BigInt(10)) / BigInt(100);
    let hash = (r * BigInt(54)) / BigInt(100);
    let lottery = (r * BigInt(45)) / BigInt(1000);
    let participation = r - treasury - hash - lottery;
    if (winners === 0) { participation += hash; hash = BigInt(0); }
    if (nonWinners === 0) { treasury += participation; participation = BigInt(0); }
    if (participants === 0) { treasury += lottery; lottery = BigInt(0); }
    return { treasury, hash, participation, lottery };
  }
  const REWARD = BigInt("18910741301059"); // per character, 18,910.741301059 TAO

  function finalizeWindow(keeper: Keypair, index: BN | number) {
    return program.methods
      .finalizeWindow()
      .accounts({
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        window: windowPdaFor(index),
        taoMint,
        treasuryTao,
        mintAuthority,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...notice(),
      })
      .signers([keeper])
      .rpc();
  }
  const closeFact = (factPda: PublicKey, index: BN | number) =>
    program.methods
      .closeFact()
      .accounts({ fact: factPda, window: windowPdaFor(index), rentPayer: provider.wallet.publicKey })
      .rpc();
  const drawLottery = (index: BN | number) =>
    program.methods.drawLottery().accounts({ window: windowPdaFor(index) }).rpc();
  async function distribute(index: BN | number, w: PublicKey) {
    const p = participationPdaFor(index, w);
    const rec = await program.account.participation.fetch(p);
    return program.methods
      .distributeReward()
      .accounts({
        payer: provider.wallet.publicKey,
        config: configPda,
        window: windowPdaFor(index),
        participation: p,
        rentPayer: rec.rentPayer,
        wallet: w,
        walletTao: taoAccountOf(w),
        taoMint,
        treasuryTao,
        mintAuthority,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...notice(),
      })
      .rpc();
  }

  it("settlement: finalize -> lottery -> automatic payouts; the window's reward is minted exactly", async () => {
    const participants = [wallet.publicKey, pendingFact.wallet, ripe.publicKey];
    let win = await program.account.miningWindow.fetch(windowPda);
    assert.property(win.status, "closed");
    assert.equal(win.participants, 3);

    await expectAnchorError(() => finalizeWindow(Keypair.generate(), 0), "AccountNotInitialized");
    await expectAnchorError(() => finalizeWindow(retiredKeeper, 0), "NotAKeeper");
    await expectAnchorError(() => drawLottery(0), "LotteryNotPending");
    await waitForChainTime(conn, win.closedAt.toNumber() + 22); // grace + resolution margin

    const treasuryBefore = await taoBalance(treasuryTao);
    await finalizeWindow(keepers[0], 0);
    win = await program.account.miningWindow.fetch(windowPda);
    assert.property(win.status, "finalized");

    // The split matches the spec formulas for this window's tallies.
    const winners = win.hashWinners;
    const pools = splitReward(REWARD, winners, 3 - winners, 3);
    assert.equal(win.rewardTotal.toString(), REWARD.toString());
    assert.equal(win.hashPool.toString(), pools.hash.toString());
    assert.equal(win.participationPool.toString(), pools.participation.toString());
    assert.equal(win.lotteryPool.toString(), pools.lottery.toString());
    assert.equal((await taoBalance(treasuryTao)) - treasuryBefore, pools.treasury);
    console.log(
      `      window 0: ${winners} hash winner(s) of 3 participants; ` +
        `treasury ${pools.treasury}, hash ${pools.hash}, participation ${pools.participation}, lottery ${pools.lottery}`
    );

    // Its facts are locked now: no more reports, and unresolved ones stay unresolved.
    await expectAnchorError(
      () => submitFact(keepers[0], pendingFact.wallet, pendingFact.sigBytes, pendingFact.landingSlot),
      "WindowAlreadyFinalized"
    );
    await expectAnchorError(
      () => resolveFact(factPdaFor(0, sha256(pendingFact.sigBytes)), pendingFact.wallet, 0),
      "WindowAlreadyFinalized"
    );
    await expectAnchorError(() => finalizeWindow(keepers[0], 0), "WindowNotClosed");
    // Facts can't be closed for their rent until the window is fully paid out.
    const pendingFactPda = factPdaFor(0, sha256(pendingFact.sigBytes));
    await expectAnchorError(() => closeFact(pendingFactPda, 0), "WindowNotSettled");

    // Lottery: drawn from a slot that didn't exist yet at finalization.
    if ((await conn.getSlot("processed")) <= win.lotteryTargetSlot.toNumber() - 2) {
      await expectAnchorError(() => drawLottery(0), "LotteryNotYetDue");
    }
    await waitForSlotAbove(conn, win.lotteryTargetSlot.toNumber());
    await drawLottery(0);
    win = await program.account.miningWindow.fetch(windowPda);
    assert.property(win.status, "distributing");
    const seedHash = await readSlotHash(conn, win.lotteryDrawSlot.toNumber());
    const seed = BigInt("0x" + Buffer.from(seedHash.subarray(0, 16)).reverse().toString("hex"));
    assert.equal(win.lotteryWinnerIndex, Number(seed % BigInt(3)));

    // Payouts: automatic (anyone can crank them; here the test provider does).
    const totalScore = BigInt(win.totalScore.toString());
    let paidToWallets = BigInt(0);
    let paidToTreasury = BigInt(0);
    for (const w of participants) {
      const rec = await program.account.participation.fetch(participationPdaFor(0, w));
      let gross = BigInt(0);
      if (rec.won) gross += pools.hash / BigInt(winners);
      else if (totalScore > BigInt(0)) gross += (pools.participation * Q32) / totalScore; // 1 attempt each
      if (rec.participantIndex === win.lotteryWinnerIndex) gross += pools.lottery;
      const maturation = BigInt(rec.maturation.toString());
      const matured = (gross * maturation) / ONE;

      const walletBefore = await taoBalance(taoAccountOf(w));
      const treasuryBefore = await taoBalance(treasuryTao);
      await distribute(0, w);
      assert.equal((await taoBalance(taoAccountOf(w))) - walletBefore, matured, "matured share to wallet");
      assert.equal((await taoBalance(treasuryTao)) - treasuryBefore >= gross - matured, true);
      paidToWallets += matured;
      paidToTreasury += gross - matured;

      // Paid once, never twice: the record is closed.
      await expectAnchorError(() => distribute(0, w), "Account does not exist");
    }

    // The ripe wallet was under 100% matured: part of its reward went to the treasury.
    assert.isAbove(Number(paidToTreasury), 0);

    win = await program.account.miningWindow.fetch(windowPda);
    assert.property(win.status, "settled");
    assert.equal(win.minted.toString(), REWARD.toString());
    // Exactly one character's reward exists, split between the wallets and the treasury.
    assert.equal(await taoSupply(), REWARD);
    assert.equal(paidToWallets + (await taoBalance(treasuryTao)), REWARD);
    const config = await fetchConfig();
    assert.equal(config.taoMinted.toString(), REWARD.toString());
    assert.equal(config.windowsSettled, 1);

    // Settled: the fact's rent (~0.0043 SOL) goes back to the keeper's fee payer who
    // paid it (here the test provider), and the account is gone.
    const rent = await conn.getBalance(pendingFactPda, "processed");
    assert.isAbove(rent, 4_000_000);
    const payerBefore = await conn.getBalance(provider.wallet.publicKey, "processed");
    await closeFact(pendingFactPda, 0);
    assert.isNull(await conn.getAccountInfo(pendingFactPda, "processed"));
    const payerAfter = await conn.getBalance(provider.wallet.publicKey, "processed");
    // Refund minus the 5000-lamport tx fee, within ±1000 lamports: the test provider
    // is also the local validator's funding account, and its balance drifts by a few
    // dozen lamports in either direction for reasons unrelated to this refund.
    assert.approximately(payerAfter - payerBefore, rent - 5000, 1000);
  });

  it("pairing: window 0 settles -> ALL pending SOL and waiting TAO paired; 60% opens the TAO/SOL pool, 40% queued for USDC", async () => {
    let t = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(t.settlementsRecorded, 1, "window 0's last payout notified the treasury");
    const floor = BigInt(t.pendingSolRentFloor.toString());
    const P = (await lamports(pendingSol)) - floor; // blessing gifts + accelerations
    const W = await tokenAmount(treasuryTao); // window 0's allocation + unmatured + dust
    assert.isTrue(P > BigInt(0) && W > BigInt(0));
    const solNow = (P * BigInt(60)) / BigInt(100), taoNow = (W * BigInt(60)) / BigInt(100);

    await pairLiquidity();

    // The first pairing opens the pool at whatever ratio came in (decision FF).
    const p = await amm.account.pool.fetch(solPool, "processed");
    assert.isTrue(p.open);
    assert.equal(BigInt(p.quoteReserve.toString()), solNow);
    assert.equal(BigInt(p.taoReserve.toString()), taoNow);
    assert.equal(await tokenAmount(poolAcct("protocol_lp", solPool)), isqrt(solNow * taoNow) - BigInt(1000));
    // 40% of each is queued for the TAO/USDC pool (converted in step 4c-i-b).
    assert.equal(await tokenAmount(usdcQueueSol), P - solNow);
    assert.equal(await tokenAmount(usdcQueueTao), W - taoNow);
    // Nothing is held back: pending SOL is back to its floor, the waiting room empty.
    assert.equal(await lamports(pendingSol), floor);
    assert.equal(await tokenAmount(treasuryTao), BigInt(0));
    t = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(BigInt(t.solPaired.toString()), solNow);
    assert.equal(BigInt(t.taoPaired.toString()), taoNow);
    console.log(`      opened TAO/SOL at ${Number(solNow) / 1e9} SOL : ${Number(taoNow) / 1e9} TAO; queued ${Number(P - solNow) / 1e9} SOL + ${Number(W - taoNow) / 1e9} TAO for USDC`);

    // Once per settled window (decision XX).
    await expectAnchorError(() => pairLiquidity(), "NoNewSettlement");
  });

  it("settlement: a window with no participants settles straight to the treasury", async () => {
    // One of window 1's blessed wallets transacts, but only one keeper reports it:
    // no consensus, so it never becomes a participant.
    const lonely = freshlyBlessed[1];
    const tx = await sendOrdinaryTx(lonely);
    // Voted before window 1's rotation is drawn: judged by the carried-over keepers.
    await submitFact(keepers[0], lonely.publicKey, tx.sigBytes, tx.landingSlot, undefined, 1);
    const lonelyFactRec = await program.account.miningFact.fetch(factPdaFor(1, sha256(tx.sigBytes)));
    assert.property(lonelyFactRec.committee, "inherited");

    // Six more keepers join (9 active): window 1's rotation is 7 of them.
    const extra = Array.from({ length: 6 }, () => Keypair.generate());
    extraKeepers = extra;
    await fundAll(extra, LAMPORTS_PER_SOL);
    for (const k of extra) await registerOperator(keeperProgram, keeperRegistry, k, 0.5);
    const everyone = [...keepers, ...extra];
    await drawRotation(1);
    let win1 = await program.account.miningWindow.fetch(windowPdaFor(1));
    const onDuty: string[] = win1.rotation.slice(0, win1.rotationLen).map((k: PublicKey) => k.toBase58());
    assert.equal(onDuty.length, 7);
    assert.equal(new Set(onDuty).size, 7);
    const offDuty = everyone.filter((k) => !onDuty.includes(k.publicKey.toBase58()));
    const onDutyKp = everyone.filter((k) => onDuty.includes(k.publicKey.toBase58()));
    assert.equal(offDuty.length, 2);

    // The carried-over group still judges the fact it started; newcomers can't vote on it.
    const newcomer = extra.find((k) => !keepers.includes(k))!;
    await expectAnchorError(
      () => submitFact(newcomer, lonely.publicKey, tx.sigBytes, tx.landingSlot, undefined, 1),
      "NotInRotation"
    );
    // A new fact after the draw is judged by the new rotation only.
    const other = freshlyBlessed[2];
    const tx2 = await sendOrdinaryTx(other);
    await expectAnchorError(
      () => submitFact(offDuty[0], other.publicKey, tx2.sigBytes, tx2.landingSlot, undefined, 1),
      "NotInRotation"
    );
    await submitFact(onDutyKp[0], other.publicKey, tx2.sigBytes, tx2.landingSlot, undefined, 1);
    const otherFact = await program.account.miningFact.fetch(factPdaFor(1, sha256(tx2.sigBytes)));
    assert.property(otherFact.committee, "drawn");
    assert.isFalse(otherFact.consensusFinalized); // 1 of 7: needs 5

    // Closing: only the on-duty rotation, until the liveness fallback kicks in.
    await waitForChainTime(conn, win1.closesAt.toNumber());
    await expectAnchorError(() => closeWindow(offDuty[0], 1), "NotOnDuty");
    await waitForChainTime(conn, win1.closesAt.toNumber() + 8); // test-timing fallback
    await closeWindow(offDuty[0], 1);
    await expectAnchorError(() => finalizeWindow(keepers[0], 1), "FinalizeNotYetDue");

    const closed = await program.account.miningWindow.fetch(windowPdaFor(1));
    await waitForChainTime(conn, closed.closedAt.toNumber() + 22);
    const treasuryBefore = await taoBalance(treasuryTao);
    const sourcesBefore = await fetchConfig();
    await finalizeWindow(keepers[0], 1);

    const settled = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.property(settled.status, "settled");
    assert.equal(settled.participants, 0);
    assert.equal((await taoBalance(treasuryTao)) - treasuryBefore, REWARD);
    assert.equal(await taoSupply(), REWARD * BigInt(2));
    // Decision S: by source, that was the 10% allocation plus 90% unclaimed; and the
    // running totals always add up to exactly the treasury's TAO balance.
    const cfg = await fetchConfig();
    const alloc = (REWARD * BigInt(10)) / BigInt(100);
    assert.equal(BigInt(cfg.treasuryTaoAllocation.toString()) - BigInt(sourcesBefore.treasuryTaoAllocation.toString()), alloc);
    assert.equal(BigInt(cfg.treasuryTaoUnclaimed.toString()) - BigInt(sourcesBefore.treasuryTaoUnclaimed.toString()), REWARD - alloc);
    assert.equal(cfg.treasuryTaoUnmatured.toString(), sourcesBefore.treasuryTaoUnmatured.toString());
    const bySource =
      BigInt(cfg.treasuryTaoAllocation.toString()) +
      BigInt(cfg.treasuryTaoUnmatured.toString()) +
      BigInt(cfg.treasuryTaoUnclaimed.toString()) +
      BigInt(cfg.treasuryTaoDust.toString());
    // Everything minted to the treasury is either still waiting, or was paired/queued.
    const tr = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(bySource, (await taoBalance(treasuryTao)) + BigInt(tr.taoPaired.toString()) + BigInt(tr.taoQueuedForUsdc.toString()));
    assert.isTrue(BigInt(cfg.treasuryTaoUnmatured.toString()) > BigInt(0), "window 0's under-matured wallet sent some TAO to the treasury");
    assert.equal((await fetchConfig()).windowsSettled, 2);

    // The unconfirmed attempt's record earns nothing; closing it refunds its rent.
    const before = await taoBalance(taoAccountOf(lonely.publicKey));
    await distribute(1, lonely.publicKey);
    assert.equal(await taoBalance(taoAccountOf(lonely.publicKey)), before);
    assert.isNull(await conn.getAccountInfo(participationPdaFor(1, lonely.publicKey), "processed"));

    // Its fact never reached consensus, but it's still closed and refunded.
    const lonelyFact = factPdaFor(1, sha256(tx.sigBytes));
    await closeFact(lonelyFact, 1);
    assert.isNull(await conn.getAccountInfo(lonelyFact, "processed"));
  });

  // --- Step 3c: slashing & emergency pause ---------------------------------------------

  function signal(kind: "signalPause" | "signalResume", k: Keypair) {
    return program.methods[kind]()
      .accounts({
        keeper: k.publicKey,
        keeperOperator: keeperOperator(k),
        keeperRegistry,
        config: configPda,
        signal: PublicKey.findProgramAddressSync([Buffer.from("pause_signal"), k.publicKey.toBuffer()], program.programId)[0],
        ammConfig,
        ammPauser: pda("amm_pauser"),
        ammProgram: amm.programId,
        systemProgram: SystemProgram.programId,
      })
      .signers([k])
      .rpc();
  }

  async function slash(factA: PublicKey, factB: PublicKey, accused: Keypair) {
    const list = await listedKeepers();
    const last = list[list.length - 1];
    return program.methods
      .slashDoubleReport()
      .accounts({
        factA,
        factB,
        keeper: accused.publicKey,
        keeperOperator: keeperOperator(accused),
        keeperRegistry,
        keeperList,
        movedOperator: last.equals(accused.publicKey) ? null : operatorPda(keeperProgram, last),
        slasher: PublicKey.findProgramAddressSync([Buffer.from("slasher")], program.programId)[0],
        pendingSol: vaultPda,
        taoKeeperProgram: keeperProgram.programId,
      })
      .rpc();
  }

  it("pairing: TAO with no new SOL is zapped in whole - the price moves down, nobody's share is diluted", async () => {
    const t0 = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(t0.settlementsRecorded, 2);
    const floor = BigInt(t0.pendingSolRentFloor.toString());
    assert.equal(await lamports(pendingSol), floor, "no new SOL since the last pairing");
    const W = await tokenAmount(treasuryTao); // window 1's whole reward
    const taoNow = (W * BigInt(60)) / BigInt(100);
    const p0 = await amm.account.pool.fetch(solPool, "processed");
    const [rt0, rq0, L0] = [BigInt(p0.taoReserve.toString()), BigInt(p0.quoteReserve.toString()), BigInt(p0.lpSupply.toString())];

    await pairLiquidity();

    const p1 = await amm.account.pool.fetch(solPool, "processed");
    const [rt1, rq1, L1] = [BigInt(p1.taoReserve.toString()), BigInt(p1.quoteReserve.toString()), BigInt(p1.lpSupply.toString())];
    // Decision HH: all of it went in (half swapped, half deposited), SOL side untouched.
    assert.equal(rq1, rq0);
    const used = rt1 - rt0;
    const dust = taoNow - used;
    assert.isTrue(dust >= BigInt(0) && dust * BigInt(1_000_000) < taoNow, `left over ${dust} of ${taoNow}`);
    assert.equal(await tokenAmount(treasuryTao), dust, "only rounding dust waits for next time");
    // The TAO price fell (more TAO, same SOL) - as expected for TAO arriving alone.
    assert.isTrue(rq1 * rt0 < rq0 * rt1);
    // Existing LP units are not diluted: sqrt(k) per LP unit never falls.
    assert.isTrue(isqrt(rt1 * rq1) * L0 >= isqrt(rt0 * rq0) * L1);
    assert.isTrue(L1 > L0, "the protocol received LP units for it");
    assert.equal(await tokenAmount(usdcQueueTao), BigInt(t0.taoQueuedForUsdc.toString()) + (W - taoNow));
    console.log(`      zapped ${Number(used) / 1e9} TAO in; TAO price ${(Number(rq0) / Number(rt0)).toExponential(4)} -> ${(Number(rq1) / Number(rt1)).toExponential(4)} SOL`);
  });

  it("slashing: a keeper that vouches for the same transaction twice loses its whole stake", async () => {
    // Back to 7 active keepers so window 2's rotation is everyone (deterministic test).
    await unstakeKeeper(extraKeepers[4]);
    await unstakeKeeper(extraKeepers[5]);
    assert.equal((await listedKeepers()).length, 7);

    // Window 2 opens (window 1 closed long ago, so the liveness fallback lets any
    // active keeper open it) and its rotation is drawn: all 7.
    await openWindow(keepers[0], 2);
    const w2 = await program.account.miningWindow.fetch(windowPdaFor(2));
    await waitForSlotAbove(conn, w2.rotationTargetSlot.toNumber());
    await drawRotation(2);

    // The lie: keepers[0] vouches that the wallet's window-0 mining transaction
    // landed during window 2. It already vouched for its true landing in window 0.
    const fakeLanding = await conn.getSlot("processed");
    await submitFact(keepers[0], wallet.publicKey, minedSigBytes, fakeLanding, undefined, 2);
    const factA = factPdaFor(0, sha256(minedSigBytes));
    const factB = factPdaFor(2, sha256(minedSigBytes));
    const a = await program.account.miningFact.fetch(factA);
    const b = await program.account.miningFact.fetch(factB);
    assert.deepEqual(Buffer.from(a.txSignature), Buffer.from(b.txSignature));
    assert.notEqual(a.landingSlot.toNumber(), b.landingSlot.toNumber());

    // Evidence must actually prove it: same fact twice, or a keeper who didn't vote on both.
    await expectAnchorError(() => slash(factA, factA, keepers[0]), "NotDoubleReport");
    await expectAnchorError(() => slash(factA, factB, keepers[2]), "NotDoubleReport");

    // Anyone can submit the proof. The whole 0.5 SOL stake goes to the liquidity vault.
    const vaultBefore = await vaultBalance();
    const activeBefore = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).activeCount;
    await slash(factA, factB, keepers[0]);
    assert.equal((await vaultBalance()) - vaultBefore, 0.5 * LAMPORTS_PER_SOL);
    const op = await keeperProgram.account.keeperOperator.fetch(keeperOperator(keepers[0]));
    assert.property(op.status, "slashed");
    assert.equal(op.stakeLamports.toNumber(), 0);
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).activeCount, activeBefore - 1);
    assert.isFalse((await listedKeepers()).some((k) => k.equals(keepers[0].publicKey)));

    // Barred for good: can't be slashed twice, can't act, can't unstake or withdraw.
    await expectAnchorError(() => slash(factA, factB, keepers[0]), "AlreadySlashed");
    await expectAnchorError(() => signal("signalPause", keepers[0]), "NotAKeeper");
  });

  it("facts must be first reported before their outcome slot exists (no backdating)", async () => {
    const delay = (await fetchConfig()).resolutionDelaySlots.toNumber();
    const reporter = keepers[1]; // on duty in window 2 (all 7 active keepers serve)

    // Reported promptly: accepted.
    const prompt = await sendOrdinaryTx(freshlyBlessed[4]);
    await submitFact(reporter, freshlyBlessed[4].publicKey, prompt.sigBytes, prompt.landingSlot, undefined, 2);

    // Reported only after its deciding slot exists - when a committee could already
    // see whether it wins: refused. (This is the gap a colluding committee could
    // otherwise use to pick winners by backdating the landing slot.)
    const late = await sendOrdinaryTx(freshlyBlessed[5]);
    await waitForSlotAbove(conn, late.landingSlot + delay);
    await expectAnchorError(
      () => submitFact(reporter, freshlyBlessed[5].publicKey, late.sigBytes, late.landingSlot, undefined, 2),
      "FactReportedTooLate"
    );
    // ...and backdating a fresh transaction's landing slot doesn't get around it.
    const fresh = await sendOrdinaryTx(freshlyBlessed[6]);
    const backdated = fresh.landingSlot - delay;
    const w2 = await program.account.miningWindow.fetch(windowPdaFor(2));
    if (backdated > w2.openedAtSlot.toNumber()) {
      await expectAnchorError(
        () => submitFact(reporter, freshlyBlessed[6].publicKey, fresh.sigBytes, backdated, undefined, 2),
        "FactReportedTooLate"
      );
    }
  });

  it("emergency pause: 2/3 of active keepers pause mining, blessing and the AMM, and resume it", async () => {
    // 6 active keepers now: 2/3 is 4 signals.
    const signallers = [keepers[1], keepers[2], extraKeepers[0], extraKeepers[1]];
    await expectAnchorError(() => signal("signalResume", keepers[1]), "NotPaused");

    for (const k of signallers.slice(0, 3)) await signal("signalPause", k);
    let config = await fetchConfig();
    assert.isFalse(config.paused); // 3 of 6 isn't enough
    assert.equal(config.pauseSignals, 3);
    await expectAnchorError(() => signal("signalPause", keepers[1]), "AlreadySignalled");

    await signal("signalPause", signallers[3]);
    config = await fetchConfig();
    assert.isTrue(config.paused);
    assert.isAbove(config.pausedAt.toNumber(), 0);

    // Paused: no blessings, no fact reports, no accelerations.
    const newcomer = Keypair.generate();
    await fundAll([newcomer], LAMPORTS_PER_SOL);
    await expectAnchorError(() => bless(newcomer, 2), "ProtocolPaused");
    const t = await sendOrdinaryTx(freshlyBlessed[3]);
    await expectAnchorError(
      () => submitFact(keepers[1], freshlyBlessed[3].publicKey, t.sigBytes, t.landingSlot, undefined, 2),
      "ProtocolPaused"
    );
    await expectAnchorError(() => signal("signalPause", extraKeepers[2]), "ProtocolPaused");

    // Step 4c-ii-b: the pause reached the AMM - no swaps while paused.
    assert.isTrue((await amm.account.ammConfig.fetch(ammConfig, "processed")).paused);
    const wsol = Keypair.generate();
    const initAcct = Buffer.alloc(33);
    initAcct.writeUInt8(18, 0); // InitializeAccount3
    newcomer.publicKey.toBuffer().copy(initAcct, 1);
    await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: provider.wallet.publicKey, newAccountPubkey: wsol.publicKey, space: 165, programId: TOKEN_PROGRAM_ID,
        lamports: (await conn.getMinimumBalanceForRentExemption(165)) + LAMPORTS_PER_SOL / 10,
      }),
      new anchor.web3.TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [{ pubkey: wsol.publicKey, isSigner: false, isWritable: true }, { pubkey: NATIVE_MINT, isSigner: false, isWritable: false }],
        data: initAcct,
      })
    ), [(provider.wallet as any).payer, wsol], { commitment: "processed" });
    const swapSome = () => amm.methods.swap(new BN(10_000_000), new BN(1), false).accounts({
      user: newcomer.publicKey, config: ammConfig, pool: solPool,
      taoVault: poolAcct("tao_vault", solPool), quoteVault: poolAcct("quote_vault", solPool), protocolLp: poolAcct("protocol_lp", solPool),
      userSource: wsol.publicKey, userDestination: treasuryTao, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([newcomer]).rpc();
    await expectAnchorError(swapSome, "Paused");

    // Resume: the same 2/3.
    for (const k of signallers) await signal("signalResume", k);
    config = await fetchConfig();
    assert.isFalse(config.paused);
    assert.equal(config.pauseSignals, 0);
    assert.isFalse((await amm.account.ammConfig.fetch(ammConfig, "processed")).paused, "the resume reached the AMM too");
    await swapSome(); // trading works again (0.01 SOL of TAO, sent to the waiting room)

    // Running again: the same blessing now goes through.
    await bless(newcomer, 2);
    assert.isNotNull(await conn.getAccountInfo(blessingPdaFor(newcomer.publicKey), "processed"));
  });

  // --- tao-governance (step 4d-i-a): proposals, time-weighted votes, bonds ----------
  // Under test-timing, voting lasts 40 s instead of 7 days and the timelock 10 s
  // instead of 2 days; vote weights, quorum and the bond rule are unit-tested at
  // production values in programs/tao-governance/src/rules.rs.
  const gov: any = anchor.workspace.TaoGovernance;
  const gpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, gov.programId)[0];
  const govConfig = gpda(Buffer.from("governance"));
  const proposalPda = (id: number) => gpda(Buffer.from("proposal"), u64Le(id));
  const proposerPda = (w: PublicKey) => gpda(Buffer.from("proposer"), w.toBuffer());
  const votePda = (id: number, w: PublicKey) => gpda(Buffer.from("vote"), u64Le(id), w.toBuffer());
  const PARAM = { ammFee: 0, keeperStakeRate: 1, indexerStakeRate: 2, keeperUptime: 3, indexerUptime: 4, rotationSize: 5 };
  const BOND = BigInt(2 * LAMPORTS_PER_SOL);
  const DAY = 24 * 60 * 60;

  const propose = (kp: Keypair, id: number, param: number, value: number) =>
    gov.methods.createProposal(new BN(id), param, new BN(value)).accounts({
      proposer: kp.publicKey, blessingRecord: blessingPdaFor(kp.publicKey), miningConfig: configPda,
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(kp.publicKey),
      systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const castVote = (kp: Keypair, id: number, support: boolean) =>
    gov.methods.castVote(new BN(id), support).accounts({
      voter: kp.publicKey, blessingRecord: blessingPdaFor(kp.publicKey), proposal: proposalPda(id),
      voteRecord: votePda(id, kp.publicKey), systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const finalizeProposal = (id: number, proposer: PublicKey) =>
    gov.methods.finalizeProposal(new BN(id)).accounts({
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(proposer), proposer, pendingSol,
    }).rpc();
  const closeVote = (kp: Keypair, id: number) =>
    gov.methods.closeVote(new BN(id)).accounts({ voter: kp.publicKey, voteRecord: votePda(id, kp.publicKey) })
      .signers([kp]).rpc();
  const fetchProposal = (id: number) => gov.account.proposal.fetch(proposalPda(id), "processed");
  /** Decision RRR, as the program should compute it for a wallet blessed minutes ago. */
  async function expectedWeight(w: PublicKey): Promise<number> {
    const r = await program.account.blessingRecord.fetch(blessingPdaFor(w), "processed");
    const now = await chainTime(conn);
    return 1 + (r.lastMinedAt.toNumber() > 0 && now - r.lastMinedAt.toNumber() <= 30 * DAY ? 1 : 0);
  }
  /** Minimum voters for quorum: 5% of the wallets eligible when it opened (decision SSS). */
  const quorumOf = (eligible: number) => Math.max(1, Math.ceil((eligible * 5) / 100));

  // Proposers: the wallet that mined in window 0, and two freshly blessed wallets.
  let proposerA: Keypair, proposerB: Keypair, proposerC: Keypair;
  // Wallets that have never mined (weight exactly 1), used as voters.
  let voters: Keypair[] = [];
  let lateComer: Keypair;

  it("governance: a blessed wallet proposes one bounded change with a 2 SOL bond; one open proposal per wallet and per setting", async () => {
    if (!(await conn.getAccountInfo(govConfig, "processed"))) {
      await gov.methods.initialize().accounts({
        payer: provider.wallet.publicKey, config: govConfig, systemProgram: SystemProgram.programId,
      }).rpc();
    }
    assert.equal((await gov.account.governanceConfig.fetch(govConfig)).nextProposalId.toNumber(), 1);

    // Decision RRR's input: reaching consensus stamped the mining wallet's record;
    // a wallet that has never mined has none.
    assert.isAbove((await program.account.blessingRecord.fetch(blessingPdaFor(wallet.publicKey))).lastMinedAt.toNumber(), 0);
    const neverMined: Keypair[] = [];
    for (const kp of freshlyBlessed.slice(8)) {
      const r = await program.account.blessingRecord.fetch(blessingPdaFor(kp.publicKey), "processed");
      if (r.lastMinedAt.toNumber() === 0) neverMined.push(kp);
    }
    assert.isAtLeast(neverMined.length, 40);
    [proposerB, proposerC] = neverMined.slice(0, 2);
    voters = neverMined.slice(2);
    proposerA = wallet;
    const stranger = Keypair.generate();
    await fundAll([proposerA, proposerB, proposerC, stranger], 3 * LAMPORTS_PER_SOL);
    await fundAll(voters, 0.05 * LAMPORTS_PER_SOL);

    // Only blessed wallets; only known settings; only values inside the bounds.
    await expectAnchorError(() => propose(stranger, 1, PARAM.ammFee, 25), "AccountNotInitialized");
    await expectAnchorError(() => propose(proposerA, 1, 9, 25), "UnknownParameter");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.ammFee, 60), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.ammFee, 9), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.rotationSize, 12), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.keeperStakeRate, 11), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 2, PARAM.ammFee, 25), "ProposalIdMismatch");

    // #1: lower the swap fee to 0.25%. The 2 SOL bond moves into the proposal.
    const before = await lamports(proposerA.publicKey);
    await propose(proposerA, 1, PARAM.ammFee, 25);
    const rentOf = async (a: PublicKey) =>
      BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(a, "processed"))!.data.length));
    const [pRent, sRent] = [await rentOf(proposalPda(1)), await rentOf(proposerPda(proposerA.publicKey))];
    assert.equal(await lamports(proposalPda(1)), pRent + BOND);
    // (The test provider pays transaction fees.)
    assert.equal(before - (await lamports(proposerA.publicKey)), BOND + pRent + sRent);
    const p1 = await fetchProposal(1);
    assert.equal(p1.value.toNumber(), 25);
    assert.property(p1.status, "voting");
    assert.equal(p1.eligibleWallets, (await fetchConfig()).blessedWalletCount);
    assert.equal(p1.votingEndsAt.toNumber() - p1.createdAt.toNumber(), 40); // test-timing (7 days in production)

    // One open proposal per setting (XXX) and per wallet (WWW).
    await expectAnchorError(() => propose(proposerB, 2, PARAM.ammFee, 20), "ParameterBusy");
    await expectAnchorError(() => propose(proposerA, 2, PARAM.rotationSize, 5), "ProposerBusy");

    // #2: keeper uptime 95% (will lose honestly); #3: rotation size 5 (nobody votes).
    await propose(proposerB, 2, PARAM.keeperUptime, 9500);
    await propose(proposerC, 3, PARAM.rotationSize, 5);
    const g = await gov.account.governanceConfig.fetch(govConfig);
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [1, 0, 0, 2, 0, 3]);
    assert.equal(g.nextProposalId.toNumber(), 4);
  });

  it("votes: 1 + 1 if mined in the last 30 days (blessed minutes ago); one final vote per wallet; only wallets blessed before the proposal", async () => {
    const p1 = await fetchProposal(1);
    const q = quorumOf(p1.eligibleWallets);
    assert.isAtMost(2 * q + 3, voters.length, "enough voters for the scenarios below");

    // #1 passes: the mining wallet (weight 2) and q-1 others FOR, one AGAINST.
    const wA = await expectedWeight(proposerA.publicKey);
    assert.equal(wA, 2, "blessed recently and mined recently");
    await castVote(proposerA, 1, true);
    assert.equal((await gov.account.voteRecord.fetch(votePda(1, proposerA.publicKey))).weight.toNumber(), 2);
    const forOne = voters.slice(0, q - 1);
    await Promise.all(forOne.map((kp) => castVote(kp, 1, true)));
    await castVote(voters[q - 1], 1, false);
    let p = await fetchProposal(1);
    assert.equal(p.votesFor.toNumber(), 2 + forOne.length);
    assert.equal(p.votesAgainst.toNumber(), 1);
    assert.equal(p.voters, q + 1);

    // Final: no second vote, either way (UUU).
    for (const support of [true, false]) {
      try {
        await castVote(proposerA, 1, support);
        assert.fail("a second vote went through");
      } catch (e: any) {
        assert.include(String(e), "already in use");
      }
    }

    // YYY: a wallet blessed after the proposal opened can't vote on it.
    lateComer = Keypair.generate();
    await fundAll([lateComer], LAMPORTS_PER_SOL);
    await bless(lateComer, 2);
    await expectAnchorError(() => castVote(lateComer, 1, true), "BlessedAfterProposal");

    // #2 reaches quorum and loses honestly: a quarter FOR, the rest AGAINST.
    const q2 = quorumOf((await fetchProposal(2)).eligibleWallets);
    const pool2 = voters.slice(q, q + Math.max(q2, 5));
    const forTwo = Math.ceil(pool2.length / 4);
    await Promise.all(pool2.map((kp, i) => castVote(kp, 2, i < forTwo)));
    p = await fetchProposal(2);
    assert.equal(p.votesFor.toNumber(), forTwo);
    assert.equal(p.votesAgainst.toNumber(), pool2.length - forTwo);
    assert.isTrue(p.votesFor.toNumber() < p.votesAgainst.toNumber(), "it loses");
    assert.isTrue(p.votesFor.toNumber() * 4 >= p.votesFor.toNumber() + p.votesAgainst.toNumber());

    // #3: a single vote - short of quorum.
    await castVote(voters[q + pool2.length], 3, true);

    // Nothing settles or closes while voting is open.
    await expectAnchorError(() => finalizeProposal(1, proposerA.publicKey), "VotingStillOpen");
    await expectAnchorError(() => closeVote(proposerA, 1), "VotingStillOpen");
  });

  it("finalize: a pass waits out the timelock; an honest loss refunds the bond; no quorum sends it to pending SOL; rent always comes back", async () => {
    const last = await fetchProposal(3);
    await waitForChainTime(conn, last.votingEndsAt.toNumber() + 1);
    await expectAnchorError(() => castVote(voters[voters.length - 1], 1, true), "VotingClosed");

    // #1 passed: executable 10 s after voting ends (2 days in production); the bond
    // and the setting's lock stay until it's applied (step 4d-i-b).
    await finalizeProposal(1, proposerA.publicKey);
    const p1 = await fetchProposal(1);
    assert.property(p1.status, "passed");
    assert.equal(p1.executableAt.toNumber() - p1.votingEndsAt.toNumber(), 10);
    assert.equal(p1.bondLamports.toString(), BOND.toString());
    await expectAnchorError(() => finalizeProposal(1, proposerA.publicKey), "NotVoting");

    // #2 rejected with quorum and >= 25% FOR: bond and all rent back to the proposer.
    const [bBefore, p2Held, s2Held] = [await lamports(proposerB.publicKey), await lamports(proposalPda(2)), await lamports(proposerPda(proposerB.publicKey))];
    await finalizeProposal(2, proposerB.publicKey);
    assert.equal((await lamports(proposerB.publicKey)) - bBefore, p2Held + s2Held);
    assert.isTrue(p2Held > BOND, "the refund included the 2 SOL bond");
    assert.isNull(await conn.getAccountInfo(proposalPda(2), "processed"));
    assert.isNull(await conn.getAccountInfo(proposerPda(proposerB.publicKey), "processed"));

    // #3 missed quorum: the bond goes to the treasury's pending SOL; rent still comes back.
    const [cBefore, pendBefore, p3Held, s3Held] = [await lamports(proposerC.publicKey), await lamports(pendingSol), await lamports(proposalPda(3)), await lamports(proposerPda(proposerC.publicKey))];
    await finalizeProposal(3, proposerC.publicKey);
    assert.equal((await lamports(pendingSol)) - pendBefore, BOND);
    assert.equal((await lamports(proposerC.publicKey)) - cBefore, p3Held - BOND + s3Held);
    const g = await gov.account.governanceConfig.fetch(govConfig);
    assert.equal(g.bondsForfeitedLamports.toString(), BOND.toString());
    // Rejected settings are free again; the passed one stays locked until applied.
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [1, 0, 0, 0, 0, 0]);

    // Freed: the losing proposer can propose again.
    await propose(proposerB, 4, PARAM.keeperUptime, 9200);

    // Vote receipts: rent back to the voter once voting has ended.
    const vBefore = await lamports(proposerA.publicKey);
    const vHeld = await lamports(votePda(1, proposerA.publicKey));
    await closeVote(proposerA, 1);
    assert.equal((await lamports(proposerA.publicKey)) - vBefore, vHeld);
    assert.isNull(await conn.getAccountInfo(votePda(1, proposerA.publicKey), "processed"));
  });
});
