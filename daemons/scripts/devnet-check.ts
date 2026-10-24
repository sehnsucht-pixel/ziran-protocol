// The devnet deploy's checks (41E, 41F), run from the dev's laptop by deploy/devnet-deploy.sh.
// `pre` and `post` spend nothing and sign nothing; `metadata` signs one transaction.
//
//   pre   - the node is devnet (by its first block's hash), the seven program key files
//           are the addresses in the code, the deploying wallet's balance, and how old
//           Pyth's SOL/USD price is on this cluster.
//   post  - after the deploy and the one-time setup: each program is there with the
//           deploying wallet as its upgrade key; the genesis record says production timing
//           and "not a mainnet build"; writes deploy/devnet/deployment.json.
//   metadata - once: writes ZIRAN's token metadata (43A) with the deploying wallet paying
//           the rent, then reads it back: name, ticker, link and locked.
//
// Environment: ZIRAN_RPC (the devnet node), ZIRAN_KEYS (the folder of program key files),
// ZIRAN_DEPLOYER (the deploying wallet's key file), ZIRAN_HASHES (post: the build's hashes).

import { Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { connect, loadKeypair, pdas, rpcUrl } from "../src/chain";
import { PUBLIC_CLUSTERS } from "../src/relay";

/** The seven programs, by the name their key files and builds carry. */
export const PROGRAMS = ["ziran_mining", "ziran_keeper", "ziran_indexer", "ziran_treasury", "ziran_amm", "ziran_governance", "ziran_practice_exchange"] as const;

/** Pyth's sponsored SOL/USD price account (the same address on every cluster: it is derived
 *  from Pyth's programs, which have the same addresses on mainnet and devnet). */
export const SOL_USD_PRICE_ACCOUNT = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** A Pyth `PriceUpdateV2`'s price and when it was published (ziran-treasury's pyth.rs has the
 *  layout): 8-byte discriminator, write authority (32), verification level (1 byte, plus one
 *  more for "partial"), feed id (32), price i64, conf u64, exponent i32, publish time i64. */
export function readPythPrice(data: Buffer): { price: bigint; exponent: number; publishTime: number } {
  let o = 8 + 32;
  const level = data.readUInt8(o);
  o += level === 0 ? 2 : 1;
  o += 32; // feed id
  const price = data.readBigInt64LE(o);
  o += 8 + 8; // price, conf
  const exponent = data.readInt32LE(o);
  o += 4;
  return { price, exponent, publishTime: Number(data.readBigInt64LE(o)) };
}

/** Who may upgrade a deployed program: its ProgramData account holds the key (or none). */
export function upgradeAuthorityOf(programData: Buffer): string | null {
  // enum tag 3 (ProgramData) u32, deployment slot u64, Option<Pubkey>.
  if (programData.readUInt32LE(0) !== 3) throw new Error("not a ProgramData account");
  return programData.readUInt8(12) === 1 ? new PublicKey(programData.subarray(13, 45)).toBase58() : null;
}

/** The addresses the code holds for each program (its interface file). */
export function codeAddresses(idlDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PROGRAMS) out[p] = JSON.parse(fs.readFileSync(path.join(idlDir, `${p}.json`), "utf8")).address;
  return out;
}

const say = (s: string) => console.log(s);
const idlDir = path.join(__dirname, "..", "idl");

async function cluster(conn: Connection): Promise<string> {
  const hash = await conn.getGenesisHash();
  return PUBLIC_CLUSTERS[hash] ?? `a practice chain (${hash})`;
}

/** A duration in words: "45 s", "3 min 20 s", "2.5 h". */
export function ageWords(secs: number): string {
  if (secs < 60) return `${secs} s`;
  if (secs < 3600) return `${Math.floor(secs / 60)} min ${secs % 60} s`;
  return `${(secs / 3600).toFixed(1)} h`;
}

async function pythAge(conn: Connection): Promise<string> {
  const info = await conn.getAccountInfo(SOL_USD_PRICE_ACCOUNT, "confirmed");
  if (!info) return "MISSING: there is no Pyth SOL/USD price account on this cluster";
  const { price, exponent, publishTime } = readPythPrice(info.data);
  // Measured against the chain's clock, as ziran-treasury does - not this machine's.
  const chainNow = (await conn.getBlockTime(await conn.getSlot("confirmed"))) ?? Math.floor(Date.now() / 1000);
  const age = chainNow - publishTime;
  const usd = Number(price) * 10 ** exponent;
  return age <= 60
    ? `fresh: $${usd.toFixed(2)}, published ${ageWords(age)} before the chain's latest block`
    : `older than the treasury's 60 s limit: $${usd.toFixed(2)}, published ${ageWords(age)} before the chain's latest block - conversions to USDC, the ZIRAN/USDC opening and stake refreshes are refused until a fresher price lands`;
}

