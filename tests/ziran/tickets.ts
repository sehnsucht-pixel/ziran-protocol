// Piece 3 (83A-83K): tickets, draws, the roll, minting the winners' NFTs, expiry.
//
// Runs on its own fresh local chain with the test build: 60-second windows (six
// 10-second draws), tickets from 2 bits (floor 1), 8 reused draw records. Genesis starts
// at character 5280, in chapter 81, where each window has one NFT slot, in its last draw.
// About 6 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { expect } from "chai";
import * as fs from "fs";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { closeWindow } from "./helpers";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const SOLVER = "tools/ziran-ticket/target/release/ziran-ticket";

const WINDOW_SECS = 60;
const DRAW_SECS = 10;
const FIRST = 5280; // chapter 81 is characters 5231-5287
const RING = 8;
const ALMANAC_SPACE = 8 + 5_288 * 80;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

describe("ziran: tickets and draws (piece 3)", function () {
  this.timeout(1_200_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const pda = (...seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const genesis = pda(Buffer.from("genesis"));
  const ledger = pda(Buffer.from("ledger"));
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  let start = 0;

  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const drawIndex = (w: number, d: number) => w * 6 + d;
  const position = (w: number, d: number) => drawIndex(w, d) % RING;
  const drawRecord = (w: number, d: number) => pda(Buffer.from("draw"), Buffer.from([position(w, d)]));
  const ticketAddr = (w: number, d: number, owner: PublicKey, nonce: Buffer) =>
    pda(Buffer.from("ticket"), u32(w), Buffer.from([d]), owner.toBuffer(), nonce);
  const windowStart = (w: number) => start + (w - FIRST) * WINDOW_SECS; // no chapter ends in this run
  const drawStart = (w: number, d: number) => windowStart(w) + d * DRAW_SECS;

  async function chainTime(): Promise<number> {
    const slot = await conn.getSlot("confirmed");
    return (await conn.getBlockTime(slot))!;
  }
  async function waitUntil(t: number) {
    while ((await chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  async function waitSlots(n: number) {
    const s = await conn.getSlot("confirmed");
    while ((await conn.getSlot("confirmed")) < s + n) await new Promise((r) => setTimeout(r, 400));
  }
  async function errorOf(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (e: any) {
      return e?.error?.errorCode?.code ?? String(e);
    }
    return "no error";
  }
  async function fund(k: Keypair) {
    await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
  }
  async function seedOf(w: number): Promise<Buffer> {
    return Buffer.from((await (program.account as any).almanac.fetch(almanac.publicKey)).entries[w].seed);
  }
  // Opening a draw (102A): its seed, difficulty and record.
  const openDraw = (w: number, d: number) =>
    program.methods.openDraw(w, d, position(w, d)).accounts({ almanac: almanac.publicKey, drawRecord: drawRecord(w, d) } as any).rpc();
  /** Open the draw (if it isn't) and return its seed, which its tickets' puzzles use. */
  async function drawSeedOf(w: number, d: number): Promise<Buffer> {
    const r = await (program.account as any).drawRecord.fetch(drawRecord(w, d)).catch(() => null);
    if (!r || !r.inUse || r.draw.toNumber() !== drawIndex(w, d)) await openDraw(w, d);
    return Buffer.from((await record(w, d)).seed);
  }
  // A ticket's puzzle, as the program builds it (83A).
  function challenge(seed: Buffer, w: number, d: number, wallet: PublicKey): string {
    return createHash("sha256")
      .update(Buffer.concat([Buffer.from("ziran-ticket"), seed, u32(w), Buffer.from([d]), wallet.toBuffer()]))
      .digest("hex");
  }
  function solve(ch: string, bits: number, count: number, firstNonce = 0, below?: number): { nonce: Buffer; digest: Buffer }[] {
    const args = [ch, String(bits), String(count), String(firstNonce)];
    if (below !== undefined) args.push(String(below));
    return execFileSync(SOLVER, args, { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((l) => {
        const [n, d] = l.split(" ");
        return { nonce: Buffer.from(n, "hex"), digest: Buffer.from(d, "hex") };
      });
  }
  const submit = (who: Keypair, w: number, d: number, s: { nonce: Buffer; digest: Buffer }) =>
    program.methods
      .submitTicket(w, d, position(w, d), [...s.nonce], [...s.digest])
      .accounts({
        wallet: who.publicKey,
        drawRecord: drawRecord(w, d),
        ticket: ticketAddr(w, d, who.publicKey, s.nonce),
      } as any)
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })])
      .signers([who])
      .rpc();
  const openWindow = (w: number) => program.methods.openWindow(w).accounts({ genesis, almanac: almanac.publicKey }).rpc();
  const record = async (w: number, d: number) => (program.account as any).drawRecord.fetch(drawRecord(w, d));

  // The winner rule, as the program has it (83E, 95C): k is the draw's stored winners.
  function isWinner(roll: number[], n: number, k: number, i: number): boolean {
    if (k === 0) return false;
    if (n <= k) return i < n;
    const N = BigInt(n);
    const r0 = Buffer.from(roll.slice(0, 8)).readBigUInt64LE();
    const r1 = Buffer.from(roll.slice(8, 16)).readBigUInt64LE();
    const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
    let a = 1n + (r0 % (N - 1n));
    while (gcd(a, N) !== 1n) a = (a % (N - 1n)) + 1n;
    const place = (a * BigInt(i) + (r1 % N)) % N;
    return place < BigInt(k);
  }
  async function settleDraw(w: number, d: number) {
    await waitUntil(drawStart(w, d) + DRAW_SECS);
    if (d === 5) {
      // A window's last draw closes after the window itself (85A).
      expect(await errorOf(program.methods.closeDraw(w, d, position(w, d)).accounts({ genesis, almanac: almanac.publicKey, drawRecord: drawRecord(w, d) } as any).rpc())).to.equal("WindowNotClosed");
      await closeWindow(program, almanac.publicKey, w);
    }
    await program.methods.closeDraw(w, d, position(w, d)).accounts({ genesis, almanac: almanac.publicKey, drawRecord: drawRecord(w, d) } as any).rpc();
    expect(await errorOf(program.methods.closeDraw(w, d, position(w, d)).accounts({ genesis, almanac: almanac.publicKey, drawRecord: drawRecord(w, d) } as any).rpc())).to.equal("DrawAlreadyClosed");
    for (;;) {
      const err = await errorOf(program.methods.captureDrawRoll(w, d, position(w, d)).accounts({ genesis, almanac: almanac.publicKey, drawRecord: drawRecord(w, d) } as any).rpc());
      if (err === "no error") break;
      expect(err).to.equal("RollNotYet");
      await waitSlots(8);
    }
  }
  const closeTicket = async (t: PublicKey, owner: PublicKey) => {
    const tk = await (program.account as any).ticket.fetch(t);
    return program.methods
      .closeTicket()
      .accounts({ ticket: t, owner, drawRecord: pda(Buffer.from("draw"), Buffer.from([tk.position])) } as any)
      .rpc();
  };
  const mint = (who: Keypair, w: number, d: number, t: PublicKey, number: number) =>
    program.methods
      .mintNft(w, d, position(w, d), number)
      .accounts({ wallet: who.publicKey, ticket: t, drawRecord: drawRecord(w, d) } as any)
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
      .signers([who])
      .rpc();

  type Entry = { who: Keypair; t: PublicKey; number: number };
  const round1: Entry[] = [];
  const round2: Entry[] = [];

  it("initializes, with the ledger at the starting difficulty (83J)", async () => {
    await Promise.all([fund(alice), fund(bob)]);
    start = (await chainTime()) + 6;
    const ix = await program.methods
      .initialize(new BN(start), FIRST)
      .accounts({ deployer: provider.wallet.publicKey, almanac: almanac.publicKey, programData } as any)
      .instruction();
    const space = ALMANAC_SPACE;
    const create = SystemProgram.createAccount({
      fromPubkey: provider.wallet.publicKey,
      newAccountPubkey: almanac.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(space),
      space,
      programId: program.programId,
    });
    await provider.sendAndConfirm(new Transaction().add(create, ix), [almanac]);
    const l = await (program.account as any).ledger.fetch(ledger);
    expect(l.difficulty).to.equal(2);
    expect(l.nftCount).to.equal(0);
    expect(l.currentDraw.toString()).to.equal("18446744073709551615");
  });

  it("opens only a draw with slots, while it runs, after its window (83C, 102A)", async () => {
    await waitUntil(windowStart(FIRST));
    expect(await errorOf(openDraw(FIRST, 0))).to.equal("NoSlotsInDraw");
    expect(await errorOf(openDraw(FIRST, 5))).to.equal("DrawNotStarted");
    await openWindow(FIRST);
    // A ticket for a draw nobody has opened has nothing to go to.
    const s = solve(challenge(await seedOf(FIRST), FIRST, 0, alice.publicKey), 2, 1)[0];
    expect(await errorOf(submit(alice, FIRST, 0, s))).to.match(/DrawNotOpen|AccountNotInitialized/);
    expect(await errorOf(submit(alice, FIRST, 5, s))).to.match(/DrawNotStarted|AccountNotInitialized/); // no record there yet either
    expect(await errorOf(submit(alice, FIRST, 6, s))).to.not.equal("no error"); // no such draw
  });

  it("checks each ticket's work and who it belongs to (83A, 83B, 102A)", async () => {
    await waitUntil(drawStart(FIRST, 5));
    // Worked ahead on the window's seed, as before 102A: no longer this draw's puzzle.
    const ahead = solve(challenge(await seedOf(FIRST), FIRST, 5, alice.publicKey), 2, 1, 7000)[0];
    const seed = await drawSeedOf(FIRST, 5);
    expect(await errorOf(openDraw(FIRST, 5))).to.equal("DrawAlreadyOpen");
    expect(seed.equals(await seedOf(FIRST))).to.equal(false, "the draw has its own seed");
    expect(await errorOf(submit(alice, FIRST, 5, ahead))).to.equal("InvalidSolution");
    // Bob's solution, submitted by Alice: the puzzle includes the wallet.
    const bobs = solve(challenge(seed, FIRST, 5, bob.publicKey), 2, 1, 1000)[0];
    expect(await errorOf(submit(alice, FIRST, 5, bobs))).to.equal("InvalidSolution");
    // A real solution that doesn't reach the draw's 2 bits.
    const easy = solve(challenge(seed, FIRST, 5, alice.publicKey), 0, 1, 2000, 2)[0];
    expect(await errorOf(submit(alice, FIRST, 5, easy))).to.equal("TooEasy");
    // Two tickets from Alice, one from Bob: three tickets for one slot.
    const [a1, a2] = solve(challenge(seed, FIRST, 5, alice.publicKey), 2, 2);
    await submit(alice, FIRST, 5, a1);
    await submit(alice, FIRST, 5, a2);
    await submit(bob, FIRST, 5, bobs);
    // The same solution twice counts once.
    expect(await errorOf(submit(alice, FIRST, 5, a1))).to.not.equal("no error");
    round1.push(
      { who: alice, t: ticketAddr(FIRST, 5, alice.publicKey, a1.nonce), number: 0 },
      { who: alice, t: ticketAddr(FIRST, 5, alice.publicKey, a2.nonce), number: 1 },
      { who: bob, t: ticketAddr(FIRST, 5, bob.publicKey, bobs.nonce), number: 2 },
    );
    const r = await record(FIRST, 5);
    expect(r.tickets).to.equal(3);
    expect(r.slots).to.equal(1);
    expect(r.difficulty).to.equal(2);
    for (const e of round1) {
      const t = await (program.account as any).ticket.fetch(e.t);
      expect(t.number).to.equal(e.number);
      expect(t.owner.toBase58()).to.equal(e.who.publicKey.toBase58());
    }
  });

  it("closes the draw and captures its roll from later blocks (83D)", async () => {
    expect(await errorOf(program.methods.closeDraw(FIRST, 5, position(FIRST, 5)).accounts({ genesis, almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 5) } as any).rpc())).to.equal("DrawNotOver");
    await settleDraw(FIRST, 5);
    const r = await record(FIRST, 5);
    expect(r.rollCaptured).to.equal(true);
    expect(r.closedSlot.toNumber()).to.be.greaterThan(0);
    expect(await errorOf(program.methods.captureDrawRoll(FIRST, 5, position(FIRST, 5)).accounts({ genesis, almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 5) } as any).rpc())).to.equal("RollAlreadyCaptured");
    // The window keeps its tickets and highest difficulty once the draw closes (103E).
    const e = (await (program.account as any).almanac.fetch(almanac.publicKey)).entries[FIRST];
    expect(Buffer.from(e.tickets).readUInt16LE(0)).to.equal(r.tickets);
    expect(e.maxDifficulty).to.equal(r.difficulty);
  });

  it("refunds the losers and keeps the winner's ticket for minting (83E, 83G)", async () => {
    const r = await record(FIRST, 5);
    const winners = round1.filter((e) => isWinner(r.roll, r.tickets, r.winners, e.number));
    expect(winners.length).to.equal(1);
    const [winner] = winners;
    const losers = round1.filter((e) => e !== winner);
    // A loser can't mint; the winner's ticket can't be closed.
    expect(await errorOf(mint(losers[0].who, FIRST, 5, losers[0].t, 1))).to.equal("NotAWinner");
    expect(await errorOf(closeTicket(winner.t, winner.who.publicKey))).to.equal("StillToMint");
    // Anyone may close a losing ticket; its rent goes to its owner, not the closer.
    for (const l of losers) {
      const rent = (await conn.getAccountInfo(l.t))!.lamports;
      const before = await conn.getBalance(l.who.publicKey);
      expect(await errorOf(closeTicket(l.t, provider.wallet.publicKey))).to.equal("NotTheOwner");
      await closeTicket(l.t, l.who.publicKey);
      expect(await conn.getBalance(l.who.publicKey)).to.equal(before + rent);
      expect(await conn.getAccountInfo(l.t)).to.equal(null);
    }
    round1.splice(0, round1.length, winner);
  });

  it("mints the winner's NFT: its address, owner, collection, name, link and record (83F)", async () => {
    const [winner] = round1;
    expect(await errorOf(mint(winner.who, FIRST, 5, winner.t, 2))).to.equal("WrongNumber");
    const before = await conn.getBalance(winner.who.publicKey);
    await mint(winner.who, FIRST, 5, winner.t, 1);
    const cost = before - (await conn.getBalance(winner.who.publicKey));
    // The NFT and its record, less the ticket's refunded rent, plus the fee: about 0.005 SOL.
    expect(cost).to.be.within(0.003 * LAMPORTS_PER_SOL, 0.007 * LAMPORTS_PER_SOL);
    expect(await conn.getAccountInfo(winner.t)).to.equal(null, "the ticket is closed");

    const asset = pda(Buffer.from("nft"), u32(1));
    const acct = (await conn.getAccountInfo(asset))!;
    expect(acct.owner.toBase58()).to.equal(CORE.toBase58());
    // Core's asset record: kind, owner, update authority (in a collection), name, link.
    const d = acct.data;
    expect(d[0]).to.equal(1, "a Core asset");
    expect(new PublicKey(d.subarray(1, 33)).toBase58()).to.equal(winner.who.publicKey.toBase58());
    expect(d[33]).to.equal(2, "its authority is its collection");
    expect(new PublicKey(d.subarray(34, 66)).toBase58()).to.equal(pda(Buffer.from("collection")).toBase58());
    let o = 66;
    const str = () => { const n = d.readUInt32LE(o); const v = d.subarray(o + 4, o + 4 + n).toString("utf8"); o += 4 + n; return v; };
    expect(str()).to.equal("Ziran · Chapter 81 · #1");
    // The uploaded folder once deploy/nft/chapters-uri.txt holds one; the test build's stand-in before (82H).
    const folder = fs.readFileSync("deploy/nft/chapters-uri.txt", "utf8").trim() || "https://arweave.net/ziran-test-chapters";
    expect(str()).to.equal(`${folder}/81.json`);

    const rec = await (program.account as any).nftRecord.fetch(pda(Buffer.from("nft_record"), u32(1)));
    expect(rec.asset.toBase58()).to.equal(asset.toBase58());
    expect(rec.number).to.equal(1);
    expect(rec.chapter).to.equal(81);
    expect(rec.window).to.equal(FIRST);
    expect(rec.draw).to.equal(5);
    expect(rec.lastHolder.toBase58()).to.equal(winner.who.publicKey.toBase58());
    expect((await (program.account as any).ledger.fetch(ledger)).nftCount).to.equal(1);
    expect((await record(FIRST, 5)).minted).to.equal(1);
    // The collection counts it.
    const col = (await conn.getAccountInfo(pda(Buffer.from("collection"))))!.data;
    const nameLen = col.readUInt32LE(33);
    const uriLen = col.readUInt32LE(37 + nameLen);
    expect(col.readUInt32LE(41 + nameLen + uriLen)).to.equal(1, "one minted");
  });

  it("eases the difficulty after a quiet draw and empty ones, to the floor (83I)", async () => {
    const w = FIRST + 1;
    await waitUntil(windowStart(w));
    await openWindow(w);
    await waitUntil(drawStart(w, 5));
    const seed = await drawSeedOf(w, 5);
    const a = solve(challenge(seed, w, 5, alice.publicKey), 1, 1)[0];
    const b = solve(challenge(seed, w, 5, bob.publicKey), 1, 1)[0];
    await submit(alice, w, 5, a);
    await submit(bob, w, 5, b);
    // 3 tickets against a target of 10 (≤ half): one step easier; 5 draws in between: five
    // more; never below the floor of 1.
    const l = await (program.account as any).ledger.fetch(ledger);
    expect(l.difficulty).to.equal(1);
    expect(l.currentDraw.toNumber()).to.equal(drawIndex(w, 5));
    expect(l.currentTickets).to.equal(2);
    expect(l.currentTarget).to.equal(10);
    expect((await record(w, 5)).difficulty).to.equal(1);
    round2.push(
      { who: alice, t: ticketAddr(w, 5, alice.publicKey, a.nonce), number: 0 },
      { who: bob, t: ticketAddr(w, 5, bob.publicKey, b.nonce), number: 1 },
    );
    await settleDraw(w, 5);
  });

  it("lets an unminted win expire when its draw record comes round again (83H)", async () => {
    const w0 = FIRST + 1;
    const r = await record(w0, 5);
    const winner = round2.find((e) => isWinner(r.roll, r.tickets, r.winners, e.number))!;
    // The winner doesn't mint. Four windows later, draw 5 lands on the same record.
    const w = FIRST + 5;
    expect(drawIndex(w, 5) % RING).to.equal(drawIndex(w0, 5) % RING);
    await waitUntil(windowStart(w));
    await openWindow(w);
    await waitUntil(drawStart(w, 5));
    const s = solve(challenge(await drawSeedOf(w, 5), w, 5, alice.publicKey), 1, 1, 5000)[0];
    await submit(alice, w, 5, s);
    const now = await record(w, 5);
    expect(now.draw.toNumber()).to.equal(drawIndex(w, 5));
    expect(now.tickets).to.equal(1);
    expect(now.rollCaptured).to.equal(false);
    // The old win can't be minted now, and its ticket can be closed for its rent.
    const n = (await (program.account as any).ledger.fetch(ledger)).nftCount + 1;
    expect(await errorOf(mint(winner.who, w0, 5, winner.t, n))).to.equal("WrongDraw");
    for (const e of round2) {
      const before = await conn.getBalance(e.who.publicKey);
      const rent = (await conn.getAccountInfo(e.t))!.lamports;
      await closeTicket(e.t, e.who.publicKey);
      expect(await conn.getBalance(e.who.publicKey)).to.equal(before + rent);
    }
  });

  it("takes at most 81 tickets for each NFT slot (97C)", async () => {
    // Chapter 81: one slot, in draw 5. 90 tickets sent at once; 81 get in.
    const w = FIRST + 6;
    await waitUntil(windowStart(w));
    await openWindow(w);
    // The puzzle exists only once the draw opens (102A), so the 90 are solved then.
    await waitUntil(drawStart(w, 5));
    // At the draw's own difficulty (the floor by now), so they're solved in a moment of
    // the test build's 10-second draw.
    const seed = await drawSeedOf(w, 5);
    const sols = solve(challenge(seed, w, 5, alice.publicKey), (await record(w, 5)).difficulty, 90, 9000);
    expect(sols.length).to.equal(90);
    const results = await Promise.all(sols.map((s) => errorOf(submit(alice, w, 5, s))));
    const taken = results.filter((r) => r === "no error").length;
    // Anchor reports this one by its message when many are refused at once, and web3.js
    // sometimes loses the message altogether under that load ("Unknown action 'undefined'",
    // seen 2026-11-05) - still a refusal: the record's count below is what proves the cap.
    const full = results.filter((r) => r === "DrawFull" || /draw is full|Unknown action 'undefined'/i.test(r)).length;
    expect(taken).to.equal(81, `taken ${taken}; other answers: ${[...new Set(results)].join(", ")}`);
    expect(full).to.equal(9, `the rest: ${[...new Set(results.filter((r) => r !== "no error"))].join(" | ")}`);
    expect((await record(w, 5)).tickets).to.equal(81);
  });
});
