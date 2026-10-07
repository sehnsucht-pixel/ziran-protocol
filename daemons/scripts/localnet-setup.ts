// Brings a fresh local chain to the start of Genesis (decision NNNNN):
//   - initializes tao-mining (and writes the genesis record), tao-treasury, tao-amm,
//     tao-governance and the operator registries, with a stand-in USDC mint (a local chain has no
//     real USDC);
//   - creates 7 keepers and 1 indexer, each with a signing key in $TAO_HOME/keys and
//     a separate cold key in $TAO_HOME/cold (decision JJJJJ), funds the signing keys
//     and registers them at the stake floor;
//   - starts Genesis (the 8-second countdown in test builds);
//   Or, with TAO_OPERATORS=none (decisions 13N, 13P): no operators at all and Genesis not
//   started - the programs are set up and the chain waits for people's own keepers and
//   indexers, who start Genesis themselves (19B). That is how the tower's chain is set up.
//   (the indexer's address isn't set here: its daemon records it on the chain - 13A).
//
// The payer (default ~/.config/solana/id.json, which a local validator funds) only
// pays for this one-time setup. It gets no powers: the protocol has no admin key.
//
// Run against a fresh validator (daemons/scripts/start-localnet.sh):
//   npx ts-node daemons/scripts/localnet-setup.ts

import * as anchor from "@coral-xyz/anchor";
import {
  Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  NATIVE_MINT, SystemProgram, TOKEN_PROGRAM_ID, coldDir, connect, homeDir, keyFile, keysDir, loadKeypair, pdas,
} from "../src/chain";
import { ataIx } from "../src/cranks";

export const KEEPERS = 7;
export const keeperNames = () => Array.from({ length: KEEPERS }, (_, i) => `keeper-${i + 1}`);
export const INDEXER_NAME = "indexer-1";