async function pre(): Promise<number> {
  const conn = new Connection(rpcUrl(), "confirmed");
  let failed = 0;
  const bad = (s: string) => { say(`  FAIL  ${s}`); failed++; };
  const c = await cluster(conn);
  if (c === "devnet") say("  ok    the node is devnet");
  else bad(`the node is ${c}, not devnet - this script only deploys to devnet`);

  const keys = process.env.ZIRAN_KEYS ?? "";
  const want = codeAddresses(idlDir);
  for (const p of PROGRAMS) {
    const f = path.join(keys, `${p}-keypair.json`);
    if (!fs.existsSync(f)) { bad(`${p}: no key file at ${f}`); continue; }
    const have = loadKeypair(f).publicKey.toBase58();
    if (have === want[p]) say(`  ok    ${p}: key file matches the code (${have})`);
    else bad(`${p}: the key file is ${have} but the code says ${want[p]}`);
  }

  const dep = process.env.ZIRAN_DEPLOYER ?? "";
  if (!fs.existsSync(dep)) bad(`no deploying wallet at ${dep}`);
  else {
    const me = loadKeypair(dep).publicKey;
    const sol = (await conn.getBalance(me, "confirmed")) / 1e9;
    say(`  info  deploying wallet ${me.toBase58()} holds ${sol.toFixed(3)} SOL`);
  }
  say(`  info  Pyth SOL/USD on this cluster: ${await pythAge(conn)}`);
  return failed;
}

