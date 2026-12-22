// The program, from a client's side: every instruction, and the steps a miner takes.
// The tests, the crowd test, the chore runner and (later) the site all go through here.
import { type Rules, rulesFromGenesis } from "./rules";
import { BN, BorshCoder, EventParser, Program } from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  Connection,
  SystemProgram,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Addresses, WindowEntry, burnRemains, collectionCounts, coreOwner, readEntry } from "./accounts";
import { batches } from "./community";
import { errorName, registerErrorCodes } from "./errors";
import { DRAWS_PER_WINDOW, NO_WINDOW, RETARGET_MAX_CLIMB, SHARDS, TRANSMUTE_COST_UNITS } from "./constants";
import { findProofs, isWinner, ticketChallenge } from "./puzzles";
import { Timing, windowEnd, chapterComplete, chapterOf, drawIndex, retarget, slotsInDraw, slottedBetween } from "./schedule";
import { type SignerLike, asSigner } from "./signer";
import { type Pace, eachTransactionPage, retryOnLimit } from "./pacing";

/** One transaction of a batch: its instructions and, if needed, its compute limit. */
export interface BatchItem { ixs: (TransactionInstruction | Promise<TransactionInstruction>)[]; units?: number }
/** How one transaction of a batch went: its signature, or why it wasn't taken. */
export type BatchResult = { ok: true; signature: string } | { ok: false; error: unknown };
/** Our own check of a transaction (128A): whether it ran, the compute it used, and if not,
 *  the error and the program's last log lines. */
export interface Simulated { ok: boolean; units: number | null; error: string | null; said: string[] }

/** A transaction whose block is this close to too old (about 8 seconds) is built again before
 *  sending (120C). */
export const STALE_MARGIN_BLOCKS = 20;

/** The compute-unit price every transaction carries (126E, 127A), in micro-lamports a unit:
 *  set by us, so a wallet has no fee of its own to add (devnet's first run found Phantom and
 *  Solflare adding one). A ticket's 600,000-unit limit makes it 600 lamports, 0.0000006 SOL,
 *  on top of the 5,000-lamport base. Fixed, so it costs no lookup; how mainnet prices it is
 *  119P. */
export const PRIORITY_MICRO_LAMPORTS = 1_000;

/** The pause between reads when looking through the NFTs for burns (169B). */
export const BURN_READ_GAP_MS = 250;

/** A window's record is read from the chain at most this often per page, with the site's
 *  memory on (138A). */
export const ENTRY_KEEP_MS = 10_000;

/** Whether a window's record can't change any more (138B): closed, its roll in or aged out, and
 *  two draws' time past its end - its last draw closes after the window does and adds its
 *  tickets to the record (85A, 103E), so closed and rolled alone isn't final. `now` in chain
 *  seconds (this device's clock is near enough for a margin of two draws). */
export function entryFinal(t: Timing, window: number, e: WindowEntry, now: number): boolean {
  const end = windowEnd(t, window);
  if (end === null || e.closedSlot === 0 || !(e.rollCaptured || e.agedOut)) return false;
  return now > end + 2 * (t.windowSecs / DRAWS_PER_WINDOW);
}

/** The most transactions a real wallet is asked to approve at once (129A, 129B). Found on
 *  devnet: Phantom passed 17 tickets in one approval; Solflare warned "for mainnet" at 10 or
 *  more and passed under 10; both failed at 25. 8 leaves room under Solflare's. */
export const WALLET_BATCH_MAX = 8;

/** How often a batch's transactions are asked after together while they confirm (135A). */
export let CONFIRM_EVERY_MS = 2_000;
/** For the checks: a shorter wait between rounds. */
export function setConfirmEvery(ms: number) { CONFIRM_EVERY_MS = ms; }

/** The compute-budget instructions that open every transaction (126E): the limit, when one
 *  is asked for, and always the price. */
export function computeBudget(units?: number): TransactionInstruction[] {
  const out: TransactionInstruction[] = [];
  if (units) out.push(ComputeBudgetProgram.setComputeUnitLimit({ units }));
  out.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }));
  return out;
}

/** Something that solves ticket puzzles at a difficulty (83A). */
export type TicketSolver = (challenge: Uint8Array, bits: number) => Promise<{ nonce: Uint8Array; digest: Uint8Array }>;

export interface Seat {
  window: number;
  holder: PublicKey;
  proofs: number;
  nextCounter: bigint;
  bytes: number[];
  maturation: bigint;
  shard: number;
  place: number;
  settled: boolean;
}

/** One paid seat of an NFT (93A), from the program's own log of the payment. */
export interface Payment {
  window: number;
  holder: PublicKey;
  proofs: number;
  /** Proofs that won the hash. */
  matches: number;
  lottery: boolean;
  /** ZIRAN paid, in base units. */
  paid: bigint;
  /** When it was paid (the block's time), if the node knows it. */
  at: number | null;
  signature: string;
}

/** An NFT's lifetime totals (93B), as its record keeps them. */
export interface NftTotals {
  paid: bigint;
  seats: number;
  proofs: number;
  hashWins: number;
  lotteryWins: number;
}

