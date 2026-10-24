// Integration tests for ziran-mining, run against solana-test-validator via
// `anchor test` (see docs/WALKTHROUGHS.md).
//
// MUST be run with short test timings (3-hour windows are 60 seconds):
//   anchor test -- --features test-timing
//
// Covers, the way it will run for real:
//   initialize -> keepers (x3) and an indexer stake in ziran-keeper / ziran-indexer ->
//   start_genesis -> countdown -> open_window (window 0 = character 0) ->
//   the blessed wallet sends an ORDINARY transaction (passive mining,
//   ARCHITECTURE.md §1.2 - there is no mine() instruction) ->
//   submit_fact (2 of 3 keepers, reaching 2/3 consensus) ->
//   window duration elapses -> close_window (character revealed) -> next window ->
//   reporting deadline -> capture_outcome_roll (32 blocks after the deadline) ->
//   resolve_outcome for every confirmed fact (decisions KKKKK-MMMMM)
// plus the guards: facts about unblessed wallets, about transactions sent before a
// wallet was blessed, or about transactions outside the window's open period are
// refused on-chain; windows can't open during the countdown, overlap, or close
// early. Blessing (step 2b): the wallet signs and pays exactly 0.1 SOL into the
// liquidity vault, only while a window is open, up to the window's 82 - chapter
// slots. Acceleration (step 2c; 40A): the wallet pays 0.1 SOL, then 1.5x each time, into
// the same vault, no cooldown before the first, cooldown after, refused at 100%.
// (Under test-timing, maturation takes 30 s instead of 70 days and the cooldown is
// 4 s instead of 3 days; the production values are unit-tested in maturation.rs.)
// Settlement (step 2d): finalize_window -> draw_lottery -> automatic per-wallet
// distribute_reward; every payout re-derived off-chain from the spec formulas, and
// each window's reward minted exactly (reward math unit-tested in rewards.rs). (The chapter-end meditation rule is covered by Rust unit tests in
// timing.rs - chapter 1 alone is 59 windows.) Step 3c: double-reporting is slashed
// from on-chain evidence; 2/3 of keepers can pause and resume the protocol.
// Step 4a: ziran-treasury owns the treasury's ZIRAN (ziran-mining can mint into it, never
// move it), opens SOL and USDC reserves, and has no instruction that moves anything
// out; ziran-mining's per-source totals add up to the treasury's balance exactly.
// Step 4c-i-a: blessing SOL lands in the treasury's pending SOL; each settled window
// lets the treasury pair ALL of it with ALL waiting ZIRAN into the ZIRAN/SOL pool (60%)
// and queue 40% for ZIRAN/USDC - including a ZIRAN-only window, zapped in whole.
// Step 4d-i: ziran-governance's tests live in ziran-voting.ts (they run last and reuse
// the wallets blessed here).
//
// and independently re-derives the window's roll and each outcome off-chain from
// the SlotHashes sysvar and data/chapters.json, so the test proves the on-chain result is the correct
// one - not merely that the instruction ran.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  Connection,
  Ed25519Program,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_SLOT_HASHES_PUBKEY,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { assert } from "chai";
import { coldOf } from "./cold-keys";
import { shared, seasoning, NO_WORKER } from "./shared";
import { reportMessage, signWith, signatureBytes } from "../daemons/src/reports";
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

/** The hashes of several slots, read from one snapshot of the SlotHashes sysvar. */
async function readSlotHashes(conn: Connection, slots: number[]): Promise<Buffer[]> {
  const info = await conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY, "confirmed");
  if (!info) throw new Error("SlotHashes sysvar not found");
  const d = info.data;
  const len = Number(d.readBigUInt64LE(0));
  const bySlot = new Map<number, Buffer>();
  for (let i = 0; i < len; i++) {
    const off = 8 + i * 40;
    bySlot.set(Number(d.readBigUInt64LE(off)), Buffer.from(d.subarray(off + 8, off + 40)));
  }
  return slots.map((s) => {
    const h = bySlot.get(s);
    if (!h) throw new Error(`slot ${s} not present in SlotHashes`);
    return h;
  });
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

