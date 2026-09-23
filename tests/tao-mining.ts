// Integration tests for tao-mining, run against solana-test-validator via
// `anchor test` (see docs/WALKTHROUGHS.md).
//
// Covers the win/loss engine end to end, the way it will run for real:
//   initialize -> register_keeper (x3, dev-only stub) -> bless_wallet ->
//   open_window -> the blessed wallet sends an ORDINARY transaction (passive
//   mining, ARCHITECTURE.md §1.2 - there is no mine() instruction) ->
//   submit_fact (2 of 3 keepers, reaching 2/3 consensus) ->
//   wait out RESOLUTION_DELAY_SLOTS -> resolve_outcome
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

// Must match programs/tao-mining/src/constants.rs.
const RESOLUTION_DELAY_SLOTS = 32;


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

  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    program.programId
  );

  // Shared across tests: the keeper set and the blessed wallet that mines.
  const keepers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const wallet = Keypair.generate();

  it("initializes the protocol", async () => {
    await program.methods
      .initialize()
      .accounts({
        payer: provider.wallet.publicKey,
        config: configPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const config = await program.account.protocolConfig.fetch(configPda);
    assert.equal(config.charactersRevealed, 0);
    assert.equal(config.blessedWalletCount, 0);
  });

  it("registers keepers (dev-only stub) and blesses a wallet", async () => {
    for (const k of keepers) {
      await program.methods
        .registerKeeper()
        .accounts({
          payer: provider.wallet.publicKey,
          config: configPda,
          keeper: k.publicKey,
        })
        .rpc();
    }

    const [blessingPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("blessing"), wallet.publicKey.toBuffer()],
      program.programId
    );

    await program.methods
      .blessWallet()
      .accounts({
        payer: provider.wallet.publicKey,
        wallet: wallet.publicKey,
        config: configPda,
        blessingRecord: blessingPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const record = await program.account.blessingRecord.fetch(blessingPda);
    assert.ok(record.wallet.equals(wallet.publicKey));

    const config = await program.account.protocolConfig.fetch(configPda);
    assert.equal(config.keepers.length, 3);
    assert.equal(config.blessedWalletCount, 1);
  });

  it("win/loss engine: open_window -> passive tx -> submit_fact -> resolve_outcome", async () => {
    // --- open_window -----------------------------------------------------------
    const cfgBefore = await program.account.protocolConfig.fetch(configPda);
    const windowIndex = new BN(cfgBefore.nextWindowIndex.toString());
    const [windowPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("window"), u64Le(windowIndex)],
      program.programId
    );

    await program.methods
      .openWindow()
      .accounts({
        payer: provider.wallet.publicKey,
        config: configPda,
        window: windowPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const win = await program.account.miningWindow.fetch(windowPda);
    assert.equal(win.windowIndex.toString(), windowIndex.toString());
    assert.equal(win.targetCharacterIndex, cfgBefore.charactersRevealed);

    // --- the blessed wallet transacts normally (passive mining) ----------------
    // A plain 1-lamport transfer to itself. Nothing TAO-specific is called.
    const airdrop = await conn.requestAirdrop(wallet.publicKey, LAMPORTS_PER_SOL);
    const bh = await conn.getLatestBlockhash();
    await conn.confirmTransaction({ signature: airdrop, ...bh }, "confirmed");

    const minedSig = await sendAndConfirmTransaction(
      conn,
      new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: wallet.publicKey,
          toPubkey: wallet.publicKey,
          lamports: 1,
        })
      ),
      [wallet],
      { commitment: "confirmed" }
    );
    const minedTx = await conn.getTransaction(minedSig, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    assert.ok(minedTx, "mining transaction not found");
    const landingSlot = minedTx!.slot;

    // What an indexer observes and keepers attest to: (wallet, signature, slot).
    const sigBytes = Buffer.from(anchor.utils.bytes.bs58.decode(minedSig));
    assert.equal(sigBytes.length, 64);
    const factSeed = sha256(sigBytes);
    const [factPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("fact"), u64Le(windowIndex), factSeed],
      program.programId
    );

    const submitFact = (keeper: Keypair, seed: Buffer = factSeed) =>
      program.methods
        .submitFact(
          windowIndex,
          wallet.publicKey,
          Array.from(sigBytes),
          new BN(landingSlot),
          Array.from(seed)
        )
        .accounts({
          payer: provider.wallet.publicKey,
          keeper: keeper.publicKey,
          config: configPda,
          window: windowPda,
          fact: PublicKey.findProgramAddressSync(
            [Buffer.from("fact"), u64Le(windowIndex), seed],
            program.programId
          )[0],
          systemProgram: SystemProgram.programId,
        })
        .signers([keeper])
        .rpc();
    const resolve = () =>
      program.methods.resolveOutcome().accounts({ fact: factPda }).rpc();

    // A fact_seed that isn't sha256(signature) is rejected on-chain, even when the
    // fact address is consistently derived from that bogus seed.
    await expectAnchorError(
      () => submitFact(keepers[0], Buffer.alloc(32, 7)),
      "InvalidFactSeed"
    );
    // A non-keeper can't vote.
    await expectAnchorError(() => submitFact(Keypair.generate()), "NotAKeeper");

    // --- keeper consensus: 1 of 3 is not enough ---------------------------------
    await submitFact(keepers[0]);
    let fact = await program.account.miningFact.fetch(factPda);
    assert.isTrue(fact.initialized);
    assert.isFalse(fact.consensusFinalized);
    assert.equal(fact.votes.length, 1);
    assert.equal(fact.landingSlot.toNumber(), landingSlot);
    await expectAnchorError(() => submitFact(keepers[0]), "DuplicateVote");
    await expectAnchorError(resolve, "ConsensusNotReached");

    // --- 2 of 3 reaches 2/3 consensus -------------------------------------------
    await submitFact(keepers[1]);
    fact = await program.account.miningFact.fetch(factPda);
    assert.isTrue(fact.consensusFinalized);
    assert.equal(fact.votes.length, 2);
    assert.equal(fact.targetCharacterIndex, win.targetCharacterIndex);

    // --- outcome can't be resolved before the future slot exists ----------------
    const targetSlot = landingSlot + RESOLUTION_DELAY_SLOTS;
    if ((await conn.getSlot("processed")) < targetSlot - 2) {
      await expectAnchorError(resolve, "ResolutionNotYetDue");
    }

    // --- wait out the delay, then anyone may resolve ------------------------------
    await waitForSlotAbove(conn, targetSlot);
    await resolve();

    fact = await program.account.miningFact.fetch(factPda);
    assert.isTrue(fact.outcomeResolved);

    // --- independently re-derive the outcome off-chain ----------------------------
    const futureHash = await readSlotHash(conn, targetSlot);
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
});
