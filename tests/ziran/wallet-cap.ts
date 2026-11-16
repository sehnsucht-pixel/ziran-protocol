// One NFT a wallet a window (147A-147E), on a local chain with two chore helpers keeping it
// moving. The test build mints every ticket up to a draw's slots (1 in 1), so Alice's three
// tickets in one draw all win: the first mints, the second lapses (refused, then refunded), and
// her tickets in the window's later draws are refused. The next window she mints again. A win
// kept back from an older window can't be minted after a newer one; it lapses too. A mining
// key counts as its holder's wallet.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { expect } from "chai";
import * as fs from "fs";
import { ChoreRunner, Ziran, drawTimes, errorName, ticketChallenge, windowStart } from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 100; // chapter 2: 80 slots a window, 13 or 14 a draw
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

describe("ziran: one NFT a wallet a window (147)", function () {
  this.timeout(1_800_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const z = new Ziran(program);
  const solve = nodeSolver();
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  const carol = Keypair.generate();
  const key = Keypair.generate();
  const helperKeys = [Keypair.generate(), Keypair.generate()];
  let helpers: ChoreRunner[] = [];

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function until(what: string, secs: number, done: () => Promise<boolean>) {
    const end = (await z.chainTime()) + secs;
    while (!(await done())) {
      if ((await z.chainTime()) > end) throw new Error(`${what}: not within ${secs}s`);
      await sleep(500);
    }
  }
  async function errorOf(p: Promise<unknown>): Promise<string> {
    try { await p; } catch (e) { return errorName(e); }
    return "no error";
  }
  /** The first draw of window `w` with slots, once the window is open. */
  async function firstDraw(w: number): Promise<number> {
    const t = drawTimes(z.timing, w, 0)!;
    while ((await z.chainTime()) < t.start) await sleep(300);
    await until(`window ${w} open`, 30, async () => (await z.entry(w)).openedSlot !== 0);
    return 0;
  }
  /** A ticket for `who` in draw (w, d), made by `signer` (the wallet, or its key). */
  async function ticket(signer: Keypair, who: PublicKey, w: number, d: number): Promise<PublicKey> {
    const { seed, difficulty } = await z.ensureDrawOpen(signer, w, d);
    const { nonce, digest } = await solve(ticketChallenge(seed, w, d, who), difficulty);
    await z.send([z.ticketIxFor(signer.publicKey, who, w, d, nonce, digest)], [signer], 600_000);
    return z.addr.ticket(w, d, who, nonce);
  }
  /** A ticket's try: the program's answer, or "no error". */
  async function tryTicket(signer: Keypair, who: PublicKey, w: number, d: number): Promise<string> {
    const { seed, difficulty } = await z.ensureDrawOpen(signer, w, d);
    const { nonce, digest } = await solve(ticketChallenge(seed, w, d, who), difficulty);
    return errorOf(z.send([z.ticketIxFor(signer.publicKey, who, w, d, nonce, digest)], [signer], 600_000));
  }
  const rolled = (t: PublicKey) => until("the draw's roll", 90, async () => (await z.ticketWon(t)) !== null);
  async function mint(signer: Keypair, who: PublicKey, t: PublicKey): Promise<string> {
    const tk = await z.acct.ticket.fetch(t);
    const rec = await z.acct.drawRecord.fetch(z.addr.drawRecord(tk.position));
    const [out] = await z.mintMany(signer, [{ ticket: t, window: rec.window, draw: rec.drawInWindow }], who);
    return out.number !== null ? "no error" : errorName(out.error);
  }

  it("starts Genesis", async () => {
    for (const k of [alice, bob, carol, key, ...helperKeys])
      await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    const start = (await conn.getBlockTime(await conn.getSlot("confirmed")))! + 6;
    const ix = await program.methods.initialize(new BN(start), FIRST).accounts({ deployer: provider.wallet.publicKey, almanac: almanac.publicKey, programData } as any).instruction();
    const create = SystemProgram.createAccount({
      fromPubkey: provider.wallet.publicKey,
      newAccountPubkey: almanac.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(ALMANAC_SPACE),
      space: ALMANAC_SPACE,
      programId: program.programId,
    });
    await provider.sendAndConfirm(new Transaction().add(create, ix), [almanac]);
    await z.load();
    helpers = helperKeys.map((k) => new ChoreRunner(z, k, () => {}, { turnMs: 4_000 }));
    for (const h of helpers) h.start(1_000);
    await z.send([z.setMiningKeyIx(carol.publicKey, key.publicKey)], [carol]);
    expect(await z.lastMintWindow(alice.publicKey)).to.equal(null, "no record before a first mint");
  });

  let keptBack: PublicKey | null = null;
  it("three wins in one draw: one mints, the second is refused and refunded, later draws refuse her (147A-147C)", async () => {
    const w = FIRST;
    const d = await firstDraw(w);
    const mine = [await ticket(alice, alice.publicKey, w, d), await ticket(alice, alice.publicKey, w, d), await ticket(alice, alice.publicKey, w, d)];
    const bobs = await ticket(bob, bob.publicKey, w, d);
    await rolled(mine[0]);
    for (const t of [...mine, bobs]) expect(await z.ticketWon(t), "1 in 1 in the test build").to.equal(true);
    expect(await mint(alice, alice.publicKey, mine[0])).to.equal("no error");
    expect(await z.lastMintWindow(alice.publicKey)).to.equal(w);
    expect(await mint(alice, alice.publicKey, mine[1])).to.equal("WalletMintedThisWindow");
    // Bob's own wallet: his first mint, unaffected by Alice's.
    expect(await mint(bob, bob.publicKey, bobs)).to.equal("no error");
    // The lapsed win: refunded like a loss - to whoever paid it, by anyone.
    const before = await conn.getBalance(alice.publicKey, "confirmed");
    await z.send([z.closeTicketIx(mine[1], alice.publicKey, (await z.acct.ticket.fetch(mine[1])).position)], [bob]);
    expect(await conn.getAccountInfo(mine[1])).to.equal(null);
    expect(await conn.getBalance(alice.publicKey, "confirmed")).to.be.greaterThan(before, "its rent back to Alice");
    // A later draw of the same window: refused before any work counts.
    const now = await z.chainTime();
    const later = [1, 2, 3, 4, 5].find((x) => { const t = drawTimes(z.timing, w, x)!; return now >= t.start - 1 && now < t.end - 4; });
    expect(later, "a later draw of the window still running").to.not.equal(undefined);
    while ((await z.chainTime()) < drawTimes(z.timing, w, later!)!.start) await sleep(300);
    expect(await tryTicket(alice, alice.publicKey, w, later!)).to.equal("WalletMintedThisWindow");
    keptBack = mine[2];
  });

  it("the next window she mints again; a win kept back from an older window lapses (147A, 147B)", async () => {
    const w = FIRST + 1;
    const d = await firstDraw(w);
    const t = await ticket(alice, alice.publicKey, w, d);
    await rolled(t);
    expect(await mint(alice, alice.publicKey, t)).to.equal("no error");
    expect(await z.lastMintWindow(alice.publicKey)).to.equal(w);
    // The third win of window 100, kept back: now older than her latest mint.
    expect(await mint(alice, alice.publicKey, keptBack!)).to.equal("WalletMintedThisWindow");
    await z.closeTicket(alice, keptBack!);
    expect(await conn.getAccountInfo(keptBack!)).to.equal(null, "refunded");
    const rec = await z.acct.walletRecord.fetch(z.addr.walletRecord(alice.publicKey));
    expect(rec.minted).to.equal(2);
  });

  it("a mining key counts as its holder's wallet (147E)", async () => {
    const w = FIRST + 2;
    const d = await firstDraw(w);
    const a = await ticket(key, carol.publicKey, w, d);
    const b = await ticket(key, carol.publicKey, w, d);
    await rolled(a);
    expect(await mint(key, carol.publicKey, a)).to.equal("no error");
    expect(await z.lastMintWindow(carol.publicKey)).to.equal(w, "Carol's record, not the key's");
    expect(await z.lastMintWindow(key.publicKey)).to.equal(null);
    expect(await mint(key, carol.publicKey, b)).to.equal("WalletMintedThisWindow");
    // Paid by the key, owned by Carol: its rent back to the key.
    const before = await conn.getBalance(key.publicKey, "confirmed");
    await z.closeTicket(alice, b);
    expect(await conn.getBalance(key.publicKey, "confirmed")).to.be.greaterThan(before);
    // Carol's own wallet is the same wallet: refused in the window's later draws too.
    const now = await z.chainTime();
    const later = [1, 2, 3, 4, 5].find((x) => { const t = drawTimes(z.timing, w, x)!; return now >= t.start - 1 && now < t.end - 4; });
    expect(later).to.not.equal(undefined);
    while ((await z.chainTime()) < drawTimes(z.timing, w, later!)!.start) await sleep(300);
    expect(await tryTicket(carol, carol.publicKey, w, later!)).to.equal("WalletMintedThisWindow");
  });

  after(() => { for (const h of helpers) h.stop(); });
});
