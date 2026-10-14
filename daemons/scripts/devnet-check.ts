// The devnet deploy's checks (41E, 41F), run from the dev's laptop by deploy/devnet-deploy.sh.
// Nothing here spends SOL or signs anything.
//
//   pre   - the node is devnet (by its first block's hash), the seven program key files
//           are the addresses in the code, the deploying wallet's balance, and how old
//           Pyth's SOL/USD price is on this cluster.
//   post  - after the deploy and the one-time setup: each program is there with the
//           deploying wallet as its upgrade key; the genesis record says production timing
//           and "not a mainnet build"; writes deploy/devnet/deployment.json.
//
// Environment: TAO_RPC (the devnet node), TAO_KEYS (the folder of program key files),
// TAO_DEPLOYER (the deploying wallet's key file), TAO_HASHES (post: the build's hashes).

import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { connect, loadKeypair, pdas, rpcUrl } from "../src/chain";
import { PUBLIC_CLUSTERS } from "../src/relay";

/** The seven programs, by the name their key files and builds carry. */
export const PROGRAMS = ["tao_mining", "tao_keeper", "tao_indexer", "tao_treasury", "tao_amm", "tao_governance", "tao_practice_exchange"] as const;

/** Pyth's sponsored SOL/USD price account (the same address on every cluster: it is derived
 *  from Pyth's programs, which have the same addresses on mainnet and devnet). */
export const SOL_USD_PRICE_ACCOUNT = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** A Pyth `PriceUpdateV2`'s price and when it was published (tao-treasury's pyth.rs has the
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

async function pythAge(conn: Connection): Promise<string> {
  const info = await conn.getAccountInfo(SOL_USD_PRICE_ACCOUNT, "confirmed");
  if (!info) return "MISSING: there is no Pyth SOL/USD price account on this cluster";
  const { price, exponent, publishTime } = readPythPrice(info.data);
  const age = Math.floor(Date.now() / 1000) - publishTime;
  const usd = Number(price) * 10 ** exponent;
  return age <= 60
    ? `fresh: $${usd.toFixed(2)}, published ${age} s ago`
    : `STALE: $${usd.toFixed(2)}, published ${(age / 3600).toFixed(1)} hours ago - conversions to USDC, the ZIRAN/USDC opening and stake refreshes will be refused until it's fresh`;
}

async function pre(): Promise<number> {
  const conn = new Connection(rpcUrl(), "confirmed");
  let failed = 0;
  const bad = (s: string) => { say(`  FAIL  ${s}`); failed++; };
  const c = await cluster(conn);
  if (c === "devnet") say("  ok    the node is devnet");
  else bad(`the node is ${c}, not devnet - this script only deploys to devnet`);

  const keys = process.env.TAO_KEYS ?? "";
  const want = codeAddresses(idlDir);
  for (const p of PROGRAMS) {
    const f = path.join(keys, `${p}-keypair.json`);
    if (!fs.existsSync(f)) { bad(`${p}: no key file at ${f}`); continue; }
    const have = loadKeypair(f).publicKey.toBase58();
    if (have === want[p]) say(`  ok    ${p}: key file matches the code (${have})`);
    else bad(`${p}: the key file is ${have} but the code says ${want[p]}`);
  }

  const dep = process.env.TAO_DEPLOYER ?? "";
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
  const deployer = loadKeypair(process.env.TAO_DEPLOYER ?? "").publicKey.toBase58();
  const hashes: Record<string, string> = {};
  if (process.env.TAO_HASHES && fs.existsSync(process.env.TAO_HASHES)) {
    for (const line of fs.readFileSync(process.env.TAO_HASHES, "utf8").split("\n")) {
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
  }
  say(`  info  Pyth SOL/USD on this cluster: ${await pythAge(conn)}`);

  const record = {
    cluster: "devnet",
    recordedAt: new Date().toISOString(),
    code: process.env.TAO_CODE ?? null,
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

if (require.main === module) {
  const mode = process.argv[2];
  (mode === "pre" ? pre() : mode === "post" ? post() : Promise.reject(new Error("usage: devnet-check.ts pre|post"))).then(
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