export class Ziran {
  readonly addr: Addresses;
  timing!: Timing;
  testBuild!: boolean;
  almanac!: PublicKey;
  claimsEndAt!: number;
  genesisEndsAt!: number;
  /** From the genesis record: seat difficulty, ticket floor, draw ring (81E). */
  seatBits!: number;
  ticketFloor!: number;
  /** A draw mints at most one NFT for this many tickets (93E). */
  ticketsPerNft!: number;
  ring!: number;
  maturationPeriod!: number;
  /** Every rule, as the genesis record states it (146C). */
  rules!: Rules;

  constructor(readonly program: Program) {
    registerErrorCodes(program.idl as any);
    this.addr = new Addresses(program.programId);
  }
  get conn(): Connection {
    return this.program.provider.connection;
  }
  get acct(): any {
    return this.program.account as any;
  }

  /** Read the genesis record: the clock and which kind of build this is. */
  async load(): Promise<this> {
    const g = await this.acct.genesisRecord.fetch(this.addr.genesis);
    this.timing = {
      start: g.startTime.toNumber(),
      first: g.firstCharacter,
      windowSecs: g.windowSecs.toNumber(),
      meditationSecs: g.meditationSecs.toNumber(),
    };
    this.testBuild = g.testBuild;
    this.almanac = g.almanac;
    this.claimsEndAt = g.claimsEndAt.toNumber();
    this.genesisEndsAt = g.genesisEndsAt.toNumber();
    this.seatBits = g.seatDifficultyBits;
    this.ticketFloor = g.ticketDifficultyFloor;
    this.ticketsPerNft = g.ticketsPerNft;
    this.ring = g.drawRing;
    this.maturationPeriod = g.maturationPeriodSecs.toNumber();
    this.rules = rulesFromGenesis(g);
    return this;
  }

  position(window: number, draw: number): number {
    return drawIndex(window, draw) % this.ring;
  }

  async chainTime(): Promise<number> {
    const slot = await this.conn.getSlot("confirmed");
    return (await this.conn.getBlockTime(slot))!;
  }
  /** Window records kept in the page (138A, 138B), when the site turns it on: one asked again
   *  within `ENTRY_KEEP_MS` gets the last answer, and a final one is kept for good. Off (null)
   *  for the chain tests and the tower's chore runner, which read every time, as before. */
  entryCache: Map<number, { e: WindowEntry; at: number }> | null = null;
  private entryReading = new Map<number, Promise<WindowEntry>>();

  /** A window's record. `fresh`: from the chain whatever is kept - the check before sending a
   *  chore (138A). */
  entry(window: number, opts: { fresh?: boolean } = {}): Promise<WindowEntry> {
    const c = this.entryCache;
    if (!c) return readEntry(this.conn, this.almanac, window);
    const now = Date.now();
    const hit = c.get(window);
    if (!opts.fresh && hit && (entryFinal(this.timing, window, hit.e, now / 1000) || now - hit.at < ENTRY_KEEP_MS)) return Promise.resolve(hit.e);
    // Asked again while a read is on its way: the same read.
    const on = this.entryReading.get(window);
    if (on && !opts.fresh) return on;
    const p = readEntry(this.conn, this.almanac, window).then((e) => { c.set(window, { e, at: Date.now() }); return e; }).finally(() => this.entryReading.delete(window));
    this.entryReading.set(window, p);
    return p;
  }
  async ledger() {
    return this.acct.ledger.fetch(this.addr.ledger);
  }
  async drawRecord(window: number, draw: number) {
    return this.acct.drawRecord.fetchNullable(this.addr.drawRecord(this.position(window, draw)));
  }
  async seat(number: number): Promise<Seat> {
    return seatOf((await this.acct.nftRecord.fetch(this.addr.nftRecord(number))).seat);
  }
  owner(number: number): Promise<PublicKey | null> {
    return coreOwner(this.conn, this.addr.asset(number));
  }
  shardMetas(window: number) {
    return Array.from({ length: SHARDS }, (_, part) => ({ pubkey: this.addr.shard(window, part), isSigner: false, isWritable: false }));
  }
  ziranAccount(holder: PublicKey): PublicKey {
    return getAssociatedTokenAddressSync(this.addr.ziranMint, holder);
  }

  // --- Instructions ------------------------------------------------------------------

