// Sets up Genesis on a fresh local chain (89E): the almanac and the genesis record,
// Genesis starting a minute from now at character `first` (default 0, 道).
//   npx ts-node -P client/tsconfig.json client/bin/init-play.ts [rpc-url] [keypair.json] [first] [delay-secs]
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import { LOCAL_PROGRAM_ID } from "../src";

async function main() {
  const [url = "http://127.0.0.1:8899", keyPath = `${process.env.HOME}/.config/solana/id.json`, firstArg = "0", delayArg = "60"] = process.argv.slice(2);
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
  const conn = new Connection(url, "confirmed");
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(payer), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
  idl.address = LOCAL_PROGRAM_ID.toBase58();
  const program = new anchor.Program(idl, provider);
  const [genesis] = PublicKey.findProgramAddressSync([Buffer.from("genesis")], program.programId);
  if (await conn.getAccountInfo(genesis)) {
    console.log("Genesis is already set up on this chain.");
    return;
  }
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"));
  const almanac = Keypair.generate();
  const space = 8 + 5_288 * 80;
  const now = (await conn.getBlockTime(await conn.getSlot("confirmed")))!;
  const start = now + Number(delayArg);
  const ix = await program.methods
    .initialize(new BN(start), Number(firstArg))
    .accounts({ deployer: payer.publicKey, almanac: almanac.publicKey, programData } as any)
    .instruction();
  const create = SystemProgram.createAccount({
    fromPubkey: payer.publicKey,
    newAccountPubkey: almanac.publicKey,
    lamports: await conn.getMinimumBalanceForRentExemption(space),
    space,
    programId: program.programId,
  });
  await provider.sendAndConfirm(new Transaction().add(create, ix), [almanac]);
  console.log(`Genesis set up: character ${Number(firstArg) + 1} opens in ${delayArg} s.`);
}
main().catch((e) => { console.error(e); process.exit(1); });
