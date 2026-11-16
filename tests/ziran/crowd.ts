// Piece 6, part 6b (86C): a crowd on a local chain. Eight wallets enter draws, mint,
// mine full and partial seats, sell NFTs to each other mid-window and leave seats
// unsettled, for 12 windows across chapter 1's end and its meditation; the chores run
// as a separate process, the way the site will. After every window the books are
// checked; at the end one window's roll is left to age out, with no second roll (115A).
//
// Its own fresh local chain, test build, from character 50. About 18 minutes.
// CROWD_SEED=<number> replays a run's choices (printed at the start); timings vary.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAccount, getMint } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { ChildProcess, spawn } from "child_process";
import {
  CORE_PROGRAM_ID,
  LOTTERY,
  NO_WINDOW,
  Ziran,
  matchesOf,
  clockAt,
  drawIndex,
  errorName,
  seatPay,
  windowEnd,
  windowStart,
  walletHistory,
  allNftTotals,
  holderSpread,
  readEntries,
  mayMintIn,
} from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 50;
const LAST = 61; // chapter 1 ends at 58; a meditation; 59-61 in chapter 2
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SEED = Number(process.env.CROWD_SEED ?? Date.now() % 1_000_000);

// A small repeatable random source.
let state = SEED >>> 0;
function rand(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ziran: a crowd over 12 windows (piece 6b)", function () {
  this.timeout(3_600_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const z = new Ziran(program);
  const solve = nodeSolver();
  const wallets = Array.from({ length: 8 }, () => Keypair.generate());
  const name = (k: PublicKey) => `w${wallets.findIndex((w) => w.publicKey.equals(k))}`;
  const almanac = Keypair.generate();
  let chores: ChildProcess | null = null;
  const tickets: { owner: Keypair; t: PublicKey; w: number }[] = [];
  let paidTotal = 0n;
  const ticketsIn = new Map<number, number>(); // window -> tickets entered (103E)
  // Per wallet, for its history (103C): tickets, mints, ZIRAN paid, proofs.
  const per = new Map<string, { tickets: number; minted: number[]; paid: bigint; proofs: number; seats: number }>();
  const of = (k: PublicKey) => {
    const key = k.toBase58();
    if (!per.has(key)) per.set(key, { tickets: 0, minted: [], paid: 0n, proofs: 0, seats: 0 });
    return per.get(key)!;
  };
  const tally = { tickets: 0, mints: 0, lapsed: 0, losersClosed: 0, seats: 0, proofs: 0, settled: 0, transfers: 0, lotteries: 0, matches: 0 };

  async function ownedBy(): Promise<Map<number, Keypair>> {
    const out = new Map<number, Keypair>();
    const n = (await z.ledger()).nftCount;
    for (let i = 1; i <= n; i++) {
      const o = await z.owner(i);
      const w = wallets.find((k) => o && k.publicKey.equals(o));
      if (w) out.set(i, w);
    }
    return out;
  }
  async function balance(k: PublicKey): Promise<bigint> {
    try {
      return (await getAccount(conn, z.ziranAccount(k), "confirmed")).amount;
    } catch {
      return 0n;
    }
  }
  // Settles take turns, so each one's balance check sees only its own payment.
  let settling: Promise<void> = Promise.resolve();
  const paidTo = new Map<number, bigint>(); // NFT -> ZIRAN its settles paid (93B)
  const seatsOf = new Map<number, number>();
  function settleChecked(payer: Keypair, n: number): Promise<void> {
    const next = settling.then(() => settleOne(payer, n));
    settling = next.catch(() => {});
    return next;
  }
  /** Settle a seat, checking it is paid exactly what the pay rule gives (85C-85E). */
  async function settleOne(payer: Keypair, n: number) {
    const s = await z.seat(n);
    const e = await z.entry(s.window);
    // A window whose roll aged out pays participation only (115A).
    const m = e.agedOut ? 0 : matchesOf(s.bytes.slice(0, s.proofs), e.rollByte);
    const won = !e.agedOut && e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
    const expected = seatPay(s.proofs, m, won ? e.seats : 0, s.maturation, e.nftCount, e.proofs, e.matches);
    const before = await balance(s.holder);
    // 120A: a holder without a ZIRAN account opens it with their own first settle.
    const open = await conn.getAccountInfo(z.ziranAccount(s.holder), "confirmed");
    const by = open ? payer : (wallets.find((w) => w.publicKey.equals(s.holder)) ?? payer);
    await z.settle(by, n);
    const paid = (await balance(s.holder)) - before;
    expect(paid).to.equal(expected, `#${n}'s seat in window ${s.window}`);
    paidTotal += paid;
    paidTo.set(n, (paidTo.get(n) ?? 0n) + paid);
    of(s.holder).paid += paid;
    of(s.holder).seats++;
    seatsOf.set(n, (seatsOf.get(n) ?? 0) + 1);
    tally.settled++;
    tally.matches += m;
    if (won) tally.lotteries++;
  }
  function transfer(from: Keypair, n: number, to: PublicKey) {
    const keys = [
      { pubkey: z.addr.asset(n), isSigner: false, isWritable: true },
      { pubkey: z.addr.collection, isSigner: false, isWritable: false },
      { pubkey: from.publicKey, isSigner: true, isWritable: true },
      { pubkey: CORE_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: to, isSigner: false, isWritable: false },
      { pubkey: CORE_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: CORE_PROGRAM_ID, isSigner: false, isWritable: false },
    ];
    return z.send([new TransactionInstruction({ programId: CORE_PROGRAM_ID, keys, data: Buffer.from([14, 0]) })], [from]);
  }
  async function enterSome(w: number, chance: number) {
    const entering = wallets.filter(() => rand() < chance);
    if ((await z.ledger()).nftCount >= 16) return; // keep the crowd's NFTs to what a window can mine
    const now = await z.chainTime();
    const c = clockAt(z.timing, now);
    if (c.kind !== "window" || c.window !== w) return;
    const d = Math.floor((now - windowStart(z.timing, w)!) / (z.timing.windowSecs / 6));
    if (d > 5 || z.slotsIn(w, d) === 0) return;
    await Promise.all(
      entering.map(async (k) => {
        try {
          tickets.push({ owner: k, t: await z.enterDraw(k, w, d, solve), w });
          tally.tickets++;
          ticketsIn.set(w, (ticketsIn.get(w) ?? 0) + 1);
          of(k.publicKey).tickets++;
        } catch (e) {
          // 147C: a wallet that has minted in this window enters none of its later draws.
          if (!["DrawOver", "DrawNotStarted", "WalletMintedThisWindow"].includes(errorName(e))) throw e;
        }
      }),
    );
  }
  async function handleTickets() {
    for (const tk of [...tickets]) {
      const won = await z.ticketWon(tk.t).catch(() => undefined);
      if (won === null || won === undefined) continue;
      // One NFT a wallet a window (147A): a second win there lapses and is refunded like a loss.
      const lapsed = won && !mayMintIn(await z.lastMintWindow(tk.owner.publicKey), tk.w);
      if (lapsed) tally.lapsed++;
      if (won && !lapsed) {
        const n = await z.mintFrom(tk.owner, tk.t);
        tally.mints++;
        of(tk.owner.publicKey).minted.push(n);
        console.log(`      ${name(tk.owner.publicKey)} minted #${n}`);
      } else {
        // Anyone may close a losing ticket, or a lapsed win; its rent goes to its owner (83G, 147B).
        const before = await conn.getBalance(tk.owner.publicKey);
        const rent = (await conn.getAccountInfo(tk.t))!.lamports;
        const closer = pick(wallets);
        await z.closeTicket(closer, tk.t);
        const after = await conn.getBalance(tk.owner.publicKey);
        if (!closer.publicKey.equals(tk.owner.publicKey)) expect(after - before).to.equal(rent);
        tally.losersClosed++;
      }
      tickets.splice(tickets.indexOf(tk), 1);
    }
  }
  async function mineAll(w: number, onlyNew = false) {
    // Choices first, in order, so a seed replays them; then each wallet works in parallel.
    const plan: { n: number; holder: Keypair; count: number; payer: Keypair }[] = [];
    for (const [n, holder] of await ownedBy()) {
      const r = rand();
      const count = r < 0.1 ? 0 : r < 0.7 ? 50 : 1 + Math.floor(rand() * 49); // 0: sits this window out
      plan.push({ n, holder, count, payer: pick(wallets) });
    }
    await Promise.all(
      wallets.map(async (k) => {
        for (const job of plan.filter((j) => j.holder === k)) {
          const s = await z.seat(job.n);
          if (job.count === 0) continue; // its last seat stays unsettled
          if (onlyNew && s.window === w) continue;
          if (s.window === w && !s.holder.equals(k.publicKey)) continue; // sold this window: the buyer waits (84F)
          try {
            if (s.window !== w && s.window !== NO_WINDOW && !s.settled) await settleChecked(job.payer, job.n);
            const got = await z.mine(k, job.n, w, job.count);
            tally.proofs += got.length;
            of(k.publicKey).proofs += got.length;
            if (s.window !== w && got.length > 0) tally.seats++;
          } catch (e) {
            if (errorName(e) !== "WindowOver") throw e;
          }
        }
      }),
    );
  }
  async function sellSome() {
    for (const [n, holder] of await ownedBy()) {
      if (rand() < 0.1) {
        const to = pick(wallets.filter((k) => k !== holder));
        await transfer(holder, n, to.publicKey);
        tally.transfers++;
        console.log(`      #${n}: ${name(holder.publicKey)} sold to ${name(to.publicKey)}`);
      }
    }
  }
  async function waitUntil(t: number) {
    while ((await z.chainTime()) < t) await sleep(500);
  }
  async function waitFor(what: string, ok: () => Promise<boolean>, secs = 60) {
    for (let i = 0; i < secs * 2; i++) {
      if (await ok()) return;
      await sleep(500);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  /** The books after window w is closed and its roll is in (86C). */
  async function checkWindow(w: number) {
    const e = await z.entry(w);
    const n = (await z.ledger()).nftCount;
    let seats = 0;
    let proofs = 0;
    const places = new Set<string>();
    for (let i = 1; i <= n; i++) {
      const s = await z.seat(i);
      if (s.window !== w) continue;
      seats++;
      proofs += s.proofs;
      expect(s.proofs).to.be.within(1, 50);
      places.add(`${s.shard}/${s.place}`);
    }
    expect(e.seats).to.equal(seats, `window ${w}'s seats`);
    expect(e.proofs).to.equal(proofs, `window ${w}'s proofs`);
    expect(places.size).to.equal(seats, "every seat has its own place");
    expect(e.nftCount).to.be.at.most(n);
    // Its tickets, counted on chain as its draws closed (103E). The last draw closes after
    // the window, so wait for it.
    for (let i = 0; i < 60 && (await z.entry(w)).tickets < (ticketsIn.get(w) ?? 0); i++) await sleep(500);
    expect((await z.entry(w)).tickets).to.equal(ticketsIn.get(w) ?? 0, `window ${w}'s tickets`);
    if (seats > 0 && e.agedOut) {
      expect(e.lottery).to.equal(LOTTERY.void, "an aged-out roll draws no lottery (115A)");
    } else if (seats > 0) {
      expect(e.lottery).to.equal(LOTTERY.drawn);
      expect(places.has(`${e.lotteryShard}/${e.lotteryPlace}`)).to.equal(true, "the lottery drew a real seat");
    } else expect(e.lottery).to.equal(LOTTERY.none);
    // Every ZIRAN that exists was paid by a settle we checked.
    expect((await getMint(conn, z.addr.ziranMint, "confirmed")).supply).to.equal(paidTotal);
    // The protocol holds no assets: every account it owns holds exactly its rent.
    for (const a of await conn.getProgramAccounts(program.programId, "confirmed")) {
      expect(a.account.lamports).to.equal(await conn.getMinimumBalanceForRentExemption(a.account.data.length), `${a.pubkey.toBase58()} holds only rent`);
    }
    for (const p of [z.addr.mintAuthority, z.addr.nftAuthority]) expect(await conn.getBalance(p)).to.equal(0);
    console.log(`    window ${w}: ${e.nftCount} NFTs, ${seats} seats, ${proofs} proofs; ${Number(paidTotal) / 1e9} ZIRAN paid so far`);
  }

  before(async () => {
    console.log(`    seed ${SEED} (CROWD_SEED=${SEED} replays this run)`);
    for (const k of wallets) await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 20 * LAMPORTS_PER_SOL), "confirmed");
    const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
    const start = (await provider.connection.getBlockTime(await conn.getSlot("confirmed")))! + 15;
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
    // The chores, as their own process, with their own wallet.
    const choresKey = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(choresKey.publicKey, 20 * LAMPORTS_PER_SOL), "confirmed");
    fs.mkdirSync(".anchor", { recursive: true });
    fs.writeFileSync(".anchor/crowd-chores.json", JSON.stringify(Array.from(choresKey.secretKey)));
    // Its own process group, so stopping it stops npx's child too.
    chores = spawn("npx", ["ts-node", "-P", "client/tsconfig.json", "client/bin/chores.ts", conn.rpcEndpoint, ".anchor/crowd-chores.json", program.programId.toBase58()], {
      detached: true,
      stdio: ["ignore", fs.openSync(".anchor/crowd-chores.log", "w"), fs.openSync(".anchor/crowd-chores.log", "a")],
    });
  });

  function stopChores() {
    if (chores && chores.pid) {
      try {
        process.kill(-chores.pid, "SIGTERM");
      } catch {}
    }
    chores = null;
  }
  after(stopChores);

  for (let w = FIRST; w <= LAST; w++) {
    it(`window ${w}`, async () => {
      const t = z.timing;
      await waitUntil(windowStart(t, w)!);
      await waitFor(`the chores to open window ${w}`, async () => (await z.entry(w)).openedSlot !== 0, 20);
      await enterSome(w, 0.3);
      await handleTickets();
      await mineAll(w);
      await waitUntil(windowStart(t, w)! + 25);
      await enterSome(w, 0.2);
      await handleTickets();
      await mineAll(w, true); // NFTs minted this window mine it at once (76L)
      await sellSome();
      if (w === LAST) {
        // Stop the chores before they close the last window (see the last test): a few
        // seconds before its end, after they've opened its last draw (102A).
        await waitUntil(windowEnd(t, w)! - 3);
        stopChores();
        await waitUntil(windowEnd(t, w)! + 1);
        return;
      }
      await waitUntil(windowEnd(t, w)!);
      await waitFor(`window ${w}'s roll`, async () => (await z.entry(w)).rollCaptured, 60);
      await checkWindow(w);
    });
  }

  it("lets a roll nobody captured age out: no second roll; the window pays participation only, its last draw no one (115A)", async () => {
    const w = LAST;
    await z.send([z.closeWindowIx(w)], [wallets[0]]);
    const closed = (await z.entry(w)).closedSlot;
    // Its last draw too (opened by the chores before they stopped): closed, its roll left.
    const lastDraw = await z.openDraw(w, 5);
    if (lastDraw) await z.send([z.closeDrawIx(w, 5)], [wallets[0]]);
    // SlotHashes remembers 512 produced slots: wait past them.
    await waitFor("512 slots to pass", async () => (await conn.getSlot("confirmed")) > closed + 540, 400);
    await z.send([z.captureWindowRollIx(w)], [wallets[0]]);
    const aged = await z.entry(w);
    expect(aged.rollCaptured).to.equal(true, "settled from now on - with no second roll");
    expect(aged.agedOut).to.equal(true, "marked aged out on chain");
    expect(aged.closedSlot).to.equal(closed, "not re-armed at a later slot");
    expect(aged.lottery).to.equal(aged.seats > 0 ? LOTTERY.void : LOTTERY.none, "no lottery");
    expect(errorName(await z.send([z.captureWindowRollIx(w)], [wallets[0]]).then(() => null, (e) => e))).to.equal("RollAlreadyCaptured", "and no way to roll again");
    if (lastDraw) {
      await z.send([z.captureDrawRollIx(w, 5)], [wallets[0]]);
      const rec = await z.drawRecord(w, 5);
      expect(rec.rollCaptured).to.equal(true);
      expect(rec.rearms).to.equal(1, "marked aged out");
      expect(rec.winners).to.equal(0, "no winners");
      // Its tickets can only be refunded.
      const left = (await z.acct.ticket.all()).filter((x: any) => x.account.draw.toNumber() === drawIndex(w, 5));
      for (const x of left) await z.closeTicket(wallets[0], x.publicKey);
      console.log(`      its last draw: no winners; ${left.length} ticket${left.length === 1 ? "" : "s"} refunded`);
    } else console.log("      (the last draw wasn't opened this run: its age-out isn't checked)");
    await checkWindow(w);
    // Pay every seat of the last window, and check the books once more.
    for (const [n] of await ownedBy()) {
      const s = await z.seat(n);
      if (s.window === w && !s.settled) await settleChecked(pick(wallets), n);
    }
    expect((await getMint(conn, z.addr.ziranMint, "confirmed")).supply).to.equal(paidTotal);
    const unsettled = [];
    for (let i = 1; i <= (await z.ledger()).nftCount; i++) {
      const s = await z.seat(i);
      if (s.window !== NO_WINDOW && !s.settled) unsettled.push(`#${i} (window ${s.window})`);
    }
    console.log(`    the crowd: ${JSON.stringify(tally)}`);
    console.log(`    seats left unsettled (their NFTs sat out): ${unsettled.join(", ") || "none"}`);
    console.log(`    ZIRAN minted: ${Number(paidTotal) / 1e9}`);
    expect(tally.mints).to.equal((await z.ledger()).nftCount);
    expect(tally.mints).to.be.greaterThan(0);
    expect(tally.settled).to.be.greaterThan(0);
    // Each NFT's lifetime record (93B) is exactly what its settles paid.
    let busiest = 0;
    for (let i = 1; i <= (await z.ledger()).nftCount; i++) {
      const t = await z.totals(i);
      expect(t.paid).to.equal(paidTo.get(i) ?? 0n, `#${i}'s total paid`);
      expect(t.seats).to.equal(seatsOf.get(i) ?? 0, `#${i}'s seats`);
      if (t.seats > (busiest ? (await z.totals(busiest)).seats : 0)) busiest = i;
    }
    // Its pay history (93A), a page at a time, adds up to its record.
    const t = await z.totals(busiest);
    const seen: bigint[] = [];
    let page = await z.payHistory(busiest, { want: 2, scan: 3 });
    seen.push(...page.payments.map((p) => p.paid));
    let pages = 1;
    while (page.next) {
      page = await z.payHistory(busiest, { before: page.next, want: 2, scan: 3 });
      seen.push(...page.payments.map((p) => p.paid));
      pages++;
    }
    console.log(`    #${busiest}'s history: ${seen.length} payments over ${pages} pages`);
    expect(seen.length).to.equal(t.seats);
    expect(seen.reduce((a, b) => a + b, 0n)).to.equal(t.paid);
    // Each wallet's history read from its own transactions (103C) agrees with what the
    // crowd did, and reading again from it adds nothing.
    for (const k of wallets) {
      const want = of(k.publicKey);
      const h = await walletHistory(z, k.publicKey);
      expect(h.tickets).to.equal(want.tickets, `${name(k.publicKey)}'s tickets`);
      expect([...h.minted].sort((a, b) => a - b)).to.deep.equal([...want.minted].sort((a, b) => a - b), `${name(k.publicKey)}'s mints`);
      expect(BigInt(h.paid)).to.equal(want.paid, `${name(k.publicKey)}'s ZIRAN`);
      expect(BigInt(h.paid)).to.equal(await balance(k.publicKey), `${name(k.publicKey)}'s ZIRAN balance`);
      expect(h.seats).to.equal(want.seats, `${name(k.publicKey)}'s seats`);
      expect(h.proofs).to.equal(want.proofs, `${name(k.publicKey)}'s proofs`);
      expect(Object.values(h.perWindow).reduce((a, v) => a + BigInt(v), 0n)).to.equal(want.paid);
      expect(h.fees).to.be.greaterThan(0);
      const again = await walletHistory(z, k.publicKey, h);
      expect(again).to.deep.equal(h, "nothing new to add");
    }
    console.log(`    every wallet's history matches what it did (103C)`);
    // The community's numbers (103D) agree with the books.
    const all = await allNftTotals(z);
    expect(all.length).to.equal((await z.ledger()).nftCount);
    expect(all.reduce((a, n) => a + n.paid, 0n)).to.equal(paidTotal, "every NFT's pay adds up to the supply");
    const owners = await ownedBy();
    const spread = await holderSpread(z);
    expect(spread.nfts).to.equal(owners.size);
    expect(spread.holders).to.equal(new Set([...owners.values()].map((k) => k.publicKey.toBase58())).size);
    expect(spread.top100).to.equal(1, "fewer than 100 holders hold everything");
    expect(spread.largest).to.be.within(1 / wallets.length, 1);
    const entries = await readEntries(z, FIRST, LAST);
    for (const e of entries) expect(e).to.deep.equal({ ...(await z.entry(e.window)), window: e.window }, `window ${e.window} read in one go`);
    expect(entries.reduce((a, e) => a + e.tickets, 0)).to.equal(tally.tickets, "the almanac's tickets add up to the crowd's");
    console.log(`    the community's numbers agree with the books (103D): ${spread.holders} holders, the largest ${(spread.largest * 100).toFixed(0)}%`);
    expect(t.seats).to.be.greaterThan(1, "a history long enough to page through");
  });
});
