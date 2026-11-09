// Burns as the site and the chores do them (106D-106F), through the client: whether an NFT
// can burn yet and why not; a burn that pays its last seat first in the same transaction;
// wallet burns found from Core's own counts and counted by the chore runner - one in an
// open seat only once its window has closed.
//
// Its own fresh local chain, test build. Genesis starts at character 57: three NFTs minted
// in window 57's first draw, all three mining it. About 3 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { CORE_PROGRAM_ID, ChoreRunner, LOTTERY, OPEN_MARGIN_SECS, type Signer, Ziran, collectionCounts, coreBurned, errorName, matchesOf, seatPay, windowEnd } from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";
import { finishWindow } from "./helpers";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 57;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

describe("ziran: burns on the site and in the chores (106D-106F)", function () {
  this.timeout(1_200_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const z = new Ziran(program);
  const solve = nodeSolver();
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const people = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const [alice, bob, carol] = people;
  const choreWallet = Keypair.generate();
  const logs: string[] = [];
  let chores: ChoreRunner;

  async function waitUntil(t: number) {
    while ((await z.chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  async function balance(k: PublicKey): Promise<bigint> {
    try {
      return (await getAccount(conn, z.ziranAccount(k), "confirmed")).amount;
    } catch {
      return 0n;
    }
  }
  /** Core's own BurnV1 from the holder's wallet. */
  const walletBurn = (who: Keypair, n: number) =>
    z.send(
      [
        new TransactionInstruction({
          programId: CORE_PROGRAM_ID,
          keys: [
            { pubkey: z.addr.asset(n), isSigner: false, isWritable: true },
            { pubkey: z.addr.collection, isSigner: false, isWritable: true },
            { pubkey: who.publicKey, isSigner: true, isWritable: true },
            { pubkey: CORE_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: CORE_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([12, 0]),
        }),
      ],
      [who],
    );
  /** Run the chore runner's passes; the burn count runs on every 15th. */
  async function chorePasses(n: number) {
    for (let i = 0; i < n; i++) await chores.tick();
  }

  it("mints three NFTs, all three mining window 57", async () => {
    for (const k of [...people, choreWallet])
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
    chores = new ChoreRunner(z, choreWallet, (s) => logs.push(s), { turnMs: 0, settleOthers: false });
    await waitUntil(start + OPEN_MARGIN_SECS);
    await chores.tick(); // opens the window and its first draw (2 s in, 120L)
    const tickets = [];
    for (const who of people) tickets.push(await z.enterDraw(who, FIRST, 0, solve));
    await waitUntil(start + z.timing.windowSecs / 6 + OPEN_MARGIN_SECS);
    for (;;) {
      await chores.tick(); // closes the draw, then captures its roll
      if ((await z.ticketWon(tickets[0])) !== null) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    for (let i = 0; i < 3; i++) expect(await z.mintFrom(people[i], tickets[i])).to.equal(i + 1);
    for (let i = 0; i < 3; i++) await z.mine(people[i], i + 1, FIRST, 10);
    expect(await z.liveNfts()).to.deep.equal({ minted: 3, burned: 0, live: 3 });
  });

  it("says why an NFT can't burn yet: its seat's window is open (106E)", async () => {
    const r = await z.burnReadiness(1);
    expect(r.ok).to.equal(false);
    expect(r.why).to.match(/window 58 counts until that window closes/);
    expect(String(await z.burn(alice, 1).catch((e) => e))).to.match(/can't be burned yet/);
  });

  it("finds Bob's wallet burn from Core's counts, and the chores wait for its window (106D)", async () => {
    expect(await z.uncountedBurns()).to.deep.equal([], "nothing to find, and nothing read past the collection");
    await walletBurn(bob, 2);
    expect(await coreBurned(conn, z.addr.asset(2))).to.equal(true);
    const c = await collectionCounts(conn, z.addr.collection);
    expect(c).to.deep.equal({ minted: 3, current: 2 });
    expect(await z.uncountedBurns()).to.deep.equal([2]);
    await chorePasses(15);
    expect((await z.liveNfts()).burned).to.equal(0, "its seat's window is still open");
    expect(logs.filter((l) => /burn/.test(l))).to.deep.equal([], "the refusal is harmless, not logged");
  });

  it("counts it once the window closes; its seat still pays Bob; the window split 3 ways", async () => {
    await waitUntil(windowEnd(z.timing, FIRST)!);
    await finishWindow(program, almanac.publicKey, FIRST);
    expect((await z.entry(FIRST)).nftCount).to.equal(3, "the burn wasn't counted before the close");
    await chorePasses(15);
    expect(logs).to.include("count burn #2");
    expect(await z.liveNfts()).to.deep.equal({ minted: 3, burned: 1, live: 2 });
    expect(await z.uncountedBurns()).to.deep.equal([]);
    const s = await z.seat(2);
    const e = await z.entry(FIRST);
    const won = e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
    const expected = seatPay(s.proofs, matchesOf(Array.from(s.bytes).slice(0, s.proofs) as number[], e.rollByte), won ? e.seats : 0, s.maturation, e.nftCount, e.proofs, e.matches);
    // Bob burned it from his wallet and has no ZIRAN account yet: with the NFT gone, only he
    // can open it (120A) - Alice can't be made to pay its rent.
    expect(errorName(await z.settle(alice, 2).then(() => null, (e) => e))).to.equal("HolderHasNoZiranAccount");
    await z.settle(bob, 2);
    expect(await balance(bob.publicKey)).to.equal(expected);
  });

  it("burns Carol's NFT paying its last seat first, in one transaction (106E)", async () => {
    const r = await z.burnReadiness(3);
    expect(r).to.deep.equal({ ok: true, settleFirst: true });
    const s = await z.seat(3);
    const e = await z.entry(FIRST);
    const won = e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
    const expected = seatPay(s.proofs, matchesOf(Array.from(s.bytes).slice(0, s.proofs) as number[], e.rollByte), won ? e.seats : 0, s.maturation, e.nftCount, e.proofs, e.matches);
    const sig = await z.burn(carol, 3);
    const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    expect(tx!.meta!.logMessages!.join("\n")).to.match(/NFT #3 burned/);
    expect(await balance(carol.publicKey)).to.equal(expected);
    expect((await z.seat(3)).settled).to.equal(true);
    expect(await z.liveNfts()).to.deep.equal({ minted: 3, burned: 2, live: 1 });
    expect((await z.burnReadiness(3)).why).to.equal("already burned");
  });

  it("leaves Alice's NFT, the one left, alone", async () => {
    expect(await z.owner(1)).to.satisfy((o: PublicKey | null) => !!o && o.equals(alice.publicKey));
    expect(await z.burnReadiness(1)).to.deep.equal({ ok: true, settleFirst: true });
    expect(await z.uncountedBurns()).to.deep.equal([]);
  });
  it("sends several transactions signed together: one approval, each taken or refused on its own (114B, 114E)", async () => {
    // A stand-in for a real wallet: it signs everything it's given in one go, and counts.
    let approvals = 0;
    const wallet: Signer = {
      publicKey: alice.publicKey,
      kind: "wallet",
      signAll: async (txs) => { approvals++; for (const t of txs) t.partialSign(alice); return txs; },
    };
    const to = Keypair.generate().publicKey;
    const results = await z.sendBatch(wallet, [
      { ixs: [SystemProgram.transfer({ fromPubkey: alice.publicKey, toPubkey: to, lamports: 1_000_000 })] },
      // Alice's NFT still exists, so there's no wallet burn to count: refused.
      { ixs: [z.recordBurnIx(alice.publicKey, 1)] },
      { ixs: [SystemProgram.transfer({ fromPubkey: alice.publicKey, toPubkey: to, lamports: 2_000_000 })] },
    ]);
    expect(approvals).to.equal(1);
    expect(results.map((r) => r.ok)).to.deep.equal([true, false, true]);
    expect(errorName((results[1] as { error: unknown }).error)).to.equal("NotBurned");
    // Taken only once the chain confirmed it: the SOL is there.
    expect(await conn.getBalance(to, "confirmed")).to.equal(3_000_000);
    // And one at a time through the same path (sendAs): a refusal comes back as an error.
    let thrown: unknown = null;
    try { await z.sendAs(wallet, [z.recordBurnIx(alice.publicKey, 1)]); } catch (e) { thrown = e; }
    expect(errorName(thrown)).to.equal("NotBurned");
    expect(approvals).to.equal(2);
  });
});
