// Runs the chores against a chain until stopped (86B):
//   npx ts-node -P client/tsconfig.json client/bin/chores.ts <rpc-url> <keypair.json> <program-id>
//
// All three are needed (120M, O-12): a chore runner signs every few seconds, so its key is a
// key left on all the time. It refuses the Solana command line's own key
// (~/.config/solana/id.json - usually the key that deployed the program) and the program's
// upgrade key; give it a key of its own with a little SOL.
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ChoreRunner, Ziran } from "../src";

const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** The program's upgrade key, or null when it has none (or isn't an upgradeable program). */
export async function upgradeKey(conn: Connection, program: PublicKey): Promise<PublicKey | null> {
  const [data] = PublicKey.findProgramAddressSync([program.toBuffer()], UPGRADEABLE_LOADER);
  const info = await conn.getAccountInfo(data);
  // ProgramData: a 4-byte kind (3), the slot (8), then an optional authority (1 + 32).
  if (!info || info.data.length < 45 || info.data.readUInt32LE(0) !== 3 || info.data[12] !== 1) return null;
  return new PublicKey(info.data.subarray(13, 45));
}

/** Why this key mustn't run the chores, or null. */
export function keyRefusal(keyPath: string, key: PublicKey, upgrade: PublicKey | null, home = os.homedir()): string | null {
  if (path.resolve(keyPath) === path.resolve(home, ".config/solana/id.json"))
    return "that's the Solana command line's own key (~/.config/solana/id.json), usually the one that deployed the program - give the chores a key of their own";
  if (upgrade && upgrade.equals(key)) return "that's the program's upgrade key - give the chores a key of their own";
  return null;
}

async function main() {
  const [url, keyPath, id] = process.argv.slice(2);
  if (!url || !keyPath || !id) {
    console.error("usage: chores.ts <rpc-url> <keypair.json> <program-id>   (all three - 120M)");
    process.exit(2);
  }
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
  const conn = new Connection(url, "confirmed");
  const programId = new PublicKey(id);
  const why = keyRefusal(keyPath, payer.publicKey, await upgradeKey(conn, programId));
  if (why) {
    console.error(`Not running the chores with ${keyPath}: ${why}.`);
    process.exit(2);
  }
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(payer), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
  idl.address = programId.toBase58();
  const z = await new Ziran(new anchor.Program(idl, provider)).load();
  // Takes turns with every other helper (107C, 107H) and settles seats left waiting (107E).
  const r = new ChoreRunner(z, payer, (s) => console.log(new Date().toISOString(), s));
  console.log(`chores running against ${url} with ${payer.publicKey.toBase58()}`);
  r.start();
  process.on("SIGTERM", () => { r.stop(); process.exit(0); });
  process.on("SIGINT", () => { r.stop(); process.exit(0); });
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
