// The practice exchange on a chain (ziran-practice-exchange; decisions 13Q, 20A-20G): SOL for
// stand-in USDC at Pyth's price less 0.30%, on practice chains and devnet only.
//
// The local chain's Pyth account is the tests' stand-in: SOL at $150.00
// (tests/fixtures/pyth-sol-usd.json). A whole treasury conversion routed through the
// exchange by a keeper is in the end-to-end checks; here the program itself.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { assert } from "chai";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const PYTH = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const big = (x: any) => BigInt(x.toString());

async function refused(fn: () => Promise<unknown>, says: string) {
  try {
    await fn();
  } catch (e: any) {
    assert.include(`${e?.error?.errorCode?.code ?? ""} ${String(e)} ${(e?.logs ?? []).join(" ")}`, says);
    return;
  }
  assert.fail(`expected a refusal saying ${says}, but it went through`);
}

describe("ziran-practice-exchange: SOL for stand-in USDC at Pyth's price (13Q)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;
  const ex: any = anchor.workspace.ZiranPracticeExchange;
  const pda = (seed: string) => PublicKey.findProgramAddressSync([Buffer.from(seed)], ex.programId)[0];
  const exchange = pda("exchange"), usdcMint = pda("usdc"), solVault = pda("sol_vault");
  const ata = (mint: PublicKey, owner: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner });
  const ataIx = (owner: PublicKey, mint: PublicKey) => new anchor.web3.TransactionInstruction({
    programId: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: ata(mint, owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // create, if it isn't there yet
  });
  const bal = async (a: PublicKey) => BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount);
  const user = Keypair.generate();

  it("set up once, by anyone: it alone can mint the stand-in USDC, and there is no way to take its SOL out", async () => {
    const init = () => ex.methods.initialize().accounts({
      payer: payer.publicKey, exchange, usdcMint, nativeMint: NATIVE_MINT, solVault, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    await init();
    await refused(init, "already in use");
    const e = await ex.account.exchange.fetch(exchange, "processed");
    assert.isTrue(e.usdcMint.equals(usdcMint) && e.solVault.equals(solVault));
    // The mint: 6 decimals, the exchange's address its only mint authority, no freeze authority.
    const mint = (await conn.getAccountInfo(usdcMint, "processed"))!.data;
    assert.equal(mint.readUInt32LE(0), 1, "it has a mint authority");
    assert.isTrue(new PublicKey(mint.subarray(4, 36)).equals(exchange), "and it is the exchange");
    assert.equal(mint[44], 6);
    assert.equal(mint.readUInt32LE(46), 0, "nobody can freeze an account");
    // The vault is wrapped SOL owned by the exchange's address, which no key signs for.
    const vault = (await conn.getAccountInfo(solVault, "processed"))!.data;
    assert.isTrue(new PublicKey(vault.subarray(0, 32)).equals(NATIVE_MINT) && new PublicKey(vault.subarray(32, 64)).equals(exchange));
    // The whole program: set up, sell wrapped SOL, buy with SOL. Nothing takes SOL out,
    // nothing changes a setting, nothing names an owner.
    assert.deepEqual(ex.idl.instructions.map((i: any) => i.name).sort(), ["buy", "initialize", "swap"]);
    // The wallet that set it up can't mint: the old way of handing out stand-in USDC is gone.
    const mine = ata(usdcMint, payer.publicKey);
    const mintTo = Buffer.alloc(9); mintTo.writeUInt8(7, 0); mintTo.writeBigUInt64LE(BigInt(1_000_000), 1);
    await refused(() => sendAndConfirmTransaction(conn, new Transaction().add(ataIx(payer.publicKey, usdcMint), new anchor.web3.TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [{ pubkey: usdcMint, isSigner: false, isWritable: true }, { pubkey: mine, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }],
      data: mintTo,
    })), [payer], { commitment: "processed" }), "0x4"); // the token program: owner does not match
  });

  it("buy: plain SOL for an exact amount of stand-in USDC, into any stand-in USDC account", async () => {
    // $149.55 buys... at $150 less 0.30%, 149.55 USDC costs exactly 1 SOL.
    const to = ata(usdcMint, user.publicKey);
    const buy = (usdc: number | bigint, extra: any = {}) => ex.methods.buy(new BN(usdc.toString())).accounts({
      payer: payer.publicKey, exchange, usdcMint, solVault, toUsdc: to, pythSolUsd: PYTH, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId, ...extra,
    }).preInstructions([ataIx(user.publicKey, usdcMint)]).rpc({ commitment: "processed" });
    const before = await conn.getBalance(payer.publicKey, "processed");
    const vault0 = await bal(solVault);
    await buy(149_550_000);
    assert.equal(await bal(to), BigInt(149_550_000));
    assert.equal((await bal(solVault)) - vault0, BigInt(LAMPORTS_PER_SOL), "exactly 1 SOL went into the vault, counted as wrapped SOL");
    const spent = before - (await conn.getBalance(payer.publicKey, "processed"));
    assert.isAtLeast(spent, LAMPORTS_PER_SOL);
    assert.isBelow(spent, LAMPORTS_PER_SOL + 3_000_000, "1 SOL, the fee, and the new account's deposit");
    // Rounded against the buyer: one unit (a millionth of a dollar) is worth 6.69 lamports and costs 7.
    await buy(1);
    assert.equal((await bal(solVault)) - vault0, BigInt(LAMPORTS_PER_SOL + 7));
    await refused(() => buy(0), "TooSmall");
    // Only against the real price account, and only into this exchange's USDC.
    await refused(() => buy(1_000, { pythSolUsd: Keypair.generate().publicKey }), "Constraint");
    await refused(() => buy(1_000, { toUsdc: solVault }), "ConstraintTokenMint"); // a wrapped-SOL account is not a stand-in USDC account
    const e = await ex.account.exchange.fetch(exchange, "processed");
    assert.equal(big(e.usdcMinted), BigInt(149_550_001));
    assert.equal(big(e.solTaken), BigInt(LAMPORTS_PER_SOL + 7));
    assert.equal(big(e.swaps), BigInt(2));
  });

  it("swap: wrapped SOL for stand-in USDC - the step a keeper puts in the middle of a conversion", async () => {
    // The seller wraps 0.4 SOL (as the treasury's loan arrives: wrapped).
    await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: user.publicKey, lamports: LAMPORTS_PER_SOL }),
      ataIx(user.publicKey, NATIVE_MINT),
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: ata(NATIVE_MINT, user.publicKey), lamports: 0.4 * LAMPORTS_PER_SOL }),
      new anchor.web3.TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: ata(NATIVE_MINT, user.publicKey), isSigner: false, isWritable: true }], data: Buffer.from([17]) }), // SyncNative
    ), [payer], { commitment: "processed" });
    const swap = (lamports: number, who: Keypair = user, extra: any = {}) => ex.methods.swap(new BN(lamports)).accounts({
      user: who.publicKey, exchange, usdcMint, solVault, userSol: ata(NATIVE_MINT, user.publicKey), userUsdc: ata(usdcMint, user.publicKey),
      pythSolUsd: PYTH, tokenProgram: TOKEN_PROGRAM_ID, ...extra,
    }).signers([who]).rpc({ commitment: "processed" });
    const [usdc0, vault0] = [await bal(ata(usdcMint, user.publicKey)), await bal(solVault)];
    await swap(0.4 * LAMPORTS_PER_SOL);
    // 0.4 SOL at $150 is $60; less 0.30%: $59.82. The treasury would ask $59.40 back (99%).
    assert.equal((await bal(ata(usdcMint, user.publicKey))) - usdc0, BigInt(59_820_000));
    assert.equal((await bal(solVault)) - vault0, BigInt(0.4 * LAMPORTS_PER_SOL));
    assert.equal(await bal(ata(NATIVE_MINT, user.publicKey)), BigInt(0));
    // Nothing left to sell; dust buys nothing; nobody sells someone else's SOL.
    await refused(() => swap(1_000_000), "insufficient funds");
    await refused(() => swap(1), "TooSmall");
    await refused(() => swap(1_000, payer), "ConstraintTokenOwner");
    await refused(() => swap(1_000, user, { pythSolUsd: usdcMint }), "Constraint");
    // Every unit of stand-in USDC that exists was paid for here.
    const supply = BigInt((await conn.getTokenSupply(usdcMint, "processed")).value.amount);
    const e = await ex.account.exchange.fetch(exchange, "processed");
    assert.equal(supply, big(e.usdcMinted));
    assert.equal(supply, BigInt(149_550_001 + 59_820_000));
    assert.equal(await bal(solVault), big(e.solTaken), "and the vault holds every lamport taken");
  });
});
