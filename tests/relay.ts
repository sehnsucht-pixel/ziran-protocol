// The practice wallet's way to the chain (step 6b-ii-a): what the results server passes on
// and what it refuses (daemons/src/relay.ts), and what the browser builds and signs
// (app/src/tx.ts, app/src/wallet.ts). No chain: the end-to-end check
// (daemons/scripts/e2e.ts) sends the same transaction through the real route.

import * as anchor from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { appModule } from "../daemons/src/appcode";
import { IDL_DIR, connect, pdas } from "../daemons/src/chain";
import {
  FAUCET_CAP_LAMPORTS, FAUCET_LAMPORTS, Limiter, MAX_TX_BYTES, PUBLIC_CLUSTERS, actionsFrom, checkTransaction, faucetDecision,
  isPracticeChain, plainRefusal, sameOrigin,
} from "../daemons/src/relay";

// The app's own code, as the browser runs it (app/src/tx.ts, app/src/wallet.ts).
const { BLESSING_RECORD_DEPOSIT, BLESS_WALLET, TOKEN_ACCOUNT_DEPOSIT, blessInstruction, taoAccountOf, transactionOf } = appModule("tx");
const { backupText, createPracticeWallet, keyFromText, keyToText, practiceAddress, removePracticeWallet, restorePracticeWallet, signWithPracticeWallet } = appModule("wallet");

const idl = (name: string) => JSON.parse(fs.readFileSync(path.join(IDL_DIR, `${name}.json`), "utf8"));
const mining = idl("tao_mining");
const programs = { mining: mining.address as string, treasury: idl("tao_treasury").address as string, amm: idl("tao_amm").address as string };
const actions = actionsFrom({ mining });
const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"; // any 32 bytes; nothing is sent

/** A blessing transaction as the app builds it, signed by `kp`. */
function blessing(kp: Keypair, window = 3): Transaction {
  const tx = transactionOf(blessInstruction(programs, new PublicKey(kp.publicKey.toBase58()), window), new PublicKey(kp.publicKey.toBase58()), BLOCKHASH);
  tx.sign(kp);
  return tx;
}
const raw = (tx: Transaction) => Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
const why = (b: Buffer) => {
  const c = checkTransaction(b, actions);
  return c.ok ? "PASSED ON" : c.why;
};

