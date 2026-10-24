// The outside DEX on a chain (ziran-outside-dex; decisions 46C, 47A): plain pools anyone can
// make, a 0.25% fee that stays with the pool's providers, liquidity by share. Practice
// chains only. The simulator's use of it is in the end-to-end check (e2e-sim); here the
// program itself, with two tokens made for the test.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { assert } from "chai";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const big = (x: any) => BigInt(x.toString());
const isqrt = (n: bigint) => { if (n < BigInt(2)) return n; let x = n, y = (x + BigInt(1)) / BigInt(2); while (y < x) { x = y; y = (x + n / x) / BigInt(2); } return x; };
const fee = (a: bigint) => (a * BigInt(25) + BigInt(9_999)) / BigInt(10_000);
const out = (a: bigint, rin: bigint, rout: bigint) => (rout * (a - fee(a))) / (rin + (a - fee(a)));

async function refused(fn: () => Promise<unknown>, says: string) {
  try {
    await fn();
  } catch (e: any) {
    assert.include(`${e?.error?.errorCode?.code ?? ""} ${String(e)} ${(e?.logs ?? []).join(" ")}`, says);
    return;
  }
  assert.fail(`expected a refusal saying ${says}, but it went through`);
}

describe("ziran-outside-dex: an outside market for practice chains (47A)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;
  const dex: any = anchor.workspace.ZiranOutsideDex;
  const at = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, dex.programId)[0];
  const ata = (mint: PublicKey, owner: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner });
  const ataIx = (owner: PublicKey, mint: PublicKey) => new TransactionInstruction({
    programId: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: ata(mint, owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
  const bal = async (a: PublicKey) => BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount);
  // Two tokens for the test (9 decimals), the payer their mint authority.
  const newMint = async () => {
    const m = Keypair.generate();
    const rent = await conn.getMinimumBalanceForRentExemption(82);
    const init = Buffer.alloc(67);
    init[0] = 20; // InitializeMint2
    init[1] = 9;
    payer.publicKey.toBuffer().copy(init, 2);
    await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: m.publicKey, lamports: rent, space: 82, programId: TOKEN_PROGRAM_ID }),
      new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: m.publicKey, isSigner: false, isWritable: true }], data: init }),
    ), [payer, m]);
    return m.publicKey;
  };
  const mintTo = (mint: PublicKey, to: PublicKey, amount: bigint) => {
    const d = Buffer.alloc(9);
    d[0] = 7; // MintTo
    d.writeBigUInt64LE(amount, 1);
    return new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, data: d, keys: [
      { pubkey: mint, isSigner: false, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ] });
  };

  let x: PublicKey, y: PublicKey, pool: PublicKey, vaultX: PublicKey, vaultY: PublicKey, lpMint: PublicKey;
  const alice = Keypair.generate(), bob = Keypair.generate();
  const accts = (who: Keypair) => ({
    user: who.publicKey, pool, vaultX, vaultY, lpMint, userX: ata(x, who.publicKey), userY: ata(y, who.publicKey), userLp: ata(lpMint, who.publicKey), tokenProgram: TOKEN_PROGRAM_ID,
  });

  it("anyone makes a pool for two tokens, lower address first; the pool alone holds its vaults and mints its LP units", async () => {
    let [a, b] = [await newMint(), await newMint()];
    if (Buffer.compare(a.toBuffer(), b.toBuffer()) > 0) [a, b] = [b, a];
    [x, y] = [a, b];
    pool = at(Buffer.from("pool"), x.toBuffer(), y.toBuffer());
    vaultX = at(Buffer.from("vault_x"), pool.toBuffer());
    vaultY = at(Buffer.from("vault_y"), pool.toBuffer());
    lpMint = at(Buffer.from("lp_mint"), pool.toBuffer());
    const create = (mx: PublicKey, my: PublicKey) => dex.methods.createPool().accounts({
      payer: payer.publicKey, mintX: mx, mintY: my, pool: at(Buffer.from("pool"), mx.toBuffer(), my.toBuffer()),
      vaultX: at(Buffer.from("vault_x"), at(Buffer.from("pool"), mx.toBuffer(), my.toBuffer()).toBuffer()),
      vaultY: at(Buffer.from("vault_y"), at(Buffer.from("pool"), mx.toBuffer(), my.toBuffer()).toBuffer()),
      lpMint: at(Buffer.from("lp_mint"), at(Buffer.from("pool"), mx.toBuffer(), my.toBuffer()).toBuffer()),
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    await refused(() => create(y, x), "MintOrder");
    await create(x, y);
    await refused(() => create(x, y), "already in use");
    const p = await dex.account.pool.fetch(pool, "processed");
    assert.isTrue(p.mintX.equals(x) && p.mintY.equals(y) && p.vaultX.equals(vaultX) && p.lpMint.equals(lpMint));
    // The vaults' owner (token authority) is the pool's own address; the LP mint's authority too.
    const owner = (d: Buffer) => new PublicKey(d.subarray(32, 64));
    assert.isTrue(owner((await conn.getAccountInfo(vaultX, "processed"))!.data).equals(pool));
    const m = (await conn.getAccountInfo(lpMint, "processed"))!.data;
    assert.isTrue(new PublicKey(m.subarray(4, 36)).equals(pool));
    assert.equal(m.readUInt32LE(46), 0, "no freeze authority");
    // Alice and Bob get tokens and accounts.
    const tx = new Transaction();
    for (const who of [alice, bob]) {
      tx.add(ataIx(who.publicKey, x), ataIx(who.publicKey, y), ataIx(who.publicKey, lpMint), mintTo(x, ata(x, who.publicKey), BigInt(10_000_000_000_000)), mintTo(y, ata(y, who.publicKey), BigInt(1_000_000_000_000)));
    }
    await sendAndConfirmTransaction(conn, tx, [payer]);
    for (const who of [alice, bob]) await conn.confirmTransaction(await conn.requestAirdrop(who.publicKey, 1_000_000_000), "confirmed");
  });

  it("the first deposit sets the price and locks 1,000 LP units; a later one takes both sides in proportion, rounded in the pool's favour", async () => {
    const [ax, ay] = [BigInt(1_000_000_000_000), BigInt(100_000_000_000)]; // 1,000 x for 100 y
    await dex.methods.addLiquidity(new BN(ax.toString()), new BN(ay.toString()), new BN(1)).accounts(accts(alice)).signers([alice]).rpc();
    const first = isqrt(ax * ay) - BigInt(1_000);
    assert.equal(await bal(ata(lpMint, alice.publicKey)), first);
    assert.equal(big((await dex.account.pool.fetch(pool, "processed")).lockedLp), BigInt(1_000));
    assert.equal(await bal(vaultX), ax);
    // Bob offers 10% more x than the price needs: he gets LP for the smaller side, and keeps the rest.
    const [rx, ry, s] = [ax, ay, first + BigInt(1_000)];
    const [mx, my] = [BigInt(110_000_000_000), BigInt(10_000_000_000)];
    const lp = [mx * s / rx, my * s / ry].reduce((p, q) => (p < q ? p : q));
    const takeX = (lp * rx + s - BigInt(1)) / s, takeY = (lp * ry + s - BigInt(1)) / s;
    const before = [await bal(ata(x, bob.publicKey)), await bal(ata(y, bob.publicKey))];
    await refused(() => dex.methods.addLiquidity(new BN(mx.toString()), new BN(my.toString()), new BN((lp + BigInt(1)).toString())).accounts(accts(bob)).signers([bob]).rpc(), "Slippage");
    await dex.methods.addLiquidity(new BN(mx.toString()), new BN(my.toString()), new BN(lp.toString())).accounts(accts(bob)).signers([bob]).rpc();
    assert.equal(await bal(ata(lpMint, bob.publicKey)), lp);
    assert.equal(before[0] - (await bal(ata(x, bob.publicKey))), takeX);
    assert.equal(before[1] - (await bal(ata(y, bob.publicKey))), takeY);
    assert.isAtMost(Number(takeX), Number(mx));
  });

  it("a swap pays exactly the constant-product amount after a 0.25% fee, the fee stays in the pool, and the totals record it", async () => {
    const [rx, ry] = [await bal(vaultX), await bal(vaultY)];
    const a = BigInt(25_000_000_000);
    const want = out(a, rx, ry);
    await refused(() => dex.methods.swap(new BN(a.toString()), new BN((want + BigInt(1)).toString()), true).accounts({ user: bob.publicKey, pool, vaultX, vaultY, userX: ata(x, bob.publicKey), userY: ata(y, bob.publicKey), tokenProgram: TOKEN_PROGRAM_ID }).signers([bob]).rpc(), "Slippage");
    const yBefore = await bal(ata(y, bob.publicKey));
    await dex.methods.swap(new BN(a.toString()), new BN(want.toString()), true).accounts({ user: bob.publicKey, pool, vaultX, vaultY, userX: ata(x, bob.publicKey), userY: ata(y, bob.publicKey), tokenProgram: TOKEN_PROGRAM_ID }).signers([bob]).rpc();
    assert.equal((await bal(ata(y, bob.publicKey))) - yBefore, want);
    const [nx, ny] = [await bal(vaultX), await bal(vaultY)];
    assert.equal(nx, rx + a);
    assert.equal(ny, ry - want);
    assert.isTrue(nx * ny > rx * ry, "the fee stayed: x * y grew");
    // And back the other way.
    const b = BigInt(1_000_000_000);
    const back = out(b, ny, nx);
    await dex.methods.swap(new BN(b.toString()), new BN(back.toString()), false).accounts({ user: bob.publicKey, pool, vaultX, vaultY, userX: ata(x, bob.publicKey), userY: ata(y, bob.publicKey), tokenProgram: TOKEN_PROGRAM_ID }).signers([bob]).rpc();
    const p = await dex.account.pool.fetch(pool, "processed");
    assert.equal(big(p.swaps), BigInt(2));
    assert.equal(big(p.volumeX), a);
    assert.equal(big(p.volumeY), b);
    assert.equal(big(p.feesX), fee(a));
    assert.equal(big(p.feesY), fee(b));
  });

  it("a provider takes out its share of what the pool holds now (its fees included), and nobody else can take its units", async () => {
    const lp = await bal(ata(lpMint, bob.publicKey));
    // Alice can't spend Bob's LP units: the account must be the signer's own.
    await refused(() => dex.methods.removeLiquidity(new BN(lp.toString()), new BN(0), new BN(0)).accounts({ ...accts(alice), userLp: ata(lpMint, bob.publicKey) }).signers([alice]).rpc(), "ConstraintTokenOwner");
    const [rx, ry] = [await bal(vaultX), await bal(vaultY)];
    const supply = big((await conn.getTokenSupply(lpMint, "processed")).value.amount) + BigInt(1_000);
    const [ox, oy] = [lp * rx / supply, lp * ry / supply];
    await refused(() => dex.methods.removeLiquidity(new BN(lp.toString()), new BN((ox + BigInt(1)).toString()), new BN(0)).accounts(accts(bob)).signers([bob]).rpc(), "Slippage");
    const before = [await bal(ata(x, bob.publicKey)), await bal(ata(y, bob.publicKey))];
    await dex.methods.removeLiquidity(new BN(lp.toString()), new BN(ox.toString()), new BN(oy.toString())).accounts(accts(bob)).signers([bob]).rpc();
    assert.equal((await bal(ata(x, bob.publicKey))) - before[0], ox);
    assert.equal((await bal(ata(y, bob.publicKey))) - before[1], oy);
    assert.equal(await bal(ata(lpMint, bob.publicKey)), BigInt(0));
    // Alice takes everything she holds: the locked 1,000 units' share stays behind for good.
    const all = await bal(ata(lpMint, alice.publicKey));
    await dex.methods.removeLiquidity(new BN(all.toString()), new BN(0), new BN(0)).accounts(accts(alice)).signers([alice]).rpc();
    assert.isAbove(Number(await bal(vaultX)), 0);
    assert.isAbove(Number(await bal(vaultY)), 0);
    assert.equal(big((await conn.getTokenSupply(lpMint, "processed")).value.amount), BigInt(0));
  });
});
