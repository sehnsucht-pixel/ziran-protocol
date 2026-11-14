// Sets up Genesis on devnet (121C, run by `deploy/devnet.sh init`): the almanac and the genesis
// record in one transaction, then ZIRAN's token metadata, then reads everything back.
//   npx ts-node -P client/tsconfig.json client/bin/init-devnet.ts <rpc-url> <deployer.json> <idl.json> <start-unix-time> [check]
// Each part is skipped if it's already done, so it can be run again after a failure. With
// `check` it only reads back and reports. A start time of 0 means "as already set up". ZIRAN_DEVNET_TEST=1 (the script's own test on a
// local chain, which has no Token Metadata program) leaves the token metadata out.
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import { CORE_PROGRAM_ID } from "../src";

const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const TOKEN_METADATA = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const ALMANAC_SPACE = 8 + 5_288 * 88;
const WINDOW_SECS = 3 * 3600;
const PRIORITY = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 });

async function main() {
  const [url, keyPath, idlPath, startArg, mode] = process.argv.slice(2);
  if (!url || !keyPath || !idlPath || !startArg) {
    console.error("usage: init-devnet.ts <rpc-url> <deployer.json> <idl.json> <start-unix-time> [check]");
    process.exit(2);
  }
  const testRun = process.env.ZIRAN_DEVNET_TEST === "1";
  const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
  const conn = new Connection(url, "confirmed");
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(deployer), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  const program = new anchor.Program(idl, provider);
  const id = program.programId;
  const pda = (...seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, id)[0];
  const genesis = pda(Buffer.from("genesis"));
  const ziranMint = pda(Buffer.from("ziran_mint"));
  const [programData] = PublicKey.findProgramAddressSync([id.toBuffer()], UPGRADEABLE_LOADER);
  const [metadata] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), TOKEN_METADATA.toBuffer(), ziranMint.toBuffer()], TOKEN_METADATA);
  let start = Number(startArg);
  let problems = 0;
  const say = (ok: boolean, line: string) => { if (!ok) problems++; console.log(`${ok ? "  ok " : "  !! "} ${line}`); };

  if (mode !== "check") {
    // 1. The almanac and the genesis record, together: initialize takes the almanac over.
    if (await conn.getAccountInfo(genesis)) {
      console.log("Genesis is already set up - not again.");
      start = 0;
    } else {
      const almanac = Keypair.generate();
      const ix = await program.methods
        .initialize(new BN(start), 0)
        .accounts({ deployer: deployer.publicKey, almanac: almanac.publicKey, programData } as any)
        .instruction();
      const create = SystemProgram.createAccount({
        fromPubkey: deployer.publicKey,
        newAccountPubkey: almanac.publicKey,
        lamports: await conn.getMinimumBalanceForRentExemption(ALMANAC_SPACE),
        space: ALMANAC_SPACE,
        programId: id,
      });
      const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), PRIORITY, create, ix);
      const sig = await provider.sendAndConfirm(tx, [almanac]);
      console.log(`Genesis set up (almanac ${almanac.publicKey.toBase58()}): ${sig}`);
    }
    // 2. ZIRAN's token metadata, once.
    if (testRun) {
      console.log("Token metadata: left out (a local test chain has no Token Metadata program).");
    } else if (await conn.getAccountInfo(metadata)) {
      console.log("ZIRAN's token metadata is already written - not again.");
    } else {
      const ix = await program.methods
        .writeTokenMetadata()
        .accounts({ payer: deployer.publicKey, metadata, tokenMetadataProgram: TOKEN_METADATA } as any)
        .instruction();
      const sig = await provider.sendAndConfirm(new Transaction().add(PRIORITY, ix));
      console.log(`ZIRAN's token metadata written: ${sig}`);
    }
  }

  // 3. Read back.
  console.log("Reading it back:");
  const g: any = await (program.account as any).genesisRecord.fetchNullable(genesis);
  say(!!g, `the genesis record at ${genesis.toBase58()}`);
  if (g) {
    if (!start) start = g.startTime.toNumber(); // set up before: read back as it is
    say(g.testBuild === false, `production build (testBuild ${g.testBuild})`);
    say(g.windowSecs.toNumber() === WINDOW_SECS, `3-hour windows (${g.windowSecs.toNumber()} s)`);
    say(g.firstCharacter === 0, `starts at the first character (${g.firstCharacter})`);
    say(g.startTime.toNumber() === start, `starts ${new Date(g.startTime.toNumber() * 1000).toISOString()} (asked: ${new Date(start * 1000).toISOString()})`);
    say(g.deployer.equals(deployer.publicKey), `deployed by ${g.deployer.toBase58()}`);
    say(g.ziranMint.equals(ziranMint), `the ZIRAN mint ${ziranMint.toBase58()}`);
    const coll = await conn.getAccountInfo(g.collection);
    say(!!coll && coll.owner.equals(CORE_PROGRAM_ID), `the collection ${g.collection.toBase58()}, held by Metaplex Core`);
    if (coll) {
      // Core's collection: its kind (1 byte), update authority (32), then name and link.
      const d = coll.data;
      const nameLen = d.readUInt32LE(33);
      const name = d.subarray(37, 37 + nameLen).toString("utf8");
      const uriLen = d.readUInt32LE(37 + nameLen);
      const uri = d.subarray(41 + nameLen, 41 + nameLen + uriLen).toString("utf8");
      const want = fs.readFileSync("deploy/nft/collection-uri.txt", "utf8").trim();
      const authority = new PublicKey(d.subarray(1, 33));
      say(name === "Ziran Protocol" && uri === want, `the collection's name "${name}" and link ${uri}`);
      say(authority.equals(pda(Buffer.from("nft_authority"))), `the collection's update authority, the program's (${authority.toBase58()})`);
    }
    const alm = await conn.getAccountInfo(g.almanac);
    say(!!alm && alm.data.length === ALMANAC_SPACE && alm.owner.equals(id), `the almanac ${g.almanac.toBase58()}, ${alm?.data.length ?? 0} bytes`);
    const mint = await conn.getParsedAccountInfo(ziranMint);
    const info: any = (mint.value?.data as any)?.parsed?.info;
    const mintAuthority = pda(Buffer.from("mint_authority")).toBase58();
    say(info?.mintAuthority === mintAuthority && info?.freezeAuthority === null && info?.supply === "0", `ZIRAN: 9 decimals ${info?.decimals === 9 ? "yes" : "NO"}, mint authority the program's (${info?.mintAuthority}), no freeze authority, nothing minted`);
  }
  if (!testRun) {
    const md = await conn.getAccountInfo(metadata);
    say(!!md && md.owner.equals(TOKEN_METADATA), `ZIRAN's token metadata at ${metadata.toBase58()}`);
  }
  if (problems) { console.log(`${problems} thing${problems === 1 ? "" : "s"} not as expected.`); process.exit(1); }
  console.log("All as expected.");
  // Its connection to the node stays open after the last read (a websocket from the sends), so
  // the program wouldn't end by itself through a paid node - the prompt never came back (144c).
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
