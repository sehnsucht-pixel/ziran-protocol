// The security pass's random-order test (101E): honest wallets enter draws, mint and mine
// while an attacker, between their steps, tries one hostile move after another, in an
// order picked at random each run - stealing a solution, minting or mining someone else's
// NFT, sending pay to itself, reusing proofs, wrong accounts, steps out of time. Every
// attempt must fail with the expected refusal, and after each one the books must still add
// up: every ZIRAN that exists was paid to a seat, every NFT has its record, no draw minted
// more than its winners, and the protocol's accounts hold only their rent.
//
// Its own fresh local chain, test build, from character 57. About 5 minutes.
// ATTACK_SEED=<number> replays a run's order (printed at the start); timings vary.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getAccount, getMint } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { ChildProcess, spawn } from "child_process";
import { NO_WINDOW, Ziran, clockAt, errorName, findProofs, isTokenAccount, mayMintIn, ticketChallenge, windowEnd, windowStart } from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 57;
const LAST = 59; // chapter 1 ends at 58; a meditation; 59 in chapter 2
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SEED = Number(process.env.ATTACK_SEED ?? Date.now() % 1_000_000);

let state = SEED >>> 0;
function rand(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ziran: an attacker among honest miners (101E)", function () {
  this.timeout(3_600_000);
  // Reads at "confirmed", as the site does, so what the test sees is what a send is checked against.
  const env = anchor.AnchorProvider.env();
  const provider = new anchor.AnchorProvider(new Connection(env.connection.rpcEndpoint, "confirmed"), env.wallet, { commitment: "confirmed", preflightCommitment: "confirmed" });
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const z = new Ziran(program);
  const solve = nodeSolver();
  const honest = Array.from({ length: 3 }, () => Keypair.generate());
  const attacker = Keypair.generate();
  const almanac = Keypair.generate();
  let chores: ChildProcess | null = null;
  /** Tickets still to handle, with their owner and solution. */
  const tickets: { owner: Keypair; t: PublicKey; window: number; draw: number }[] = [];
  /** Tickets that won and were minted, and the attacker's own winning tickets. */
  const minted: { owner: Keypair; t: PublicKey; window: number; draw: number }[] = [];
  const tried = new Map<string, number>();
  let paidTotal = 0n;

  async function balance(k: PublicKey): Promise<bigint> {
    try {
      return (await getAccount(conn, z.ziranAccount(k), "confirmed")).amount;
    } catch {
      return 0n;
    }
  }
  async function owned(): Promise<{ n: number; holder: Keypair }[]> {
    const out: { n: number; holder: Keypair }[] = [];
    const count = (await z.ledger()).nftCount;
    for (let n = 1; n <= count; n++) {
      const o = await z.owner(n);
      const k = [...honest, attacker].find((w) => o && w.publicKey.equals(o));
      if (k) out.push({ n, holder: k });
    }
    return out;
  }
  async function currentDraw(): Promise<{ w: number; d: number } | null> {
    const now = await z.chainTime();
    const c = clockAt(z.timing, now);
    if (c.kind !== "window" || now > windowEnd(z.timing, c.window)! - 3) return null; // not in a window's last seconds
    const d = Math.floor((now - windowStart(z.timing, c.window)!) / (z.timing.windowSecs / 6));
    return d <= 5 ? { w: c.window, d } : null;
  }

  /** The books, after every honest step and every attempt. */
  async function checkBooks(after: string) {
    const supply = (await getMint(conn, z.addr.ziranMint, "confirmed")).supply;
    expect(supply).to.equal(paidTotal, `after ${after}: every ZIRAN was paid to a checked seat`);
    let paidRecorded = 0n;
    const count = (await z.ledger()).nftCount;
    for (let n = 1; n <= count; n++) paidRecorded += (await z.totals(n)).paid;
    expect(paidRecorded).to.equal(supply, `after ${after}: the NFTs' totals add up to the supply`);
    const records = await (program.account as any).nftRecord.all();
    expect(records.length).to.equal(count, `after ${after}: one record per NFT`);
    for (const r of await (program.account as any).drawRecord.all()) {
      const a = r.account;
      expect(a.minted).to.be.at.most(a.winners, `after ${after}: draw ${a.draw} minted no more than its winners`);
      expect(a.winners).to.be.at.most(a.slots);
      expect(a.tickets).to.be.at.most(81 * a.slots);
    }
    for (const a of await conn.getProgramAccounts(program.programId, "confirmed")) {
      expect(a.account.lamports).to.equal(await conn.getMinimumBalanceForRentExemption(a.account.data.length), `after ${after}: ${a.pubkey.toBase58()} holds only rent`);
    }
    for (const p of [z.addr.mintAuthority, z.addr.nftAuthority]) expect(await conn.getBalance(p)).to.equal(0);
  }

  /** Expect `p` to fail with one of `names`; anything else, or success, fails the test. */
  /** The attack must be refused with one of `names`. An attacker's ticket in a window it has
   *  already minted in is refused first for that (147C) - a refusal like any other. */
  async function refused(what: string, p: Promise<unknown>, names: string[]) {
    let got = "it went through";
    try {
      await p;
    } catch (e) {
      got = errorName(e);
    }
    const ok = names.some((n) => got === n || got.includes(n));
    if (!ok) throw new Error(`${what}: expected ${names.join(" or ")}, got ${got.slice(0, 400)}`);
    tried.set(what, (tried.get(what) ?? 0) + 1);
    await checkBooks(what);
  }

  async function settleChecked(payer: Keypair, n: number) {
    const s = await z.seat(n);
    const before = await balance(s.holder);
    await z.settle(payer, n);
    paidTotal += (await balance(s.holder)) - before;
  }

  // --- The attacks -----------------------------------------------------------------------
  // Each is tried when it can be (it returns false otherwise) and must be refused.

  const attacks: Record<string, () => Promise<boolean>> = {
    // A solution belongs to its wallet: the attacker sends an honest wallet's.
    "steal a ticket solution": async () => {
      const cd = await currentDraw();
      if (!cd || z.slotsIn(cd.w, cd.d) === 0) return false;
      const victim = honest[0];
      const open = await z.openDraw(cd.w, cd.d); // the draw's own seed (102A)
      if (!open) return false;
      const { nonce, digest } = await solve(ticketChallenge(open.seed, cd.w, cd.d, victim.publicKey), open.difficulty);
      await refused("steal a ticket solution", z.send([z.submitTicketIx(attacker.publicKey, cd.w, cd.d, nonce, digest)], [attacker], 600_000), [
        "InvalidSolution", "DrawOver", "DrawFull", "WalletMintedThisWindow",
      ]);
      return true;
    },
    // A made-up answer.
    "a ticket with no work": async () => {
      const cd = await currentDraw();
      if (!cd || z.slotsIn(cd.w, cd.d) === 0) return false;
      const nonce = Uint8Array.from(Array.from({ length: 8 }, () => Math.floor(rand() * 256)));
      await refused("a ticket with no work", z.send([z.submitTicketIx(attacker.publicKey, cd.w, cd.d, nonce, new Uint8Array(16))], [attacker], 600_000), [
        "InvalidSolution", "DrawOver", "DrawFull", "DrawNotOpen", "AccountNotInitialized", "WalletMintedThisWindow",
      ]);
      return true;
    },
    // The draw record of another position.
    "a ticket at the wrong position": async () => {
      const cd = await currentDraw();
      if (!cd) return false;
      const wrong = (z.position(cd.w, cd.d) + 1) % z.ring;
      const nonce = new Uint8Array(8).fill(7);
      const ix = program.methods
        .submitTicket(cd.w, cd.d, wrong, [...nonce], [...new Uint8Array(16)])
        .accounts({ wallet: attacker.publicKey, drawRecord: z.addr.drawRecord(wrong), ticket: z.addr.ticket(cd.w, cd.d, attacker.publicKey, nonce) } as any)
        .instruction();
      // Another position's record holds another draw (or none yet).
      await refused("a ticket at the wrong position", z.send([ix], [attacker], 600_000), ["DrawNotOpen", "WrongPosition", "DrawOver", "AccountNotInitialized", "WalletMintedThisWindow"]);
      return true;
    },
    // Tickets for a draw not running.
    "a ticket out of time": async () => {
      const cd = await currentDraw();
      if (!cd) return false;
      const later = cd.d + 2 <= 5 ? { w: cd.w, d: cd.d + 2 } : { w: cd.w + 1, d: 0 };
      await refused("a ticket out of time", z.send([z.submitTicketIx(attacker.publicKey, later.w, later.d, new Uint8Array(8).fill(3), new Uint8Array(16))], [attacker], 600_000), [
        "DrawNotStarted", "NoSuchDraw", "DrawNotOpen", "AccountNotInitialized", "WalletMintedThisWindow",
      ]);
      return true;
    },
    // Minting from an honest wallet's ticket.
    "mint someone else's ticket": async () => {
      const tk = tickets.find((x) => x.owner !== attacker);
      if (!tk) return false;
      const n = (await z.ledger()).nftCount + 1;
      await refused("mint someone else's ticket", z.send([z.mintNftIx(attacker.publicKey, tk.window, tk.draw, n, tk.t)], [attacker], 400_000), [
        "NotTheOwner", "AccountNotInitialized",
      ]);
      return true;
    },
    // Closing a ticket with its rent going to the attacker.
    "close a ticket to yourself": async () => {
      const tk = tickets.find((x) => x.owner !== attacker);
      if (!tk) return false;
      const t = await (program.account as any).ticket.fetch(tk.t).catch(() => null);
      if (!t) return false;
      await refused("close a ticket to yourself", z.send([z.closeTicketIx(tk.t, attacker.publicKey, t.position)], [attacker]), ["NotTheOwner", "ConstraintHasOne"]);
      return true;
    },
    // Closing a winning ticket before its owner mints.
    "close a winning ticket": async () => {
      for (const tk of tickets) {
        if (tk.owner === attacker) continue;
        if ((await z.ticketWon(tk.t).catch(() => null)) !== true) continue;
        // A win its owner can't mint any more has lapsed (147B): closing it is allowed.
        if (!mayMintIn(await z.lastMintWindow(tk.owner.publicKey), tk.window)) continue;
        const t = await (program.account as any).ticket.fetch(tk.t);
        try {
          await refused("close a winning ticket", z.send([z.closeTicketIx(tk.t, tk.owner.publicKey, t.position)], [attacker]), ["StillToMint"]);
        } catch (e) {
          // Allowed only if the win expired in between: its draw record moved on to a later
          // draw (83H; the test build keeps 8 draws, 80 seconds).
          const rec = await (program.account as any).drawRecord.fetch(z.addr.drawRecord(t.position));
          if (!/it went through/.test(String(e)) || rec.draw.toString() === t.draw.toString()) throw e;
          tickets.splice(tickets.indexOf(tk), 1);
          console.log(`      (a win expired as the attacker closed it: allowed, 83H)`);
        }
        return true;
      }
      return false;
    },
    // Minting the attacker's own winning ticket with a number not next in line.
    "mint out of turn": async () => {
      for (const tk of tickets) {
        if (tk.owner !== attacker || (await z.ticketWon(tk.t).catch(() => null)) !== true) continue;
        // A win the attacker can't mint any more (147A) is refused for that first; this attack
        // is about the number, so it takes a win still mintable.
        if (!mayMintIn(await z.lastMintWindow(attacker.publicKey), tk.window)) continue;
        const n = (await z.ledger()).nftCount + 2;
        await refused("mint out of turn", z.send([z.mintNftIx(attacker.publicKey, tk.window, tk.draw, n, tk.t)], [attacker], 400_000), ["WrongNumber"]);
        return true;
      }
      return false;
    },
    // Minting the same winning ticket twice.
    "mint a ticket twice": async () => {
      const tk = minted[minted.length - 1];
      if (!tk) return false;
      const n = (await z.ledger()).nftCount + 1;
      await refused("mint a ticket twice", z.send([z.mintNftIx(tk.owner.publicKey, tk.window, tk.draw, n, tk.t)], [tk.owner], 400_000), [
        "AccountNotInitialized", "WrongDraw",
      ]);
      return true;
    },
    // Mining an NFT the attacker doesn't hold.
    "mine someone else's NFT": async () => {
      const cd = await currentDraw();
      const own = (await owned()).find((o) => o.holder !== attacker);
      if (!cd || !own) return false;
      const e = await z.entry(cd.w);
      if (e.openedSlot === 0) return false;
      const counters = findProofs(e.seed, cd.w, z.addr.asset(own.n), 1, z.seatBits, 1_000_000n);
      await refused("mine someone else's NFT", z.send([z.submitProofsIx(attacker.publicKey, cd.w, own.n, counters)], [attacker]), ["NotTheHolder", "SeatTaken", "WindowOver"]);
      return true;
    },
    // A record with an account that isn't its NFT.
    "mine with a fake asset": async () => {
      const cd = await currentDraw();
      const own = (await owned()).find((o) => o.holder === attacker) ?? (await owned())[0];
      if (!cd || !own) return false;
      const fake = Keypair.generate();
      await z.send([SystemProgram.createAccount({ fromPubkey: attacker.publicKey, newAccountPubkey: fake.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(64), space: 64, programId: SystemProgram.programId })], [attacker, fake]);
      const part = z.addr.partOf(fake.publicKey);
      const ix = program.methods
        .submitProofs(cd.w, own.n, cd.w % 4, part, [new BN(0)])
        .accounts({ holder: attacker.publicKey, almanac: z.almanac, nftRecord: z.addr.nftRecord(own.n), asset: fake.publicKey, shard: z.addr.shard(cd.w, part) } as any)
        .instruction();
      await refused("mine with a fake asset", z.send([ix], [attacker]), ["ConstraintHasOne", "NotACoreAsset"]);
      return true;
    },
    // Counters that aren't proofs, or proofs sent again.
    "reuse or fake proofs": async () => {
      const cd = await currentDraw();
      const own = (await owned()).find((o) => o.holder === attacker);
      if (!cd || !own) return false;
      const s = await z.seat(own.n);
      if (s.window !== cd.w || s.proofs === 0) return false;
      const e = await z.entry(cd.w);
      const again = findProofs(e.seed, cd.w, z.addr.asset(own.n), 1, z.seatBits, 0n);
      await refused("reuse or fake proofs", z.send([z.submitProofsIx(attacker.publicKey, cd.w, own.n, again)], [attacker]), ["CounterTooLow", "SeatFull", "WindowOver"]);
      // A counter that isn't a proof (one past the last, almost certainly not one).
      let c = s.nextCounter;
      while (findProofs(e.seed, cd.w, z.addr.asset(own.n), 1, z.seatBits, c)[0] === c) c++;
      await refused("reuse or fake proofs", z.send([z.submitProofsIx(attacker.publicKey, cd.w, own.n, [c])], [attacker]), ["NotAProof", "SeatFull", "WindowOver"]);
      return true;
    },
    // A 51st proof.
    "more than 50 proofs": async () => {
      const cd = await currentDraw();
      const own = (await owned()).find((o) => o.holder === attacker);
      if (!cd || !own) return false;
      const s = await z.seat(own.n);
      if (s.window !== cd.w || s.proofs !== 50) return false;
      const e = await z.entry(cd.w);
      const more = findProofs(e.seed, cd.w, z.addr.asset(own.n), 1, z.seatBits, s.nextCounter);
      await refused("more than 50 proofs", z.send([z.submitProofsIx(attacker.publicKey, cd.w, own.n, more)], [attacker]), ["SeatFull", "WindowOver"]);
      return true;
    },
    // Settling an honest seat with the pay going to the attacker.
    "settle to yourself": async () => {
      for (const { n, holder } of await owned()) {
        if (holder === attacker) continue;
        const s = await z.seat(n);
        if (s.window === NO_WINDOW) continue;
        const ix = z.settleIx(attacker.publicKey, n, attacker.publicKey);
        await refused("settle to yourself", z.send([ix], [attacker], 200_000), ["NotTheHolder", "ConstraintAddress"]);
        return true;
      }
      return false;
    },
    // Settling a paid seat again.
    "settle twice": async () => {
      for (const { n } of await owned()) {
        const s = await z.seat(n);
        if (s.window === NO_WINDOW) continue;
        if (!s.settled) {
          // A seat whose roll is in: the attacker pays it (to its holder, as anyone may),
          // then tries again. A paid seat is soon replaced by its NFT's next one. A holder
          // with no ZIRAN account yet: the attacker can't open it (120A) - see below.
          if (!(await z.entry(s.window)).rollCaptured) continue;
          // (A live token account: the attack below may have left SOL at the address.)
          if (!isTokenAccount(await conn.getAccountInfo(z.ziranAccount(s.holder), "confirmed"))) continue;
          await settleChecked(attacker, n);
        }
        // 120I: settling again goes through and does nothing - nothing more is paid. Read
        // again first: an honest miner may have started the NFT's next seat meanwhile.
        const now = await z.seat(n);
        if (!now.settled || now.window !== s.window) continue;
        const before = await balance(s.holder);
        await z.settle(attacker, n);
        if ((await balance(s.holder)) !== before) throw new Error("a second settle paid again");
        tried.set("settle twice", (tried.get("settle twice") ?? 0) + 1);
        await checkBooks("settle twice");
        return true;
      }
      return false;
    },
    // 120A (O-01): making someone pay rent into a holder's ZIRAN account - opening it as a
    // stranger, even after sending SOL to its address so it isn't empty.
    "open another's ZIRAN account": async () => {
      for (const { n } of await owned()) {
        const s = await z.seat(n);
        if (s.window === NO_WINDOW || s.settled || s.holder.equals(attacker.publicKey)) continue;
        if (!(await z.entry(s.window)).rollCaptured) continue;
        const ata = z.ziranAccount(s.holder);
        if (isTokenAccount(await conn.getAccountInfo(ata, "confirmed"))) continue;
        await provider.sendAndConfirm(new Transaction().add(SystemProgram.transfer({ fromPubkey: attacker.publicKey, toPubkey: ata, lamports: 890_880 })), [attacker]);
        await refused("open another's ZIRAN account", z.settle(attacker, n), ["HolderHasNoZiranAccount"]);
        return true;
      }
      return false;
    },
    // Settling before the window's roll.
    "settle too early": async () => {
      const cd = await currentDraw();
      if (!cd) return false;
      for (const { n } of await owned()) {
        const s = await z.seat(n);
        if (s.window !== cd.w) continue;
        await refused("settle too early", z.settle(attacker, n), ["NoRollYet"]);
        return true;
      }
      return false;
    },
    // Closing the open window, or a closed one with another window's shards.
    "close a window wrongly": async () => {
      const cd = await currentDraw();
      if (cd) {
        await refused("close a window wrongly", z.send([z.closeWindowIx(cd.w)], [attacker]), ["WindowNotOver"]);
        return true;
      }
      return false;
    },
    "close a window with the wrong shards": async () => {
      const cd = await currentDraw();
      if (!cd || cd.w <= FIRST) return false;
      const ix = program.methods.closeWindow(cd.w - 1).accounts({ almanac: z.almanac } as any).remainingAccounts(z.shardMetas(cd.w)).instruction();
      await refused("close a window with the wrong shards", z.send([ix], [attacker]), ["WrongShard", "WindowAlreadyClosed"]);
      return true;
    },
    // Capturing a roll twice, or before its window closes.
    "capture a roll out of turn": async () => {
      const cd = await currentDraw();
      if (!cd) return false;
      await refused("capture a roll out of turn", z.send([z.captureWindowRollIx(cd.w)], [attacker]), ["WindowNotClosed"]);
      if (cd.w > FIRST && (await z.entry(cd.w - 1)).rollCaptured) {
        await refused("capture a roll out of turn", z.send([z.captureWindowRollIx(cd.w - 1)], [attacker]), ["RollAlreadyCaptured"]);
      }
      return true;
    },
    // Opening a window twice, or before its time.
    "open a window out of turn": async () => {
      const cd = await currentDraw();
      // Only once the chores have opened it: opening a window on time is anyone's to do, so
      // in its first seconds the attacker could simply be first (seen once, 2026-11-05).
      if (!cd || (await z.entry(cd.w)).openedSlot === 0) return false;
      await refused("open a window out of turn", z.send([z.openWindowIx(cd.w)], [attacker]), ["WindowAlreadyOpen"]);
      await refused("open a window out of turn", z.send([z.openWindowIx(cd.w + 2)], [attacker]), ["WindowNotStarted"]);
      return true;
    },
    // Initializing again, as someone other than the upgrade authority.
    "initialize again": async () => {
      const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
      const other = Keypair.generate();
      const ix = await program.methods
        .initialize(new BN((await z.chainTime()) + 100), FIRST)
        .accounts({ deployer: attacker.publicKey, almanac: other.publicKey, programData } as any)
        .instruction();
      const create = SystemProgram.createAccount({ fromPubkey: attacker.publicKey, newAccountPubkey: other.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(ALMANAC_SPACE), space: ALMANAC_SPACE, programId: program.programId });
      await refused("initialize again", z.send([create, ix], [attacker, other]), ["NotUpgradeAuthority", "already in use", "0x0"]);
      return true;
    },
    // Retiring ZIRAN's mint while claims are open.
    "retire the mint early": async () => {
      const ix = await program.methods.retireMint().accounts({ ziranMint: z.addr.ziranMint } as any).instruction();
      await refused("retire the mint early", z.send([ix], [attacker]), ["ClaimsStillOpen"]);
      return true;
    },
    // A draw step pointed at an account that isn't a draw record.
    "a draw record that isn't one": async () => {
      const cd = await currentDraw();
      if (!cd) return false;
      const ix = program.methods
        .closeDraw(cd.w, cd.d, z.position(cd.w, cd.d))
        .accounts({ almanac: z.almanac, drawRecord: attacker.publicKey } as any)
        .instruction();
      await refused("a draw record that isn't one", z.send([ix], [attacker]), ["ConstraintSeeds", "AccountNotInitialized", "AccountOwnedByWrongProgram"]);
      return true;
    },
  };

  /** A few of the attacks, in a random order. */
  async function attack(k: number) {
    for (const name of shuffled(Object.keys(attacks)).slice(0, k)) {
      try {
        await attacks[name]();
      } catch (e) {
        throw new Error(`${name}: ${String((e as any)?.message ?? e).slice(0, 500)}`);
      }
    }
  }

  // --- Honest play ---------------------------------------------------------------------------

  async function enterAll() {
    const cd = await currentDraw();
    if (!cd || z.slotsIn(cd.w, cd.d) === 0 || (await z.ledger()).nftCount >= 12) return;
    await Promise.all(
      [...honest, attacker].map(async (k) => {
        try {
          const t = await z.enterDraw(k, cd.w, cd.d, solve);
          tickets.push({ owner: k, t, window: cd.w, draw: cd.d });
        } catch (e) {
          // 147C: a wallet that has minted in this window enters none of its later draws.
          if (!["DrawOver", "DrawNotStarted", "DrawFull", "WalletMintedThisWindow"].includes(errorName(e))) throw e;
        }
      }),
    );
  }
  async function handleTickets() {
    for (const tk of [...tickets]) {
      const won = await z.ticketWon(tk.t).catch(() => undefined);
      if (won === null || won === undefined) continue;
      try {
        if (won && mayMintIn(await z.lastMintWindow(tk.owner.publicKey), tk.window)) {
          await z.mintFrom(tk.owner, tk.t);
          minted.push(tk);
        } else await z.closeTicket(tk.owner, tk.t); // a loss, or a win that lapsed (147B)
      } catch (e) {
        // The roll was read at "processed"; the send is checked at "confirmed", a step behind.
        if (errorName(e) === "NoRollYet") continue;
        throw e;
      }
      tickets.splice(tickets.indexOf(tk), 1);
    }
  }
  async function mineAll(w: number) {
    for (const { n, holder } of await owned()) {
      const s = await z.seat(n);
      if (s.window === w && !s.holder.equals(holder.publicKey)) continue;
      try {
        if (s.window !== w && s.window !== NO_WINDOW && !s.settled) await settleChecked(holder, n);
        await z.mine(holder, n, w, holder === attacker ? 50 : 1 + Math.floor(rand() * 50));
      } catch (e) {
        if (errorName(e) !== "WindowOver") throw e;
      }
    }
  }

  before(async () => {
    console.log(`    seed ${SEED} (ATTACK_SEED=${SEED} replays this run's order)`);
    for (const k of [...honest, attacker]) await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 20 * LAMPORTS_PER_SOL), "confirmed");
    const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
    const start = (await conn.getBlockTime(await conn.getSlot("confirmed")))! + 15;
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
    const choresKey = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(choresKey.publicKey, 20 * LAMPORTS_PER_SOL), "confirmed");
    fs.mkdirSync(".anchor", { recursive: true });
    fs.writeFileSync(".anchor/attack-chores.json", JSON.stringify(Array.from(choresKey.secretKey)));
    chores = spawn("npx", ["ts-node", "-P", "client/tsconfig.json", "client/bin/chores.ts", conn.rpcEndpoint, ".anchor/attack-chores.json", program.programId.toBase58()], {
      detached: true,
      stdio: ["ignore", fs.openSync(".anchor/attack-chores.log", "w"), fs.openSync(".anchor/attack-chores.log", "a")],
    });
  });
  after(() => {
    if (chores?.pid) {
      try {
        process.kill(-chores.pid, "SIGTERM");
      } catch {}
    }
  });

  for (let w = FIRST; w <= LAST; w++) {
    it(`window ${w}: every attack refused, the books intact`, async () => {
      const t = z.timing;
      while ((await z.chainTime()) < windowStart(t, w)!) await sleep(500);
      for (let i = 0; i < 40 && (await z.entry(w)).openedSlot === 0; i++) await sleep(500);
      const end = windowEnd(t, w)!;
      while ((await z.chainTime()) < end - 4) {
        await enterAll();
        await attack(3);
        // A won ticket is minted at once, so these two get their turn just before.
        await attacks["close a winning ticket"]();
        await attacks["mint out of turn"]();
        await handleTickets();
        await mineAll(w);
        // The attacker's own seat is open now: these three get their turn every pass.
        for (const name of ["reuse or fake proofs", "more than 50 proofs", "settle too early"]) await attacks[name]();
        await attack(3);
        await checkBooks(`honest steps in window ${w}`);
      }
      while ((await z.chainTime()) < end) await sleep(500);
      for (let i = 0; i < 120 && !(await z.entry(w)).rollCaptured; i++) await sleep(500);
      expect((await z.entry(w)).rollCaptured).to.equal(true, `window ${w}'s roll`);
      // Every attack once more, in a random order, with the window's NFTs and paid seats about.
      await attack(Object.keys(attacks).length);
      await handleTickets();
    });
  }

  it("tried every attack at least once", () => {
    const never = Object.keys(attacks).filter((a) => !tried.has(a));
    console.log(`    ${[...tried.values()].reduce((a, b) => a + b, 0)} attempts refused: ${[...tried].map(([k, v]) => `${k} ×${v}`).join(", ")}`);
    // Some need a moment that may not come in a short run (a full seat, a winning ticket
    // still unminted); they are listed, not failed.
    if (never.length) console.log(`    not reached this run: ${never.join(", ")}`);
    expect(tried.size).to.be.at.least(Object.keys(attacks).length - 1);
  });
});
