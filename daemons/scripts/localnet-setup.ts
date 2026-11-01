// Brings a fresh local chain to the start of Genesis (decision NNNNN):
//   - initializes ziran-mining (and writes the genesis record), ziran-treasury, ziran-amm,
//     ziran-governance and the operator registries, and the practice exchange, whose
//     stand-in USDC is the chain's USDC (a local chain has no real USDC - 13Q);
//   - creates 7 keepers and 1 indexer, each with a signing key in $ZIRAN_HOME/keys and
//     a separate cold key in $ZIRAN_HOME/cold (decision JJJJJ), funds the signing keys
//     and registers them at the stake floor;
//   - starts Genesis (the 8-second countdown in test builds);
//   Or, with ZIRAN_OPERATORS=none (decisions 13N, 13P): no operators at all and Genesis not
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
import { PUBLIC_CLUSTERS } from "../src/relay";

/** How many keepers the local setup registers: 7, or ZIRAN_KEEPERS (checks only - the
 *  false-facts check needs more keepers than a window's rotation, 28C). */
export const KEEPERS = Number(process.env.ZIRAN_KEEPERS ?? 7);
export const keeperNames = () => Array.from({ length: KEEPERS }, (_, i) => `keeper-${i + 1}`);
export const INDEXER_NAME = "indexer-1";

