// Runs the chores against a chain until stopped (86B):
//   npx ts-node -P client/tsconfig.json client/bin/chores.ts [rpc-url] [keypair.json] [program-id]
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { ChoreRunner, LOCAL_PROGRAM_ID, Ziran } from "../src";

async function main() {
  const [url = "http://127.0.0.1:8899", keyPath = `${process.env.HOME}/.config/solana/id.json`, id] = process.argv.slice(2);
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
  const conn = new Connection(url, "confirmed");
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(payer), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
  if (id) idl.address = new PublicKey(id).toBase58();
  else idl.address = LOCAL_PROGRAM_ID.toBase58();
  const z = await new Ziran(new anchor.Program(idl, provider)).load();
  // Takes turns with every other helper (107C, 107H) and settles seats left waiting (107E).
  const r = new ChoreRunner(z, payer, (s) => console.log(new Date().toISOString(), s));
  console.log(`chores running against ${url}`);
  r.start();
  process.on("SIGTERM", () => { r.stop(); process.exit(0); });
  process.on("SIGINT", () => { r.stop(); process.exit(0); });
}
main().catch((e) => { console.error(e); process.exit(1); });