export async function setup(log: (s: string) => void = console.log, operators: boolean = process.env.TAO_OPERATORS !== "none") {
  const payer = loadKeypair(process.env.TAO_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const me = payer.publicKey;

  if (await conn.getAccountInfo(a.config)) {
    throw new Error("this chain is already set up - start a fresh validator (daemons/scripts/start-localnet.sh)");
  }
  if ((await conn.getBalance(me)) < 100 * LAMPORTS_PER_SOL) {
    throw new Error(`payer ${me.toBase58()} needs at least 100 SOL on this chain`);
  }

  log("tao-mining: initialize + genesis record");
  await p.mining.methods.initialize().accounts({
    payer: me, config: a.config, taoMint: a.taoMint, mintAuthority: a.mintAuthority, treasuryTao: a.treasuryTao,
    treasuryAuthority: a.treasuryAuthority, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.mining.methods.recordGenesis().accounts({ payer: me, genesis: a.genesis, systemProgram: SystemProgram.programId }).rpc();

  log("stand-in USDC mint (local chains only)");
  const usdc = await createMint(conn, payer, 6);

  log("tao-treasury: reserves, operator pools, pairing accounts, the deposit float");
  await p.treasury.methods.initialize().accounts({
    payer: me, treasury: a.treasury, authority: a.treasuryAuthority, taoAccount: a.treasuryTao, usdcMint: usdc,
    nativeMint: NATIVE_MINT, usdcReserve: a.usdcReserve, solReserve: a.solReserve, pendingSol: a.pendingSol,
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.treasury.methods.initializeOperatorPools().accounts({
    payer: me, treasury: a.treasury, authority: a.treasuryAuthority, taoMint: a.taoMint, usdcMint: usdc, nativeMint: NATIVE_MINT,
    keeperPoolSol: a.opPool("keeper_pool", NATIVE_MINT), keeperPoolUsdc: a.opPool("keeper_pool", usdc), keeperPoolTao: a.opPool("keeper_pool", a.taoMint),
    indexerPoolSol: a.opPool("indexer_pool", NATIVE_MINT), indexerPoolUsdc: a.opPool("indexer_pool", usdc), indexerPoolTao: a.opPool("indexer_pool", a.taoMint),
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.treasury.methods.initializePairingAccounts().accounts({
    payer: me, treasury: a.treasury, authority: a.treasuryAuthority, taoMint: a.taoMint, usdcMint: usdc, nativeMint: NATIVE_MINT,
    usdcQueueUsdc: a.usdcQueueUsdc, pairingSol: a.pairingSol, usdcQueueSol: a.usdcQueueSol, usdcQueueTao: a.usdcQueueTao,
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  // The deposit float's book (MMMMMMMM): pairing fills the float from blessing SOL.
  await p.treasury.methods.initializeDepositFloat().accounts({
    payer: me, floatBook: a.floatBook, depositFloat: a.depositFloat, systemProgram: SystemProgram.programId,
  }).rpc();

  log("tao-amm: config and both pools (closed until the protocol's first deposit)");
  await p.amm.methods.initialize().accounts({ payer: me, config: a.ammConfig, taoMint: a.taoMint, systemProgram: SystemProgram.programId }).rpc();
  for (const quoteMint of [NATIVE_MINT, usdc]) {
    const pool = a.pool(quoteMint);
    await p.amm.methods.createPool().accounts({
      payer: me, config: a.ammConfig, taoMint: a.taoMint, quoteMint, pool,
      taoVault: a.poolAcct("tao_vault", pool), quoteVault: a.poolAcct("quote_vault", pool),
      lpMint: a.poolAcct("lp_mint", pool), protocolLp: a.poolAcct("protocol_lp", pool),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
  }

  log("tao-governance");
  await p.governance.methods.initialize().accounts({
    payer: me, config: PublicKey.findProgramAddressSync([Buffer.from("governance")], p.governance.programId)[0],
    systemProgram: SystemProgram.programId,
  }).rpc();

  log("operator registries");
  await p.keeper.methods.initializeRegistry().accounts({
    payer: me, registry: a.keeperRegistry, keeperList: a.keeperList, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.indexer.methods.initializeRegistry().accounts({
    payer: me, registry: a.indexerRegistry, systemProgram: SystemProgram.programId,
  }).rpc();

  if (!operators) {
    // 13N/13P: nobody is registered and Genesis isn't started. The first three keepers and
    // the first indexer to join are people's own, and the keepers start Genesis (19B).
    fs.mkdirSync(homeDir(), { recursive: true });
    fs.writeFileSync(path.join(homeDir(), "setup.json"), JSON.stringify({ rpc: conn.rpcEndpoint, usdcMint: usdc.toBase58(), taoMint: a.taoMint.toBase58(), keepers: [] }, null, 2));
    log("done - no operators: the chain waits for 3 keepers and an indexer to join (Genesis not started)");
    return { usdc, hot: [] as Keypair[], cold: [] as Keypair[], names: [] as string[] };
  }

  const names = [...keeperNames(), INDEXER_NAME];
  const hot = names.map((n) => keyFile(keysDir(), n, true));
  const cold = names.map((n) => keyFile(coldDir(), n, true));
  const fund = new Transaction();
  for (const k of hot) fund.add(SystemProgram.transfer({ fromPubkey: me, toPubkey: k.publicKey, lamports: 3 * LAMPORTS_PER_SOL }));
  await sendAndConfirmTransaction(conn, fund, [payer], { commitment: "confirmed" });

  // Local chains only: stand-in USDC for each keeper, so it can fill the treasury's
  // SOL -> USDC conversions (on mainnet a keeper routes the swap through Jupiter).
  log("stand-in USDC for the keepers (local only)");
  for (let i = 0; i < KEEPERS; i++) {
    const ata = anchor.utils.token.associatedAddress({ mint: usdc, owner: hot[i].publicKey });
    const data = Buffer.alloc(9);
    data.writeUInt8(7, 0); // MintTo
    data.writeBigUInt64LE(BigInt(1_000_000) * BigInt(1_000_000), 1); // 1,000,000 USDC
    await sendAndConfirmTransaction(conn, new Transaction().add(
      ataIx(me, hot[i].publicKey, usdc),
      new TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [{ pubkey: usdc, isSigner: false, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true }, { pubkey: me, isSigner: true, isWritable: false }],
        data,
      })
    ), [payer], { commitment: "confirmed" });
  }

  for (let i = 0; i < KEEPERS; i++) {
    log(`register ${names[i]} (0.5 SOL stake)`);
    await p.keeper.methods.register(new anchor.BN(0.5 * LAMPORTS_PER_SOL), cold[i].publicKey).accounts({
      authority: hot[i].publicKey, registry: a.keeperRegistry, keeperList: a.keeperList,
      operator: a.keeperOperator(hot[i].publicKey), systemProgram: SystemProgram.programId,
    }).signers([hot[i]]).rpc();
  }
  log(`register ${INDEXER_NAME} (1 SOL stake)`);
  await p.indexer.methods.register(new anchor.BN(LAMPORTS_PER_SOL), cold[KEEPERS].publicKey).accounts({
    authority: hot[KEEPERS].publicKey, registry: a.indexerRegistry,
    operator: a.indexerOperator(hot[KEEPERS].publicKey), systemProgram: SystemProgram.programId,
  }).signers([hot[KEEPERS]]).rpc();

  log("start Genesis");
  await p.mining.methods.startGenesis().accounts({
    keeper: hot[0].publicKey, keeperOperator: a.keeperOperator(hot[0].publicKey),
    keeperRegistry: a.keeperRegistry, indexerRegistry: a.indexerRegistry, config: a.config,
  }).signers([hot[0]]).rpc();

  const summary = {
    rpc: conn.rpcEndpoint, usdcMint: usdc.toBase58(), taoMint: a.taoMint.toBase58(),
    keepers: keeperNames().map((n, i) => ({ name: n, signing: hot[i].publicKey.toBase58(), cold: cold[i].publicKey.toBase58() })),
    indexer: { name: INDEXER_NAME, signing: hot[KEEPERS].publicKey.toBase58(), cold: cold[KEEPERS].publicKey.toBase58() },
  };
  fs.writeFileSync(path.join(homeDir(), "setup.json"), JSON.stringify(summary, null, 2));
  // (Keepers find the indexer by the address it records on the chain itself when its
  // daemon starts - 13A. Nothing is written here for them.)
  log(`done - summary in ${path.join(homeDir(), "setup.json")}`);
  return { usdc, hot, cold, names };
}

/** A classic SPL mint from raw instructions (no extra npm dependency). */
async function createMint(conn: anchor.web3.Connection, payer: Keypair, decimals: number): Promise<PublicKey> {
  const mint = Keypair.generate();
  const data = Buffer.alloc(35);
  data.writeUInt8(20, 0); // InitializeMint2
  data.writeUInt8(decimals, 1);
  payer.publicKey.toBuffer().copy(data, 2);
  data.writeUInt8(0, 34); // no freeze authority
  const tx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(82), space: 82, programId: TOKEN_PROGRAM_ID,
    }),
    new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data })
  );
  await sendAndConfirmTransaction(conn, tx, [payer, mint], { commitment: "confirmed" });
  return mint.publicKey;
}

if (require.main === module) {
  setup().then(
    () => process.exit(0),
    (e) => {
      console.error(String(e?.message ?? e));
      process.exit(1);
    }
  );
}
