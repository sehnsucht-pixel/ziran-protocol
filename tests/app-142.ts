// 142: the mining key on the site - which state the card shows, the one approval that turns it
// on, which instruction the work sends (the wallet's own or the key's), and the card's words.
// The chain side is tests/ziran/mining-key.ts.
import { assert } from "chai";
import * as fs from "fs";
import { AnchorProvider, Program } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Ziran } from "../client/src";
import { MINING_KEY_LIMIT, MINING_KEY_SAFETY, MINING_LOW_SOL, MINING_SUGGESTED_SOL, miningKeyState } from "../app/src/miningkeystate";

/** A Ziran on an interface file, on a connection that refuses every read: building reads nothing (138E). */
function ziranOn(idlPath: string): Ziran {
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  const conn = new Connection("http://127.0.0.1:1", { fetch: (async () => { throw new Error("no reads"); }) as any });
  const wallet = { publicKey: Keypair.generate().publicKey, signTransaction: async (t: any) => t, signAllTransactions: async (t: any) => t };
  const z = new Ziran(new Program(idl, new AnchorProvider(conn, wallet as any, {})));
  // What load() would read: the almanac and the fixed addresses come from the genesis record.
  (z as any).almanac = Keypair.generate().publicKey;
  (z as any).ring = 64;
  return z;
}
const NEW_IDL = "target/idl/ziran.json";
// The interface the devnet site is built with (vite.config.ts, 121B) - not app/src/generated,
// which the local builds use (found in 144: 142 pointed this test at that one).
const SITE_IDL = "deploy/devnet/ziran.json";
/** The program's interface as built here (the chain tests build it): only if it's the 141 program. */
const built = () => fs.existsSync(NEW_IDL) && JSON.parse(fs.readFileSync(NEW_IDL, "utf8")).instructions.some((i: any) => i.name === "set_mining_key");
const disc = (idl: any, name: string) => Buffer.from(idl.instructions.find((i: any) => i.name === name).discriminator);

describe("the mining key's state for this browser (142F)", () => {
  const w = Keypair.generate().publicKey, mine = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
  it("hidden where the program has none; unknown until read; off; on; another browser's", () => {
    assert.equal(miningKeyState(false, w, mine, mine), "unavailable");
    assert.equal(miningKeyState(true, null, null, mine), "unknown");
    assert.equal(miningKeyState(true, w, undefined, mine), "unknown");
    assert.equal(miningKeyState(true, w, null, mine), "off");
    assert.equal(miningKeyState(true, w, mine, mine), "on");
    assert.equal(miningKeyState(true, w, other, mine), "elsewhere");
    assert.equal(miningKeyState(true, w, other, null), "elsewhere", "this browser forgot its key");
  });
});

describe("the site's interface files (142, 126P)", () => {
  it("the program built here has the mining key; the devnet site shows the card only if its interface file has it", function () {
    if (!built()) this.skip(); // built by the chain tests
    assert.isTrue(ziranOn(NEW_IDL).hasMiningKey);
    // Before the fresh deploy (126P) the devnet file is run 1's program, without it; after,
    // the new one's, with it - the card follows the file either way.
    const devnet = JSON.parse(fs.readFileSync(SITE_IDL, "utf8"));
    const has = devnet.instructions.some((i: any) => i.name === "set_mining_key");
    assert.equal(ziranOn(SITE_IDL).hasMiningKey, has);
  });
});

describe("the work's instructions: the wallet's own, or the key's for it (142B)", function () {
  before(function () { if (!built()) this.skip(); });
  const idl = () => JSON.parse(fs.readFileSync(NEW_IDL, "utf8"));
  const holder = Keypair.generate().publicKey, key = Keypair.generate().publicKey;
  const nonce = new Uint8Array(16), digest = new Uint8Array(16);

  it("a ticket", async () => {
    const z = ziranOn(NEW_IDL);
    const own = await z.ticketIxFor(holder, holder, 100, 0, nonce, digest);
    const byKey = await z.ticketIxFor(key, holder, 100, 0, nonce, digest);
    assert.deepEqual(own.data.subarray(0, 8), disc(idl(), "submit_ticket"));
    assert.deepEqual(byKey.data.subarray(0, 8), disc(idl(), "submit_ticket_by_key"));
    assert.isTrue(byKey.keys.find((k) => k.pubkey.equals(key))!.isSigner, "the key signs");
    assert.isFalse(byKey.keys.some((k) => k.pubkey.equals(holder) && k.isSigner), "the holder doesn't");
    assert.isTrue(byKey.keys.some((k) => k.pubkey.equals(z.miningKeyAddress(holder))), "the holder's record named");
  });
  it("a win and a seat's proofs", async () => {
    const z = ziranOn(NEW_IDL);
    const t = Keypair.generate().publicKey;
    assert.deepEqual((await z.mintIxFor(holder, holder, 100, 0, 1, t)).data.subarray(0, 8), disc(idl(), "mint_nft"));
    assert.deepEqual((await z.mintIxFor(key, holder, 100, 0, 1, t)).data.subarray(0, 8), disc(idl(), "mint_nft_by_key"));
    assert.deepEqual((await z.proofsIxFor(holder, holder, 100, 1, [1n])).data.subarray(0, 8), disc(idl(), "submit_proofs"));
    assert.deepEqual((await z.proofsIxFor(key, holder, 100, 1, [1n])).data.subarray(0, 8), disc(idl(), "submit_proofs_by_key"));
  });
  it("turning it on is one transaction: named, the ZIRAN account opened if it isn't, SOL on the key (142A)", async () => {
    const z = ziranOn(NEW_IDL);
    const ixs = await Promise.all(z.miningKeyOnIxs(holder, key, 50_000_000));
    assert.equal(ixs.length, 3);
    assert.deepEqual(ixs[0].data.subarray(0, 8), disc(idl(), "set_mining_key"));
    assert.isTrue(ixs[1].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
    assert.equal(ixs[1].data[0], 1, "the idempotent create: no refusal when it's there already");
    assert.isTrue(ixs[1].keys[1].pubkey.equals(z.ziranAccount(holder)));
    assert.isTrue(ixs[2].programId.equals(SystemProgram.programId));
    assert.equal(Number(Buffer.from(ixs[2].data).readBigUInt64LE(4)), 50_000_000);
    assert.lengthOf(await Promise.all(z.miningKeyOnIxs(holder, key, 0)), 2, "nothing put on: no transfer");
  });
});

describe("the card's words (142C, 142D, 142G)", () => {
  it("what the key can't do, and that it needs an open tab", () => {
    assert.include(MINING_KEY_SAFETY, "can't move, sell or burn your NFTs");
    assert.include(MINING_KEY_SAFETY, "spend only the SOL on it");
    assert.include(MINING_KEY_LIMIT, "only while a tab with this site is open");
  });
  it("0.05 SOL suggested, low under 0.01", () => {
    assert.equal(MINING_SUGGESTED_SOL, 0.05);
    assert.equal(MINING_LOW_SOL, 0.01);
  });
});

void PublicKey;
