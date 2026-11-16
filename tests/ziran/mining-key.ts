// The mining key (126H, 140A-140G, 141A-141C) and a late window close's NFT count (141D), on a
// local chain with two chore helpers keeping it moving. Alice names a key; it makes her
// tickets, mints her wins and sends her proofs while she signs nothing - everything earned is
// hers, the key pays its own way and gets its rent back. A stranger's key, an old key and a
// removed one are refused; the key can't do what only a holder may; a sold NFT isn't covered.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { ChoreRunner, Ziran, coreOwner, drawTimes, errorName, findProofs, ticketChallenge, windowEnd, windowStart } from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 100;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

describe("ziran: the mining key (126H, 140, 141)", function () {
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
  const key = Keypair.generate();
  const key2 = Keypair.generate();
  const mallory = Keypair.generate();
  const helperKeys = [Keypair.generate(), Keypair.generate()];
  let helpers: ChoreRunner[] = [];

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function waitUntil(t: number) {
    while ((await z.chainTime()) < t) await sleep(500);
  }
  async function until(what: string, secs: number, done: () => Promise<boolean>) {
    const end = (await z.chainTime()) + secs;
    while (!(await done())) {
      if ((await z.chainTime()) > end) throw new Error(`${what}: not within ${secs}s`);
      await sleep(500);
    }
  }
  /** The program's error name a sending refused with, or "no error". */
  async function errorOf(p: Promise<unknown>): Promise<string> {
    try { await p; } catch (e) { return errorName(e); }
    return "no error";
  }
  const lamports = async (k: PublicKey) => conn.getBalance(k, "confirmed");
  async function ziran(k: PublicKey): Promise<number> {
    try { return Number((await getAccount(conn, z.ziranAccount(k), "confirmed")).amount); } catch { return 0; }
  }
  /** The window running now. */
  async function currentWindow(): Promise<number> {
    const now = await z.chainTime();
    return FIRST + Math.floor((now - windowStart(z.timing, FIRST)!) / z.timing.windowSecs);
  }
  /** A draw taking tickets with at least 4 s left in it; waits for the next if not. */
  async function liveDraw(): Promise<{ w: number; d: number }> {
    for (;;) {
      const now = await z.chainTime();
      const w = await currentWindow();
      for (let d = 0; d < 6; d++) {
        const t = drawTimes(z.timing, w, d)!;
        if (now >= t.start && now < t.end - 4) {
          await until(`window ${w} open`, 30, async () => (await z.entry(w)).openedSlot !== 0);
          return { w, d };
        }
      }
      await sleep(1_000);
    }
  }
  /** The key makes a ticket for `holder` in draw (w, d): returns its address. */
  async function ticketByKey(k: Keypair, holder: PublicKey, w: number, d: number): Promise<PublicKey> {
    const { seed, difficulty } = await z.ensureDrawOpen(k, w, d);
    const { nonce, digest } = await solve(ticketChallenge(seed, w, d, holder), difficulty);
    await z.send([z.submitTicketByKeyIx(k.publicKey, holder, w, d, nonce, digest)], [k], 600_000);
    return z.addr.ticket(w, d, holder, nonce);
  }
  // Core's TransferV1 (discriminator 14), as tests/ziran/seats.ts: the holder gives the NFT away.
  function transfer(from: Keypair, n: number, to: PublicKey) {
    const keys = [
      { pubkey: z.addr.asset(n), isSigner: false, isWritable: true },
      { pubkey: z.addr.collection, isSigner: false, isWritable: false },
      { pubkey: from.publicKey, isSigner: true, isWritable: true },
      { pubkey: CORE, isSigner: false, isWritable: false },
      { pubkey: to, isSigner: false, isWritable: false },
      { pubkey: CORE, isSigner: false, isWritable: false },
      { pubkey: CORE, isSigner: false, isWritable: false },
    ];
    return provider.sendAndConfirm(new Transaction().add(new TransactionInstruction({ programId: CORE, keys, data: Buffer.from([14, 0]) })), [from]);
  }
  const startHelpers = () => {
    helpers = helperKeys.map((k) => new ChoreRunner(z, k, () => {}, { turnMs: 4_000 }));
    for (const h of helpers) h.start(1_000);
  };
  const stopHelpers = () => { for (const h of helpers) h.stop(); };

  it("starts Genesis; Alice names her key - one approval, nothing else of hers needed after", async () => {
    for (const k of [alice, bob, key, key2, mallory, ...helperKeys])
      await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    const slot = await conn.getSlot("confirmed");
    const start = (await conn.getBlockTime(slot))! + 6;
    const ix = await program.methods
      .initialize(new BN(start), FIRST)
      .accounts({ deployer: provider.wallet.publicKey, almanac: almanac.publicKey, programData } as any)
      .instruction();
    const create = SystemProgram.createAccount({
      fromPubkey: provider.wallet.publicKey,
      newAccountPubkey: almanac.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(ALMANAC_SPACE),
      space: ALMANAC_SPACE,
      programId: program.programId,
    });
    await provider.sendAndConfirm(new Transaction().add(create, ix), [almanac]);
    await z.load();
    startHelpers();
    await z.send([z.setMiningKeyIx(alice.publicKey, key.publicKey)], [alice]);
    expect((await z.miningKeyOf(alice.publicKey))!.toBase58()).to.equal(key.publicKey.toBase58());
    expect(await z.miningKeyOf(bob.publicKey)).to.equal(null);
    await waitUntil(start);
  });

  const won: PublicKey[] = [];
  let tw0 = 0, td0 = 0;
  const lost: { t: PublicKey; position: number; lapsed?: boolean }[] = [];
  it("the key makes Alice's tickets: hers, their rent the key's; a stranger's key is refused (140A, 140F, 141B)", async () => {
    const before = await lamports(key.publicKey);
    const aliceBefore = await lamports(alice.publicKey);
    const { w: tw, d: td } = await liveDraw();
    const mine: PublicKey[] = [];
    for (let i = 0; i < 4; i++) mine.push(await ticketByKey(key, alice.publicKey, tw, td));
    for (const t of mine) {
      const tk = await z.acct.ticket.fetch(t);
      expect(tk.owner.toBase58()).to.equal(alice.publicKey.toBase58(), "the ticket is Alice's");
      expect(tk.payer.toBase58()).to.equal(key.publicKey.toBase58(), "its rent the key's");
    }
    expect(await lamports(alice.publicKey)).to.equal(aliceBefore, "Alice spent nothing");
    expect(before - (await lamports(key.publicKey))).to.be.greaterThan(0);
    console.log(`      cost: 4 tickets ${(before - (await lamports(key.publicKey))) / 1e9} SOL from the key`);
    // Mallory's key, for Alice: refused.
    const { seed, difficulty } = (await z.openDraw(tw, td))!;
    const { nonce, digest } = await solve(ticketChallenge(seed, tw, td, alice.publicKey), difficulty);
    expect(await errorOf(z.send([z.submitTicketByKeyIx(mallory.publicKey, alice.publicKey, tw, td, nonce, digest)], [mallory], 600_000))).to.equal("NotTheMiningKey");
    // Bob has named no key: a key for him finds no record.
    const bobs = await solve(ticketChallenge(seed, tw, td, bob.publicKey), difficulty);
    expect(await errorOf(z.send([z.submitTicketByKeyIx(key.publicKey, bob.publicKey, tw, td, bobs.nonce, bobs.digest)], [key], 600_000))).to.equal("AccountNotInitialized");
    // The draw ends and rolls; the helpers close it and capture its roll.
    await until(`draw ${tw}.${td} rolled`, 60, async () => (await z.ticketWon(mine[0])) !== null);
    tw0 = tw; td0 = td;
    for (const t of mine) {
      if (await z.ticketWon(t)) won.push(t);
      else lost.push({ t, position: (await z.acct.ticket.fetch(t)).position });
    }
    expect(won.length, "at least one win among four tickets").to.be.greaterThan(0);
  });

  const nfts: number[] = [];
  it("the key mints Alice's wins: the NFT hers, its rent the key's, the ticket's rent back to the key (140B, 141C)", async () => {
    // One NFT a wallet a window (147A, 147E): the key mints Alice's first win; her others in
    // the same draw lapse and are refunded to the key below, like losses.
    for (const t of won.slice(1)) lost.push({ t, position: (await z.acct.ticket.fetch(t)).position, lapsed: true });
    for (const t of won.slice(0, 1)) {
      const before = await lamports(key.publicKey);
      // As the site mints (142B): the key signs, the wins Alice's.
      const [out] = await z.mintMany(key, [{ ticket: t, window: tw0, draw: td0 }], alice.publicKey);
      expect(out.number, String(out.error)).to.not.equal(null);
      const number = out.number!;
      nfts.push(number);
      expect((await coreOwner(conn, z.addr.asset(number)))!.toBase58()).to.equal(alice.publicKey.toBase58(), "Alice owns it");
      const rec = await z.acct.nftRecord.fetch(z.addr.nftRecord(number));
      expect(rec.lastHolder.toBase58()).to.equal(alice.publicKey.toBase58());
      expect(await conn.getAccountInfo(t)).to.equal(null, "the ticket closed");
      expect(before - (await lamports(key.publicKey))).to.be.greaterThan(0, "the key paid the NFT's rent, less the ticket's back");
      console.log(`      cost: a win minted ${(before - (await lamports(key.publicKey))) / 1e9} SOL from the key, net of the ticket's rent back`);
    }
    // A second win in the window can't be minted, by the key or by Alice (147A, 147E).
    for (const l of lost.filter((x) => x.lapsed)) {
      const [out] = await z.mintMany(key, [{ ticket: l.t, window: tw0, draw: td0 }], alice.publicKey);
      expect(errorName(out.error)).to.equal("WalletMintedThisWindow");
    }
    // Losing tickets and lapsed wins: their rent back to the key - to the key only.
    for (const l of lost) {
      expect(await errorOf(z.send([z.closeTicketIx(l.t, alice.publicKey, l.position)], [mallory]))).to.equal("NotTheOwner");
      const before = await lamports(key.publicKey);
      await z.send([z.closeTicketIx(l.t, key.publicKey, l.position, alice.publicKey)], [mallory]);
      expect((await lamports(key.publicKey)) - before).to.be.greaterThan(0, "the rent back to the key");
      console.log(`      cost: a losing ticket's refund ${((await lamports(key.publicKey)) - before) / 1e9} SOL back to the key`);
    }
  });

  it("the key sends Alice's proofs: the seat hers; it can't send as a holder or burn (140A, 140B)", async () => {
    const n = nfts[0];
    const w = await currentWindow();
    await until(`window ${w} open`, 30, async () => (await z.entry(w)).openedSlot !== 0);
    const e = await z.entry(w);
    const counters = findProofs(e.seed, w, z.addr.asset(n), 5, z.seatBits);
    const beforeProofs = await lamports(key.publicKey);
    await z.send([z.submitProofsByKeyIx(key.publicKey, alice.publicKey, w, n, counters)], [key]);
    console.log(`      cost: a seat's proofs ${(beforeProofs - (await lamports(key.publicKey))) / 1e9} SOL from the key`);
    const seat = await z.seat(n);
    expect(seat.holder.toBase58()).to.equal(alice.publicKey.toBase58(), "Alice's seat");
    expect(seat.proofs).to.equal(5);
    // As if it were the holder: it isn't.
    const more = findProofs(e.seed, w, z.addr.asset(n), 2, z.seatBits, counters[counters.length - 1] + BigInt(1));
    expect(await errorOf(z.send([z.submitProofsIx(key.publicKey, w, n, more)], [key]))).to.equal("NotTheHolder");
    // Burning is the holder's alone.
    expect(await errorOf(z.send([z.burnNftIx(key.publicKey, n)], [key]))).to.not.equal("no error");
    expect((await z.acct.nftRecord.fetch(z.addr.nftRecord(n))).burnedAt.toNumber()).to.equal(0);
    // The seat's pay goes to Alice; the key gets none.
    await waitUntil(windowEnd(z.timing, w)!);
    await until(`window ${w} closed and rolled`, 90, async () => (await z.entry(w)).rollCaptured);
    // Until Alice has a ZIRAN account only she (or the NFT's holder) can open it: the key's
    // settle is refused (107E's rule), hers opens it and is paid.
    expect(await errorOf(z.settle(key, n))).to.equal("HolderHasNoZiranAccount");
    await z.settle(alice, n);
    expect(await ziran(alice.publicKey)).to.be.greaterThan(0, "Alice paid");
    expect(await ziran(key.publicKey)).to.equal(0, "the key holds nothing");
  });

  it("a sold NFT isn't covered: its new holder's, not Alice's (140C)", async () => {
    const n = nfts[0];
    await transfer(alice, n, bob.publicKey);
    const w = await currentWindow();
    await until(`window ${w} open`, 30, async () => (await z.entry(w)).openedSlot !== 0);
    const e = await z.entry(w);
    const counters = findProofs(e.seed, w, z.addr.asset(n), 2, z.seatBits);
    expect(await errorOf(z.send([z.submitProofsByKeyIx(key.publicKey, alice.publicKey, w, n, counters)], [key]))).to.equal("NotTheHolder");
  });

  it("a new key replaces the old; a removed key is refused (140C, 140G)", async () => {
    await z.send([z.setMiningKeyIx(alice.publicKey, key2.publicKey)], [alice]);
    expect((await z.miningKeyOf(alice.publicKey))!.toBase58()).to.equal(key2.publicKey.toBase58());
    // A window after the one Alice minted in (147C: none of its later draws take her tickets).
    let { w: ww, d: dd } = await liveDraw();
    while (ww <= tw0) { await sleep(1_000); ({ w: ww, d: dd } = await liveDraw()); }
    const { seed, difficulty } = await z.ensureDrawOpen(key2, ww, dd);
    const a = await solve(ticketChallenge(seed, ww, dd, alice.publicKey), difficulty);
    expect(await errorOf(z.send([z.submitTicketByKeyIx(key.publicKey, alice.publicKey, ww, dd, a.nonce, a.digest)], [key], 600_000))).to.equal("NotTheMiningKey");
    await z.send([z.ticketIxFor(key2.publicKey, alice.publicKey, ww, dd, a.nonce, a.digest)], [key2], 600_000);
    const before = await lamports(alice.publicKey);
    await z.send([z.clearMiningKeyIx(alice.publicKey)], [alice]);
    expect(await z.miningKeyOf(alice.publicKey)).to.equal(null);
    expect((await lamports(alice.publicKey)) - before).to.be.greaterThan(0, "the record's rent back to Alice");
    const b = await solve(ticketChallenge(seed, ww, dd, alice.publicKey), difficulty);
    expect(await errorOf(z.send([z.submitTicketByKeyIx(key2.publicKey, alice.publicKey, ww, dd, b.nonce, b.digest)], [key2], 600_000))).to.equal("AccountNotInitialized");
  });

  it("the site's turning on: one approval names the key, opens the ZIRAN account, funds the key; sending it all back empties it (142A, 142E)", async () => {
    const carol = Keypair.generate();
    const key3 = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(carol.publicKey, 2 * LAMPORTS_PER_SOL), "confirmed");
    expect(await conn.getAccountInfo(z.ziranAccount(carol.publicKey))).to.equal(null, "no ZIRAN account yet");
    await z.sendAs(carol, z.miningKeyOnIxs(carol.publicKey, key3.publicKey, 0.05 * LAMPORTS_PER_SOL));
    expect((await z.miningKeyOf(carol.publicKey))!.toBase58()).to.equal(key3.publicKey.toBase58());
    expect(await conn.getAccountInfo(z.ziranAccount(carol.publicKey))).to.not.equal(null, "her ZIRAN account opened");
    expect(await lamports(key3.publicKey)).to.equal(0.05 * LAMPORTS_PER_SOL);
    // Again, with the account there: the opening is skipped, not refused.
    await z.sendAs(carol, z.miningKeyOnIxs(carol.publicKey, key3.publicKey, 0));
    // Send it all back (the helper card, 142E): everything less the fee, the key left empty.
    const b = await lamports(key3.publicKey);
    // As it was before 142: 5,000 held back, the priority price on the default compute limit -
    // refused, the key's SOL stuck.
    expect(await errorOf(z.send([SystemProgram.transfer({ fromPubkey: key3.publicKey, toPubkey: carol.publicKey, lamports: b - 5_000 })], [key3]))).to.not.equal("no error");
    await z.send([SystemProgram.transfer({ fromPubkey: key3.publicKey, toPubkey: carol.publicKey, lamports: b - 5_001 })], [key3], 1_000);
    expect(await lamports(key3.publicKey)).to.equal(0);
  });

  it("a window closed late pays by the NFTs alive at its end, not those born since (141D)", async () => {
    // The helpers stop; window W ends unclosed; W+1 opens on time, noting the NFTs alive then.
    stopHelpers();
    const W = (await currentWindow()) + 1;
    await waitUntil(windowStart(z.timing, W)!);
    await until(`window ${W} opened`, 20, async () => { try { await z.send([z.openWindowIx(W)], [mallory]); } catch { /* already */ } return (await z.entry(W)).openedSlot !== 0; });
    await waitUntil(windowEnd(z.timing, W)!);
    await z.send([z.openWindowIx(W + 1)], [mallory]);
    const alive = (await z.ledger()).nftCount - (await z.ledger()).burned;
    expect((await z.entry(W + 1)).nftCount).to.equal(alive, "noted at W+1's opening");
    // An NFT born in W+1: its draw opened, a ticket, closed, rolled, minted - by hand.
    const { seed, difficulty } = await z.ensureDrawOpen(alice, W + 1, 0);
    const s = await solve(ticketChallenge(seed, W + 1, 0, alice.publicKey), difficulty);
    await z.send([z.submitTicketIx(alice.publicKey, W + 1, 0, s.nonce, s.digest)], [alice], 600_000);
    const t = z.addr.ticket(W + 1, 0, alice.publicKey, s.nonce);
    await waitUntil(windowStart(z.timing, W + 1)! + z.timing.windowSecs / 6);
    await z.send([z.closeDrawIx(W + 1, 0)], [mallory]);
    await until("draw (W+1).0's roll", 40, async () => {
      if ((await z.drawRecord(W + 1, 0))!.rollCaptured) return true;
      try { await z.send([z.captureDrawRollIx(W + 1, 0)], [mallory]); } catch { /* not yet */ }
      return false;
    });
    expect(await z.ticketWon(t)).to.equal(true, "the only ticket in an uncontested draw wins");
    await z.mintFrom(alice, t);
    expect((await z.ledger()).nftCount - (await z.ledger()).burned).to.equal(alive + 1, "one more NFT now");
    // W closes late: by the count at W+1's opening, not the live one.
    await z.send([z.closeWindowIx(W)], [mallory]);
    expect((await z.entry(W)).nftCount).to.equal(alive, "the NFTs alive at W's end");
    startHelpers();
  });

  after(() => stopHelpers());
});