describe("ziran-mining", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;

  // Deliberately untyped so this file doesn't depend on target/types existing (and
  // because `Program<any>` makes the TS compiler choke on Anchor's generic types).
  const program: any = anchor.workspace.ZiranMining;

  // --- Operator registries (ziran-keeper / ziran-indexer, step 3a) -------------------
  const keeperProgram: any = anchor.workspace.ZiranKeeper;
  const indexerProgram: any = anchor.workspace.ZiranIndexer;
  const keeperRegistry = PublicKey.findProgramAddressSync([Buffer.from("registry")], keeperProgram.programId)[0];
  const indexerRegistry = PublicKey.findProgramAddressSync([Buffer.from("registry")], indexerProgram.programId)[0];
  const operatorPda = (prog: any, authority: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("operator"), authority.toBuffer()], prog.programId)[0];
  const keeperOperator = (k: Keypair) => operatorPda(keeperProgram, k.publicKey);
  const keeperList = PublicKey.findProgramAddressSync([Buffer.from("keeper_list")], keeperProgram.programId)[0];
  const isKeeperProgram = (prog: any) => prog.programId.equals(keeperProgram.programId);

  /** Creates a registry (and, for ziran-keeper, the keeper list) unless another test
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
  /** Stakes and registers `kp` as an operator in ziran-keeper or ziran-indexer. */
  function registerOperator(prog: any, registry: PublicKey, kp: Keypair, stakeSol: number) {
    return prog.methods
      .register(new BN(stakeSol * LAMPORTS_PER_SOL), coldOf(kp).publicKey)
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
        withdrawAuthority: coldOf(kp).publicKey,
        registry: keeperRegistry,
        keeperList,
        operator: keeperOperator(kp),
        movedOperator: last.equals(kp.publicKey) ? null : operatorPda(keeperProgram, last),
      })
      .signers([coldOf(kp)])
      .rpc();
  }
  /** Permissionless: draw a window's keeper rotation once its future slot exists. */
  const drawRotation = (index: BN | number) =>
    program.methods.drawRotation().accounts({ ...NO_WORKER, window: windowPdaFor(index), keeperList, keeperRegistry, config: configPda }).rpc();

  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    program.programId
  );

  // Shared across tests: the keeper set and the blessed wallet that mines.
  const keepers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  // A keeper that registered and then began unstaking: off duty.
  const retiredKeeper = Keypair.generate();
  /** A third keeper that leaves once Genesis has started, so the 3-keeper floor can be
   *  tested on opening a window (13G, 14D); keepers[2] joins after it. */
  const leavingKeeper = Keypair.generate();
  /** How many keepers were already active when this file began (0 on a fresh chain). */
  let keepersBefore = 0;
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
  let minedLandingSlot: number;
  // The six keepers that join in window 1.
  let extraKeepers: Keypair[] = [];
  let stopExtraBeats: () => void = () => undefined;
  // Blessed just before window 0 closed; mines once (partially matured payout).
  let ripe: Keypair;
  let ripeTx: { sigBytes: Buffer; landingSlot: number };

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
        keeperRegistry,
        config: configPda,
        previousWindow: Number(index.toString()) > 0 ? windowPdaFor(Number(index.toString()) - 1) : null,
        window: windowPdaFor(index),
        // 33A: the treasury's deposit float pays for the window's record.
        treasuryNotifier, depositFloat, floatBook, treasuryProgram: treasuryProgram.programId,
        systemProgram: SystemProgram.programId,
      })
      .signers([keeper])
      .rpc();
  }
  /** Opens a window and checks who paid for its record (33A): the deposit float when it
   *  could cover the deposit and keep its reserve - by exactly the deposit, written in
   *  its book - and otherwise the payer, with the float untouched. Returns which. */
  async function openWindowChecked(keeper: Keypair, index: number): Promise<boolean> {
    const FLOAT_RESERVE = BigInt(1_000_000);
    const book0: any = await treasuryProgram.account.floatBook.fetchNullable(floatBook, "processed");
    const float0 = await lamports(depositFloat);
    await openWindow(keeper, index);
    const w = await program.account.miningWindow.fetch(windowPdaFor(index), "processed");
    const deposit = await lamports(windowPdaFor(index));
    const covers = !!book0 && float0 >= FLOAT_RESERVE + deposit;
    assert.equal(w.factsOpen, 0);
    if (covers) {
      assert.isTrue(w.rentPayer.equals(depositFloat), `window ${index}: the float could cover its record and should be its payer`);
      assert.equal(float0 - (await lamports(depositFloat)), deposit, "the float paid exactly the record's deposit");
      const book1: any = await treasuryProgram.account.floatBook.fetch(floatBook, "processed");
      assert.equal(BigInt(book1.reimbursed.toString()) - BigInt(book0.reimbursed.toString()), deposit, "and wrote it in its book");
    } else {
      assert.isTrue(w.rentPayer.equals(provider.wallet.publicKey), `window ${index}: the float couldn't cover its record, so whoever opened it is its payer`);
      assert.equal(await lamports(depositFloat), float0, "the float untouched");
    }
    return covers;
  }
  /** Retires a window's record (33B; anyone may): its deposit goes to `to`, which must be
   *  the payer the record names. */
  const retireWindow = async (index: number, to?: PublicKey) =>
    program.methods.retireWindow(new BN(index)).accounts({
      ...NO_WORKER, config: configPda, window: windowPdaFor(index),
      rentPayer: to ?? (await program.account.miningWindow.fetch(windowPdaFor(index), "processed")).rentPayer,
    }).rpc();

  function closeWindow(keeper: Keypair, index: BN | number) {
    return program.methods
      .closeWindow()
      .accounts({
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        window: windowPdaFor(index),
        ...notice(), // Eternal Journey notices to the treasury (step 4e-i)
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
        genesisMarker: PublicKey.findProgramAddressSync([Buffer.from("genesis_marker")], program.programId)[0],
        ziranKeeperProgram: keeperProgram.programId,
      })
      .signers([keeper])
      .rpc();
  }

  const fetchConfig = () => program.account.protocolConfig.fetch(configPda);

  // --- ZIRAN token --------------------------------------------------------------------
  const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
  const ASSOCIATED_TOKEN_PROGRAM_ID = anchor.utils.token.ASSOCIATED_PROGRAM_ID;
  const pda = (seed: string) =>
    PublicKey.findProgramAddressSync([Buffer.from(seed)], program.programId)[0];
  const ziranMint = pda("ziran_mint");
  const mintAuthority = pda("mint_authority");
  const treasuryZiran = pda("treasury_ziran");
  // --- ziran-treasury (step 4a): owns the treasury's ZIRAN; SOL and USDC reserves ------
  const treasuryProgram: any = anchor.workspace.ZiranTreasury;
  const tpda = (seed: string) =>
    PublicKey.findProgramAddressSync([Buffer.from(seed)], treasuryProgram.programId)[0];
  const treasuryAuthority = tpda("authority");
  const treasuryState = tpda("treasury");
  // The deposit float and its book (MMMMMMMM), and ziran-mining's notifier PDA that signs
  // the float's reimbursements.
  const depositFloat = tpda("deposit_float");
  const floatBook = tpda("float_book");
  const FLOAT_RESERVE = BigInt(1_000_000);
  const FLOAT_MIN_TARGET = BigInt(500_000_000); // test builds: 0.5 SOL
  const solReserve = tpda("sol_reserve");
  const usdcReserve = tpda("usdc_reserve");
  const pendingSol = tpda("pending_sol");
  const pairingSol = tpda("pairing_sol");
  const usdcQueueSol = tpda("usdc_queue_sol");
  const usdcQueueZiran = tpda("usdc_queue_ziran");
  const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
  const opPool = (role: string, mint: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from(role), mint.toBuffer()], treasuryProgram.programId)[0];
  const treasuryNotifier = pda("treasury_notifier");
  // Accounts every settling instruction passes, for the treasury's settlement notice.
  const notice = () => ({ treasury: treasuryState, treasuryNotifier, treasuryProgram: treasuryProgram.programId });

  // --- ziran-amm (step 4b; wired to the treasury in 4c-i-a) -------------------------
  const amm: any = anchor.workspace.ZiranAmm;
  const apda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, amm.programId)[0];
  const ammConfig = apda(Buffer.from("amm_config"));
  const poolFor = (quote: PublicKey) => apda(Buffer.from("pool"), quote.toBuffer());
  const solPool = poolFor(NATIVE_MINT);
  const poolAcct = (seed: string, pool: PublicKey) => apda(Buffer.from(seed), pool.toBuffer());
  let usdcMintForTests: PublicKey;
  const pairLiquidity = () =>
    treasuryProgram.methods.pairLiquidity().accounts({
      treasury: treasuryState, authority: treasuryAuthority, pendingSol, pairingSol, usdcQueueSol, usdcQueueZiran,
      waitingRoom: treasuryZiran, ammConfig, solPool,
      ziranVault: poolAcct("ziran_vault", solPool), quoteVault: poolAcct("quote_vault", solPool),
      lpMint: poolAcct("lp_mint", solPool), protocolLp: poolAcct("protocol_lp", solPool),
      solPriceLog: PublicKey.findProgramAddressSync([Buffer.from("price_log"), solPool.toBuffer()], treasuryProgram.programId)[0],
      depositFloat, floatBook,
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
        ziranAccount: treasuryZiran,
        usdcMint,
        nativeMint: NATIVE_MINT,
        usdcReserve,
        solReserve,
        pendingSol,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  const ziranAccountOf = (owner: PublicKey) =>
    anchor.utils.token.associatedAddress({ mint: ziranMint, owner });
  const ziranBalance = async (account: PublicKey): Promise<bigint> =>
    BigInt((await conn.getTokenAccountBalance(account, "processed")).value.amount);
  const ziranSupply = async () => BigInt((await conn.getTokenSupply(ziranMint, "processed")).value.amount);

  const participationPdaFor = (index: BN | number, w: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("participation"), u64Le(index), w.toBuffer()],
      program.programId
    )[0];

  const BLESSING_COST = 100_000_000; // lamports (0.1 SOL)
  // Blessing gifts, accelerations and slashed stake land in ziran-treasury's pending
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
  /** 39I: a fact's seed is the hash of its signature, wallet and landing slot together. */
  const factSeedOf = (sigBytes: Buffer, w: PublicKey, landingSlot: number) =>
    sha256(Buffer.concat([sigBytes, w.toBuffer(), u64Le(landingSlot)]));
  const factAt = (index: BN | number, sigBytes: Buffer, w: PublicKey, landingSlot: number) =>
    factPdaFor(index, factSeedOf(sigBytes, w, landingSlot));
  /** The record a transaction was last reported to in a window, by this test's keepers. */
  const reported = new Map<string, PublicKey>();
  const factOf = (index: BN | number, sigBytes: Buffer) => {
    const at = reported.get(`${index.toString()}:${sigBytes.toString("hex")}`);
    if (!at) throw new Error(`no report of that transaction in window ${index.toString()} yet`);
    return at;
  };

  /** One fact in a vote batch: with `report` it carries its details (a first report);
   *  without, the keeper agrees with the record as written (YYYYYYYY). */
  interface Ballot { wallet: PublicKey; sigBytes: Buffer; landingSlot?: number; agree?: boolean; seed?: Buffer }
  const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });

  /** A keeper votes on a batch of facts in one transaction (batch voting, XXXXXXXX). */
  function submitFacts(keeper: Keypair, ballots: Ballot[], index: BN | number = windowIndex) {
    const idx = new BN(index.toString());
    const ordered = [...ballots.filter((b) => !b.agree), ...ballots.filter((b) => b.agree)];
    // A first report's record is at its details' address (39I); an agreeing vote goes to
    // the record the transaction was reported to; a test may pass its own seed.
    const addressOf = (b: Ballot) => {
      if (b.seed) return factPdaFor(idx, b.seed);
      if (b.agree) return b.landingSlot !== undefined ? factAt(idx, b.sigBytes, b.wallet, b.landingSlot) : factOf(idx, b.sigBytes);
      const at = factAt(idx, b.sigBytes, b.wallet, b.landingSlot!);
      reported.set(`${idx.toString()}:${b.sigBytes.toString("hex")}`, at);
      return at;
    };
    return program.methods
      .submitFacts(idx, ordered.filter((b) => !b.agree).map((b) => ({ txSignature: Array.from(b.sigBytes), landingSlot: new BN(b.landingSlot!) })))
      .accounts({
        payer: provider.wallet.publicKey,
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        window: windowPdaFor(idx),
        treasuryNotifier: PublicKey.findProgramAddressSync([Buffer.from("treasury_notifier")], program.programId)[0],
        depositFloat, floatBook, treasuryProgram: treasuryProgram.programId,
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(ordered.flatMap((b) => [addressOf(b), participationPdaFor(idx, b.wallet), blessingPdaFor(b.wallet)].map(writable)))
      .signers([keeper])
      .rpc();
  }

  /** A keeper attests to (wallet, signature, landing slot): a batch of one. */
  function submitFact(
    keeper: Keypair,
    w: PublicKey,
    sigBytes: Buffer,
    landingSlot: number,
    seed?: Buffer,
    index: BN | number = windowIndex
  ) {
    return submitFacts(keeper, [{ wallet: w, sigBytes, landingSlot, seed }], index);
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
        ziranMint,
        walletZiran: ziranAccountOf(kp.publicKey),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([kp])
      .rpc();
  }

  /** Permissionless: capture a closed window's outcome roll. */
  const captureRoll = (index: BN | number) =>
    program.methods.captureOutcomeRoll().accounts({ ...NO_WORKER, window: windowPdaFor(index) }).rpc();

  // Counted work (decision 17A): a keeper's record of the transactions of protocol work it signed.
  const workPda = (k: Keypair) => PublicKey.findProgramAddressSync([Buffer.from("work"), k.publicKey.toBuffer()], program.programId)[0];
  const openWork = (k: Keypair) =>
    program.methods.openKeeperWork().accounts({ keeper: k.publicKey, keeperOperator: keeperOperator(k), work: workPda(k), systemProgram: SystemProgram.programId }).signers([k]).rpc();
  /** Runs `step`; returns how many more transactions the keeper's record then holds for the day it is on. */
  async function counted(k: Keypair, step: () => Promise<unknown>): Promise<number> {
    const inDay = (r: any, day: number) => (day === r.day.toNumber() ? r.now : day === r.day.toNumber() - 1 ? r.prev : 0);
    const before = await program.account.keeperWork.fetch(workPda(k), "processed");
    await step();
    const after = await program.account.keeperWork.fetch(workPda(k), "processed");
    return inDay(after, after.day.toNumber()) - inDay(before, after.day.toNumber());
  }

  /** Permissionless: resolve a fact's outcome - counted as `by.worker`'s work if it signs as the worker. */
  function resolveFact(factPda: PublicKey, w: PublicKey, index: BN | number = windowIndex, by?: { worker: Keypair; work: PublicKey | null }) {
    return program.methods
      .resolveOutcomes(new BN(index.toString()))
      .accounts({ ...(by ? { worker: by.worker.publicKey, work: by.work } : NO_WORKER), window: windowPdaFor(index) })
      .remainingAccounts([writable(factPda), writable(participationPdaFor(index, w))])
      .signers(by ? [by.worker] : [])
      .rpc();
  }

  it("initializes the protocol", async () => {
    await program.methods
      .initialize()
      .accounts({
        payer: provider.wallet.publicKey,
        config: configPda,
        ziranMint,
        mintAuthority,
        treasuryZiran,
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
    // The ZIRAN mint exists, 9 decimals, and nothing has been minted.
    assert.ok(config.ziranMint.equals(ziranMint));
    const mintInfo = await conn.getParsedAccountInfo(ziranMint, "processed");
    const parsed = (mintInfo.value!.data as any).parsed.info;
    assert.equal(parsed.decimals, 9);
    assert.equal(parsed.mintAuthority, mintAuthority.toBase58());
    assert.isNull(parsed.freezeAuthority);
    assert.equal(await ziranSupply(), BigInt(0));
    // The durations the program was built with are public on-chain. This suite
    // needs the short test ones.
    assert.isAtMost(
      config.windowDurationSecs.toNumber(),
      120,
      "production timing build - run: anchor test -- --features test-timing"
    );
  });

  it("genesis record (step 4d-iii-a): written once by anyone, the fixed economics and the exact text on record for good", async () => {
    const genesis = pda("genesis");
    await program.methods.recordGenesis().accounts({ payer: provider.wallet.publicKey, genesis, systemProgram: SystemProgram.programId }).rpc();
    const g = await program.account.genesisRecord.fetch(genesis);
    assert.equal(g.totalSupplyUnits.toString(), "100000000000000000");
    assert.equal(g.totalCharacters, 5288);
    assert.equal(g.totalChapters, 81);
    assert.deepEqual(g.rewardSplitBps, [1000, 5400, 3150, 450]);
    assert.equal(g.blessingCostLamports.toNumber(), BLESSING_COST);
    assert.equal(g.miningOddsDenominator, 16);
    // 40A/40B: accelerations 0.1 SOL, each 3/2 of the one before, at most 7 - all on record.
    assert.equal(g.accelerationBaseCostLamports.toNumber(), 100_000_000);
    assert.equal(g.accelerationCostStepNumerator.toNumber(), 3);
    assert.equal(g.accelerationCostStepDenominator.toNumber(), 2);
    assert.equal(g.maxAccelerations, 7);
    // 46B/49B: a wallet's first 50 transactions in a window count - on record (version 2).
    assert.equal(g.maxAttemptsPerWindow, 50);
    assert.equal(g.version, 2);
    // 10M ZIRAN in production; test builds use 1,000 ZIRAN so a test chain's small supply
    // can exercise the Eternal Journey's burns (step 4e-ii).
    assert.equal(g.burnFloorUnits.toString(), "1000000000000");
    assert.isTrue(g.testTimingBuild, "this is a test build - never to be deployed");
    // The text and the hex table the program mines against are exactly data/chapters.json.
    const data = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "chapters.json"), "utf8"));
    assert.deepEqual(Buffer.from(g.textSha256), sha256(Buffer.from(data.full_text, "utf8")));
    const hexTable = Buffer.from(Array.from(data.full_text as string).map((c) => parseInt(data.hex_mappings[c], 16)));
    assert.equal(hexTable.length, 5288);
    assert.deepEqual(Buffer.from(g.characterHexSha256), sha256(hexTable));
    // Only once: there's no way to write it again, and no instruction that edits it.
    try {
      await program.methods.recordGenesis().accounts({ payer: provider.wallet.publicKey, genesis, systemProgram: SystemProgram.programId }).rpc();
      assert.fail("written twice");
    } catch (e: any) {
      assert.include(String(e) + (e?.logs ?? []).join("\n"), "already in use");
    }
    const writers = program.idl.instructions.filter((i: any) => i.accounts.some((a: any) => a.name === "genesis"));
    assert.deepEqual(writers.map((i: any) => i.name.replace(/[A-Z]/g, (c: string) => "_" + c.toLowerCase())), ["record_genesis"], "only record_genesis touches it");
  });

  it("ziran-treasury + ziran-amm setup: reserves, pending SOL, operator pools, the protocol's pools", async () => {
    // The waiting room (created by ziran-mining) belongs to ziran-treasury's authority
    // PDA - not to anything ziran-mining can sign for (decision Q).
    const ziranInfo = await conn.getParsedAccountInfo(treasuryZiran, "processed");
    const ziran = (ziranInfo.value!.data as any).parsed.info;
    assert.equal(ziran.owner, treasuryAuthority.toBase58());
    assert.equal(ziran.mint, ziranMint.toBase58());

    // USDC must have USDC's 6 decimals. (The production build also pins the real
    // mainnet USDC mint; a test-timing build can't, see ziran-treasury's lib.rs.)
    const notUsdc = await createMint(9);
    await expectAnchorError(() => initializeTreasury(notUsdc), "NotUsdc");

    const usdcMint = await createMint(6);
    usdcMintForTests = usdcMint;
    await initializeTreasury(usdcMint);
    const t = await treasuryProgram.account.treasury.fetch(treasuryState);
    assert.ok(t.ziranMint.equals(ziranMint));
    assert.ok(t.ziranAccount.equals(treasuryZiran));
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
      ziranMint, usdcMint, nativeMint: NATIVE_MINT,
      keeperPoolSol: opPool("keeper_pool", NATIVE_MINT), keeperPoolUsdc: opPool("keeper_pool", usdcMint), keeperPoolZiran: opPool("keeper_pool", ziranMint),
      indexerPoolSol: opPool("indexer_pool", NATIVE_MINT), indexerPoolUsdc: opPool("indexer_pool", usdcMint), indexerPoolZiran: opPool("indexer_pool", ziranMint),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    await treasuryProgram.methods.initializePairingAccounts().accounts({
      payer: provider.wallet.publicKey, treasury: treasuryState, authority: treasuryAuthority, ziranMint, usdcMint, nativeMint: NATIVE_MINT,
      usdcQueueUsdc: tpda("usdc_queue_usdc"), pairingSol, usdcQueueSol, usdcQueueZiran, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    // The deposit float's book (MMMMMMMM); the float itself is empty until the first pairing.
    await treasuryProgram.methods.initializeDepositFloat().accounts({
      payer: provider.wallet.publicKey, floatBook, depositFloat, systemProgram: SystemProgram.programId,
    }).rpc();
    for (const role of ["keeper_pool", "indexer_pool"]) {
      for (const mint of [NATIVE_MINT, usdcMint, ziranMint]) {
        const info = (((await conn.getParsedAccountInfo(opPool(role, mint), "processed")).value!.data) as any).parsed.info;
        assert.equal(info.owner, treasuryAuthority.toBase58());
        assert.equal(info.mint, mint.toBase58());
      }
    }

    // Every way anything leaves the treasury is a coded rule: pairing into the
    // protocol's own pools, the atomic USDC conversion (step 4c-i-b), and daily
    // operator payouts (step 4c-ii-a), the Eternal Journey's chapter burns and
    // routing (step 4e-ii), and - only in the terminal state after a wind-down -
    // burn-to-claim and the sweep into the claim vaults (step 4d-ii-b).
    // The rest is setup, ziran-mining's notices, the terminal state's other steps, and
    // governance's setter for operator settings (step 4d-i-b; moves nothing), and the
    // pairing guard's price readings (LLLLLLLL; moves nothing - the caller pays the log's rent),
    // and the deposit float (MMMMMMMM): `reimburse_deposit` pays a record's rent from the float
    // and `tell_amm_eternal` (26B; moves nothing - it tells the pools the Eternal Journey began)
    // only when ziran-mining's notifier PDA signs, and the record's refund returns to the float.
    // And a keeper's chore tally (32B): opened, counted on and closed by the keeper itself;
    // it moves nothing but the tally's own deposit, to and from the keeper.
    // (The TS client camel-cases IDL names; normalise to snake_case either way.)
    const snake = (n: string) => n.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
    const ixs = treasuryProgram.idl.instructions.map((i: any) => snake(i.name)).sort();
    assert.deepEqual(ixs, [
      "begin_usdc_conversion", "burn_chapter", "burn_to_claim", "close_chore_tally", "close_payout_day", "count_chore", "finish_usdc_conversion", "initialize",
      "initialize_burn_vault", "initialize_deposit_float", "initialize_operator_pools",
      "initialize_pairing_accounts", "observe_price", "open_chore_tally", "open_claims", "open_payout_day", "pair_liquidity", "pair_usdc_liquidity", "pay_operator",
      "record_chapter_end", "record_eternal_journey", "record_float_shortfall", "record_settlement", "record_wind_down", "refresh_stake_requirements", "reimburse_deposit",
      "roll_call", "route_eternal_ziran", "set_governed_param", "sweep", "tell_amm_eternal", "withdraw_protocol_lp",
    ]);
    // Only ziran-mining can send a settlement notice; nothing to pair yet.
    const stranger = Keypair.generate();
    await expectAnchorError(
      () => treasuryProgram.methods.recordSettlement().accounts({ notifier: stranger.publicKey, treasury: treasuryState }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );

    // ziran-amm: the real ZIRAN mint only (tests included), then both pools (closed).
    const sixDec = await createMint(6);
    await expectAnchorError(
      () => amm.methods.initialize().accounts({ payer: provider.wallet.publicKey, config: ammConfig, ziranMint: sixDec, systemProgram: SystemProgram.programId }).rpc(),
      "WrongMint"
    );
    await amm.methods.initialize().accounts({ payer: provider.wallet.publicKey, config: ammConfig, ziranMint, systemProgram: SystemProgram.programId }).rpc();
    for (const quoteMint of [NATIVE_MINT, usdcMint]) {
      const pool = poolFor(quoteMint);
      await amm.methods.createPool().accounts({
        payer: provider.wallet.publicKey, config: ammConfig, ziranMint, quoteMint, pool,
        ziranVault: poolAcct("ziran_vault", pool), quoteVault: poolAcct("quote_vault", pool),
        lpMint: poolAcct("lp_mint", pool), protocolLp: poolAcct("protocol_lp", pool),
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      }).rpc();
      assert.isFalse((await amm.account.pool.fetch(pool, "processed")).open);
    }
    await expectAnchorError(() => pairLiquidity(), "NoNewSettlement");
  });

  it("keepers stake in ziran-keeper (one retires); no blessing before any window exists", async () => {
    await ensureRegistry(keeperProgram, keeperRegistry);
    await ensureRegistry(indexerProgram, indexerRegistry);
    const before = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).activeCount;

    keepersBefore = before;
    await fundAll([...keepers, retiredKeeper, leavingKeeper], 2 * LAMPORTS_PER_SOL);
    // keepers[2] joins later, in the next test: until then the third keeper is one that
    // will leave again, so the floor of 3 can be shown on opening a window too.
    const first = [keepers[0], keepers[1], retiredKeeper, leavingKeeper];
    for (const [i, k] of first.entries()) {
      // Two keepers aren't enough to start Genesis (13G): with one or two, "2/3 of the
      // keepers" is a single operator's say.
      if (i === 2 && before === 0) await expectAnchorError(() => startGenesis(keepers[0]), "TooFewKeepers");
      await registerOperator(keeperProgram, keeperRegistry, k, 1.0); // the 1.0 SOL floor (31A)
    }
    await unstakeKeeper(retiredKeeper);
    const reg = await keeperProgram.account.keeperRegistry.fetch(keeperRegistry);
    assert.equal(reg.activeCount - before, 3);
    // The keeper list holds exactly the active keepers.
    const listed = await listedKeepers();
    for (const k of [keepers[0], keepers[1], leavingKeeper]) assert.isTrue(listed.some((x) => x.equals(k.publicKey)));
    assert.isFalse(listed.some((x) => x.equals(retiredKeeper.publicKey)));

    // No window has ever opened, so there is no window slot to take.
    await fundAll([wallet], LAMPORTS_PER_SOL);
    await expectAnchorError(() => bless(wallet, 0), "AccountNotInitialized");
    assert.equal((await fetchConfig()).blessedWalletCount, 0);
  });

  // --- Lying indexers (13K, 13L, 39O) ---------------------------------------------------
  // A false report an indexer signed, put on the chain by a keeper on duty and judged by
  // the keepers on duty in the newest window. A strike counts against the window the
  // accusation is upheld in (39O), and strikes stand for 56 periods (under 8 minutes in
  // test builds) - so the first liar is struck in windows 0, 1 and 2, as they come.
  const slasherPda = PublicKey.findProgramAddressSync([Buffer.from("slasher")], program.programId)[0];
  const indexerOpOf = (k: PublicKey) => operatorPda(indexerProgram, k);
  async function makeLiar() {
    const liar = Keypair.generate();
    await fundAll([liar], 2 * LAMPORTS_PER_SOL);
    await registerOperator(indexerProgram, indexerRegistry, liar, 1.0); // twice the 0.5 SOL floor: all of it is lost
    await indexerProgram.methods.setEndpoint("http://127.0.0.1:9").accounts({ authority: liar.publicKey, operator: indexerOpOf(liar.publicKey) }).signers([liar]).rpc();
    const openedAt = async (i: number) => ((await program.account.miningWindow.fetch(windowPdaFor(i))) as any).openedAtSlot.toNumber();
    /** A report that isn't true: a transaction that doesn't exist. */
    const invent = async (window: number, signer: Keypair = liar) => {
      const report = { wallet: wallet.publicKey.toBase58(), signature: anchor.utils.bytes.bs58.encode(Keypair.generate().secretKey), slot: 1_000 + Math.floor(Math.random() * 1e6) };
      const message = reportMessage(window, await openedAt(window), report);
      return { window, report, message, sig: signWith(signer, message), hash: sha256(message) };
    };
    type Invented = Awaited<ReturnType<typeof invent>>;
    const accusationOf = (c: Invented, accused: PublicKey = liar.publicKey) =>
      PublicKey.findProgramAddressSync([Buffer.from("accusation"), accused.toBuffer(), c.hash], program.programId)[0];
    const strikeAccounts = (accused: PublicKey) => ({ indexerOperator: indexerOpOf(accused), indexerRegistry, pendingSol, slasher: slasherPda, ziranIndexerProgram: indexerProgram.programId });
    /** Judged by the keepers on duty in `duty` (default: the newest window). */
    const accuse = async (keeper: Keypair, c: Invented, o2: { proof?: any | null; hash?: Buffer; accused?: PublicKey; duty?: number } = {}) => {
      const accused = o2.accused ?? liar.publicKey;
      const duty = o2.duty ?? (await fetchConfig()).nextWindowIndex.toNumber() - 1;
      const proof = o2.proof === undefined ? Ed25519Program.createInstructionWithPublicKey({ publicKey: accused.toBytes(), message: c.message, signature: c.sig }) : o2.proof;
      return program.methods
        .accuseIndexer(wallet.publicKey, Array.from(signatureBytes(c.report.signature)!), new BN(c.report.slot), Array.from(o2.hash ?? c.hash))
        .accounts({
          keeper: keeper.publicKey, keeperOperator: keeperOperator(keeper), config: configPda, reportWindow: windowPdaFor(c.window), dutyWindow: windowPdaFor(duty),
          accusation: PublicKey.findProgramAddressSync([Buffer.from("accusation"), accused.toBuffer(), o2.hash ?? c.hash], program.programId)[0],
          ...strikeAccounts(accused), instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId,
        })
        .preInstructions(proof ? [proof] : [])
        .signers([keeper])
        .rpc();
    };
    const agree = (keeper: Keypair, c: Invented, accused: PublicKey = liar.publicKey) =>
      program.methods.voteAccusation().accounts({ keeper: keeper.publicKey, keeperOperator: keeperOperator(keeper), config: configPda, accusation: accusationOf(c, accused), ...strikeAccounts(accused) }).signers([keeper]).rpc();
    const close = (c: Invented, to: Keypair) =>
      program.methods.closeAccusation().accounts({ config: configPda, accusation: accusationOf(c), accuser: to.publicKey }).rpc();
    const rec = () => indexerProgram.account.indexerOperator.fetch(indexerOpOf(liar.publicKey), "processed");
    /** The first judge accuses; the others agree until 2/3 of the keepers on duty have; closed. */
    const uphold = async (judges: Keypair[], c: Invented) => {
      await accuse(judges[0], c);
      for (const k of judges.slice(1)) {
        if (((await program.account.accusation.fetch(accusationOf(c), "processed")) as any).upheld) break;
        await agree(k, c);
      }
      assert.isTrue(((await program.account.accusation.fetch(accusationOf(c), "processed")) as any).upheld, "upheld");
      await close(c, judges[0]);
    };
    return { liar, invent, accusationOf, accuse, agree, close, rec, uphold };
  }
  type Liar = Awaited<ReturnType<typeof makeLiar>>;
  /** Struck in windows 0, 1 and 2 (39O); slashed in window 2. */
  let liar1: Liar;
  /** Struck only in window 2, by reports about windows 2, 1 and 0 (39O): one strike. */
  let liarKit: any;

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
    await registerOperator(indexerProgram, indexerRegistry, indexer, 0.5); // the 0.5 SOL floor (31A)

    // Only an active, staked keeper can start it: not a stranger, not a retired keeper.
    await expectAnchorError(() => startGenesis(Keypair.generate()), "AccountNotInitialized");
    await expectAnchorError(() => startGenesis(retiredKeeper), "NotAKeeper");

    // Before Genesis every registered keeper is a founding keeper, on the duty list (29A).
    let kreg = await keeperProgram.account.keeperRegistry.fetch(keeperRegistry);
    if (keepersBefore === 0) {
      assert.equal(kreg.genesisStartedAt.toNumber(), 0);
      assert.equal(kreg.seasonedCount, 3);
    }
    await startGenesis(keepers[0]);
    let config = await fetchConfig();
    assert.property(config.phase, "genesis");
    // Starting Genesis tells ziran-keeper: from here on a new keeper has to season (28B).
    kreg = await keeperProgram.account.keeperRegistry.fetch(keeperRegistry);
    assert.isTrue(kreg.genesisStartedAt.toNumber() > 0);
    assert.equal(kreg.seasonedCount, (await listedKeepers()).length);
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

    // The floor of 3 keepers holds after Genesis has started too (13G, 14D): when one of
    // three leaves, no new window opens until a third has joined. (A keeper can always
    // leave - 14E - so the stake is never trapped.)
    // Its work record (17A) can't be closed while it is a keeper; once it has left, the
    // record's deposit comes back to its own key, and to nobody else's.
    await openWork(leavingKeeper);
    const closeWork = (k: Keypair) =>
      program.methods.closeKeeperWork().accounts({ keeper: k.publicKey, keeperOperator: keeperOperator(k), work: workPda(k) }).signers([k]).rpc();
    await expectAnchorError(() => closeWork(leavingKeeper), "StillAKeeper");
    await unstakeKeeper(leavingKeeper);
    await expectAnchorError(
      () => program.methods.closeKeeperWork().accounts({ keeper: keepers[0].publicKey, keeperOperator: keeperOperator(keepers[0]), work: workPda(leavingKeeper) }).signers([keepers[0]]).rpc(),
      "ConstraintSeeds"
    );
    const heldBefore = await conn.getBalance(leavingKeeper.publicKey, "processed");
    const workDeposit = (await conn.getAccountInfo(workPda(leavingKeeper), "processed"))!.lamports;
    await closeWork(leavingKeeper);
    assert.isNull(await conn.getAccountInfo(workPda(leavingKeeper), "processed"));
    assert.equal((await conn.getBalance(leavingKeeper.publicKey, "processed")) - heldBefore, workDeposit, "the record's deposit is back with the keeper's key");
    if (keepersBefore === 0) await expectAnchorError(() => openWindow(keepers[0], 0), "TooFewKeepers");
    // Seasoning (28B, 29A-29E). keepers[2] registers after Genesis started, so it is
    // active but not on the duty list: it can't be drawn, can't signal a pause, and
    // nobody can put it on the list before its time (14 days; 24 seconds on this build).
    const s = seasoning(keeperProgram);
    const seasonedBefore = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount;
    await registerOperator(keeperProgram, keeperRegistry, keepers[2], 1.0);
    let late = await keeperProgram.account.keeperOperator.fetch(keeperOperator(keepers[2]));
    assert.property(late.status, "active");
    assert.equal(late.listIndex, 0xffffffff, "not on the duty list yet");
    assert.isFalse((await listedKeepers()).some((k) => k.equals(keepers[2].publicKey)));
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount, seasonedBefore, "the seasoned count didn't move");
    await expectAnchorError(() => s.season(keepers[2].publicKey), "NotYetSeasoned");
    await expectAnchorError(() => signal("signalPause", keepers[2]), "KeeperNotSeasoned");
    // A founding keeper is on the list already.
    await expectAnchorError(() => s.season(keepers[0].publicKey), "AlreadySeasoned");
    // The six keepers that serve from window 1 on register now too, and heartbeat from
    // here on as a keeper's software does, so their seasoning is served by then.
    extraKeepers = Array.from({ length: 6 }, () => Keypair.generate());
    await fundAll(extraKeepers, 2 * LAMPORTS_PER_SOL);
    for (const k of extraKeepers) await registerOperator(keeperProgram, keeperRegistry, k, 1.0);
    stopExtraBeats = s.keepBeating(extraKeepers);
    // Its heartbeat every period, and after 24 seconds anyone can put it on the list.
    await s.seasonAll([keepers[2]]);
    late = await keeperProgram.account.keeperOperator.fetch(keeperOperator(keepers[2]));
    assert.isTrue(late.listIndex !== 0xffffffff);
    assert.isTrue((await chainTime(conn)) >= late.registeredAt.toNumber() + 24, "not before its 24 seconds were served");
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount, seasonedBefore + 1);
    await expectAnchorError(() => s.season(keepers[2].publicKey), "AlreadySeasoned");
    // 30B's floor: with 3 keepers on the duty list nobody is stood down, however long a
    // keeper has been silent - with fewer than 3 on duty, 2/3 would be one operator's say.
    if ((await listedKeepers()).length === 3) await expectAnchorError(() => s.standDown(keepers[0].publicKey), "TooFewOnDuty");
    assert.deepEqual((await listedKeepers()).slice(-3).map((k) => k.toBase58()), keepers.map((k) => k.publicKey.toBase58()));
    await openWindowChecked(keepers[0], 0);
    // 33B: a window's record stays for 56 newer windows; nobody can retire it sooner.
    await expectAnchorError(() => retireWindow(0), "WindowTooRecent");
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
    // Blessing also created the wallet's ZIRAN account, where its rewards will land.
    assert.equal(await ziranBalance(ziranAccountOf(wallet.publicKey)), BigInt(0));
    assert.isNotNull(await conn.getAccountInfo(ziranAccountOf(wallet.publicKey), "processed"));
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

    // 39O: an indexer's false report, upheld in window 0 - its first strike, counted
    // against window 0 (2 of the 3 keepers on duty agree).
    liar1 = await makeLiar();
    await liar1.uphold(keepers, await liar1.invent(0));
    const r = await liar1.rec();
    assert.equal(r.strikeCount, 1);
    assert.deepEqual(r.strikeWindows.slice(0, 1).map((x: BN) => x.toNumber()), [0]);
  });

  it("win/loss engine: passive tx -> submit_fact -> resolve_outcome", async () => {
    const win = await program.account.miningWindow.fetch(windowPda);

    // --- the blessed wallet transacts normally (passive mining) ----------------
    // A plain 1-lamport transfer to itself. Nothing ZIRAN-specific is called.
    const { sigBytes, landingSlot } = await sendOrdinaryTx(wallet);
    minedSigBytes = sigBytes;

    // What an indexer observes and keepers attest to: (wallet, signature, slot).
    const factPda = factAt(windowIndex, sigBytes, wallet.publicKey, landingSlot);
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

    // --- no outcome while the window is open --------------------------------------
    // Every attempt in a window is decided by one roll, taken from the blocks after
    // the window's reporting deadline (KKKKK): nothing about it exists yet.
    await expectAnchorError(resolve, "OutcomeRollNotYetDue");
    await expectAnchorError(() => captureRoll(0), "WindowNotClosed");
    minedLandingSlot = landingSlot;
    // (Resolved, and re-derived off-chain, in the settlement test after the close.)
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
      factOf(windowIndex, next.sigBytes)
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
    ripeTx = r;
    await submitFact(keepers[0], ripe.publicKey, r.sigBytes, r.landingSlot);
    await submitFact(keepers[2], ripe.publicKey, r.sigBytes, r.landingSlot);

    await waitForChainTime(conn, closesAt);

    await expectAnchorError(() => closeWindow(Keypair.generate(), 0), "AccountNotInitialized");
    await expectAnchorError(() => closeWindow(retiredKeeper, 0), "NotAKeeper");
    await closeWindow(keepers[1], 0);

    const closed = await program.account.miningWindow.fetch(windowPda);
    assert.property(closed.status, "closed");
    assert.isAbove(closed.closedAtSlot.toNumber(), closed.openedAtSlot.toNumber());
    // The roll is fixed at close: it starts right after the reporting deadline
    // (4,500 slots, about 30 minutes, in production; 15 under test-timing).
    let config = await fetchConfig();
    const grace = config.reportingGraceSlots.toNumber();
    assert.equal(config.outcomeRollSlots.toNumber(), 32);
    assert.equal(closed.rollTargetSlot.toNumber(), closed.closedAtSlot.toNumber() + grace + 1);
    assert.isFalse(closed.rollCaptured);
    assert.equal(config.charactersRevealed, 1);
    assert.isFalse(config.windowOpen);
    // Character 0 isn't the end of chapter 1: no meditation, next window may open now.
    assert.equal(config.nextWindowEarliestAt.toNumber(), closed.closedAt.toNumber());
    await expectAnchorError(() => closeWindow(keepers[1], 0), "WindowNotOpen");

    // Facts that landed while the window was open are still accepted after close
    // (keepers report with a lag)...
    await submitFact(keepers[1], pendingFact.wallet, pendingFact.sigBytes, pendingFact.landingSlot);
    const fact = await program.account.miningFact.fetch(
      factOf(windowIndex, pendingFact.sigBytes)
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
    await openWindowChecked(keepers[2], 1);
    const w1 = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.equal(w1.inheritedLen, 3);
    assert.isFalse(w1.rotationDrawn);
    const next = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.equal(next.targetCharacterIndex, 1);
    assert.equal(next.chapter, 1);
    config = await fetchConfig();
    assert.isTrue(config.windowOpen);
    assert.equal(config.nextWindowIndex.toNumber(), 2);

    // Six more keepers join (9 active): window 1's rotation will be 7 of them. (They
    // registered before window 0 and have heartbeated since; their seasoning is served,
    // so they go onto the duty list now - 28B. Done here, early in window 1, so that
    // window 1's draw is done well before it closes.)
    const extra = extraKeepers;
    for (const k of extra) assert.isFalse((await listedKeepers()).some((x) => x.equals(k.publicKey)), "not on the duty list until seasoned");
    await seasoning(keeperProgram).seasonAll(extra);
    stopExtraBeats();
    // 39G: the duty list changed after window 1 opened (six keepers seasoned just now),
    // so the first draw doesn't use it: it re-arms on a later slot and notes the list as
    // it is now. Only a draw from that noted list sticks (in the settlement test below).
    const version = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry, "processed")).listVersion.toNumber();
    assert.notEqual(w1.listVersion.toNumber(), version, "the list changed since the window opened");
    await waitForSlotAbove(conn, w1.rotationTargetSlot.toNumber());
    await drawRotation(1);
    const rearmed = await program.account.miningWindow.fetch(windowPdaFor(1), "processed");
    assert.isFalse(rearmed.rotationDrawn, "not drawn from a list that changed after the window opened");
    assert.isAbove(rearmed.rotationTargetSlot.toNumber(), w1.rotationTargetSlot.toNumber(), "re-armed on a later slot");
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

  it("accelerate: 0.1 SOL then 1.5x, no wait for the first, cooldown after, refused at 100%", async () => {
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
    // The crowd was funded for its blessing only; the first two accelerations take 0.25 SOL.
    await fundAll([kp], 0.3 * LAMPORTS_PER_SOL);
    const vault0 = await vaultBalance();
    const cfg0 = await fetchConfig();

    // First acceleration: immediately, 0.1 SOL.
    await accelerate(kp);
    let rec = await program.account.blessingRecord.fetch(blessingPdaFor(kp.publicKey));
    assert.equal(rec.accelerations, 1);
    assert.equal((await vaultBalance()) - vault0, 100_000_000);

    // Second one right away: cooldown.
    await expectAnchorError(() => accelerate(kp), "AccelerationCooldown");

    // A wallet can only accelerate its own blessing.
    await expectAnchorError(() => accelerate(freshlyBlessed[1], kp.publicKey), "ConstraintSeeds");

    // After the cooldown: second acceleration costs 1.5x, 0.15 SOL.
    await waitForChainTime(conn, rec.lastAccelerationAt.toNumber() + 4);
    await accelerate(kp);
    rec = await program.account.blessingRecord.fetch(blessingPdaFor(kp.publicKey));
    assert.equal(rec.accelerations, 2);
    assert.equal((await vaultBalance()) - vault0, 250_000_000);

    const cfg1 = await fetchConfig();
    assert.equal(
      cfg1.accelerationLamportsCollected.toNumber() - cfg0.accelerationLamportsCollected.toNumber(),
      250_000_000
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
  const REWARD = BigInt("18910741301059"); // per character, 18,910.741301059 ZIRAN

  function finalizeWindow(keeper: Keypair, index: BN | number) {
    return program.methods
      .finalizeWindow()
      .accounts({
        keeper: keeper.publicKey,
        keeperOperator: keeperOperator(keeper),
        config: configPda,
        window: windowPdaFor(index),
        ziranMint,
        treasuryZiran,
        mintAuthority,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...notice(),
      })
      .signers([keeper])
      .rpc();
  }
  // The refund goes to whoever the fact records as its rent payer: the provider for
  // facts from before the deposit float was funded, the float after (MMMMMMMM).
  const closeFact = async (factPda: PublicKey, index: BN | number) =>
    program.methods
      .closeFacts(new BN(index.toString()))
      .accounts({ ...NO_WORKER, window: windowPdaFor(index) })
      .remainingAccounts([writable(factPda), writable((await program.account.miningFact.fetch(factPda, "processed")).rentPayer)])
      .rpc();
  let tooRecentSeen = 0;
  /** 28C: a window's fact records stand for 45 seconds (one window's length in production)
   *  after its scheduled end, so they can be challenged. Shows the refusal if it is still
   *  that early, then waits until they may be closed. */
  const untilFactsMayClose = async (factPda: PublicKey, index: number) => {
    const closesAt = (await program.account.miningWindow.fetch(windowPdaFor(index), "processed")).closesAt.toNumber();
    if ((await chainTime(conn)) < closesAt + 42) {
      await expectAnchorError(() => closeFact(factPda, index), "FactsTooRecent");
      tooRecentSeen++;
      console.log(`      window ${index}: settled, but its facts can't be closed yet - they stand to be challenged (FactsTooRecent)`);
    }
    await waitForChainTime(conn, closesAt + 45);
  };
  const drawLottery = (index: BN | number) =>
    program.methods.drawLottery().accounts({ ...NO_WORKER, window: windowPdaFor(index) }).rpc();
  async function distribute(index: BN | number, w: PublicKey) {
    const p = participationPdaFor(index, w);
    const rec = await program.account.participation.fetch(p);
    return program.methods
      .distributeReward()
      .accounts({ ...NO_WORKER,
        payer: provider.wallet.publicKey,
        config: configPda,
        window: windowPdaFor(index),
        participation: p,
        rentPayer: rec.rentPayer,
        wallet: w,
        walletZiran: ziranAccountOf(w),
        ziranMint,
        treasuryZiran,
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

    // --- the reporting deadline, then the window's roll -------------------------
    const grace = (await fetchConfig()).reportingGraceSlots.toNumber();
    const deadline = win.closedAtSlot.toNumber() + grace;
    if ((await conn.getSlot("processed")) < deadline - 3) {
      await expectAnchorError(() => finalizeWindow(keepers[0], 0), "FinalizeNotYetDue");
      await expectAnchorError(() => captureRoll(0), "OutcomeRollNotYetDue");
    }
    await waitForSlotAbove(conn, deadline + 1);
    // After the deadline no vote of any kind is accepted - not even one completing a
    // fact started earlier - so no fact can be picked once the roll can be known.
    const ripeFact = await program.account.miningFact.fetch(factOf(0, ripeTx.sigBytes));
    assert.equal(ripeFact.votes.length, 2);
    await expectAnchorError(
      () => submitFact(keepers[1], ripe.publicKey, ripeTx.sigBytes, ripeTx.landingSlot),
      "FactSubmissionClosed"
    );
    // Three facts are confirmed and none resolved: the window can't be finalized yet.
    assert.equal(win.factsConfirmed, 3);
    await expectAnchorError(() => finalizeWindow(keepers[0], 0), "OutcomesPending");

    // The roll needs 32 produced blocks after the deadline.
    await waitForSlotAbove(conn, win.rollTargetSlot.toNumber() + 33);
    await captureRoll(0);
    win = await program.account.miningWindow.fetch(windowPda);
    if (!win.rollCaptured) {
      // The earlier tests ran longer than SlotHashes remembers (512 blocks): nobody
      // captured the roll in time, so it re-armed at the next slot. Capture that one.
      console.log(`      roll aged out uncaptured; re-armed for slot ${win.rollTargetSlot.toNumber()}`);
      await waitForSlotAbove(conn, win.rollTargetSlot.toNumber() + 33);
      await captureRoll(0);
      win = await program.account.miningWindow.fetch(windowPda);
    }
    assert.isTrue(win.rollCaptured);
    await expectAnchorError(() => captureRoll(0), "OutcomeRollAlreadyCaptured");
    // No skipped slots on a local validator, so the roll starts exactly at the
    // target. Re-derive it off-chain: SHA-256 of the 32 slot hashes in order.
    // (Skipped-slot handling is unit-tested in capture_outcome_roll.rs.)
    assert.equal(win.rollFirstSlot.toNumber(), win.rollTargetSlot.toNumber());
    const rollSlots = Array.from({ length: 32 }, (_, k) => win.rollFirstSlot.toNumber() + k);
    const roll = sha256(Buffer.concat(await readSlotHashes(conn, rollSlots)));
    assert.deepEqual(Buffer.from(win.roll), roll, "on-chain roll disagrees with off-chain re-derivation");

    // Resolve every confirmed fact (anyone can), re-deriving each outcome off-chain.
    const confirmed = [
      { w: wallet.publicKey, sig: minedSigBytes, landing: minedLandingSlot },
      { w: pendingFact.wallet, sig: pendingFact.sigBytes, landing: pendingFact.landingSlot },
      { w: ripe.publicKey, sig: ripeTx.sigBytes, landing: ripeTx.landingSlot },
    ];
    // Counted work (17A): only a registered keeper has a work record, and only its own
    // signature counts on it. keepers[0] opens one; keepers[1] never does - nothing
    // it does fails for that, it just isn't counted.
    await expectAnchorError(() => openWork(wallet), "AccountNotInitialized");
    await expectAnchorError(() => openWork(retiredKeeper), "NotAKeeper");
    await openWork(keepers[0]);
    const mine = { worker: keepers[0], work: workPda(keepers[0]) };
    const first = factOf(0, confirmed[0].sig);
    await expectAnchorError(() => resolveFact(first, confirmed[0].w, 0, { worker: keepers[1], work: workPda(keepers[0]) }), "NotYourWorkRecord");
    await expectAnchorError(() => resolveFact(first, confirmed[0].w, 0, { worker: keepers[0], work: null }), "NotYourWorkRecord");
    // 39J (17E): ONE transaction holding two resolve_outcomes instructions, keepers[0]
    // signing as the worker in both: counted once - one fee, one count. (Counted twice
    // before the program review.)
    {
      const ix = async (c: any) => program.methods.resolveOutcomes(new BN(0))
        .accounts({ worker: keepers[0].publicKey, work: workPda(keepers[0]), window: windowPdaFor(0) })
        .remainingAccounts([writable(factOf(0, c.sig)), writable(participationPdaFor(0, c.w))]).instruction();
      const tx = new anchor.web3.Transaction().add(await ix(confirmed[0]), await ix(confirmed[1]));
      assert.equal(await counted(keepers[0], () => provider.sendAndConfirm(tx, [keepers[0]], { commitment: "processed" })), 1, "one transaction, counted once");
    }
    for (const c of confirmed) {
      const pda = factOf(0, c.sig);
      // The first two were resolved above, in one transaction, counted once. The others
      // by nobody in particular: the step runs the same, and counts for no one.
      if (c !== confirmed[0] && c !== confirmed[1]) assert.equal(await counted(keepers[0], () => resolveFact(pda, c.w, 0)), 0);
      const f = await program.account.miningFact.fetch(pda);
      assert.isTrue(f.outcomeResolved);
      assert.equal(f.outcomeSlot.toNumber(), win.rollFirstSlot.toNumber());
      const h = sha256(Buffer.concat([c.sig, roll]));
      const nibble = h[h.length - 1] & 0x0f;
      const expected = expectedHexFromChaptersJson(f.targetCharacterIndex);
      console.log(
        `      landing slot ${c.landing}, roll from slot ${win.rollFirstSlot.toNumber()}: ` +
          `got nibble ${nibble.toString(16)}, character ${f.targetCharacterIndex} ` +
          `needs ${expected.toString(16)} -> ${nibble === expected ? "WIN" : "no match"}`
      );
      assert.equal(f.won, nibble === expected, "on-chain outcome disagrees with off-chain re-derivation");
      // A transaction with nothing to do fails, and a failed transaction counts nothing.
      assert.equal(await counted(keepers[0], () => expectAnchorError(() => resolveFact(pda, c.w, 0, mine), "OutcomeAlreadyResolved")), 0);
    }
    win = await program.account.miningWindow.fetch(windowPda);
    assert.equal(win.factsResolved, 3);

    const treasuryBefore = await ziranBalance(treasuryZiran);
    // A step only a keeper can send counts by itself: its record rides along.
    assert.equal(await counted(keepers[0], () => finalizeWindow(keepers[0], 0)), 1);
    win = await program.account.miningWindow.fetch(windowPda);
    assert.property(win.status, "finalized");

    // The split matches the spec formulas for this window's tallies.
    const winners = win.hashWinners;
    const pools = splitReward(REWARD, winners, 3 - winners, 3);
    assert.equal(win.rewardTotal.toString(), REWARD.toString());
    assert.equal(win.hashPool.toString(), pools.hash.toString());
    assert.equal(win.participationPool.toString(), pools.participation.toString());
    assert.equal(win.lotteryPool.toString(), pools.lottery.toString());
    assert.equal((await ziranBalance(treasuryZiran)) - treasuryBefore, pools.treasury);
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
      () => resolveFact(factOf(0, pendingFact.sigBytes), pendingFact.wallet, 0),
      "WindowAlreadyFinalized"
    );
    await expectAnchorError(() => finalizeWindow(keepers[0], 0), "WindowNotClosed");
    // Facts can't be closed for their rent until the window is fully paid out.
    const pendingFactPda = factOf(0, pendingFact.sigBytes);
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

      const walletBefore = await ziranBalance(ziranAccountOf(w));
      const treasuryBefore = await ziranBalance(treasuryZiran);
      await distribute(0, w);
      assert.equal((await ziranBalance(ziranAccountOf(w))) - walletBefore, matured, "matured share to wallet");
      assert.equal((await ziranBalance(treasuryZiran)) - treasuryBefore >= gross - matured, true);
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
    assert.equal(await ziranSupply(), REWARD);
    assert.equal(paidToWallets + (await ziranBalance(treasuryZiran)), REWARD);
    const config = await fetchConfig();
    assert.equal(config.ziranMinted.toString(), REWARD.toString());
    assert.equal(config.windowsSettled, 1);

    // Settled: the fact's rent (~0.0043 SOL) goes back to the keeper's fee payer who
    // paid it (here the test provider), and the account is gone.
    const rent = await conn.getBalance(pendingFactPda, "processed");
    assert.isAbove(rent, 4_000_000);
    const payerBefore = await conn.getBalance(provider.wallet.publicKey, "processed");
    // 33B: the window counts its open fact records - its own record can't be retired
    // while one is left.
    const openBefore = (await program.account.miningWindow.fetch(windowPdaFor(0), "processed")).factsOpen;
    assert.isAbove(openBefore, 0);
    await untilFactsMayClose(pendingFactPda, 0);
    await closeFact(pendingFactPda, 0);
    assert.equal((await program.account.miningWindow.fetch(windowPdaFor(0), "processed")).factsOpen, openBefore - 1);
    assert.isNull(await conn.getAccountInfo(pendingFactPda, "processed"));
    const payerAfter = await conn.getBalance(provider.wallet.publicKey, "processed");
    // Refund minus the 5000-lamport tx fee, within ±1000 lamports: the test provider
    // is also the local validator's funding account, and its balance drifts by a few
    // dozen lamports in either direction for reasons unrelated to this refund.
    assert.approximately(payerAfter - payerBefore, rent - 5000, 1000);
  });

  it("pairing: window 0 settles -> ALL pending SOL and waiting ZIRAN paired; 60% opens the ZIRAN/SOL pool, 40% queued for USDC", async () => {
    let t = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(t.settlementsRecorded, 1, "window 0's last payout notified the treasury");
    const floor = BigInt(t.pendingSolRentFloor.toString());
    const P0 = (await lamports(pendingSol)) - floor; // blessing gifts + accelerations
    const W = await tokenAmount(treasuryZiran); // window 0's allocation + unmatured + dust
    assert.isTrue(P0 > BigInt(0) && W > BigInt(0));
    // The deposit float is filled first (NNNNNNNN): it's empty, and no window has had
    // float-paid records yet, so it takes its minimum target plus its reserve.
    assert.equal(await lamports(depositFloat), BigInt(0));
    // (DDDDDDDDD: never more than half of what is about to be paired.)
    const X = P0 / BigInt(2) < FLOAT_MIN_TARGET + FLOAT_RESERVE ? P0 / BigInt(2) : FLOAT_MIN_TARGET + FLOAT_RESERVE;
    const P = P0 - X;
    const solNow = (P * BigInt(60)) / BigInt(100), ziranNow = (W * BigInt(60)) / BigInt(100);

    await pairLiquidity();
    assert.equal(await lamports(depositFloat), X, "the float was topped up first");
    assert.equal(BigInt((await treasuryProgram.account.floatBook.fetch(floatBook, "processed")).toppedUp.toString()), X);

    // The first pairing opens the pool at whatever ratio came in (decision FF).
    const p = await amm.account.pool.fetch(solPool, "processed");
    assert.isTrue(p.open);
    assert.equal(BigInt(p.quoteReserve.toString()), solNow);
    assert.equal(BigInt(p.ziranReserve.toString()), ziranNow);
    assert.equal(await tokenAmount(poolAcct("protocol_lp", solPool)), isqrt(solNow * ziranNow) - BigInt(1000));
    // 40% of each is queued for the ZIRAN/USDC pool (converted in step 4c-i-b).
    assert.equal(await tokenAmount(usdcQueueSol), P - solNow);
    assert.equal(await tokenAmount(usdcQueueZiran), W - ziranNow);
    // Nothing is held back: pending SOL is back to its floor, the waiting room empty.
    assert.equal(await lamports(pendingSol), floor);
    assert.equal(await tokenAmount(treasuryZiran), BigInt(0));
    t = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(BigInt(t.solPaired.toString()), solNow);
    assert.equal(BigInt(t.ziranPaired.toString()), ziranNow);
    console.log(`      opened ZIRAN/SOL at ${Number(solNow) / 1e9} SOL : ${Number(ziranNow) / 1e9} ZIRAN; queued ${Number(P - solNow) / 1e9} SOL + ${Number(W - ziranNow) / 1e9} ZIRAN for USDC`);

    // Once per settled window (decision XX).
    await expectAnchorError(() => pairLiquidity(), "NoNewSettlement");
  });

  it("settlement: a window with no participants settles straight to the treasury", async () => {
    // One of window 1's blessed wallets transacts, but only one keeper reports it:
    // no consensus, so it never becomes a participant.
    const lonely = freshlyBlessed[1];
    const tx = await sendOrdinaryTx(lonely);
    // Voted before window 1's rotation is drawn: judged by the carried-over keepers.
    const floatBefore = await lamports(depositFloat);
    const reimbursedBefore = BigInt((await treasuryProgram.account.floatBook.fetch(floatBook, "processed")).reimbursed.toString());
    const lonelySig = await submitFact(keepers[0], lonely.publicKey, tx.sigBytes, tx.landingSlot, undefined, 1);
    const lonelyFactRec = await program.account.miningFact.fetch(factOf(1, tx.sigBytes));
    assert.property(lonelyFactRec.committee, "inherited");

    // MMMMMMMM: the deposit float paid for the two records this first vote created - the
    // fact and the wallet's payout record for window 1 - exactly their rent, and both are
    // marked as paid by the float, so their refunds return to it. The payer (who fronted
    // the rent inside the transaction) is back where it was, less the transaction fee.
    const factInfo = (await conn.getAccountInfo(factOf(1, tx.sigBytes), "processed"))!;
    const partInfo = (await conn.getAccountInfo(participationPdaFor(1, lonely.publicKey), "processed"))!;
    const rentOf = async (n: number) => BigInt(await conn.getMinimumBalanceForRentExemption(n));
    const deposit = (await rentOf(factInfo.data.length)) + (await rentOf(partInfo.data.length));
    assert.isTrue(lonelyFactRec.rentPayer.equals(depositFloat), "the fact's refund goes to the float");
    assert.isTrue((await program.account.participation.fetch(participationPdaFor(1, lonely.publicKey))).rentPayer.equals(depositFloat));
    assert.equal(floatBefore - (await lamports(depositFloat)), deposit, "the float paid exactly the two records' rent");
    assert.equal(BigInt((await treasuryProgram.account.floatBook.fetch(floatBook, "processed")).reimbursed.toString()) - reimbursedBefore, deposit);
    // The transaction's record can take a moment to become readable after it confirms.
    let lonelyTx = null;
    for (let k = 0; k < 40 && !lonelyTx?.meta; k++) {
      lonelyTx = await conn.getTransaction(lonelySig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!lonelyTx?.meta) await new Promise((r) => setTimeout(r, 500));
    }
    const lonelyMeta = lonelyTx!.meta!;
    // The test payer holds about 500 million SOL, past JavaScript's exact integers (balances
    // that size step by 64 lamports), so allow two steps - the records' rent is ~3.6M lamports.
    assert.approximately(lonelyMeta.postBalances[0] - lonelyMeta.preBalances[0], -lonelyMeta.fee, 128, "the payer paid only the transaction fee");
    console.log(`      deposit float paid ${Number(deposit) / 1e9} SOL for a fact and a payout record; the payer paid only the fee`);

    // Ways an operator might try to take float SOL - each refused (the dev's condition):
    // (1) calling the reimbursement directly: only ziran-mining's notifier PDA can sign it.
    const thief = keepers[1];
    let refused = "";
    try {
      await treasuryProgram.methods.reimburseDeposit(new BN(1), new BN(1_000_000)).accounts({
        notifier: thief.publicKey, depositFloat, floatBook, recipient: thief.publicKey, systemProgram: SystemProgram.programId,
      }).signers([thief]).rpc();
    } catch (e: any) {
      refused = String(e);
    }
    assert.include(refused, "ConstraintSeeds", "a keeper can't sign as ziran-mining's notifier");
    // (2) a record that already exists is never paid for again: the wallet's second
    //     transaction makes a new fact, but its payout record for window 1 exists, so the
    //     float pays the new fact's rent only. (The same keeper voting twice is refused.)
    const floatMid = await lamports(depositFloat);
    const tx3 = await sendOrdinaryTx(lonely);
    await submitFact(keepers[0], lonely.publicKey, tx3.sigBytes, tx3.landingSlot, undefined, 1);
    const fact3 = (await conn.getAccountInfo(factOf(1, tx3.sigBytes), "processed"))!;
    assert.equal(floatMid - (await lamports(depositFloat)), await rentOf(fact3.data.length), "only the new fact's rent");
    await expectAnchorError(() => submitFact(keepers[0], lonely.publicKey, tx3.sigBytes, tx3.landingSlot, undefined, 1), "DuplicateVote");
    // (3) steering a record's refund elsewhere is tried below, once the window has settled
    //     (closing is refused outright before that).
    // The six keepers seasoned after window 1 opened (in the close_window test, 39G);
    // its first draw re-armed there. Now it is drawn from the list as noted then.
    const extra = extraKeepers;
    const everyone = [...keepers, ...extra];
    const version = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry, "processed")).listVersion.toNumber();
    let rearmed = await program.account.miningWindow.fetch(windowPdaFor(1), "processed");
    assert.isFalse(rearmed.rotationDrawn, "re-armed, not yet drawn");
    for (let i = 0; i < 5 && !rearmed.rotationDrawn; i++) {
      await waitForSlotAbove(conn, rearmed.rotationTargetSlot.toNumber());
      await drawRotation(1);
      rearmed = await program.account.miningWindow.fetch(windowPdaFor(1), "processed");
    }
    assert.isTrue(rearmed.rotationDrawn);
    assert.equal(rearmed.listVersion.toNumber(), version, "drawn from the list as noted after the change");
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
    const otherFact = await program.account.miningFact.fetch(factOf(1, tx2.sigBytes));
    assert.property(otherFact.committee, "drawn");
    assert.isFalse(otherFact.consensusFinalized); // 1 of 7: needs 5

    // Closing: only the on-duty rotation, until the liveness fallback kicks in.
    await waitForChainTime(conn, win1.closesAt.toNumber());
    await expectAnchorError(() => closeWindow(offDuty[0], 1), "NotOnDuty");
    await waitForChainTime(conn, win1.closesAt.toNumber() + 8); // test-timing fallback
    await closeWindow(offDuty[0], 1);
    await expectAnchorError(() => finalizeWindow(keepers[0], 1), "FinalizeNotYetDue");

    // 39O: window 1 is still the newest once closed. The first liar's report is upheld
    // by its keepers on duty - its second strike, counted against window 1. A report
    // about window 0 upheld now is still window 1's one strike (15C).
    await liar1.uphold(onDutyKp, await liar1.invent(1));
    await liar1.uphold(onDutyKp, await liar1.invent(0));
    {
      const r = await liar1.rec();
      assert.equal(r.strikeCount, 2, "one strike per window");
      assert.deepEqual(r.strikeWindows.slice(0, 2).map((x: BN) => x.toNumber()), [0, 1]);
    }

    const closed = await program.account.miningWindow.fetch(windowPdaFor(1));
    await waitForChainTime(conn, closed.closedAt.toNumber() + 22);
    const treasuryBefore = await ziranBalance(treasuryZiran);
    const sourcesBefore = await fetchConfig();
    await finalizeWindow(keepers[0], 1);

    const settled = await program.account.miningWindow.fetch(windowPdaFor(1));
    assert.property(settled.status, "settled");
    assert.equal(settled.participants, 0);
    assert.equal((await ziranBalance(treasuryZiran)) - treasuryBefore, REWARD);
    assert.equal(await ziranSupply(), REWARD * BigInt(2));
    // Decision S: by source, that was the 10% allocation plus 90% unclaimed; and the
    // running totals always add up to exactly the treasury's ZIRAN balance.
    const cfg = await fetchConfig();
    const alloc = (REWARD * BigInt(10)) / BigInt(100);
    assert.equal(BigInt(cfg.treasuryZiranAllocation.toString()) - BigInt(sourcesBefore.treasuryZiranAllocation.toString()), alloc);
    assert.equal(BigInt(cfg.treasuryZiranUnclaimed.toString()) - BigInt(sourcesBefore.treasuryZiranUnclaimed.toString()), REWARD - alloc);
    assert.equal(cfg.treasuryZiranUnmatured.toString(), sourcesBefore.treasuryZiranUnmatured.toString());
    const bySource =
      BigInt(cfg.treasuryZiranAllocation.toString()) +
      BigInt(cfg.treasuryZiranUnmatured.toString()) +
      BigInt(cfg.treasuryZiranUnclaimed.toString()) +
      BigInt(cfg.treasuryZiranDust.toString());
    // Everything minted to the treasury is either still waiting, or was paired/queued.
    const tr = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(bySource, (await ziranBalance(treasuryZiran)) + BigInt(tr.ziranPaired.toString()) + BigInt(tr.ziranQueuedForUsdc.toString()));
    assert.isTrue(BigInt(cfg.treasuryZiranUnmatured.toString()) > BigInt(0), "window 0's under-matured wallet sent some ZIRAN to the treasury");
    assert.equal((await fetchConfig()).windowsSettled, 2);

    // The unconfirmed attempt's record earns nothing; closing it refunds its rent. The
    // window counts it as open until then, and can't be retired before (the review).
    // (Two here: this wallet's, and the other wallet's whose fact got one vote above.)
    assert.equal((await program.account.miningWindow.fetch(windowPdaFor(1), "processed")).participationsOpen, 2);
    const before = await ziranBalance(ziranAccountOf(lonely.publicKey));
    await distribute(1, lonely.publicKey);
    assert.equal((await program.account.miningWindow.fetch(windowPdaFor(1), "processed")).participationsOpen, 1);
    assert.equal(await ziranBalance(ziranAccountOf(lonely.publicKey)), before);
    assert.isNull(await conn.getAccountInfo(participationPdaFor(1, lonely.publicKey), "processed"));

    // Its fact never reached consensus, but it's still closed and refunded.
    const lonelyFact = factOf(1, tx.sigBytes);
    const floatBeforeClose = await lamports(depositFloat);
    await untilFactsMayClose(lonelyFact, 1);
    assert.isAbove(tooRecentSeen, 0, "a settled window's facts were refused closing while they could still be challenged");
    // (3) steering a record's refund elsewhere: only its recorded payer can receive it.
    await expectAnchorError(
      () => program.methods.closeFacts(new BN(1)).accounts({ ...NO_WORKER, window: windowPdaFor(1) })
        .remainingAccounts([writable(lonelyFact), writable(keepers[1].publicKey)]).rpc(),
      "ConstraintAddress"
    );
    await closeFact(lonelyFact, 1);
    assert.isNull(await conn.getAccountInfo(lonelyFact, "processed"));
    assert.equal((await lamports(depositFloat)) - floatBeforeClose, BigInt(factInfo.lamports), "the fact's refund went back to the float");

    // The float's books balance exactly: what's in it, plus what's tied up in the open
    // records it paid for, is everything ever put into it. Nothing leaked anywhere.
    const book = await treasuryProgram.account.floatBook.fetch(floatBook, "processed");
    const paidBy = (rs: any[]) => rs.filter((r) => r.account.rentPayer.equals(depositFloat));
    let tiedUp = BigInt(0);
    for (const r of [...paidBy(await program.account.miningFact.all()), ...paidBy(await program.account.participation.all())]) {
      tiedUp += BigInt((await conn.getAccountInfo(r.publicKey, "processed"))!.lamports);
    }
    assert.equal((await lamports(depositFloat)) + tiedUp, BigInt(book.toppedUp.toString()), "float + open records it paid for = everything put in");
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
        ziranKeeperProgram: keeperProgram.programId,
      })
      .rpc();
  }

  it("pairing: ZIRAN with no new SOL is zapped in whole - the price moves down, nobody's share is diluted", async () => {
    const t0 = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(t0.settlementsRecorded, 2);
    const floor = BigInt(t0.pendingSolRentFloor.toString());
    assert.equal(await lamports(pendingSol), floor, "no new SOL since the last pairing");
    const W = await tokenAmount(treasuryZiran); // window 1's whole reward
    const ziranNow = (W * BigInt(60)) / BigInt(100);
    const p0 = await amm.account.pool.fetch(solPool, "processed");
    const [rt0, rq0, L0] = [BigInt(p0.ziranReserve.toString()), BigInt(p0.quoteReserve.toString()), BigInt(p0.lpSupply.toString())];

    await pairLiquidity();

    const p1 = await amm.account.pool.fetch(solPool, "processed");
    const [rt1, rq1, L1] = [BigInt(p1.ziranReserve.toString()), BigInt(p1.quoteReserve.toString()), BigInt(p1.lpSupply.toString())];
    // Decision HH: all of it went in (half swapped, half deposited), SOL side untouched.
    assert.equal(rq1, rq0);
    const used = rt1 - rt0;
    const dust = ziranNow - used;
    assert.isTrue(dust >= BigInt(0) && dust * BigInt(1_000_000) < ziranNow, `left over ${dust} of ${ziranNow}`);
    assert.equal(await tokenAmount(treasuryZiran), dust, "only rounding dust waits for next time");
    // The ZIRAN price fell (more ZIRAN, same SOL) - as expected for ZIRAN arriving alone.
    assert.isTrue(rq1 * rt0 < rq0 * rt1);
    // Existing LP units are not diluted: sqrt(k) per LP unit never falls.
    assert.isTrue(isqrt(rt1 * rq1) * L0 >= isqrt(rt0 * rq0) * L1);
    assert.isTrue(L1 > L0, "the protocol received LP units for it");
    assert.equal(await tokenAmount(usdcQueueZiran), BigInt(t0.ziranQueuedForUsdc.toString()) + (W - ziranNow));
    console.log(`      zapped ${Number(used) / 1e9} ZIRAN in; ZIRAN price ${(Number(rq0) / Number(rt0)).toExponential(4)} -> ${(Number(rq1) / Number(rt1)).toExponential(4)} SOL`);
  });

  it("slashing: a keeper that vouches for the same transaction twice loses its whole stake", async () => {
    // Back to 7 active keepers so window 2's rotation is everyone (deterministic test).
    await unstakeKeeper(extraKeepers[4]);
    await unstakeKeeper(extraKeepers[5]);
    assert.equal((await listedKeepers()).length, 7);

    // Window 2 opens (window 1 closed long ago, so the liveness fallback lets any
    // active keeper open it) and its rotation is drawn: all 7.
    // (By now pairing has put SOL in the deposit float: it pays for this window's record, 33A.)
    assert.isTrue(await openWindowChecked(keepers[0], 2), "the float paid for window 2's record");
    const w2 = await program.account.miningWindow.fetch(windowPdaFor(2));
    await waitForSlotAbove(conn, w2.rotationTargetSlot.toNumber());
    await drawRotation(2);

    // The lie: keepers[0] vouches that the wallet's window-0 mining transaction
    // landed during window 2. It already vouched for its true landing in window 0.
    const fakeLanding = await conn.getSlot("processed");
    await submitFact(keepers[0], wallet.publicKey, minedSigBytes, fakeLanding, undefined, 2);
    const factA = factOf(0, minedSigBytes);
    const factB = factOf(2, minedSigBytes);
    const a = await program.account.miningFact.fetch(factA);
    const b = await program.account.miningFact.fetch(factB);
    assert.deepEqual(Buffer.from(a.txSignature), Buffer.from(b.txSignature));
    assert.notEqual(a.landingSlot.toNumber(), b.landingSlot.toNumber());

    // Evidence must actually prove it: same fact twice, or a keeper who didn't vote on both.
    await expectAnchorError(() => slash(factA, factA, keepers[0]), "NotDoubleReport");
    await expectAnchorError(() => slash(factA, factB, keepers[2]), "NotDoubleReport");

    // Anyone can submit the proof. The whole 1.0 SOL stake goes to the liquidity vault.
    const vaultBefore = await vaultBalance();
    const activeBefore = (await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).activeCount;
    await slash(factA, factB, keepers[0]);
    assert.equal((await vaultBalance()) - vaultBefore, 1.0 * LAMPORTS_PER_SOL);
    const op = await keeperProgram.account.keeperOperator.fetch(keeperOperator(keepers[0]));
    assert.property(op.status, "slashed");
    assert.equal(op.stakeLamports.toNumber(), 0);
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).activeCount, activeBefore - 1);
    assert.isFalse((await listedKeepers()).some((k) => k.equals(keepers[0].publicKey)));

    // Barred for good: can't be slashed twice, can't act, can't unstake or withdraw.
    await expectAnchorError(() => slash(factA, factB, keepers[0]), "AlreadySlashed");
    await expectAnchorError(() => signal("signalPause", keepers[0]), "NotAKeeper");
  });

  it("facts can be reported any time before the window's reporting deadline (batch scanning)", async () => {
    // With one roll per window (KKKKK), a fact no longer has to be reported within
    // about a minute of its transaction: indexers can scan blessed wallets on any
    // schedule, as long as every fact is in before the window's deadline (FFFFF).
    const reporter = keepers[1]; // on duty in window 2 (all 7 active keepers serve)
    const prompt = await sendOrdinaryTx(freshlyBlessed[4]);
    await submitFact(reporter, freshlyBlessed[4].publicKey, prompt.sigBytes, prompt.landingSlot, undefined, 2);

    // Reported 60 slots after landing - past the old per-transaction limit (40 slots
    // under test-timing, decision O): accepted now.
    const late = await sendOrdinaryTx(freshlyBlessed[5]);
    await waitForSlotAbove(conn, late.landingSlot + 60);
    await submitFact(reporter, freshlyBlessed[5].publicKey, late.sigBytes, late.landingSlot, undefined, 2);
    const f = await program.account.miningFact.fetch(factOf(2, late.sigBytes));
    assert.isTrue(f.initialized);
    // Its outcome still waits for the window's roll.
    await expectAnchorError(
      () => resolveFact(factOf(2, late.sigBytes), freshlyBlessed[5].publicKey, 2),
      "ConsensusNotReached"
    );
  });

  it("batch voting: many facts per transaction - first reports, agreeing votes, harmless ones skipped (XXXXXXXX-AAAAAAAAA)", async () => {
    // A and B already have a payout record for window 2; C has none yet.
    const [A, B, C] = [freshlyBlessed[4], freshlyBlessed[5], freshlyBlessed[3]];
    const owner = [C, C, A, B];
    const txs = [];
    for (const o of owner) txs.push(await sendOrdinaryTx(o));
    const fact = (k: number) => factAt(2, txs[k].sigBytes, owner[k].publicKey, txs[k].landingSlot);
    const report = (k: number): Ballot => ({ wallet: owner[k].publicKey, sigBytes: txs[k].sigBytes, landingSlot: txs[k].landingSlot });
    const agree = (k: number): Ballot => ({ wallet: owner[k].publicKey, sigBytes: txs[k].sigBytes, landingSlot: txs[k].landingSlot, agree: true });
    const all = [0, 1, 2, 3];
    const votesOn = async (k: number) => (await program.account.miningFact.fetch(fact(k), "processed")).votes.length;
    const units = async (sig: string) => {
      for (let k = 0; k < 40; k++) {
        const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        if (t?.meta) return t.meta.computeUnitsConsumed;
        await new Promise((r) => setTimeout(r, 500));
      }
      return undefined;
    };
    // The window's committee, and the keepers on it we hold keys for (still staked).
    const before = await program.account.miningWindow.fetch(windowPdaFor(2));
    const committee: PublicKey[] = before.rotationDrawn ? before.rotation.slice(0, before.rotationLen) : before.inheritedRotation.slice(0, before.inheritedLen);
    const voters = [keepers[1], keepers[2], ...extraKeepers.slice(0, 4)].filter((k) => committee.some((c) => c.equals(k.publicKey)));
    const needed = Math.ceil((committee.length * 2) / 3);
    assert.isAtLeast(voters.length, 3);
    assert.isAtLeast(needed, 4, "room for three keepers' votes without confirming");

    // Nobody can agree with a record that doesn't exist yet; a batch needs whole groups of accounts.
    await expectAnchorError(() => submitFacts(voters[0], [agree(0)], 2), "FactNotReported");
    await expectAnchorError(
      () => program.methods.submitFacts(new BN(2), []).accounts({
        payer: provider.wallet.publicKey, keeper: voters[0].publicKey, keeperOperator: keeperOperator(voters[0]), config: configPda, window: windowPdaFor(2),
        treasuryNotifier: PublicKey.findProgramAddressSync([Buffer.from("treasury_notifier")], program.programId)[0],
        depositFloat, floatBook, treasuryProgram: treasuryProgram.programId, systemProgram: SystemProgram.programId,
      }).remainingAccounts([writable(fact(0)), writable(participationPdaFor(2, C.publicKey))]).signers([voters[0]]).rpc(),
      "BadBatch"
    );

    // One keeper reports all four in ONE transaction: four new fact records, each with
    // its vote, plus C's payout record - created by C's first fact in the batch and
    // shared by its second. The float pays exactly their rent, once.
    const floatBefore = await lamports(depositFloat);
    const reimbursedBefore = BigInt((await treasuryProgram.account.floatBook.fetch(floatBook, "processed")).reimbursed.toString());
    assert.isNull(await conn.getAccountInfo(participationPdaFor(2, C.publicKey), "processed"));
    const sig4 = await submitFacts(voters[0], all.map(report), 2);
    const rentOf = async (key: PublicKey) => BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(key, "processed"))!.data.length));
    const rent = (await rentOf(fact(0))) * BigInt(4) + (await rentOf(participationPdaFor(2, C.publicKey)));
    for (const k of all) {
      const f = await program.account.miningFact.fetch(fact(k), "processed");
      assert.isTrue(f.wallet.equals(owner[k].publicKey));
      assert.equal(f.landingSlot.toNumber(), txs[k].landingSlot);
      assert.deepEqual(f.votes.map((v: PublicKey) => v.toBase58()), [voters[0].publicKey.toBase58()]);
      assert.isTrue(f.rentPayer.equals(depositFloat), "paid by the float");
    }
    const partC = await program.account.participation.fetch(participationPdaFor(2, C.publicKey), "processed");
    assert.isTrue(partC.wallet.equals(C.publicKey));
    assert.isTrue(partC.rentPayer.equals(depositFloat));
    assert.equal(floatBefore - (await lamports(depositFloat)), rent, "the float paid exactly four facts' and one payout record's rent");
    assert.equal(BigInt((await treasuryProgram.account.floatBook.fetch(floatBook, "processed")).reimbursed.toString()) - reimbursedBefore, rent);

    // YYYYYYYY: a later keeper agrees with all four records as written - no details sent.
    const sigAgree = await submitFacts(voters[1], all.map(agree), 2);
    for (const k of all) assert.equal(await votesOn(k), 2);
    console.log(`      one transaction: 4 first reports used ${await units(sig4)} compute units, 4 agreeing votes ${await units(sigAgree)}`);

    // A vote can't rewrite a record. 39I: other details are another version, at another
    // address - here a second record for the same transaction with another landing slot,
    // which leaves the true one exactly as it was (a keeper voting for both versions is
    // slashable by slash_double_report). Another wallet's records passed with a record
    // are skipped as the wrong version.
    const otherVersion = factAt(2, txs[0].sigBytes, C.publicKey, txs[0].landingSlot + 1);
    assert.notEqual(otherVersion.toBase58(), fact(0).toBase58());
    await submitFacts(voters[3] ?? voters[2], [{ ...report(0), landingSlot: txs[0].landingSlot + 1 }], 2);
    const other = await program.account.miningFact.fetch(otherVersion, "processed");
    assert.equal(other.landingSlot.toNumber(), txs[0].landingSlot + 1);
    assert.equal(other.votes.length, 1);
    assert.equal(await votesOn(0), 2, "the true version is untouched");
    reported.set(`2:${txs[0].sigBytes.toString("hex")}`, fact(0));
    await expectAnchorError(
      () => submitFacts(voters[2], [{ ...agree(0), wallet: B.publicKey, seed: factSeedOf(txs[0].sigBytes, C.publicKey, txs[0].landingSlot) }], 2),
      "WindowMismatch"
    );

    // AAAAAAAAA: a fact this keeper already voted on is skipped and the rest of the batch
    // goes through; a batch with nothing left to vote on fails with the reason (no fee).
    const extra = await sendOrdinaryTx(A);
    const extraFact = factAt(2, extra.sigBytes, A.publicKey, extra.landingSlot);
    await submitFacts(voters[0], [report(0), { wallet: A.publicKey, sigBytes: extra.sigBytes, landingSlot: extra.landingSlot }, agree(1)], 2);
    assert.equal(await votesOn(0), 2, "no second vote from the same keeper");
    assert.equal(await votesOn(1), 2);
    assert.equal((await program.account.miningFact.fetch(extraFact, "processed")).votes.length, 1, "the new fact in the same batch went through");
    await expectAnchorError(() => submitFacts(voters[0], [agree(0), agree(1)], 2), "DuplicateVote");

    // A third keeper's batch: every fact one vote further, none confirmed yet (this
    // window stays without participants for the tests that settle it later).
    await submitFacts(voters[2], all.map(agree), 2);
    for (const k of all) {
      assert.equal(await votesOn(k), 3);
      assert.isFalse((await program.account.miningFact.fetch(fact(k), "processed")).consensusFinalized);
    }
    const after = await program.account.miningWindow.fetch(windowPdaFor(2), "processed");
    assert.equal(after.factsConfirmed, before.factsConfirmed);
    assert.equal(after.participants, 0);
    // Outcomes come in batches too - and only for confirmed facts.
    await expectAnchorError(
      () => program.methods.resolveOutcomes(new BN(2)).accounts({ ...NO_WORKER, window: windowPdaFor(2) })
        .remainingAccounts([0, 1].flatMap((k) => [writable(fact(k)), writable(participationPdaFor(2, C.publicKey))])).rpc(),
      "ConsensusNotReached"
    );
    await expectAnchorError(
      () => program.methods.resolveOutcomes(new BN(2)).accounts({ ...NO_WORKER, window: windowPdaFor(2) }).remainingAccounts([writable(fact(0))]).rpc(),
      "BadBatch"
    );
  });

  it("indexers held to account: marked as reached by the keepers on duty; a false report they signed is put on the chain and judged; one strike per window, in the window it is upheld in (13K-13M, 15A-15G, 39O)", async () => {
    const slasher = PublicKey.findProgramAddressSync([Buffer.from("slasher")], program.programId)[0];
    const indexerOp = (k: PublicKey) => operatorPda(indexerProgram, k);
    // Window 2 is the newest; its 7 keepers on duty include these six active ones
    // (keepers[0] was slashed above), so 2/3 is 5 and "more than half" is 4.
    const w2: any = await program.account.miningWindow.fetch(windowPdaFor(2));
    const duty: PublicKey[] = w2.rotation.slice(0, w2.rotationLen);
    assert.equal(duty.length, 7);
    const judges = [keepers[1], keepers[2], ...extraKeepers.slice(0, 4)];
    for (const k of judges) assert.isTrue(duty.some((d) => d.equals(k.publicKey)));

    // --- reached (13M) ------------------------------------------------------------
    const markIx = (keeper: Keypair, records: PublicKey[], window: PublicKey | null = windowPdaFor(2)) =>
      program.methods.markIndexers().accounts({
        keeper: keeper.publicKey, keeperOperator: keeperOperator(keeper), config: configPda, window, keeperRegistry,
        slasher, ziranIndexerProgram: indexerProgram.programId,
      }).remainingAccounts(records.map(writable)).instruction();
    const sendAll = async (ixs: any[], signers: Keypair[]) => provider.sendAndConfirm(new anchor.web3.Transaction().add(...ixs), signers);
    const honestRec = indexerOp(indexer.publicKey);
    const read = () => indexerProgram.account.indexerOperator.fetch(honestRec);
    const reachedInMarksPeriod = (o: any) => o.lastReachedPeriod.eq(o.marksPeriod) && o.reachedBits.and(new BN(1)).eqn(1);
    assert.equal((await read()).marks.length, 0);
    assert.isTrue((await read()).reachedBits.eqn(0), "never marked: never reached");

    // Three of seven (one of them twice over) is not "more than half": not reached.
    await sendAll([await markIx(judges[0], [honestRec]), await markIx(judges[0], [honestRec]), await markIx(judges[1], [honestRec]), await markIx(judges[2], [honestRec])], [judges[0], judges[1], judges[2]]);
    let o: any = await read();
    assert.deepEqual(o.marks.map((k: PublicKey) => k.toBase58()), judges.slice(0, 3).map((k) => k.publicKey.toBase58()));
    assert.isFalse(reachedInMarksPeriod(o));
    // Four is: the period counts. (One transaction, so all four fall in one period.)
    await sendAll(await Promise.all(judges.slice(0, 4).map((k) => markIx(k, [honestRec]))), judges.slice(0, 4));
    o = await read();
    assert.isTrue(reachedInMarksPeriod(o), "reached by 4 of the 7 keepers on duty");
    // A keeper that isn't active marks nothing - and doesn't fail (its heartbeat may ride with it).
    const marksBefore = (await read()).marks.length;
    await sendAll([await markIx(keepers[0], [honestRec])], [keepers[0]]); // slashed
    await sendAll([await markIx(retiredKeeper, [honestRec])], [retiredKeeper]);
    o = await read();
    assert.isTrue(o.marks.length <= Math.max(marksBefore, 0) && !o.marks.some((k: PublicKey) => k.equals(keepers[0].publicKey) || k.equals(retiredKeeper.publicKey)));
    // A window that is no longer the newest marks nothing - and fails nothing (one can
    // open between a keeper building its transaction and it landing).
    await sendAll([await markIx(judges[4], [honestRec], windowPdaFor(1))], [judges[4]]);
    assert.isFalse((await read()).marks.some((k: PublicKey) => k.equals(judges[4].publicKey)));
    // A record that isn't an indexer's is passed over; nobody without a keeper's record can call it.
    await sendAll([await markIx(judges[0], [keeperOperator(judges[1]), honestRec])], [judges[0]]);
    const nobody = Keypair.generate();
    await fundAll([nobody], LAMPORTS_PER_SOL);
    await expectAnchorError(async () => sendAll([await markIx(nobody, [honestRec])], [nobody]), "AccountNotInitialized");
    // Only ziran-mining can mark or strike: called directly, ziran-indexer refuses.
    await expectAnchorError(() => indexerProgram.methods.markReached(judges[0].publicKey, 1, new BN(0)).accounts({ slasher: nobody.publicKey, operator: honestRec }).signers([nobody]).rpc(), "ConstraintSeeds");
    await expectAnchorError(() => indexerProgram.methods.strike(new BN(2)).accounts({ slasher: nobody.publicKey, registry: indexerRegistry, operator: honestRec, pendingSol }).signers([nobody]).rpc(), "ConstraintSeeds");

    // --- bad facts (13K, 13L, 39O) ----------------------------------------------------
    // A second liar, struck only here in window 2 (the first, struck in windows 0 and 1,
    // comes after).
    const L = await makeLiar();
    const { liar, invent, accusationOf, accuse, agree, close } = L;
    type Invented = Awaited<ReturnType<typeof invent>>;
    const liarRec = L.rec;

    // An indexer can only be accused of what it signed.
    const first = await invent(2);
    await expectAnchorError(() => accuse(judges[0], first, { proof: null }), "ReportNotSigned"); // no signature at all
    const byAnother = await invent(2, nobody); // the same kind of report, signed by somebody else's key
    await expectAnchorError(() => accuse(judges[0], byAnother, { proof: Ed25519Program.createInstructionWithPublicKey({ publicKey: nobody.publicKey.toBytes(), message: byAnother.message, signature: byAnother.sig }) }), "ReportNotSigned");
    const other = await invent(2); // its signature, over a different report
    await expectAnchorError(() => accuse(judges[0], first, { proof: Ed25519Program.createInstructionWithPublicKey({ publicKey: liar.publicKey.toBytes(), message: other.message, signature: other.sig }) }), "ReportNotSigned");
    // A signature that isn't good never gets as far as the program: Solana's own check refuses the transaction.
    let refused = false;
    try { await accuse(judges[0], first, { proof: Ed25519Program.createInstructionWithPublicKey({ publicKey: liar.publicKey.toBytes(), message: first.message, signature: other.sig }) }); } catch { refused = true; }
    assert.isTrue(refused, "a bad signature is refused");
    await expectAnchorError(() => accuse(judges[0], first, { hash: other.hash }), "ReportHashMismatch");
    // The honest indexer can't be framed with the liar's report.
    await expectAnchorError(() => accuse(judges[0], first, { accused: indexer.publicKey, proof: Ed25519Program.createInstructionWithPublicKey({ publicKey: liar.publicKey.toBytes(), message: first.message, signature: first.sig }) }), "ReportNotSigned");
    // Only an active keeper on duty accuses.
    await expectAnchorError(() => accuse(retiredKeeper, first), "NotAKeeper");
    await expectAnchorError(() => accuse(keepers[0], first), "NotAKeeper");

    // Accused: the keepers on duty are the judges; the accuser's is the first vote.
    await accuse(judges[0], first);
    let acc: any = await program.account.accusation.fetch(accusationOf(first));
    assert.isTrue(acc.indexer.equals(liar.publicKey) && acc.accuser.equals(judges[0].publicKey) && acc.wallet.equals(wallet.publicKey));
    assert.equal(acc.windowIndex.toNumber(), 2);
    assert.equal(acc.landingSlot.toNumber(), first.report.slot);
    assert.deepEqual(Buffer.from(acc.txSignature), signatureBytes(first.report.signature));
    assert.equal(acc.committeeLen, 7);
    assert.deepEqual(acc.committee.slice(0, 7).map((k: PublicKey) => k.toBase58()), duty.map((k) => k.toBase58()));
    assert.deepEqual(acc.votes.map((k: PublicKey) => k.toBase58()), [judges[0].publicKey.toBase58()]);
    assert.isFalse(acc.upheld);
    await expectAnchorError(() => accuse(judges[1], first), "already in use");
    await expectAnchorError(() => agree(judges[0], first), "DuplicateVote");
    await expectAnchorError(() => agree(retiredKeeper, first), "NotAKeeper");
    await expectAnchorError(() => close(first, judges[0]), "AccusationStillOpen");

    // Four of seven agree: not decided, no strike. The fifth decides it.
    for (const k of judges.slice(1, 4)) await agree(k, first);
    assert.isFalse(((await program.account.accusation.fetch(accusationOf(first))) as any).upheld);
    assert.equal((await liarRec()).strikeCount, 0);
    await agree(judges[4], first);
    acc = await program.account.accusation.fetch(accusationOf(first));
    assert.isTrue(acc.upheld);
    assert.equal(acc.votes.length, 5);
    let l: any = await liarRec();
    assert.equal(l.strikeCount, 1);
    assert.equal(l.strikeWindows[0].toNumber(), 2);
    assert.property(l.status, "active", "one strike: still an indexer");
    assert.equal(l.stakeLamports.toNumber(), LAMPORTS_PER_SOL);
    await expectAnchorError(() => agree(judges[5], first), "AccusationSettled");
    // Closed by anyone; the deposit goes back to the keeper who paid it - nobody else.
    await expectAnchorError(() => close(first, judges[1]), "ConstraintHasOne");
    const accuserBefore = await conn.getBalance(judges[0].publicKey);
    await close(first, judges[0]);
    assert.isAbove(await conn.getBalance(judges[0].publicKey), accuserBefore);
    assert.isNull(await conn.getAccountInfo(accusationOf(first)));

    // A second false report in the same window is the same strike (15C).
    const uphold = (c: Invented) => L.uphold(judges, c);
    await uphold(await invent(2));
    assert.equal((await liarRec()).strikeCount, 1, "at most one strike per window");
    // 39O: so are reports about windows 1 and 0 upheld here - the strike counts against
    // the window the accusation is upheld in, not the one the report is about. (39N: a
    // report about the window two back, 0, can still be accused.) Three strikes take
    // three windows.
    await uphold(await invent(1));
    await uphold(await invent(0));
    l = await liarRec();
    assert.equal(l.strikeCount, 1, "reports about other windows, upheld in window 2: still one strike");
    assert.property(l.status, "active");
    // It leaves (its cold key starts the unstake), so the files after see one indexer as before.
    await indexerProgram.methods.beginUnstake().accounts({ withdrawAuthority: coldOf(liar).publicKey, registry: indexerRegistry, operator: indexerOp(liar.publicKey) }).signers([coldOf(liar)]).rpc();
    liarKit = { accuse, invent, liar };

    // The first liar - struck in windows 0 and 1 - is struck in window 2: its third
    // strike takes the whole stake (13L).
    {
      const vaultBefore = await vaultBalance();
      const reg0 = await indexerProgram.account.indexerRegistry.fetch(indexerRegistry);
      assert.equal((await liar1.rec()).strikeCount, 2);
      await liar1.uphold(judges, await liar1.invent(2));
      const r: any = await liar1.rec();
      assert.property(r.status, "slashed");
      assert.equal(r.strikeCount, 3);
      assert.deepEqual(r.strikeWindows.map((x: BN) => x.toNumber()), [0, 1, 2]);
      assert.equal(r.stakeLamports.toNumber(), 0);
      assert.equal(r.endpoint, "", "its address is cleared: nobody reads it");
      assert.equal((await vaultBalance()) - vaultBefore, LAMPORTS_PER_SOL, "the whole stake goes to the protocol's liquidity");
      const reg = await indexerProgram.account.indexerRegistry.fetch(indexerRegistry);
      assert.equal(reg.activeCount, reg0.activeCount - 1);
      assert.equal(reg.totalStakedLamports.toNumber(), reg0.totalStakedLamports.toNumber() - LAMPORTS_PER_SOL);
      // Barred for good: no more accusations, no heartbeat, no new address, no leaving with the stake.
      const bad = liar1.liar;
      await expectAnchorError(async () => liar1.accuse(judges[0], await liar1.invent(2)), "IndexerAlreadySlashed");
      const asLiar = { authority: bad.publicKey, operator: indexerOp(bad.publicKey) };
      await expectAnchorError(() => indexerProgram.methods.heartbeat().accounts(asLiar).signers([bad]).rpc(), "NotActive");
      await expectAnchorError(() => indexerProgram.methods.setEndpoint("http://127.0.0.1:9").accounts(asLiar).signers([bad]).rpc(), "NotActive");
      await expectAnchorError(() => indexerProgram.methods.beginUnstake().accounts({ withdrawAuthority: coldOf(bad).publicKey, registry: indexerRegistry, operator: indexerOp(bad.publicKey) }).signers([coldOf(bad)]).rpc(), "NotActive");
      await expectAnchorError(() => indexerProgram.methods.withdraw().accounts({ withdrawAuthority: coldOf(bad).publicKey, registry: indexerRegistry, operator: indexerOp(bad.publicKey) }).signers([coldOf(bad)]).rpc(), "NotUnstaking");
      // Marking it does nothing now.
      await sendAll(await Promise.all(judges.slice(0, 4).map((k) => markIx(k, [indexerOp(bad.publicKey)]))), judges.slice(0, 4));
      assert.isTrue((await liar1.rec()).reachedBits.eqn(0));
    }
    // The honest indexer: untouched throughout.
    o = await read();
    assert.equal(o.strikeCount, 0);
    assert.property(o.status, "active");

    // For the payout tests that run after this file (tests/shared.ts).
    shared.markReached = async (indexerKey: PublicKey) => {
      const newest = (await fetchConfig()).nextWindowIndex.toNumber() - 1;
      const w: any = await program.account.miningWindow.fetch(windowPdaFor(newest));
      const onDuty: PublicKey[] = w.rotationDrawn ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen);
      const four = judges.filter((k) => onDuty.some((d) => d.equals(k.publicKey))).slice(0, 4);
      if (four.length < 4 || onDuty.length > 7) throw new Error(`only ${four.length} of this file's keepers are on duty in window ${newest} (${onDuty.length} on duty): can't mark an indexer reached`);
      await sendAll(await Promise.all(four.map((k) => markIx(k, [indexerOp(indexerKey)], windowPdaFor(newest)))), four);
    };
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

    // 39K: a round lasts SIGNAL_ROUND_SECS (60 s in test builds) from its first signal.
    // Once it is over, the three earlier signals no longer count: the fourth starts a
    // new round alone, and the keepers who want the pause signal again.
    await waitForChainTime(conn, config.pauseRoundStartedAt.toNumber() + 60);
    await signal("signalPause", signallers[3]);
    config = await fetchConfig();
    assert.isFalse(config.paused, "three stale signals and a fresh one: not 4 of 6");
    assert.equal(config.pauseSignals, 1);
    for (const k of signallers.slice(0, 2)) await signal("signalPause", k);
    assert.isFalse((await fetchConfig()).paused);
    await expectAnchorError(() => signal("signalPause", signallers[3]), "AlreadySignalled");
    await signal("signalPause", signallers[2]);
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
      ziranVault: poolAcct("ziran_vault", solPool), quoteVault: poolAcct("quote_vault", solPool), protocolLp: poolAcct("protocol_lp", solPool),
      userSource: wsol.publicKey, userDestination: treasuryZiran, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([newcomer]).rpc();
    await expectAnchorError(swapSome, "Paused");

    // Resume: the same 2/3.
    for (const k of signallers) await signal("signalResume", k);
    config = await fetchConfig();
    assert.isFalse(config.paused);
    assert.equal(config.pauseSignals, 0);
    assert.isFalse((await amm.account.ammConfig.fetch(ammConfig, "processed")).paused, "the resume reached the AMM too");
    await swapSome(); // trading works again (0.01 SOL of ZIRAN, sent to the waiting room)

    // Running again: the same blessing now goes through.
    await bless(newcomer, 2);
    assert.isNotNull(await conn.getAccountInfo(blessingPdaFor(newcomer.publicKey), "processed"));
  });

  // --- False facts (28C, 36A-36I) ------------------------------------------------------
  // The chain can't tell a true fact from a false one, so these facts are simply
  // invented: transactions that never happened, vouched for by five of window 2's keepers.
  const challengePda = (fact: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("challenge"), fact.toBuffer()], program.programId)[0];
  const juryVotePda = (challenge: PublicKey, k: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("jury_vote"), challenge.toBuffer(), k.toBuffer()], program.programId)[0];
  // Item 14: every voucher's registration goes with it, in order (`records` overrides).
  const challengeFact = async (by: Keypair, fact: PublicKey, records?: PublicKey[]) => {
    const f = await program.account.miningFact.fetchNullable(fact, "processed");
    const votes: PublicKey[] = f ? (f.votes as PublicKey[]) : [];
    const recs = records ?? votes.map((v) => operatorPda(keeperProgram, v));
    return program.methods.challengeFact().accounts({
      challenger: by.publicKey, config: configPda, fact, keeperRegistry, challenge: challengePda(fact), systemProgram: SystemProgram.programId,
    }).remainingAccounts(recs.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }))).signers([by]).rpc();
  };
  const voteChallenge = async (k: Keypair, fact: PublicKey) => {
    const challenge = challengePda(fact);
    const c = await program.account.challenge.fetch(challenge, "processed");
    return program.methods.voteChallenge().accounts({
      keeper: k.publicKey, keeperOperator: keeperOperator(k), work: workPda(k), config: configPda, challenge,
      receipt: juryVotePda(challenge, k.publicKey), challenger: c.challenger, systemProgram: SystemProgram.programId,
    }).signers([k]).rpc();
  };
  const slashVoucher = async (fact: PublicKey, accused: PublicKey, moved?: PublicKey) => {
    const list = await listedKeepers();
    const last = list[list.length - 1];
    return program.methods.slashFalseVoucher().accounts({
      challenge: challengePda(fact), keeper: accused, keeperOperator: operatorPda(keeperProgram, accused), keeperRegistry, keeperList,
      movedOperator: moved ? operatorPda(keeperProgram, moved) : last.equals(accused) ? null : operatorPda(keeperProgram, last),
      slasher: PublicKey.findProgramAddressSync([Buffer.from("slasher")], program.programId)[0], pendingSol: vaultPda, ziranKeeperProgram: keeperProgram.programId,
    }).rpc();
  };
  const closeChallenge = async (fact: PublicKey) => {
    const challenge = challengePda(fact);
    const c = await program.account.challenge.fetch(challenge, "processed");
    return program.methods.closeChallenge().accounts({ config: configPda, challenge, challenger: c.challenger, pendingSol: vaultPda }).rpc();
  };
  let falseFacts: PublicKey[] = [];
  let outsider: Keypair;

  it("false facts (28C, 36A-36I): anyone challenges a confirmed fact with a bond; the seasoned keepers who didn't vouch judge it; at 2/3 a keeper that vouched loses its stake", async () => {
    const s = seasoning(keeperProgram);
    const BOND = 50_000_000;
    // Window 2's keepers are the seven of the slashing test; six are left. Five of them
    // vouch for two transactions that never happened: both facts are confirmed.
    const vouchers = [keepers[1], keepers[2], extraKeepers[0], extraKeepers[1], extraKeepers[3]];
    const honest = extraKeepers[2];
    const invented = [0, 1].map(() => Buffer.from(Keypair.generate().secretKey));
    const landing = await conn.getSlot("processed");
    for (const sig of invented) for (const k of vouchers) await submitFact(k, wallet.publicKey, sig, landing, undefined, 2);
    falseFacts = invented.map((sig) => factOf(2, sig));
    const [factA, factB] = falseFacts;
    const fa = await program.account.miningFact.fetch(factA, "processed");
    assert.isTrue(fa.consensusFinalized);
    assert.equal(fa.votes.length, 5);

    // Anyone may challenge (36A) - here a wallet that is nothing to the protocol.
    outsider = Keypair.generate();
    await fundAll([outsider], LAMPORTS_PER_SOL);
    // Only a confirmed fact: one with a single vote can't be challenged.
    const loneSig = Buffer.from(Keypair.generate().secretKey);
    await submitFact(honest, wallet.publicKey, loneSig, landing, undefined, 2);
    await expectAnchorError(() => challengeFact(outsider, factOf(2, loneSig)), "FactNotConfirmed");
    // Six seasoned keepers, five of them vouched: one is left - never a jury of one or two.
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount, 6);
    const heldBefore = await conn.getBalance(outsider.publicKey, "processed");
    await expectAnchorError(() => challengeFact(outsider, factA), "TooFewToJudge");
    assert.equal(await conn.getBalance(outsider.publicKey, "processed"), heldBefore, "refused: no bond taken");

    // Three more keepers join and serve their seasoning; a fourth registers and doesn't.
    const jurors = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
    const unseasoned = Keypair.generate();
    await fundAll([...jurors, unseasoned], 3 * LAMPORTS_PER_SOL);
    for (const k of jurors) await registerOperator(keeperProgram, keeperRegistry, k, 1.0);
    await s.seasonAll(jurors);
    await registerOperator(keeperProgram, keeperRegistry, unseasoned, 1.0);
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount, 9);

    // The challenge: the record's deposit and the 0.05 SOL bond leave the challenger.
    await challengeFact(outsider, factA);
    const challengeA = challengePda(factA);
    let c = await program.account.challenge.fetch(challengeA, "processed");
    const recordDeposit = (await conn.getAccountInfo(challengeA, "processed"))!.lamports - BOND;
    assert.equal(heldBefore - (await conn.getBalance(outsider.publicKey, "processed")), recordDeposit + BOND);
    assert.equal(c.bond.toNumber(), BOND);
    assert.equal(c.jury, 4, "nine seasoned keepers less the five who vouched");
    // 37C: the settings record counts it, which is how keepers learn there is one to judge.
    assert.equal((await fetchConfig()).openChallenges, 1);
    assert.deepEqual(c.vouchers.slice(0, c.vouchersLen).map(String), vouchers.map((k) => k.publicKey.toBase58()));
    assert.equal(c.windowIndex.toNumber(), 2);
    assert.deepEqual(Buffer.from(c.txSignature), invented[0]);
    // One challenge per fact.
    await expectAnchorError(() => challengeFact(outsider, factA), "already in use");

    // Who judges: not a keeper that vouched, not one still seasoning, not a stranger.
    await expectAnchorError(() => voteChallenge(vouchers[0], factA), "VouchedForIt");
    await expectAnchorError(() => voteChallenge(unseasoned, factA), "KeeperNotSeasoned");
    await expectAnchorError(() => voteChallenge(outsider, factA), "AccountNotInitialized");
    // Nothing happens to anyone before it is upheld.
    await expectAnchorError(() => slashVoucher(factA, extraKeepers[3].publicKey), "ChallengeNotUpheld");
    await expectAnchorError(() => closeChallenge(factA), "ChallengeStillOpen");

    // Two of the four find it false: not yet 2/3. A juror votes once.
    await voteChallenge(jurors[0], factA);
    await expectAnchorError(() => voteChallenge(jurors[0], factA), "already in use");
    await voteChallenge(honest, factA);
    c = await program.account.challenge.fetch(challengeA, "processed");
    assert.equal(c.votes, 2);
    assert.isFalse(c.upheld);
    await expectAnchorError(
      () => program.methods.closeJuryVote().accounts({ keeper: honest.publicKey, config: configPda, receipt: juryVotePda(challengeA, honest.publicKey), challenge: challengeA }).signers([honest]).rpc(),
      "ChallengeStillOpen"
    );

    // The third does: upheld, and the bond is back with the challenger, to the lamport.
    const beforeDeciding = await conn.getBalance(outsider.publicKey, "processed");
    await voteChallenge(jurors[1], factA);
    c = await program.account.challenge.fetch(challengeA, "processed");
    assert.isTrue(c.upheld);
    assert.equal(c.bond.toNumber(), 0);
    assert.equal((await conn.getBalance(outsider.publicKey, "processed")) - beforeDeciding, BOND);
    assert.equal((await conn.getAccountInfo(challengeA, "processed"))!.lamports, recordDeposit, "only the record's own deposit is left in it");
    await expectAnchorError(() => voteChallenge(jurors[2], factA), "ChallengeSettled");

    // The punishment: a keeper that vouched loses its whole stake to the treasury's
    // pending SOL and is barred for good. Nobody who didn't vouch can be touched.
    await expectAnchorError(() => slashVoucher(factA, honest.publicKey), "DidNotVouch");
    await expectAnchorError(() => slashVoucher(factA, jurors[0].publicKey), "DidNotVouch");
    const liar = extraKeepers[3];
    const vaultBefore = await vaultBalance();
    const reg0 = await keeperProgram.account.keeperRegistry.fetch(keeperRegistry);
    // The review: the keeper's own record can't also be passed as the moved one (it
    // would undo the slash).
    {
      const r = await slashVoucher(factA, liar.publicKey, liar.publicKey).then(() => "accepted", (e: any) => String(e) + (e?.logs ?? e?.transactionLogs ?? []).join("\n"));
      assert.include(r, "MovedOperatorMismatch", "the same record twice is refused");
    }
    await slashVoucher(factA, liar.publicKey);
    assert.equal((await vaultBalance()) - vaultBefore, 1.0 * LAMPORTS_PER_SOL);
    const op = await keeperProgram.account.keeperOperator.fetch(keeperOperator(liar));
    assert.property(op.status, "slashed");
    assert.equal(op.stakeLamports.toNumber(), 0);
    const reg1 = await keeperProgram.account.keeperRegistry.fetch(keeperRegistry);
    assert.equal(reg1.activeCount, reg0.activeCount - 1);
    assert.equal(reg1.seasonedCount, reg0.seasonedCount - 1);
    assert.isFalse((await listedKeepers()).some((k) => k.equals(liar.publicKey)));
    await expectAnchorError(() => signal("signalPause", liar), "NotAKeeper");
    await expectAnchorError(() => slashVoucher(factA, liar.publicKey), "AlreadyHandled");
    // The other four are owed the same (left standing here: the tests after this file
    // need them). Until every one is dealt with the challenge stays open.
    await expectAnchorError(() => closeChallenge(factA), "VouchersNotHandled");
    // Nothing is undone (36E): the fact is still on the books as confirmed.
    assert.isTrue((await program.account.miningFact.fetch(factA, "processed")).consensusFinalized);

    // A juror takes its receipt's deposit back now that it is decided.
    const receipt = juryVotePda(challengeA, honest.publicKey);
    const receiptDeposit = (await conn.getAccountInfo(receipt, "processed"))!.lamports;
    const honestBefore = await conn.getBalance(honest.publicKey, "processed");
    await program.methods.closeJuryVote().accounts({ keeper: honest.publicKey, config: configPda, receipt, challenge: challengeA })
      .signers([honest]).rpc();
    assert.isNull(await conn.getAccountInfo(receipt, "processed"));
    assert.isAtLeast((await conn.getBalance(honest.publicKey, "processed")) - honestBefore, receiptDeposit - 5000);

    // A second challenge that nobody votes on: it stays open for now (closed, and its
    // bond forfeited, in tests/ziran-voting.ts once two more windows have opened).
    // Item 14: every voucher's registration goes with the challenge, in order.
    {
      const recs = vouchers.map((k) => keeperOperator(k));
      await expectAnchorError(() => challengeFact(outsider, factB, recs.slice(1)), "VoucherRecordsMismatch");
      await expectAnchorError(() => challengeFact(outsider, factB, [recs[1], recs[0], ...recs.slice(2)]), "VoucherRecordsMismatch");
    }
    await challengeFact(outsider, factB);
    // Item 14: the slashed voucher is off the duty list - it can't judge, so it no longer
    // comes off the jury: eight seasoned keepers less the four vouchers still on it.
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount, 8);
    assert.equal((await program.account.challenge.fetch(challengePda(factB), "processed")).jury, 4, "8 - 4, not 8 - 5");
    await expectAnchorError(() => closeChallenge(factB), "ChallengeStillOpen");
    assert.equal((await fetchConfig()).openChallenges, 2, "both stay counted until closed - the upheld one still has keepers to deal with");

    // Leave the keepers as the next files expect them: six seasoned, all standing. One
    // juror takes the slashed keeper's place; the others leave.
    await unstakeKeeper(jurors[1]);
    await unstakeKeeper(jurors[2]);
    await unstakeKeeper(unseasoned);
    extraKeepers[3] = jurors[0];
    assert.equal((await keeperProgram.account.keeperRegistry.fetch(keeperRegistry)).seasonedCount, 6);
    console.log(`      a false fact: 5 vouched, 4 judged, 3 found it false; 1.0 SOL of stake taken; bond ${BOND / 1e9} SOL returned`);
  });

  /** Window 2 has one participant now (the wallet the false facts were made up for):
   *  nothing is undone, so it settles like any window with attempts. Called by
   *  tests/ziran-voting.ts once window 2 is closed. */
  async function settleChallengedWindow(keeper: Keypair) {
    let w = await program.account.miningWindow.fetch(windowPdaFor(2), "processed");
    assert.equal(w.participants, 1);
    await waitForSlotAbove(conn, w.rollTargetSlot.toNumber() + 33);
    await captureRoll(2);
    w = await program.account.miningWindow.fetch(windowPdaFor(2), "processed");
    if (!w.rollCaptured) {
      // Aged out uncaptured (more than 512 blocks since the deadline): it re-armed.
      await waitForSlotAbove(conn, w.rollTargetSlot.toNumber() + 33);
      await captureRoll(2);
    }
    for (const f of falseFacts) await resolveFact(f, wallet.publicKey, 2);
    await finalizeWindow(keeper, 2);
    w = await program.account.miningWindow.fetch(windowPdaFor(2), "processed");
    await waitForSlotAbove(conn, w.lotteryTargetSlot.toNumber());
    await drawLottery(2);
    // 39H: the wallet has handed its ZIRAN account to someone else (classic SPL Token
    // allows a token account's owner to change). It can't be paid there: its matured
    // share is unclaimed, minted to the treasury, and the window still settles. (Before
    // the program review every payout to it failed, and the window never settled.)
    const ata = ziranAccountOf(wallet.publicKey);
    const other = Keypair.generate();
    await fundAll([other], LAMPORTS_PER_SOL / 100);
    const setOwner = (from: Keypair, to: PublicKey) => {
      const data = Buffer.alloc(35);
      data.writeUInt8(6, 0); // SetAuthority
      data.writeUInt8(2, 1); // AccountOwner
      data.writeUInt8(1, 2);
      to.toBuffer().copy(data, 3);
      return anchor.web3.sendAndConfirmTransaction(conn, new anchor.web3.Transaction().add(new anchor.web3.TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [{ pubkey: ata, isSigner: false, isWritable: true }, { pubkey: from.publicKey, isSigner: true, isWritable: false }],
        data,
      })), [from], { commitment: "processed" });
    };
    await setOwner(wallet, other.publicKey);
    const [held0, treasury0, unclaimed0] = [await ziranBalance(ata), await ziranBalance(treasuryZiran), BigInt((await fetchConfig()).treasuryZiranUnclaimed.toString())];
    const rec = await program.account.participation.fetch(participationPdaFor(2, wallet.publicKey));
    await distribute(2, wallet.publicKey);
    const unclaimed = BigInt((await fetchConfig()).treasuryZiranUnclaimed.toString()) - unclaimed0;
    assert.equal(await ziranBalance(ata), held0, "nothing paid into an account that isn't the wallet's any more");
    assert.isTrue(unclaimed > BigInt(0) && (await ziranBalance(treasuryZiran)) - treasury0 >= unclaimed, "the matured share went to the treasury, as unclaimed");
    assert.isTrue(BigInt(rec.maturation.toString()) > BigInt(0));
    await setOwner(other, wallet.publicKey); // handed back, for the tests after
    assert.property((await program.account.miningWindow.fetch(windowPdaFor(2), "processed")).status, "settled");
  }
  /** The unvoted challenge has lapsed: its bond is forfeit. `byTime` (39L): it lapsed
   *  JUDGING_MAX_SECS after it was opened, not by windows - waits for that if need be. */
  async function closeLapsedChallenge(byTime = false) {
    const challenge = challengePda(falseFacts[1]);
    if (byTime) {
      const ch = await program.account.challenge.fetch(challenge, "processed");
      const newest = (await fetchConfig()).nextWindowIndex.toNumber() - 1;
      assert.isAtMost(newest, ch.openedInWindow.toNumber() + 2, "not lapsed by windows");
      const due = ch.openedAt.toNumber() + 15 * 60;
      const at = await chainTime(conn);
      if (at < due) console.log(`      waiting ${due - at} s for the challenge's 15 minutes`);
      await waitForChainTime(conn, due);
    }
    const deposit = (await conn.getAccountInfo(challenge, "processed"))!.lamports - 50_000_000;
    const [vault0, held0] = [await vaultBalance(), await conn.getBalance(outsider.publicKey, "processed")];
    const before = (await fetchConfig()).openChallenges;
    await closeChallenge(falseFacts[1]);
    assert.isNull(await conn.getAccountInfo(challenge, "processed"));
    assert.equal((await fetchConfig()).openChallenges, before - 1, "closed: no longer counted");
    assert.equal((await vaultBalance()) - vault0, 50_000_000, "the bond went to the treasury's pending SOL");
    assert.equal((await conn.getBalance(outsider.publicKey, "processed")) - held0, deposit, "the challenger has only the record's deposit back");
  }

  // Shared with tests/ziran-voting.ts (ziran-governance, step 4d-i), which runs last so
  // the settings it changes don't disturb the other files' tests. Mocha runs every
  // file in one process, so the blessed wallets and helpers are handed over here.
  after(() => {
    (globalThis as any).ziranMining = {
      program, configPda, pendingSol, wallet, ripe, keepers, extraKeepers, freshlyBlessed,
      bless, openWindow, closeWindow, drawRotation, fundAll, blessingPdaFor, windowPdaFor,
      fetchConfig, lamports, signal, ammConfig, finalizeWindow, ziranMint, keeperOperator, keeperRegistry,
      ammPauser: pda("amm_pauser"), ammProgramId: amm.programId, treasuryNotifier, vaultPda, pairLiquidity,
      retireWindow, depositFloat, settleChallengedWindow, closeLapsedChallenge, distribute, liarKit,
    };
  });
});