  openWindowIx(window: number) {
    return this.program.methods.openWindow(window).accounts({ almanac: this.almanac } as any).instruction();
  }
  closeWindowIx(window: number) {
    return this.program.methods.closeWindow(window).accounts({ almanac: this.almanac } as any).remainingAccounts(this.shardMetas(window)).instruction();
  }
  captureWindowRollIx(window: number) {
    return this.program.methods.captureWindowRoll(window).accounts({ almanac: this.almanac } as any).remainingAccounts(this.shardMetas(window)).instruction();
  }
  private drawAccounts(window: number, draw: number) {
    return { almanac: this.almanac, drawRecord: this.addr.drawRecord(this.position(window, draw)) } as any;
  }
  /** Open a draw (102A): its seed, difficulty and record. Anyone; the chores do it. */
  openDrawIx(payer: PublicKey, window: number, draw: number) {
    return this.program.methods.openDraw(window, draw, this.position(window, draw)).accounts({ payer, ...this.drawAccounts(window, draw) }).instruction();
  }
  closeDrawIx(window: number, draw: number) {
    return this.program.methods.closeDraw(window, draw, this.position(window, draw)).accounts(this.drawAccounts(window, draw)).instruction();
  }
  captureDrawRollIx(window: number, draw: number) {
    return this.program.methods.captureDrawRoll(window, draw, this.position(window, draw)).accounts(this.drawAccounts(window, draw)).instruction();
  }
  submitTicketIx(wallet: PublicKey, window: number, draw: number, nonce: Uint8Array, digest: Uint8Array) {
    return this.program.methods
      .submitTicket(window, draw, this.position(window, draw), [...nonce], [...digest])
      .accounts({ wallet, drawRecord: this.addr.drawRecord(this.position(window, draw)), ticket: this.addr.ticket(window, draw, wallet, nonce), walletRecord: this.addr.walletRecord(wallet) } as any)
      .instruction();
  }
  mintNftIx(wallet: PublicKey, window: number, draw: number, number: number, ticket: PublicKey) {
    return this.program.methods
      .mintNft(window, draw, this.position(window, draw), number)
      // The collection given (138E): left out, Anchor read the genesis record from the chain to
      // find it, every time a win was built.
      .accounts({ wallet, ticket, drawRecord: this.addr.drawRecord(this.position(window, draw)), collection: this.addr.collection, walletRecord: this.addr.walletRecord(wallet) } as any)
      .instruction();
  }
  /** Closes a ticket that can no longer mint, its rent back to `payer` - who paid it: its owner,
   *  or the owner's mining key (141B). `owner` (the ticket's, 147B) names its wallet record, read
   *  for a win that lapsed; the same as the payer unless a mining key paid. Before 141 the
   *  program called the payer `owner`; the payer is passed as that only where they're the same. */
  closeTicketIx(ticket: PublicKey, payer: PublicKey, position: number, owner: PublicKey = payer) {
    const accounts: any = { ticket, payer, drawRecord: this.addr.drawRecord(position), walletRecord: this.addr.walletRecord(owner) };
    if (owner.equals(payer)) accounts.owner = payer;
    return this.program.methods.closeTicket().accounts(accounts).instruction();
  }
  /** The latest window `wallet` minted an NFT in (147A), or null if it never has. It may mint, or
   *  enter a draw, only in a later window (`mayMintIn`). */
  async lastMintWindow(wallet: PublicKey): Promise<number | null> {
    const r = await this.acct.walletRecord.fetchNullable(this.addr.walletRecord(wallet));
    return r ? (r.lastWindow as number) : null;
  }