export async function setup(log: (s: string) => void = console.log, operators: boolean = process.env.ZIRAN_OPERATORS !== "none") {
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const me = payer.publicKey;

  // 41F: also the devnet deploy's one-time setup (deploy/devnet-deploy.sh, operators: none).
  // Never mainnet: this setup names the practice exchange's stand-in USDC.
  const cluster = PUBLIC_CLUSTERS[await conn.getGenesisHash()];
  if (cluster === "mainnet") throw new Error("this setup is for practice chains and devnet only - never mainnet");
  if (cluster && operators) throw new Error(`on ${cluster} the setup registers no operators (ZIRAN_OPERATORS=none): people's own keepers start Genesis`);
  if (await conn.getAccountInfo(a.config)) {
    throw new Error("this chain is already set up - start a fresh validator (daemons/scripts/start-localnet.sh)");
  }
  // A local validator funds the payer generously; on devnet the setup itself costs well
  // under 1 SOL of rent, so the deploy script asks for ZIRAN_SETUP_MIN_SOL=2.
  const minSol = Number(process.env.ZIRAN_SETUP_MIN_SOL ?? 100);
  if ((await conn.getBalance(me)) < minSol * LAMPORTS_PER_SOL) {
    throw new Error(`payer ${me.toBase58()} needs at least ${minSol} SOL on this chain`);
  }

  // 48C: every program the setup and the daemons use must be on this chain, at the address
  // its interface file names, before anything is written - else say which one, plainly
  // (instead of "Attempt to load a program that does not exist", 2026-10-16).
  // (The outside DEX is on practice chains only - not on devnet, 47A.)
  const needed = (Object.entries(p) as [string, anchor.Program][]).filter(([name]) => !(cluster && name === "outside"));
  const missing: string[] = [];
  for (const [name, prog] of needed) {
    const info = await conn.getAccountInfo(prog.programId);
    if (!info || !info.executable) missing.push(`${name} at ${prog.programId.toBase58()}`);
  }
  if (missing.length) {
    throw new Error(`no program on this chain at the address its interface file (daemons/idl) names: ${missing.join(", ")}` +
      ` - check daemons/idl against Anchor.toml (node daemons/scripts/check-idl.cjs)`);
  }
  log(`all ${needed.length} programs are on the chain at their addresses`);

  log("ziran-mining: initialize + genesis record");
  await p.mining.methods.initialize().accounts({
    payer: me, config: a.config, ziranMint: a.ziranMint, mintAuthority: a.mintAuthority, treasuryZiran: a.treasuryZiran,
    treasuryAuthority: a.treasuryAuthority, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.mining.methods.recordGenesis().accounts({ payer: me, genesis: a.genesis, systemProgram: SystemProgram.programId }).rpc();

  // 74A (dev 2026-11-01): a fresh practice chain counts one wallet at a time from its first
  // window. A practice build starts "not yet" (67F) and only the upgrade key can name the
  // window, so the setup does it here - signed by the payer, which is that key on a chain
  // started by start-localnet.sh or the tower's setup. Devnet and mainnet builds already
  // count per wallet from window 0. ZIRAN_PER_TRANSACTION=1 keeps the per-transaction way
  // (the checks of that path and of the switch itself).
  {
    const c: any = await p.mining.account.protocolConfig.fetch(a.config);
    const notStarted = c.tallyFromWindow.toString() === "18446744073709551615";
    if (notStarted && process.env.ZIRAN_PER_TRANSACTION === "1") {
      log("windows are counted one transaction at a time (ZIRAN_PER_TRANSACTION=1)");
    } else if (notStarted) {
      const programData = PublicKey.findProgramAddressSync([p.mining.programId.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
      const pd = await conn.getAccountInfo(programData);
      const authority = pd && pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
      if (!authority?.equals(me)) {
        throw new Error(`can't start per-wallet tallies: the mining program's upgrade key is ${authority?.toBase58() ?? "none"}, not the payer ${me.toBase58()} (or set ZIRAN_PER_TRANSACTION=1)`);
      }
      await p.mining.methods.startTallies(new anchor.BN(0))
        .accounts({ authority: me, config: a.config, program: p.mining.programId, programData }).rpc();
      log("windows are counted one wallet at a time from the first (74A)");
    }
  }

  // 13Q, 20B: the chain's stand-in USDC is the practice exchange's - the exchange is its
  // only mint authority, so stand-in USDC exists only because someone paid SOL for it.
  log("the practice exchange and its stand-in USDC (practice chains only)");
  await p.exchange.methods.initialize().accounts({
    payer: me, exchange: a.exchange, usdcMint: a.exchangeUsdc, nativeMint: NATIVE_MINT, solVault: a.exchangeSolVault,
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  const usdc = a.exchangeUsdc;

  log("ziran-treasury: reserves, operator pools, pairing accounts, the deposit float");
  await p.treasury.methods.initialize().accounts({
    payer: me, treasury: a.treasury, authority: a.treasuryAuthority, ziranAccount: a.treasuryZiran, usdcMint: usdc,
    nativeMint: NATIVE_MINT, usdcReserve: a.usdcReserve, solReserve: a.solReserve, pendingSol: a.pendingSol,
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.treasury.methods.initializeOperatorPools().accounts({
    payer: me, treasury: a.treasury, authority: a.treasuryAuthority, ziranMint: a.ziranMint, usdcMint: usdc, nativeMint: NATIVE_MINT,
    keeperPoolSol: a.opPool("keeper_pool", NATIVE_MINT), keeperPoolUsdc: a.opPool("keeper_pool", usdc), keeperPoolZiran: a.opPool("keeper_pool", a.ziranMint),
    indexerPoolSol: a.opPool("indexer_pool", NATIVE_MINT), indexerPoolUsdc: a.opPool("indexer_pool", usdc), indexerPoolZiran: a.opPool("indexer_pool", a.ziranMint),
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await p.treasury.methods.initializePairingAccounts().accounts({
    payer: me, treasury: a.treasury, authority: a.treasuryAuthority, ziranMint: a.ziranMint, usdcMint: usdc, nativeMint: NATIVE_MINT,
    usdcQueueUsdc: a.usdcQueueUsdc, pairingSol: a.pairingSol, usdcQueueSol: a.usdcQueueSol, usdcQueueZiran: a.usdcQueueZiran,
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  // The deposit float's book (MMMMMMMM): pairing fills the float from blessing SOL.
  await p.treasury.methods.initializeDepositFloat().accounts({
    payer: me, floatBook: a.floatBook, depositFloat: a.depositFloat, systemProgram: SystemProgram.programId,
  }).rpc();

  log("ziran-amm: config and both pools (closed until the protocol's first deposit)");
  await p.amm.methods.initialize().accounts({ payer: me, config: a.ammConfig, ziranMint: a.ziranMint, systemProgram: SystemProgram.programId }).rpc();
  for (const quoteMint of [NATIVE_MINT, usdc]) {
    const pool = a.pool(quoteMint);
    await p.amm.methods.createPool().accounts({
      payer: me, config: a.ammConfig, ziranMint: a.ziranMint, quoteMint, pool,
      ziranVault: a.poolAcct("ziran_vault", pool), quoteVault: a.poolAcct("quote_vault", pool),
      lpMint: a.poolAcct("lp_mint", pool), protocolLp: a.poolAcct("protocol_lp", pool),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
  }

  log("ziran-governance");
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
    fs.writeFileSync(path.join(homeDir(), "setup.json"), JSON.stringify({ rpc: conn.rpcEndpoint, usdcMint: usdc.toBase58(), ziranMint: a.ziranMint.toBase58(), keepers: [] }, null, 2));
    log("done - no operators: the chain waits for 3 keepers and an indexer to join (Genesis not started)");
    return { usdc, hot: [] as Keypair[], cold: [] as Keypair[], names: [] as string[] };
  }

  const names = [...keeperNames(), INDEXER_NAME];
  const hot = names.map((n) => keyFile(keysDir(), n, true));
  const cold = names.map((n) => keyFile(coldDir(), n, true));
  const fund = new Transaction();
  for (const k of hot) fund.add(SystemProgram.transfer({ fromPubkey: me, toPubkey: k.publicKey, lamports: 3 * LAMPORTS_PER_SOL }));
  await sendAndConfirmTransaction(conn, fund, [payer], { commitment: "confirmed" });

  // (No stand-in USDC is handed to the keepers any more - 20E: a keeper converts the
  // treasury's SOL through the practice exchange, mid-transaction, and holds none.)
  for (let i = 0; i < KEEPERS; i++) {
    log(`register ${names[i]} (1 SOL stake)`);
    await p.keeper.methods.register(new anchor.BN(LAMPORTS_PER_SOL), cold[i].publicKey).accounts({
      authority: hot[i].publicKey, registry: a.keeperRegistry, keeperList: a.keeperList,
      operator: a.keeperOperator(hot[i].publicKey), systemProgram: SystemProgram.programId,
    }).signers([hot[i]]).rpc();
  }
  log(`register ${INDEXER_NAME} (0.5 SOL stake)`);
  await p.indexer.methods.register(new anchor.BN(0.5 * LAMPORTS_PER_SOL), cold[KEEPERS].publicKey).accounts({
    authority: hot[KEEPERS].publicKey, registry: a.indexerRegistry,
    operator: a.indexerOperator(hot[KEEPERS].publicKey), systemProgram: SystemProgram.programId,
  }).signers([hot[KEEPERS]]).rpc();

  log("start Genesis");
  await p.mining.methods.startGenesis().accounts({
    keeper: hot[0].publicKey, keeperOperator: a.keeperOperator(hot[0].publicKey),
    keeperRegistry: a.keeperRegistry, indexerRegistry: a.indexerRegistry, config: a.config,
    genesisMarker: a.genesisMarker, ziranKeeperProgram: p.keeper.programId,
  }).signers([hot[0]]).rpc();

  const summary = {
    rpc: conn.rpcEndpoint, usdcMint: usdc.toBase58(), ziranMint: a.ziranMint.toBase58(),
    keepers: keeperNames().map((n, i) => ({ name: n, signing: hot[i].publicKey.toBase58(), cold: cold[i].publicKey.toBase58() })),
    indexer: { name: INDEXER_NAME, signing: hot[KEEPERS].publicKey.toBase58(), cold: cold[KEEPERS].publicKey.toBase58() },
  };
  fs.writeFileSync(path.join(homeDir(), "setup.json"), JSON.stringify(summary, null, 2));
  // (Keepers find the indexer by the address it records on the chain itself when its
  // daemon starts - 13A. Nothing is written here for them.)
  log(`done - summary in ${path.join(homeDir(), "setup.json")}`);
  return { usdc, hot, cold, names };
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