describe("the practice wallet's route: what is passed on and what is refused", () => {
  it("the app builds the blessing exactly as the program's interface file describes it", async () => {
    const wallet = Keypair.generate().publicKey;
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    const want = await p.mining.methods.blessWallet().accounts({
      wallet, config: a.config, window: a.window(7), blessingRecord: a.blessing(wallet), pendingSol: a.pendingSol, taoMint: a.taoMint,
      walletTao: a.taoAccountOf(wallet), tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
    const got = blessInstruction(programs, new PublicKey(wallet.toBase58()), 7);
    assert.equal(got.programId.toBase58(), want.programId.toBase58());
    assert.deepEqual([...got.data], [...want.data]);
    assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    assert.deepEqual(BLESS_WALLET, mining.instructions.find((i: any) => i.name === "bless_wallet").discriminator);
    assert.equal(taoAccountOf(new PublicKey(wallet.toBase58()), new PublicKey(a.taoMint.toBase58())).toBase58(), a.taoAccountOf(wallet).toBase58());
    // Solana's deposits, as the app states them before signing: 6,960 lamports a byte, 128 bytes of overhead.
    assert.equal(BLESSING_RECORD_DEPOSIT, 1_461_600);
    assert.equal(TOKEN_ACCOUNT_DEPOSIT, 2_039_280);
  });

  it("passes on a blessing signed by its own wallet - and only the actions built so far", () => {
    const kp = Keypair.generate();
    const c = checkTransaction(raw(blessing(kp)), actions);
    assert.deepEqual(c.ok && [c.wallet, c.action], [kp.publicKey.toBase58(), "bless"]);
    assert.deepEqual(actions.map((x) => x.name), ["bless"]);
    // The fee and computing-allowance settings may come along.
    const withBudget = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), blessInstruction(programs, new PublicKey(kp.publicKey.toBase58()), 3));
    withBudget.sign(kp);
    assert.equal(why(raw(withBudget)), "PASSED ON");
  });

  it("refuses anything unsigned, signed wrongly, or signed by more than one wallet", () => {
    const kp = Keypair.generate();
    assert.equal(why(Buffer.alloc(0)), "nothing was sent");
    assert.equal(why(Buffer.from("not a transaction at all")), "only transactions signed by one wallet are passed on");
    assert.equal(why(Buffer.concat([Buffer.from([1]), Buffer.alloc(200, 7)])), "that isn't a transaction");
    // Built but never signed: the signature is 64 zero bytes.
    const unsigned = transactionOf(blessInstruction(programs, new PublicKey(kp.publicKey.toBase58()), 3), new PublicKey(kp.publicKey.toBase58()), BLOCKHASH);
    assert.equal(why(raw(unsigned)), "the transaction isn't signed");
    // Signed, then changed on the way (one byte of the message).
    const changed = raw(blessing(kp));
    changed[changed.length - 1] ^= 1;
    assert.equal(why(changed), "the signature doesn't match the transaction");
    // Signed by someone else's key: a signature for another wallet's transaction.
    const forged = raw(blessing(kp));
    raw(blessing(Keypair.generate())).copy(forged, 1, 1, 65);
    assert.equal(why(forged), "the signature doesn't match the transaction");
    // Two signers.
    const other = Keypair.generate();
    const two = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH })
      .add(blessInstruction(programs, new PublicKey(kp.publicKey.toBase58()), 3), SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: kp.publicKey, lamports: 1 }));
    two.sign(kp, other);
    assert.equal(why(raw(two)), "only transactions signed by one wallet are passed on");
    // Bytes riding along after a good transaction.
    assert.equal(why(Buffer.concat([raw(blessing(kp)), Buffer.from([0, 1, 2])])), "that isn't a transaction");
    assert.equal(why(Buffer.alloc(MAX_TX_BYTES + 1, 1)), "that is larger than a transaction can be");
  });

  it("refuses everything that isn't one listed action for the signing wallet", () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const signed = (...ixs: any[]) => {
      const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(...ixs);
      tx.sign(kp);
      return raw(tx);
    };
    const notYet = "it does something this page can't do yet - only the actions built so far are passed on";
    // A plain SOL transfer, correctly signed: not on the list.
    assert.equal(why(signed(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5 }))), notYet);
    // A blessing with a transfer riding along.
    assert.equal(why(signed(blessInstruction(programs, me, 3), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5 }))), notYet);
    // Another instruction of the same program (acceleration isn't built yet).
    const accelerate = blessInstruction(programs, me, 3);
    accelerate.data = Buffer.from(mining.instructions.find((i: any) => i.name === "accelerate").discriminator);
    assert.equal(why(signed(accelerate)), notYet);
    // The right instruction sent to another program.
    const elsewhere = blessInstruction({ ...programs, mining: programs.amm }, me, 3);
    assert.equal(why(signed(elsewhere)), notYet);
    assert.equal(why(signed(blessInstruction(programs, me, 3), blessInstruction(programs, me, 4))), "one action at a time");
    assert.equal(why(signed(ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 }))), "the transaction does nothing");
    // A blessing whose wallet isn't the signer (the chain would refuse it too).
    const forOther = blessInstruction(programs, new PublicKey(Keypair.generate().publicKey.toBase58()), 3);
    forOther.keys[0].isSigner = false;
    assert.equal(why(signed(forOther)), "the action isn't for the wallet that signed it");
    // The newer transaction format.
    const v0 = new VersionedTransaction(new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: BLOCKHASH, instructions: [blessInstruction(programs, me, 3)] }).compileToV0Message());
    v0.sign([kp]);
    assert.equal(why(Buffer.from(v0.serialize())), "only ordinary (legacy) transactions are passed on");
  });

  it("opens only on a practice chain, and only to its own page", () => {
    for (const hash of Object.keys(PUBLIC_CLUSTERS)) assert.isFalse(isPracticeChain(hash), PUBLIC_CLUSTERS[hash]);
    assert.isFalse(isPracticeChain(null), "not known yet counts as not a practice chain");
    assert.isTrue(isPracticeChain("9aE8vqbQmJ5m3vQ6oW4mVbHq3mQy2r1a5tq8wX7yZcUd"));
    assert.isTrue(sameOrigin("http://192.168.0.60:8780", "192.168.0.60:8780"));
    assert.isTrue(sameOrigin(undefined, "192.168.0.60:8780"), "not a web page: the other checks still apply");
    assert.isFalse(sameOrigin("http://evil.example", "192.168.0.60:8780"));
    assert.isFalse(sameOrigin("http://192.168.0.60:9999", "192.168.0.60:8780"));
    assert.isFalse(sameOrigin("null", "192.168.0.60:8780"));
    assert.isFalse(sameOrigin("http://192.168.0.60:8780", undefined));
  });

  it("practice SOL: 1 a press, none for a wallet holding 5 or more; and the limits on both routes", () => {
    assert.deepEqual(faucetDecision(0), { give: FAUCET_LAMPORTS });
    assert.deepEqual(faucetDecision(FAUCET_CAP_LAMPORTS - 1), { give: 1_000_000_000 });
    assert.property(faucetDecision(FAUCET_CAP_LAMPORTS), "why");
    assert.property(faucetDecision(80_000_000_000), "why");
    const l = new Limiter(3, 1000);
    assert.isTrue(l.allow("a", 0));
    assert.isFalse(l.allow("a", 500), "too soon after the last");
    assert.isTrue(l.allow("b", 500), "another wallet isn't held back");
    assert.isTrue(l.allow("a", 1000));
    assert.isTrue(l.allow("a", 2000));
    assert.isFalse(l.allow("a", 3000), "three a minute");
    assert.isTrue(l.allow("a", 60_001), "the first has aged out");
    assert.include(plainRefusal("BlessingSlotsFull"), "slots are all taken");
    assert.include(plainRefusal("already in use"), "already blessed");
    assert.include(plainRefusal("SomethingNew"), "SomethingNew");
  });

  it("the practice wallet: made, backed up, restored and removed in the browser's storage; signs only its own transactions", () => {
    const stored = new Map<string, string>();
    (globalThis as any).localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
    try {
      assert.isNull(practiceAddress());
      const address = createPracticeWallet()!;
      assert.equal(practiceAddress(), address);
      const backup = backupText()!;
      assert.equal(JSON.parse(backup).length, 64, "the same form as a Solana key file");
      // What it signs passes the server's check as its own.
      const tx = transactionOf(blessInstruction(programs, new PublicKey(address), 3), new PublicKey(address), BLOCKHASH);
      const c = checkTransaction(Buffer.from(signWithPracticeWallet(tx)), actions);
      assert.deepEqual(c.ok && c.wallet, address);
      // It won't sign a transaction that another wallet pays for.
      const other = new PublicKey(Keypair.generate().publicKey.toBase58());
      assert.throws(() => signWithPracticeWallet(transactionOf(blessInstruction(programs, other, 3), other, BLOCKHASH)), /another wallet/);
      removePracticeWallet();
      assert.isNull(practiceAddress());
      assert.throws(() => signWithPracticeWallet(tx), /no practice wallet/);
      assert.equal(restorePracticeWallet(backup), address);
      assert.equal(practiceAddress(), address);
      // Not a backup: junk, a short list, and a key whose two halves don't belong together.
      const mixed = [...Keypair.generate().secretKey.slice(0, 32), ...Keypair.generate().secretKey.slice(32)];
      for (const bad of ["", "hello", "[1,2,3]", JSON.stringify(mixed), JSON.stringify(Array(64).fill(256))]) assert.isNull(keyFromText(bad), bad.slice(0, 20));
      assert.isNull(restorePracticeWallet("hello"));
      assert.equal(practiceAddress(), address, "a failed restore leaves the wallet as it was");
      assert.equal(keyToText(keyFromText(backup)!), backup);
    } finally {
      delete (globalThis as any).localStorage;
    }
  });
});