  // --- The mining key (126H, 140A-140G, 141A-141C) ---------------------------------------
  /** Whether this program has the mining key (141): the interface file the site carries before
   *  the fresh deploy (126P) doesn't, and the site's mining-key card stays hidden (142). */
  get hasMiningKey(): boolean {
    return (((this.program.idl as any).instructions ?? []) as { name: string }[]).some((i) => i.name === "set_mining_key" || i.name === "setMiningKey");
  }
  /** Turning the mining key on (142A), all in one transaction the holder approves: `key` named,
   *  the holder's ZIRAN account opened if it isn't (so the key can settle their seats - only the
   *  holder may open it, 107E), and `lamports` put on the key. */
  miningKeyOnIxs(holder: PublicKey, key: PublicKey, lamports: number): (TransactionInstruction | Promise<TransactionInstruction>)[] {
    const ixs: (TransactionInstruction | Promise<TransactionInstruction>)[] = [
      this.setMiningKeyIx(holder, key),
      createAssociatedTokenAccountIdempotentInstruction(holder, this.ziranAccount(holder), holder, this.addr.ziranMint),
    ];
    if (lamports > 0) ixs.push(SystemProgram.transfer({ fromPubkey: holder, toPubkey: key, lamports }));
    return ixs;
  }
  /** A ticket for `holder`, sent by `signer`: the holder's own, or by their mining key (142B). */
  ticketIxFor(signer: PublicKey, holder: PublicKey, window: number, draw: number, nonce: Uint8Array, digest: Uint8Array) {
    return signer.equals(holder) ? this.submitTicketIx(holder, window, draw, nonce, digest) : this.submitTicketByKeyIx(signer, holder, window, draw, nonce, digest);
  }
  /** A win of `holder`'s minted, sent by `signer`: the holder, or their mining key (142B). */
  mintIxFor(signer: PublicKey, holder: PublicKey, window: number, draw: number, number: number, ticket: PublicKey) {
    return signer.equals(holder) ? this.mintNftIx(holder, window, draw, number, ticket) : this.mintNftByKeyIx(signer, holder, window, draw, number, ticket);
  }
  /** A seat's proofs for `holder`'s NFT, sent by `signer`: the holder, or their mining key (142B). */
  proofsIxFor(signer: PublicKey, holder: PublicKey, window: number, number: number, counters: bigint[]) {
    return signer.equals(holder) ? this.submitProofsIx(holder, window, number, counters) : this.submitProofsByKeyIx(signer, holder, window, number, counters);
  }
  /** The holder's mining-key record's address. */
  miningKeyAddress(holder: PublicKey): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("mining_key"), holder.toBuffer()], this.program.programId)[0];
  }
  /** The key the holder has named, or null. */
  async miningKeyOf(holder: PublicKey): Promise<PublicKey | null> {
    const r = await this.acct.miningKey.fetchNullable(this.miningKeyAddress(holder));
    return r ? (r.key as PublicKey) : null;
  }
  /** The holder names `key` as their mining key, replacing any before (140C, 140G). */
  setMiningKeyIx(holder: PublicKey, key: PublicKey) {
    return this.program.methods.setMiningKey(key).accounts({ holder, miningKey: this.miningKeyAddress(holder) } as any).instruction();
  }
  /** The holder removes their mining key (140C). */
  clearMiningKeyIx(holder: PublicKey) {
    return this.program.methods.clearMiningKey().accounts({ holder, miningKey: this.miningKeyAddress(holder) } as any).instruction();
  }
  /** The key enters a draw for the holder: the ticket the holder's, its rent the key's (140A, 141B). */
  submitTicketByKeyIx(key: PublicKey, holder: PublicKey, window: number, draw: number, nonce: Uint8Array, digest: Uint8Array) {
    return this.program.methods
      .submitTicketByKey(window, draw, this.position(window, draw), [...nonce], [...digest])
      .accounts({ key, holder, miningKey: this.miningKeyAddress(holder), drawRecord: this.addr.drawRecord(this.position(window, draw)), ticket: this.addr.ticket(window, draw, holder, nonce), walletRecord: this.addr.walletRecord(holder) } as any)
      .instruction();
  }
  /** The key mints the holder's winning ticket, the NFT to the holder (140A, 140B, 141C). */
  mintNftByKeyIx(key: PublicKey, holder: PublicKey, window: number, draw: number, number: number, ticket: PublicKey) {
    return this.program.methods
      .mintNftByKey(window, draw, this.position(window, draw), number)
      .accounts({ key, holder, miningKey: this.miningKeyAddress(holder), ticket, drawRecord: this.addr.drawRecord(this.position(window, draw)), collection: this.addr.collection, walletRecord: this.addr.walletRecord(holder) } as any)
      .instruction();
  }
  /** The key sends proofs for the holder's NFT, while it's still the holder's (140A, 140C). */
  submitProofsByKeyIx(key: PublicKey, holder: PublicKey, window: number, number: number, counters: bigint[]) {
    const asset = this.addr.asset(number);
    const part = this.addr.partOf(asset);
    return this.program.methods
      .submitProofsByKey(window, number, window % 4, part, counters.map((c) => new BN(c.toString())))
      .accounts({ key, holder, miningKey: this.miningKeyAddress(holder), almanac: this.almanac, nftRecord: this.addr.nftRecord(number), asset, shard: this.addr.shard(window, part) } as any)
      .instruction();
  }
  submitProofsIx(holder: PublicKey, window: number, number: number, counters: bigint[]) {
    const asset = this.addr.asset(number);
    const part = this.addr.partOf(asset);
    return this.program.methods
      .submitProofs(window, number, window % 4, part, counters.map((c) => new BN(c.toString())))
      .accounts({
        holder,
        almanac: this.almanac,
        nftRecord: this.addr.nftRecord(number),
        asset,
        shard: this.addr.shard(window, part),
      } as any)
      .instruction();
  }
  settleIx(payer: PublicKey, number: number, holder: PublicKey) {
    return this.program.methods
      .settle(number)
      // The ZIRAN mint and the holder's ZIRAN account given (138E), so building it reads nothing.
      .accounts({ payer, almanac: this.almanac, nftRecord: this.addr.nftRecord(number), asset: this.addr.asset(number), seatHolder: holder, ziranMint: this.addr.ziranMint, holderZiran: this.ziranAccount(holder) } as any)
      .instruction();
  }

  /** The holder burns NFT `number` through the program (106C). */
  burnNftIx(holder: PublicKey, number: number) {
    return this.program.methods
      .burnNft(number)
      .accounts({
        holder,
        almanac: this.almanac,
        nftRecord: this.addr.nftRecord(number),
        asset: this.addr.asset(number),
        collection: this.addr.collection,
      } as any)
      .instruction();
  }
  /** The holder transmutes NFT `number` (116F), burning the cost from their ZIRAN. */
  transmuteIx(holder: PublicKey, number: number) {
    return this.program.methods
      .transmute(number)
      .accounts({
        holder,
        nftRecord: this.addr.nftRecord(number),
        asset: this.addr.asset(number),
        collection: this.addr.collection,
        holderZiran: this.ziranAccount(holder),
        ziranMint: this.addr.ziranMint, // 138E
      } as any)
      .instruction();
  }
  /** Anyone counts NFT `number`'s wallet burn (106D). */
  recordBurnIx(payer: PublicKey, number: number) {
    return this.program.methods
      .recordBurn(number)
      .accounts({ payer, almanac: this.almanac, nftRecord: this.addr.nftRecord(number), asset: this.addr.asset(number) } as any)
      .instruction();
  }

  /** Our own check of one transaction (128A): the node runs it as it stands now, without
   *  signatures and on a fresh block, so it says whether the transaction itself works -
   *  apart from what a wallet's own check makes of it. One call to the node. */
  async simulateItem(payer: PublicKey, item: BatchItem): Promise<Simulated> {
    const ixs = [...computeBudget(item.units), ...(await Promise.all(item.ixs))];
    const { blockhash } = await this.conn.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToLegacyMessage();
    const r = await this.conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
    const logs = r.value.logs ?? [];
    return {
      ok: !r.value.err,
      units: r.value.unitsConsumed ?? null,
      error: r.value.err ? JSON.stringify(r.value.err) : null,
      // The program's last words: where a failing one says why.
      said: logs.filter((l) => /Error|failed|exceeded|log: /i.test(l)).slice(-2),
    };
  }

  /** Send instructions as one transaction, `signers[0]` paying. */
  async send(ixs: (TransactionInstruction | Promise<TransactionInstruction>)[], signers: Keypair[], units?: number): Promise<string> {
    const tx = new Transaction().add(...computeBudget(units));
    for (const ix of ixs) tx.add(await ix);
    return sendAndConfirmTransaction(this.conn, tx, signers, { commitment: "confirmed" });
  }

  /** Send instructions as one transaction, signed and paid by `signer` - a key or a real
   *  wallet (114B). Returns once the chain has confirmed it; throws if it wasn't taken. */
  async sendAs(signer: SignerLike, ixs: BatchItem["ixs"], units?: number): Promise<string> {
    const [r] = await this.sendBatch(signer, [{ ixs, units }]);
    if (!r.ok) throw r.error;
    return r.signature;
  }

  /** Send several transactions signed together - one approval in a wallet (114B) - and wait
   *  until the chain has confirmed each, or said why not (114E). Each is its own transaction:
   *  one refused doesn't stop the others. The results are in the same order.
   *  A real wallet is asked for at most `WALLET_BATCH_MAX` at a time (129B): more go in
   *  approvals one after another. If the first approval is refused, that's thrown, as before;
   *  if a later one is, the ones already sent stand and the rest carry its refusal. */
  async sendBatch(signer: SignerLike, items: BatchItem[], opts: { onStale?: () => void } = {}): Promise<BatchResult[]> {
    if (!items.length) return [];
    const s = asSigner(signer);
    if (s.kind !== "wallet" || items.length <= WALLET_BATCH_MAX) return this.sendChunk(s, items, opts);
    const out: BatchResult[] = [];
    for (let i = 0; i < items.length; i += WALLET_BATCH_MAX) {
      const chunk = items.slice(i, i + WALLET_BATCH_MAX);
      try {
        out.push(...(await this.sendChunk(s, chunk, opts)));
      } catch (error) {
        if (i === 0) throw error;
        out.push(...chunk.map((): BatchResult => ({ ok: false, error })), ...items.slice(i + WALLET_BATCH_MAX).map((): BatchResult => ({ ok: false, error })));
        break;
      }
    }
    return out;
  }

  /** One approval's worth of `sendBatch`. */
  private async sendChunk(s: ReturnType<typeof asSigner>, items: BatchItem[], opts: { onStale?: () => void }): Promise<BatchResult[]> {
    const ixs = await Promise.all(items.map((it) => Promise.all(it.ixs)));
    const build = (blockhash: string, lastValidBlockHeight: number) =>
      items.map((it, i) => {
        const tx = new Transaction({ feePayer: s.publicKey, blockhash, lastValidBlockHeight }).add(...computeBudget(it.units));
        for (const ix of ixs[i]) tx.add(ix);
        return tx;
      });
    let { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed");
    let signed = await s.signAll(build(blockhash, lastValidBlockHeight));
    // 120C (O-03): a transaction names a recent block, good for about 60-90 seconds. A wallet's
    // owner may take longer to approve; then it's built again on a fresh block and asked once
    // more, rather than sent to be refused. (A key in the page signs at once.)
    if (s.kind === "wallet" && (await this.conn.getBlockHeight("confirmed")) > lastValidBlockHeight - STALE_MARGIN_BLOCKS) {
      opts.onStale?.();
      ({ blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed"));
      signed = await s.signAll(build(blockhash, lastValidBlockHeight));
    }
    const sent: (string | { error: unknown })[] = [];
    for (const tx of signed) {
      try {
        sent.push(await this.conn.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" }));
      } catch (error) {
        sent.push({ error });
      }
    }
    return this.confirmAll(sent, lastValidBlockHeight);
  }

  /** Waits for a batch's transactions together (135A): one `getSignatureStatuses` for all of
   *  them and one block height a round, every `CONFIRM_EVERY_MS`, until each is confirmed,
   *  failed, or its block has passed - instead of each transaction asking on its own (the meter
   *  found about 3.4 calls a ticket). */
  private async confirmAll(sent: (string | { error: unknown })[], lastValidBlockHeight: number): Promise<BatchResult[]> {
    const out: (BatchResult | null)[] = sent.map((x) => (typeof x === "string" ? null : { ok: false, error: x.error }));
    // A node that stops answering can't keep it waiting: a block stamp lasts about 90 s.
    const giveUpAt = Date.now() + 150 * CONFIRM_EVERY_MS / 2;
    let round = 0;
    for (;;) {
      const waiting = out.map((r, i) => (r === null ? i : -1)).filter((i) => i >= 0);
      if (!waiting.length) return out as BatchResult[];
      if (Date.now() > giveUpAt) return out.map((r, i) => r ?? { ok: false, error: new Error(`Transaction ${sent[i]} wasn't confirmed in time - it may still land`) });
      // Soon at first - a transaction usually lands within a second - then every 2 s: waiting
      // 2 s before the first look slowed every send (found in the chain tests' attack run).
      await new Promise((r) => setTimeout(r, Math.min(CONFIRM_EVERY_MS, [500, 1_000][round] ?? CONFIRM_EVERY_MS)));
      round++;
      try {
        const sigs = waiting.map((i) => sent[i] as string);
        const statuses: any[] = [];
        for (let k = 0; k < sigs.length; k += 256) statuses.push(...(await this.conn.getSignatureStatuses(sigs.slice(k, k + 256))).value);
        waiting.forEach((i, k) => {
          const s = statuses[k];
          if (!s) return;
          if (s.err) out[i] = { ok: false, error: new Error(`Transaction ${sent[i]} failed (${JSON.stringify(s.err)})`) };
          else if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") out[i] = { ok: true, signature: sent[i] as string };
        });
        if (out.every((r) => r !== null)) return out as BatchResult[];
        // Past its block, a transaction not yet seen never will be.
        if ((await this.conn.getBlockHeight("confirmed")) > lastValidBlockHeight) {
          return out.map((r, i) => r ?? { ok: false, error: new Error(`Transaction ${sent[i]} expired before it was confirmed (block height exceeded)`) });
        }
      } catch {
        /* the node didn't answer this round: ask again next round */
      }
    }
  }

  // --- A miner's steps -----------------------------------------------------------------

  /** The difficulty a ticket for this draw must reach: the draw's own if it has begun,
   *  otherwise the ledger's, retargeted as the draw's first ticket will (83I). */
  async ticketDifficulty(window: number, draw: number): Promise<number> {
    const idx = drawIndex(window, draw);
    const rec = await this.drawRecord(window, draw);
    if (rec && rec.inUse && rec.draw.toNumber() === idx) return rec.difficulty;
    const l = await this.ledger();
    const current = BigInt(l.currentDraw.toString());
    if (current === 0xffffffffffffffffn || Number(current) === idx) return l.difficulty;
    // The room counts the climb the last draw may add first, as the program does (120H).
    const room = Math.max(0, l.difficulty + RETARGET_MAX_CLIMB - this.ticketFloor);
    return retarget(l.difficulty, l.currentTickets, l.currentTarget, slottedBetween(Number(current), idx, room), this.ticketFloor);
  }

  /** The draw's seed and difficulty once it's open (102A), or null before. */
  async openDraw(window: number, draw: number): Promise<{ seed: Uint8Array; difficulty: number } | null> {
    const rec = await this.drawRecord(window, draw);
    if (!rec || !rec.inUse || rec.draw.toNumber() !== drawIndex(window, draw)) return null;
    return { seed: Uint8Array.from(rec.seed), difficulty: rec.difficulty };
  }

  /** Open the draw if nobody has yet (102A); a refusal because someone just did is fine. */
  async ensureDrawOpen(payer: SignerLike, window: number, draw: number): Promise<{ seed: Uint8Array; difficulty: number }> {
    const open = await this.openDraw(window, draw);
    if (open) return open;
    try {
      await this.sendAs(payer, [this.openDrawIx(payer.publicKey, window, draw)]);
    } catch (e) {
      if (errorName(e) !== "DrawAlreadyOpen") throw e;
    }
    const now = await this.openDraw(window, draw);
    if (!now) throw new Error(`draw ${window}.${draw} didn't open`);
    return now;
  }

  /** Enter a draw: open it if needed, solve this wallet's puzzle and submit the ticket (83A). */
  async enterDraw(wallet: Keypair, window: number, draw: number, solve: TicketSolver): Promise<PublicKey> {
    const { seed, difficulty: bits } = await this.ensureDrawOpen(wallet, window, draw);
    const { nonce, digest } = await solve(ticketChallenge(seed, window, draw, wallet.publicKey), bits);
    await this.send([this.submitTicketIx(wallet.publicKey, window, draw, nonce, digest)], [wallet], 600_000);
    return this.addr.ticket(window, draw, wallet.publicKey, nonce);
  }

  /** An NFT's lifetime totals (93B). */
  async totals(number: number): Promise<NftTotals> {
    const t = (await this.acct.nftRecord.fetch(this.addr.nftRecord(number))).totals;
    return { paid: BigInt(t.paid.toString()), seats: t.seats, proofs: Number(t.proofs.toString()), hashWins: t.hashWins, lotteryWins: t.lotteryWins };
  }

  /** An NFT's paid seats, newest first (93A): read on demand from the transactions that
   *  touched its record, keeping the ones whose log holds its SeatSettled event. Looks at
   *  up to `scan` transactions a time (each one a lookup for the node) until `want`
   *  payments are found; `next` continues from where it stopped, undefined at the end. */
  async payHistory(number: number, opts: { before?: string; want?: number; scan?: number; pace?: Pace } = {}): Promise<{ payments: Payment[]; next?: string }> {
    const want = opts.want ?? 10, scan = opts.scan ?? 25, pace = opts.pace ?? {};
    const parser = new EventParser(this.program.programId, new BorshCoder(this.program.idl));
    const record = this.addr.nftRecord(number);
    const payments: Payment[] = [];
    let before = opts.before;
    for (;;) {
      const sigs = await retryOnLimit(() => this.conn.getSignaturesForAddress(record, { before, limit: scan }, "confirmed"), pace);
      if (!sigs.length) return { payments };
      // 165D: looked up at the node's pace, a page at a time.
      let full: { payments: Payment[]; next?: string } | undefined;
      await eachTransactionPage(this.conn, sigs.map((x) => x.signature), (txs, offset) => {
        for (let k = 0; k < txs.length; k++) {
          const i = offset + k;
          const tx = txs[k];
          before = sigs[i].signature;
          if (!tx || tx.meta?.err || !tx.meta?.logMessages) continue;
          for (const ev of parser.parseLogs(tx.meta.logMessages)) {
            if (ev.name !== "SeatSettled" && ev.name !== "seatSettled") continue;
            const d: any = ev.data;
            if (Number(d.number) !== number) continue;
            payments.push({
              window: Number(d.window), holder: d.holder, proofs: Number(d.proofs), matches: Number(d.matches),
              lottery: !!d.lottery, paid: BigInt(d.paid.toString()), at: tx.blockTime ?? null, signature: sigs[i].signature,
            });
          }
          if (payments.length >= want) {
            full = { payments, next: i + 1 < sigs.length || sigs.length === scan ? before : undefined };
            return true;
          }
        }
      }, pace);
      if (full) return full;
      if (sigs.length < scan) return { payments };
    }
  }

  /** Whether a ticket won, once its draw's roll is in; null while it isn't (83E). */
  async ticketWon(ticket: PublicKey): Promise<boolean | null> {
    const t = await this.acct.ticket.fetch(ticket);
    const rec = await this.acct.drawRecord.fetch(this.addr.drawRecord(t.position));
    if (rec.draw.toString() !== t.draw.toString()) return false; // expired (83H)
    if (!rec.rollCaptured) return null;
    return isWinner(rec.roll, rec.tickets, rec.winners, t.number);
  }

  /** Mint the NFT a winning ticket earned (83F); returns its number. */
  async mintFrom(wallet: SignerLike, ticket: PublicKey): Promise<number> {
    const t = await this.acct.ticket.fetch(ticket);
    const rec = await this.acct.drawRecord.fetch(this.addr.drawRecord(t.position));
    for (let tries = 0; ; tries++) {
      const n = (await this.ledger()).nftCount + 1;
      try {
        await this.sendAs(wallet, [this.mintNftIx(wallet.publicKey, rec.window, rec.drawInWindow, n, ticket)], 400_000);
        return n;
      } catch (e: any) {
        // Someone else minted number n first: take the next.
        if (tries < 5 && /WrongNumber|already in use/.test(String(e?.logs ?? e))) continue;
        throw e;
      }
    }
  }

  /** Mint several wins signed together - one approval in a wallet (114B). Mint numbers go
   *  in order (82F), so each is given the next number in turn; if someone else mints in
   *  between, the wins after that point are refused (WrongNumber) and can be tried again.
   *  Returns each win's number, or null where it wasn't taken. */
  async mintMany(wallet: SignerLike, wins: { ticket: PublicKey; window: number; draw: number }[], holder: PublicKey = wallet.publicKey): Promise<{ number: number | null; error?: unknown }[]> {
    if (!wins.length) return [];
    const next = (await this.ledger()).nftCount + 1;
    // `holder`: whose wins - signed by them, or by their mining key (142B).
    const results = await this.sendBatch(wallet, wins.map((x, i) => ({ ixs: [this.mintIxFor(wallet.publicKey, holder, x.window, x.draw, next + i, x.ticket)], units: 400_000 })));
    return results.map((r, i) => (r.ok ? { number: next + i } : { number: null, error: r.error }));
  }

  /** Close a ticket that can't mint, its rent to its owner (83G). */
  async closeTicket(payer: SignerLike, ticket: PublicKey) {
    const t = await this.acct.ticket.fetch(ticket);
    await this.sendAs(payer, [this.closeTicketIx(ticket, t.payer ?? t.owner, t.position, t.owner)]);
  }

  /** Pay an NFT's last seat to its holder (85F). */
  async settle(payer: SignerLike, number: number) {
    const s = await this.seat(number);
    await this.sendAs(payer, [this.settleIx(payer.publicKey, number, s.holder)], 200_000);
  }

  /** Whether NFT `number` can be burned and counted now (106E), and if not, why: its last
   *  seat must be in a closed window, and - so its pay isn't left behind on an NFT nobody
   *  holds - an unpaid last seat needs its roll, to be settled in the same transaction. */
  async burnReadiness(number: number): Promise<{ ok: boolean; why?: string; settleFirst: boolean }> {
    const r = await this.acct.nftRecord.fetch(this.addr.nftRecord(number));
    if (r.burnedAt.toNumber() !== 0) return { ok: false, why: "already burned", settleFirst: false };
    const s = r.seat;
    if (s.window === NO_WINDOW) return { ok: true, settleFirst: false };
    const e = await this.entry(s.window);
    if (e.closedSlot === 0) return { ok: false, why: `its seat in window ${s.window + 1} counts until that window closes`, settleFirst: false };
    if (s.settled) return { ok: true, settleFirst: false };
    if (!e.rollCaptured) return { ok: false, why: `its last seat's pay waits for window ${s.window + 1}'s roll - a few seconds`, settleFirst: false };
    return { ok: true, settleFirst: true };
  }

  /** Burn NFT `number` (106C), paying its last seat first in the same transaction if it's
   *  unpaid (106E). */
  async burn(holder: SignerLike, number: number) {
    const ready = await this.burnReadiness(number);
    if (!ready.ok) throw new Error(`NFT #${number} can't be burned yet: ${ready.why}`);
    const ixs = [];
    if (ready.settleFirst) ixs.push(this.settleIx(holder.publicKey, number, (await this.seat(number)).holder));
    ixs.push(this.burnNftIx(holder.publicKey, number));
    return this.sendAs(holder, ixs, 400_000);
  }

  /** Whether NFT `number` can be transmuted now (116B), and if not, why. */
  async transmuteReadiness(number: number, holder: PublicKey, now?: number): Promise<{ ok: boolean; why?: string }> {
    const r = await this.acct.nftRecord.fetch(this.addr.nftRecord(number));
    if (r.burnedAt.toNumber() !== 0) return { ok: false, why: "it has been burned" };
    if (r.transmutedAt.toNumber() !== 0) return { ok: false, why: "it is already transmuted" };
    const t = now ?? (await this.chainTime());
    if (!chapterComplete(this.timing, r.chapter, t)) return { ok: false, why: `after chapter ${r.chapter} is complete` };
    const bal = await this.conn.getTokenAccountBalance(this.ziranAccount(holder)).then((b) => BigInt(b.value.amount)).catch(() => 0n);
    if (bal < TRANSMUTE_COST_UNITS) return { ok: false, why: "it needs about 233.47 ZIRAN, to be burned" };
    return { ok: true };
  }

  /** Transmute NFT `number` (116A-116F): burns about 233.47 ZIRAN, for good. */
  async transmute(holder: SignerLike, number: number) {
    return this.sendAs(holder, [this.transmuteIx(holder.publicKey, number)], 200_000);
  }

  /** Count NFT `number`'s wallet burn (106D). */
  async recordBurn(payer: SignerLike, number: number) {
    return this.sendAs(payer, [this.recordBurnIx(payer.publicKey, number)]);
  }

  /** NFTs that exist now, as the program counts them (106B): minted less burned. */
  async liveNfts(): Promise<{ minted: number; burned: number; live: number }> {
    const l = await this.ledger();
    return { minted: l.nftCount, burned: l.burned, live: l.nftCount - l.burned };
  }

  /** NFTs burned from a wallet but not counted yet (106D). Two reads when there are none:
   *  Core's collection counts every NFT that still exists. Only when it holds fewer than the
   *  program counts are the NFTs' own addresses looked at (169B), up to 100 a read, for the ones
   *  a burn emptied - however and whenever they were burned - stopping once all are found.
   *  (Before 169 it read the collection's last 200 transactions, one lookup each, and missed
   *  a burn made inside another program or further back.) */
  async uncountedBurns(pace: Pace = {}): Promise<number[]> {
    const { current } = await collectionCounts(this.conn, this.addr.collection);
    const { minted, live } = await this.liveNfts();
    const missing = live - current;
    if (missing <= 0) return [];
    const sleep = pace.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const out: number[] = [];
    let first = true;
    for (const numbers of batches(minted)) {
      if (!first) await sleep(BURN_READ_GAP_MS);
      first = false;
      const infos = await retryOnLimit(
        () => this.conn.getMultipleAccountsInfo(numbers.map((n) => this.addr.asset(n)), { commitment: "confirmed", dataSlice: { offset: 0, length: 2 } }),
        pace,
      );
      const gone = numbers.filter((_, i) => burnRemains(infos[i]));
      if (!gone.length) continue;
      // Those counted already say so on their records.
      const records: any[] = await retryOnLimit<any[]>(() => this.acct.nftRecord.fetchMultiple(gone.map((n) => this.addr.nftRecord(n)), "confirmed"), pace);
      gone.forEach((n, i) => { if (records[i] && records[i].burnedAt.toNumber() === 0) out.push(n); });
      if (out.length >= missing) break;
    }
    return out;
  }

  /** Mine `count` proofs for an NFT in the open window (84A), settling its last seat
   *  first if needed (85F). Returns the counters submitted. */
  async mine(holder: Keypair, number: number, window: number, count: number): Promise<bigint[]> {
    const s = await this.seat(number);
    if (s.window !== window && s.window !== NO_WINDOW && !s.settled) await this.settle(holder, number);
    const from = s.window === window ? s.nextCounter : 0n;
    const room = s.window === window ? 50 - s.proofs : 50;
    const n = Math.min(count, room);
    if (n <= 0) return [];
    const e = await this.entry(window);
    const counters = findProofs(e.seed, window, this.addr.asset(number), n, this.seatBits, from);
    await this.send([this.submitProofsIx(holder.publicKey, window, number, counters)], [holder]);
    return counters;
  }

  /** NFT slots in a draw (83C). */
  slotsIn(window: number, draw: number): number {
    const c = chapterOf(window);
    return c ? slotsInDraw(c.chapter, draw) : 0;
  }
}

/** A record's seat, as the client types it (120D: read from records already fetched, rather
 *  than once more each). */
export function seatOf(s: any): Seat {
  return {
    window: s.window,
    holder: s.holder,
    proofs: s.proofs,
    nextCounter: BigInt(s.nextCounter.toString()),
    bytes: s.bytes,
    maturation: BigInt(s.maturation.toString()),
    shard: s.shard,
    place: s.place,
    settled: s.settled,
  };
}