async function post(): Promise<number> {
  const { conn, programs } = connect(Keypair.generate());
  let failed = 0;
  const bad = (s: string) => { say(`  FAIL  ${s}`); failed++; };
  if ((await cluster(conn)) !== "devnet") { bad("the node isn't devnet"); return failed; }
  const deployer = loadKeypair(process.env.ZIRAN_DEPLOYER ?? "").publicKey.toBase58();
  const hashes: Record<string, string> = {};
  if (process.env.ZIRAN_HASHES && fs.existsSync(process.env.ZIRAN_HASHES)) {
    for (const line of fs.readFileSync(process.env.ZIRAN_HASHES, "utf8").split("\n")) {
      const [name, hash] = line.trim().split(/\s+/);
      if (name && hash) hashes[name] = hash;
    }
  }
  const want = codeAddresses(idlDir);
  const deployed: Record<string, { address: string; upgradeAuthority: string | null; hash: string | null }> = {};
  for (const p of PROGRAMS) {
    const id = new PublicKey(want[p]);
    const [pd] = PublicKey.findProgramAddressSync([id.toBuffer()], UPGRADEABLE_LOADER);
    const info = await conn.getAccountInfo(pd, "confirmed");
    if (!info) { bad(`${p}: not deployed at ${want[p]}`); continue; }
    const auth = upgradeAuthorityOf(info.data);
    if (auth === deployer) say(`  ok    ${p}: deployed, upgradeable by the deploying wallet`);
    else bad(`${p}: upgrade key is ${auth ?? "none"}, expected the deploying wallet ${deployer}`);
    deployed[p] = { address: want[p], upgradeAuthority: auth, hash: hashes[p] ?? null };
  }

  const a = pdas(programs);
  const g: any = await programs.mining.account.genesisRecord.fetchNullable(a.genesis);
  if (!g) bad("no genesis record - the one-time setup didn't run");
  else {
    const window = Number(g.windowDurationSecs), countdown = Number(g.genesisCountdownSecs);
    if (window === 3 * 3600 && countdown === 24 * 3600) say("  ok    genesis record: production timing (3-hour windows, 24-hour countdown)");
    else bad(`genesis record: ${window} s windows and a ${countdown} s countdown - not production timing`);
    if (g.testTimingBuild) say("  ok    genesis record: says it isn't a mainnet build");
    else bad("genesis record: says it IS a mainnet build - this is not the devnet build");
    const step = `${g.accelerationCostStepNumerator}/${g.accelerationCostStepDenominator}`;
    say(`  info  accelerations: ${Number(g.accelerationBaseCostLamports) / 1e9} SOL, x${step}, at most ${g.maxAccelerations}`);
    // 49B: the attempt cap is on record (version 2 of the record's layout).
    if (Number(g.version) >= 2 && Number(g.maxAttemptsPerWindow) === 50) say("  ok    genesis record: a wallet's first 50 transactions in a window count (49B)");
    else bad(`genesis record: version ${g.version}, cap ${g.maxAttemptsPerWindow ?? "none"} - not the build with the attempt cap`);
  }
  say(`  info  Pyth SOL/USD on this cluster: ${await pythAge(conn)}`);

  const record = {
    cluster: "devnet",
    recordedAt: new Date().toISOString(),
    code: process.env.ZIRAN_CODE ?? null,
    deployingWallet: deployer,
    build: "solana-verify build -- --features devnet",
    programs: deployed,
  };
  const out = path.join(__dirname, "..", "..", "deploy", "devnet", "deployment.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  say(`  info  recorded in deploy/devnet/deployment.json`);
  return failed;
}

/** Metaplex Token Metadata (the same address on every cluster). */
export const TOKEN_METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

/** A Metaplex metadata account's name, ticker, link and whether it can still change. */
export function readTokenMetadata(d: Buffer): { updateAuthority: string; mint: string; name: string; symbol: string; uri: string; mutable: boolean } {
  const str = (o: number): [string, number] => {
    const n = d.readUInt32LE(o);
    return [d.subarray(o + 4, o + 4 + n).toString("utf8").replace(/\0+$/, ""), o + 4 + n];
  };
  let o = 65;
  let name: string, symbol: string, uri: string;
  [name, o] = str(o);
  [symbol, o] = str(o);
  [uri, o] = str(o);
  o += 2; // seller fee
  if (d.readUInt8(o) === 1) o += 4 + d.readUInt32LE(o + 1) * 34; // creators (none are written)
  o += 1;
  o += 1; // primary sale happened
  return {
    updateAuthority: new PublicKey(d.subarray(1, 33)).toBase58(),
    mint: new PublicKey(d.subarray(33, 65)).toBase58(),
    name, symbol, uri,
    mutable: d.readUInt8(o) === 1,
  };
}

async function metadata(): Promise<number> {
  const payer = loadKeypair(process.env.ZIRAN_DEPLOYER ?? "");
  const { conn, programs } = connect(payer);
  let failed = 0;
  const bad = (s: string) => { say(`  FAIL  ${s}`); failed++; };
  if ((await cluster(conn)) !== "devnet") { bad("the node isn't devnet"); return failed; }
  const a = pdas(programs);
  const [mintAuthority] = PublicKey.findProgramAddressSync([Buffer.from("mint_authority")], programs.mining.programId);
  const [account] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), TOKEN_METADATA_PROGRAM.toBuffer(), a.ziranMint.toBuffer()], TOKEN_METADATA_PROGRAM);
  const want = fs.readFileSync(path.join(__dirname, "..", "..", "deploy", "token", "metadata-uri.txt"), "utf8").trim();
  if (await conn.getAccountInfo(account, "confirmed")) say("  info  ZIRAN's metadata was already written - reading it back");
  else {
    const sig = await programs.mining.methods.writeTokenMetadata().accounts({
      payer: payer.publicKey, config: a.config, ziranMint: a.ziranMint, mintAuthority, metadata: account,
      tokenMetadataProgram: TOKEN_METADATA_PROGRAM, systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
    } as any).rpc();
    say(`  ok    written: ${sig}`);
  }
  const info = await conn.getAccountInfo(account, "confirmed");
  if (!info) { bad("no metadata account"); return failed; }
  const m = readTokenMetadata(info.data);
  if (m.name === "Ziran Protocol" && m.symbol === "ZIRAN") say(`  ok    name "${m.name}", ticker "${m.symbol}"`);
  else bad(`name "${m.name}", ticker "${m.symbol}"`);
  if (m.uri === want) say(`  ok    link ${m.uri}`);
  else bad(`the link is ${m.uri}, not the committed ${want}`);
  if (m.mint === a.ziranMint.toBase58()) say("  ok    for the ZIRAN mint");
  else bad("for another mint");
  if (!m.mutable) say("  ok    locked: nothing can change it");
  else bad("it can still be changed");
  say(`  info  see it: https://explorer.solana.com/address/${a.ziranMint.toBase58()}?cluster=devnet`);
  return failed;
}

if (require.main === module) {
  const mode = process.argv[2];
  (mode === "pre" ? pre() : mode === "post" ? post() : mode === "metadata" ? metadata() : Promise.reject(new Error("usage: devnet-check.ts pre|post|metadata"))).then(
    (failed) => {
      say(failed ? `${failed} check(s) FAILED` : "all checks passed");
      process.exit(failed ? 1 : 0);
    },
    (e) => {
      console.error(String(e?.message ?? e));
      process.exit(1);
    }
  );
}
