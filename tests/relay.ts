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
  isPracticeChain, plainRefusal, sameOrigin, MIN_SEND_LAMPORTS, SEND_SOL, actionNames,
  networkOf, programsIn, sendsOpenOn, signingOn,
} from "../daemons/src/relay";

// The app's own code, as the browser runs it (app/src/tx.ts, app/src/wallet.ts).
const { BLESSING_RECORD_DEPOSIT, BLESS_WALLET, TOKEN_ACCOUNT_DEPOSIT, blessInstruction, ziranAccountOf, transactionOf } = appModule("tx");
const { NATIVE_MINT, SWAP, minimumOut, openTokenAccount, swapInstruction, swapTransaction, tokenAccountOf } = appModule("tx");
const { ADD_LIQUIDITY, REMOVE_LIQUIDITY, addLiquidityInstruction, addLiquidityTransaction, maximumIn, removeLiquidityInstruction, removeLiquidityTransaction } = appModule("tx");
const { depositOf, lpFor, withdrawalOf } = appModule("math");
const { backupText, createPracticeWallet, keyFromText, keyToText, practiceAddress, removePracticeWallet, restorePracticeWallet, signWithPracticeWallet } = appModule("wallet");

const idl = (name: string) => JSON.parse(fs.readFileSync(path.join(IDL_DIR, `${name}.json`), "utf8"));
const mining = idl("ziran_mining");
const programs = {
  mining: mining.address as string, treasury: idl("ziran_treasury").address as string, amm: idl("ziran_amm").address as string, governance: idl("ziran_governance").address as string,
  keeper: idl("ziran_keeper").address as string, indexer: idl("ziran_indexer").address as string,
};
const amm = idl("ziran_amm");
const governance = idl("ziran_governance");
const keeperIdl = idl("ziran_keeper");
const indexerIdl = idl("ziran_indexer");
const actions = actionsFrom({ mining, amm, governance, keeper: keeperIdl, indexer: indexerIdl });
const { ACCELERATE, CAST_VOTE, VOTE_RECEIPT_DEPOSIT, accelerateInstruction, castVoteInstruction } = appModule("tx");
const { CREATE_PROPOSAL, PROPOSAL_DEPOSIT, PROPOSER_MARKER_DEPOSIT, createProposalInstruction } = appModule("tx");
const send = appModule("tx");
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
      wallet, config: a.config, window: a.window(7), blessingRecord: a.blessing(wallet), pendingSol: a.pendingSol, ziranMint: a.ziranMint,
      walletZiran: a.ziranAccountOf(wallet), tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
    const got = blessInstruction(programs, new PublicKey(wallet.toBase58()), 7);
    assert.equal(got.programId.toBase58(), want.programId.toBase58());
    assert.deepEqual([...got.data], [...want.data]);
    assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    assert.deepEqual(BLESS_WALLET, mining.instructions.find((i: any) => i.name === "bless_wallet").discriminator);
    assert.equal(ziranAccountOf(new PublicKey(wallet.toBase58()), new PublicKey(a.ziranMint.toBase58())).toBase58(), a.ziranAccountOf(wallet).toBase58());
    // Solana's deposits, as the app states them before signing: 6,960 lamports a byte, 128 bytes of overhead.
    assert.equal(BLESSING_RECORD_DEPOSIT, 1_461_600);
    assert.equal(TOKEN_ACCOUNT_DEPOSIT, 2_039_280);
  });

  it("passes on a blessing signed by its own wallet - and only the actions built so far", () => {
    const kp = Keypair.generate();
    const c = checkTransaction(raw(blessing(kp)), actions);
    assert.deepEqual(c.ok && [c.wallet, c.action], [kp.publicKey.toBase58(), "bless"]);
    assert.deepEqual(actions.map((x) => x.name), ["bless", "swap", "add liquidity", "remove liquidity", "accelerate", "vote", "propose", "leave as keeper", "withdraw keeper stake", "leave as indexer", "withdraw indexer stake", "add keeper stake", "add indexer stake"]);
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
    // Two plain SOL transfers in one transaction (one alone is "send SOL", below).
    const pay = () => SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5_000_000 });
    assert.equal(why(signed(pay(), pay())), notYet);
    // A blessing with a transfer riding along.
    assert.equal(why(signed(blessInstruction(programs, me, 3), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5 }))), notYet);
    // Another instruction of the same program (a keeper's, not a wallet's).
    const other = blessInstruction(programs, me, 3);
    other.data = Buffer.from(mining.instructions.find((i: any) => i.name === "open_window").discriminator);
    assert.equal(why(signed(other)), notYet);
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

  it("the app builds a swap exactly as the program's interface file describes it", async () => {
    const wallet = Keypair.generate().publicKey;
    const usdc = Keypair.generate().publicKey;
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    assert.deepEqual(SWAP, amm.instructions.find((i: any) => i.name === "swap").discriminator);
    for (const [quoteMint, sell] of [[new PublicKey(NATIVE_MINT.toBase58()), false], [new PublicKey(NATIVE_MINT.toBase58()), true], [usdc, false], [usdc, true]] as [PublicKey, boolean][]) {
      const pool = a.pool(quoteMint);
      const ziran = a.ziranAccountOf(wallet), quote = anchor.utils.token.associatedAddress({ mint: quoteMint, owner: wallet });
      const want = await p.amm.methods.swap(new anchor.BN("123456789012"), new anchor.BN("987654321"), sell).accounts({
        user: wallet, config: a.ammConfig, pool, ziranVault: a.poolAcct("ziran_vault", pool), quoteVault: a.poolAcct("quote_vault", pool),
        protocolLp: a.poolAcct("protocol_lp", pool), userSource: sell ? ziran : quote, userDestination: sell ? quote : ziran,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      }).instruction();
      const got = swapInstruction(programs, new PublicKey(wallet.toBase58()), new PublicKey(quoteMint.toBase58()), BigInt("123456789012"), BigInt("987654321"), sell);
      assert.equal(got.programId.toBase58(), want.programId.toBase58());
      assert.deepEqual([...got.data], [...want.data]);
      assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    }
    // The least a swap may give: the quote less the slippage, rounded down.
    assert.equal(minimumOut(BigInt(1_000_000), 50), BigInt(995_000));
    assert.equal(minimumOut(BigInt(999), 300), BigInt(969));
    assert.equal(minimumOut(BigInt(1), 100), BigInt(0));
  });

  it("passes on the four kinds of swap, each with its own helper steps and nothing else", () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const usdc = new PublicKey(Keypair.generate().publicKey.toBase58());
    const stranger = new PublicKey(Keypair.generate().publicKey.toBase58());
    const sign = (tx: Transaction) => { tx.sign(kp); return raw(tx); };
    const swap = (mint: PublicKey | null, sell: boolean) => swapTransaction(programs, me, mint, BigInt(250_000_000), BigInt(1), sell, BLOCKHASH) as Transaction;
    for (const [mint, sell] of [[null, false], [null, true], [usdc, false], [usdc, true]] as [PublicKey | null, boolean][]) {
      const c = checkTransaction(sign(swap(mint, sell)), actions);
      assert.deepEqual(c.ok && [c.wallet, c.action], [kp.publicKey.toBase58(), "swap"], `${mint ? "USDC" : "SOL"} ${sell ? "sell" : "buy"}`);
    }
    // What a SOL buy is made of: open two accounts, move SOL in, wrap, swap, unwrap.
    assert.equal(swap(null, false).instructions.length, 6);
    assert.equal(swap(null, true).instructions.length, 3);
    assert.equal(swap(usdc, false).instructions.length, 2);

    const own = "a step in it touches an account that isn't the signing wallet's own";
    const change = (edit: (tx: Transaction) => void) => { const tx = swap(null, false); edit(tx); return why(sign(tx)); };
    // The SOL goes somewhere other than the wallet's own wrapped-SOL account.
    assert.equal(change((tx) => { tx.instructions[2] = SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: stranger, lamports: 250_000_000 }); }),
      "it sends SOL somewhere other than the wallet's own wrapped-SOL account");
    // An extra transfer to a stranger riding along with a real swap.
    assert.equal(change((tx) => { tx.add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: stranger, lamports: 5 })); }),
      "it sends SOL somewhere other than the wallet's own wrapped-SOL account");
    // The unwrap pays the SOL out to someone else.
    assert.equal(change((tx) => { tx.instructions[5].keys[1].pubkey = stranger; }), own);
    // Closing an account other than the wrapped-SOL one.
    assert.equal(change((tx) => { tx.instructions[5].keys[0].pubkey = tokenAccountOf(me, usdc); }), own);
    // Opening a token account for somebody else (the wallet would pay their deposit).
    assert.equal(change((tx) => { tx.instructions[0] = openTokenAccount(stranger, usdc); tx.instructions[0].keys[0] = { pubkey: me, isSigner: true, isWritable: true }; }), own);
    // Other token-program steps: a plain token transfer, an approval for someone to spend.
    const tokenStep = (n: number) => new anchor.web3.TransactionInstruction({
      programId: anchor.utils.token.TOKEN_PROGRAM_ID,
      keys: [{ pubkey: tokenAccountOf(me, usdc), isSigner: false, isWritable: true }, { pubkey: stranger, isSigner: false, isWritable: true }, { pubkey: kp.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.concat([Buffer.from([n]), Buffer.alloc(8, 1)]),
    });
    for (const n of [3, 4]) assert.equal(change((tx) => { tx.add(tokenStep(n)); }), "a step in it isn't one a pool action needs", `token step ${n}`);
    // Other system-program steps (creating an account, assigning one to a program).
    assert.equal(change((tx) => { tx.add(SystemProgram.assign({ accountPubkey: kp.publicKey, programId: stranger })); }), "a step in it isn't one a pool action needs");
    // A swap for a wallet that didn't sign, and two swaps at once (other than 75H's exchange - tests/stake-and-wallet.ts).
    assert.equal(change((tx) => { tx.instructions[4].keys[0] = { pubkey: stranger, isSigner: false, isWritable: false }; }), "the action isn't for the wallet that signed it");
    assert.match(change((tx) => { tx.add(swapInstruction(programs, me, usdc, BigInt(5), BigInt(1), true)); }), /one action at a time|exchange/);
    // The helper steps alone, with no swap, and helper steps brought along with a blessing.
    assert.equal(change((tx) => { tx.instructions.splice(4, 1); }), "it does something this page can't do yet - only the actions built so far are passed on");
    assert.equal(change((tx) => { tx.instructions[4] = blessInstruction(programs, me, 3); }), "it does something this page can't do yet - only the actions built so far are passed on");
  });

  it("the app builds adding and withdrawing liquidity as the interface file describes them, with the program's rounding", async () => {
    const wallet = Keypair.generate().publicKey;
    const usdc = Keypair.generate().publicKey;
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    const disc = (name: string) => amm.instructions.find((i: any) => i.name === name).discriminator;
    assert.deepEqual(ADD_LIQUIDITY, disc("add_liquidity"));
    assert.deepEqual(REMOVE_LIQUIDITY, disc("remove_liquidity"));
    for (const quoteMint of [new PublicKey(NATIVE_MINT.toBase58()), usdc]) {
      const pool = a.pool(quoteMint), lpMint = a.poolAcct("lp_mint", pool);
      const ata = (mint: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner: wallet });
      const accounts = {
        user: wallet, config: a.ammConfig, pool, ziranVault: a.poolAcct("ziran_vault", pool), quoteVault: a.poolAcct("quote_vault", pool), lpMint,
        userZiran: a.ziranAccountOf(wallet), userQuote: ata(quoteMint), userLp: ata(lpMint), tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      };
      const bn = (x: string) => new anchor.BN(x);
      const same = (got: any, want: any, what: string) => {
        assert.equal(got.programId.toBase58(), want.programId.toBase58(), what);
        assert.deepEqual([...got.data], [...want.data], what);
        assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), what);
      };
      const me = new PublicKey(wallet.toBase58()), qm = new PublicKey(quoteMint.toBase58());
      same(addLiquidityInstruction(programs, me, qm, BigInt("111222333444"), BigInt("555666777"), BigInt("888999")),
        await p.amm.methods.addLiquidity(bn("111222333444"), bn("555666777"), bn("888999")).accounts(accounts).instruction(), "add");
      same(removeLiquidityInstruction(programs, me, qm, BigInt("111222333444"), BigInt("555666777"), BigInt("888999")),
        await p.amm.methods.removeLiquidity(bn("111222333444"), bn("555666777"), bn("888999")).accounts(accounts).instruction(), "remove");
    }
    // The program's rounding (programs/ziran-amm/src/math.rs): LP units bought round down;
    // what an add must bring rounds UP; what a withdrawal returns rounds DOWN.
    const [ziranR, quoteR, supply] = [BigInt(1_000_003), BigInt(7_001), BigInt(90_000)];
    assert.equal(lpFor(BigInt(500), quoteR, supply), BigInt(6427)); // 500 x 90000 / 7001 = 6427.6
    assert.equal(lpFor(BigInt(11), ziranR, supply), null, "too small for one LP unit");
    assert.deepEqual(depositOf(BigInt(6427), ziranR, quoteR, supply), { ziran: BigInt(71_412), quote: BigInt(500) }); // 71411.3 and 499.95, up
    assert.deepEqual(withdrawalOf(BigInt(6427), ziranR, quoteR, supply), { ziran: BigInt(71_411), quote: BigInt(499) }); // the same, down
    assert.equal(maximumIn(BigInt(1_000_000), 50), BigInt(1_005_000));
    assert.equal(maximumIn(BigInt(999), 300), BigInt(1029)); // 1028.97, up
  });

  it("passes on adding and withdrawing liquidity in both pools, with the same helper steps and nothing else", () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const usdc = new PublicKey(Keypair.generate().publicKey.toBase58());
    const stranger = new PublicKey(Keypair.generate().publicKey.toBase58());
    const sign = (tx: Transaction) => { tx.sign(kp); return raw(tx); };
    const add = (mint: PublicKey | null) => addLiquidityTransaction(programs, me, mint, BigInt(5_000), BigInt(70_000), BigInt(600), BLOCKHASH) as Transaction;
    const rem = (mint: PublicKey | null) => removeLiquidityTransaction(programs, me, mint, BigInt(5_000), BigInt(1), BigInt(1), BLOCKHASH) as Transaction;
    for (const mint of [null, usdc]) {
      let c = checkTransaction(sign(add(mint)), actions);
      assert.deepEqual(c.ok && [c.wallet, c.action], [kp.publicKey.toBase58(), "add liquidity"]);
      c = checkTransaction(sign(rem(mint)), actions);
      assert.deepEqual(c.ok && [c.wallet, c.action], [kp.publicKey.toBase58(), "remove liquidity"]);
    }
    assert.deepEqual([add(null), add(usdc), rem(null), rem(usdc)].map((t) => t.instructions.length), [6, 2, 4, 3]);
    // The SOL an add wraps goes to a stranger; the unwrap after a withdrawal pays a stranger.
    const a1 = add(null);
    a1.instructions[2] = SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: stranger, lamports: 600 });
    assert.equal(why(sign(a1)), "it sends SOL somewhere other than the wallet's own wrapped-SOL account");
    const r1 = rem(null);
    r1.instructions[3].keys[1].pubkey = stranger;
    assert.equal(why(sign(r1)), "a step in it touches an account that isn't the signing wallet's own");
    // An add and a withdrawal together, and an add for a wallet that didn't sign.
    const both = add(usdc);
    both.add(removeLiquidityInstruction(programs, me, usdc, BigInt(5), BigInt(1), BigInt(1)));
    assert.equal(why(sign(both)), "one action at a time");
    const other = add(usdc);
    other.instructions[1].keys[0] = { pubkey: stranger, isSigner: false, isWritable: false };
    assert.equal(why(sign(other)), "the action isn't for the wallet that signed it");
  });

  it("acceleration and voting: built as the interface files describe them, passed on alone, for the signing wallet", async () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    const g = p.governance;
    const gpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, g.programId)[0];
    const id64 = Buffer.alloc(8); id64.writeBigUInt64LE(BigInt(42));
    const same = (got: any, want: any, what: string) => {
      assert.equal(got.programId.toBase58(), want.programId.toBase58(), what);
      assert.deepEqual([...got.data], [...want.data], what);
      assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), what);
    };
    assert.deepEqual(ACCELERATE, mining.instructions.find((i: any) => i.name === "accelerate").discriminator);
    assert.deepEqual(CAST_VOTE, governance.instructions.find((i: any) => i.name === "cast_vote").discriminator);
    same(accelerateInstruction(programs, me), await p.mining.methods.accelerate().accounts({
      wallet: kp.publicKey, config: a.config, blessingRecord: a.blessing(kp.publicKey), pendingSol: a.pendingSol, systemProgram: SystemProgram.programId,
    }).instruction(), "accelerate");
    for (const support of [true, false]) {
      same(castVoteInstruction(programs, me, 42, support), await g.methods.castVote(new anchor.BN(42), support).accounts({
        voter: kp.publicKey, blessingRecord: a.blessing(kp.publicKey), proposal: gpda(Buffer.from("proposal"), id64),
        voteRecord: gpda(Buffer.from("vote"), id64, kp.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
      }).instruction(), `vote ${support}`);
    }
    assert.equal(VOTE_RECEIPT_DEPOSIT, 1_350_240); // 66 bytes + 128, at 6,960 lamports a byte
    const sign = (...ixs: any[]) => { const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(...ixs); tx.sign(kp); return raw(tx); };
    let c = checkTransaction(sign(accelerateInstruction(programs, me)), actions);
    assert.deepEqual(c.ok && c.action, "accelerate");
    c = checkTransaction(sign(castVoteInstruction(programs, me, 42, true)), actions);
    assert.deepEqual(c.ok && c.action, "vote");
    // Neither brings helper steps, and neither goes with another action.
    const notYet = "it does something this page can't do yet - only the actions built so far are passed on";
    assert.equal(why(sign(castVoteInstruction(programs, me, 42, true), openTokenAccount(me, new PublicKey(NATIVE_MINT.toBase58())))), notYet);
    assert.equal(why(sign(accelerateInstruction(programs, me), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5 }))), notYet);
    assert.equal(why(sign(castVoteInstruction(programs, me, 42, true), castVoteInstruction(programs, me, 43, true))), "one action at a time");
    // A vote in another wallet's name.
    const forOther = castVoteInstruction(programs, new PublicKey(Keypair.generate().publicKey.toBase58()), 42, true);
    forOther.keys[0].isSigner = false;
    assert.equal(why(sign(forOther)), "the action isn't for the wallet that signed it");
  });

  it("making a proposal: built as the interface file describes it; settings and a wind-down are passed on, code changes are not", async () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    const g = p.governance;
    const gpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, g.programId)[0];
    const id64 = Buffer.alloc(8); id64.writeBigUInt64LE(BigInt(7));
    assert.deepEqual(CREATE_PROPOSAL, governance.instructions.find((i: any) => i.name === "create_proposal").discriminator);
    for (const [setting, value] of [[0, 35], [5, 9], [6, 1]]) {
      const want = await g.methods.createProposal(new anchor.BN(7), setting, new anchor.BN(value)).accounts({
        proposer: kp.publicKey, blessingRecord: a.blessing(kp.publicKey), miningConfig: a.config, config: gpda(Buffer.from("governance")),
        proposal: gpda(Buffer.from("proposal"), id64), proposerState: gpda(Buffer.from("proposer"), kp.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
      }).instruction();
      const got = createProposalInstruction(programs, me, 7, setting, value);
      assert.equal(got.programId.toBase58(), want.programId.toBase58());
      assert.deepEqual([...got.data], [...want.data], `setting ${setting}`);
      assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    }
    assert.equal(PROPOSAL_DEPOSIT, 2_025_360); // 163 bytes + 128, at 6,960 lamports a byte
    assert.equal(PROPOSER_MARKER_DEPOSIT, 1_231_920); // 49 bytes + 128
    const sign = (...ixs: any[]) => { const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(...ixs); tx.sign(kp); return raw(tx); };
    for (const setting of [0, 1, 2, 3, 4, 5, 6]) {
      const c = checkTransaction(sign(createProposalInstruction(programs, me, 7, setting, 1)), actions);
      assert.deepEqual(c.ok && c.action, "propose", `setting ${setting}`);
    }
    // A code upgrade, the emergency fix and the freeze aren't made from the page.
    for (const setting of [7, 8, 9, 200]) assert.equal(why(sign(createProposalInstruction(programs, me, 7, setting, 1))), "that kind of proposal isn't made from this page", `setting ${setting}`);
    // Alone, and for the signing wallet.
    assert.equal(why(sign(createProposalInstruction(programs, me, 7, 0, 35), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5 }))),
      "it does something this page can't do yet - only the actions built so far are passed on");
    assert.equal(why(sign(createProposalInstruction(programs, me, 7, 0, 35), castVoteInstruction(programs, me, 7, true))), "one action at a time");
    const forOther = createProposalInstruction(programs, new PublicKey(Keypair.generate().publicKey.toBase58()), 7, 0, 35);
    forOther.keys[0].isSigner = false;
    assert.equal(why(sign(forOther)), "the action isn't for the wallet that signed it");
    assert.include(plainRefusal("ParameterBusy"), "already has an open proposal");
    assert.include(plainRefusal("ValueOutOfBounds"), "allowed range");
  });

  it("51C/51D: passes on a signed transaction on a practice chain and devnet only; signs with the practice wallet or a real wallet", () => {
    const devnet = Object.keys(PUBLIC_CLUSTERS).find((h) => PUBLIC_CLUSTERS[h] === "devnet")!;
    const mainnet = Object.keys(PUBLIC_CLUSTERS).find((h) => PUBLIC_CLUSTERS[h] === "mainnet")!;
    const testnet = Object.keys(PUBLIC_CLUSTERS).find((h) => PUBLIC_CLUSTERS[h] === "testnet")!;
    const local = "9aE8vqbQmJ5m3vQ6oW4mVbHq3mQy2r1a5tq8wX7yZcUd";
    assert.equal(networkOf(null), null, "not read yet: nothing is open");
    assert.equal(networkOf(local), "practice");
    assert.equal(networkOf(devnet), "devnet");
    assert.equal(networkOf(mainnet), "mainnet");
    assert.equal(networkOf(testnet), "testnet");
    // The test switch makes a practice chain devnet, and never changes a public chain.
    assert.equal(networkOf(local, true), "devnet");
    assert.equal(networkOf(mainnet, true), "mainnet");
    assert.equal(networkOf(testnet, true), "testnet");
    assert.isTrue(sendsOpenOn("practice"));
    assert.isTrue(sendsOpenOn("devnet"));
    assert.isFalse(sendsOpenOn("mainnet"));
    assert.isFalse(sendsOpenOn("testnet"));
    assert.isFalse(sendsOpenOn(null));
    assert.equal(signingOn("practice"), "practice");
    assert.equal(signingOn("devnet"), "wallet");
    assert.isNull(signingOn("mainnet"));
    assert.isNull(signingOn(null));
  });

  it("names, for the server's log, the programs a refused transaction's unknown steps belong to", () => {
    const kp = Keypair.generate();
    const other = Keypair.generate().publicKey;
    const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() });
    tx.add(blessInstruction(programs, kp.publicKey, 0));
    tx.add(new anchor.web3.TransactionInstruction({ programId: other, keys: [], data: Buffer.alloc(1) }));
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }));
    tx.sign(kp);
    const actions = actionsFrom({ mining, amm: idl("ziran_amm"), governance: idl("ziran_governance") });
    assert.deepEqual(programsIn(tx.serialize(), actions.map((x) => x.program)), [other.toBase58()]);
    assert.deepEqual(programsIn(Buffer.from([1, 2, 3]), []), [], "not a transaction: nothing to name");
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
    assert.deepEqual(faucetDecision(FAUCET_CAP_LAMPORTS - 1), { give: 5_000_000_000 });
    assert.equal(FAUCET_CAP_LAMPORTS, 25_000_000_000);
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
    assert.include(plainRefusal("already in use"), "votes once");
    assert.include(plainRefusal("AccelerationCooldown"), "cooldown");
    assert.include(plainRefusal("SlippageExceeded"), "Nothing was done");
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
  it("sending SOL: one plain transfer of the wallet's own SOL, alone, and nothing like it", () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const to = new PublicKey(Keypair.generate().publicKey.toBase58());
    const signed = (tx: Transaction, by = kp) => { tx.sign(by); return raw(tx); };
    const built = (lamports: bigint, dest = to) => send.sendSolTransaction(me, dest, lamports, BLOCKHASH) as Transaction;
    assert.deepEqual(actionNames(actions), ["bless", "swap", "add liquidity", "remove liquidity", "accelerate", "vote", "propose", "leave as keeper", "withdraw keeper stake", "leave as indexer", "withdraw indexer stake", "add keeper stake", "add indexer stake", "send SOL", "unwrap SOL", "exchange USDC for SOL"]);
    assert.equal(send.MIN_SEND_LAMPORTS, MIN_SEND_LAMPORTS, "the app and the route agree on the least");
    // What the app builds is passed on, as the signing wallet's own send.
    const c = checkTransaction(signed(built(BigInt(2_500_000_000))), actions);
    assert.deepEqual(c.ok && [c.action, c.wallet], [SEND_SOL, me.toBase58()]);
    // With the fee setting a wallet may add: still passed on.
    const withFee = built(BigInt(MIN_SEND_LAMPORTS));
    withFee.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }));
    assert.equal(why(signed(withFee)), "PASSED ON");
    // Refused: under the least, to itself, and anything riding along.
    assert.equal(why(signed(built(BigInt(MIN_SEND_LAMPORTS - 1)))), "the least that can be sent is 0.001 SOL");
    assert.equal(why(signed(built(BigInt(5_000_000), me))), "that is the wallet's own address");
    const two = built(BigInt(5_000_000));
    two.add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports: 5_000_000 }));
    assert.match(why(signed(two)), /can't do yet/);
    const withBless = built(BigInt(5_000_000));
    withBless.add(blessInstruction(programs, me, 3));
    assert.match(why(signed(withBless)), /can't do yet/);
    // Refused: the system program's other instructions, which aren't sends - handing the
    // wallet to another program (assign), a transfer "with seed", making an account.
    const one = (ix: any) => signed(new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(ix));
    assert.match(why(one(SystemProgram.assign({ accountPubkey: kp.publicKey, programId: to }))), /can't do yet/);
    assert.match(why(one(SystemProgram.transfer({ fromPubkey: kp.publicKey, basePubkey: kp.publicKey, toPubkey: to, lamports: 5_000_000, seed: "x", programId: SystemProgram.programId }))), /can't do yet/);
    // Refused: another wallet's SOL. It would need that wallet's signature (two signers), and
    // a transfer that merely names the other wallet as the source isn't signed by it.
    const other = Keypair.generate();
    const theirs = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: to, lamports: 5_000_000 }));
    theirs.sign(kp, other);
    assert.equal(why(raw(theirs)), "only transactions signed by one wallet are passed on");
    const forged = SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: to, lamports: 5_000_000 });
    forged.keys[0].isSigner = false;
    assert.equal(why(one(forged)), "it sends SOL from a wallet that didn't sign it");

    // The app's own checks before it asks: the address, the amount, what is left behind.
    const held = BigInt(3_000_000_000);
    const problem = (dest: any, lamports: number | bigint, balance = held) => send.sendSolProblem(me, dest, BigInt(lamports), balance) as string | null;
    assert.isNull(problem(to, 1_000_000_000));
    assert.match(problem(null, 1_000_000_000)!, /isn't a Solana address/);
    assert.match(problem(me, 1_000_000_000)!, /own address/);
    assert.match(problem(to, 999_999)!, /least that can be sent is 0.001 SOL/);
    assert.match(problem(to, held)!, /doesn't hold that much/);
    // Everything but the fee empties the wallet: allowed. One lamport less would leave a
    // balance Solana won't let an address keep: refused, up to the deposit of 890,880.
    assert.equal(send.maxSend(held), held - BigInt(5000));
    assert.isNull(problem(to, held - BigInt(5000)));
    assert.match(problem(to, held - BigInt(5001))!, /less than Solana lets an address keep/);
    assert.match(problem(to, held - BigInt(5000) - BigInt(890_879))!, /less than Solana lets an address keep/);
    assert.isNull(problem(to, held - BigInt(5000) - BigInt(890_880)));
    assert.equal(send.maxSend(BigInt(4000)), BigInt(0));
    // Addresses: a real one, and things that aren't.
    assert.equal(send.addressOf(` ${to.toBase58()} `)?.toBase58(), to.toBase58());
    for (const bad of ["", "hello", "0x1234", to.toBase58().slice(0, 20), to.toBase58() + "1111111111111", "100.64:0:1"]) assert.isNull(send.addressOf(bad), bad);
  });
  it("an operator's owner: leaving and withdrawing are built as the interface files describe them, and passed on alone", async () => {
    const kp = Keypair.generate();
    const owner = new PublicKey(kp.publicKey.toBase58());
    const signingKey = new PublicKey(Keypair.generate().publicKey.toBase58());
    const last = new PublicKey(Keypair.generate().publicKey.toBase58());
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    const op = appModule("tx");
    const same = (got: any, want: any, what: string) => {
      assert.equal(got.programId.toBase58(), want.programId.toBase58(), what);
      assert.deepEqual([...got.data], [...want.data], what);
      assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), what);
    };
    // A keeper leaving: with the last-listed keeper moving into its place, and (when it is
    // itself last) with nobody moving.
    for (const [moved, what] of [[last, "another keeper is last"], [null, "nobody known as last"], [signingKey, "the leaving keeper is itself last"]] as [PublicKey | null, string][]) {
      const none = !moved || moved.equals(signingKey);
      const want = await p.keeper.methods.beginUnstake().accounts({
        withdrawAuthority: owner, registry: a.keeperRegistry, keeperList: a.keeperList, operator: a.keeperOperator(signingKey), movedOperator: none ? null : a.keeperOperator(moved!),
      }).instruction();
      same(op.leaveInstruction(programs, "keeper", owner, signingKey, moved), want, `a keeper leaving, ${what}`);
    }
    same(op.leaveInstruction(programs, "indexer", owner, signingKey, null),
      await p.indexer.methods.beginUnstake().accounts({ withdrawAuthority: owner, registry: a.indexerRegistry, operator: a.indexerOperator(signingKey) }).instruction(), "an indexer leaving");
    same(op.withdrawStakeInstruction(programs, "keeper", owner, signingKey),
      await p.keeper.methods.withdraw().accounts({ withdrawAuthority: owner, registry: a.keeperRegistry, operator: a.keeperOperator(signingKey) }).instruction(), "a keeper's stake withdrawn");
    same(op.withdrawStakeInstruction(programs, "indexer", owner, signingKey),
      await p.indexer.methods.withdraw().accounts({ withdrawAuthority: owner, registry: a.indexerRegistry, operator: a.indexerOperator(signingKey) }).instruction(), "an indexer's stake withdrawn");
    assert.equal(op.operatorRecordOf(programs, "keeper", signingKey).toBase58(), a.keeperOperator(signingKey).toBase58());
    assert.deepEqual(op.BEGIN_UNSTAKE, keeperIdl.instructions.find((i: any) => i.name === "begin_unstake").discriminator);
    assert.deepEqual(op.WITHDRAW_STAKE, indexerIdl.instructions.find((i: any) => i.name === "withdraw").discriminator);

    // Passed on: each of the four, alone, signed by the wallet that acts as owner.
    const signed = (...ixs: any[]) => {
      const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(...ixs);
      tx.sign(kp);
      return raw(tx);
    };
    const named = (b: Buffer) => { const c = checkTransaction(b, actions); return c.ok ? c.action : c.why; };
    assert.equal(named(signed(op.leaveInstruction(programs, "keeper", owner, signingKey, last))), "leave as keeper");
    assert.equal(named(signed(op.leaveInstruction(programs, "indexer", owner, signingKey, null))), "leave as indexer");
    assert.equal(named(signed(op.withdrawStakeInstruction(programs, "keeper", owner, signingKey))), "withdraw keeper stake");
    assert.equal(named(signed(op.withdrawStakeInstruction(programs, "indexer", owner, signingKey))), "withdraw indexer stake");
    // Refused: for a wallet that didn't sign; two at once; with a transfer riding along; and
    // the operator programs' other instructions (registering, a heartbeat, naming a new owner).
    const stranger = new PublicKey(Keypair.generate().publicKey.toBase58());
    // (naming another wallet as the owner needs that wallet's signature too: two signers)
    assert.equal(named(signed(op.leaveInstruction(programs, "keeper", stranger, signingKey, last))), "only transactions signed by one wallet are passed on");
    const notMine = op.withdrawStakeInstruction(programs, "keeper", stranger, signingKey);
    notMine.keys[0].isSigner = false;
    assert.equal(named(signed(notMine)), "the action isn't for the wallet that signed it");
    assert.equal(named(signed(op.leaveInstruction(programs, "keeper", owner, signingKey, last), op.withdrawStakeInstruction(programs, "keeper", owner, signingKey))), "one action at a time");
    assert.match(named(signed(op.withdrawStakeInstruction(programs, "keeper", owner, signingKey), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: stranger, lamports: 5_000_000 }))), /can't do yet/);
    // (add_stake is passed on since 75A - tests/stake-and-wallet.ts.)
    for (const other of ["register", "heartbeat", "set_withdraw_authority"]) {
      const ix = op.withdrawStakeInstruction(programs, "keeper", owner, signingKey);
      const found = keeperIdl.instructions.find((i: any) => i.name === other);
      assert.isOk(found, other);
      ix.data = Buffer.from(found.discriminator);
      assert.match(named(signed(ix)), /can't do yet/, other);
    }
    // What the chain's refusals read as.
    assert.match(plainRefusal("ConstraintHasOne"), /Only the wallet named as this operator's owner/);
    assert.match(plainRefusal("CooldownActive"), /wait before the stake can be withdrawn isn't over/);
    assert.match(plainRefusal("NotUnstaking"), /hasn't left yet/);
  });
});
