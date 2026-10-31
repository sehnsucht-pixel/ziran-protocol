// False facts (28C; decisions 36A-36I, 37A-37H, dev 2026-10-12): noticing them,
// challenging them, judging them - what keepers and indexers do by themselves.
//
// The rule all of it follows: nothing extra is read, sent or paid while every fact is true.
//   - Noticing (37A, 36I). A keeper drawn for a window knows the facts it checked itself.
//     Once the window's reporting deadline has passed, it compares the window's count of
//     confirmed facts (from the window record it reads anyway) with what it knows. Only
//     if the window has more does it read the window's facts, and only the strangers -
//     confirmed facts it never checked - are looked up. An indexer does the same against
//     the transactions it found itself (one read of the window's facts per window).
//   - A stranger that doesn't match the chain is looked at twice, a little apart (a node
//     a moment behind isn't evidence), and then challenged with the 0.05 SOL bond from
//     the operator's own signing key (37B) - or, if it can't afford that, its owner is
//     told instead.
//   - Judging (37C, 37D). The protocol's settings record counts the open challenges.
//     Only when that isn't zero does a keeper look at them. A seasoned keeper that didn't
//     vouch looks the one transaction up itself and votes only if the record is false -
//     never on anyone's say-so. A challenge of a true fact gets no vote, and the owner
//     is told once (37E).
//   - After (37F). An upheld challenge: the challenger slashes every keeper that vouched
//     and closes it; any other keeper steps in if it hasn't. A lapsed one is closed by
//     anyone. Jurors take their receipts' deposits back.
//   - Phone alerts (37H): on raising a challenge, on one this operator was in being
//     upheld, and on a challenge of a fact that is true.
//
// Wallet tallies (66E; 68A, 69D): the same, on per-wallet records. A keeper on duty looks
// only at confirmed tallies it didn't check itself, each checked against the wallet's list
// with every entry opened (tallywork.ts). A false entry gets the one-entry challenge,
// pointing at it; a list no indexer hands over, or one that isn't the wallet's first by
// slot, gets the whole-tally challenge. Jurors check what the challenge's kind calls for.

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { Pdas, Programs, listedKeepers } from "./chain";
import { SignedTally } from "./reports";
import { Tally, WALLET_TALLY_TAG, WalletTallyRecord, decodeWalletTally, proof } from "./tally";
import { TallyChain, Verdict, WindowSpan, entryTruth, wholeTallyTruth } from "./tallywork";

export const CHALLENGE_BOND_LAMPORTS = 50_000_000;
/** ziran-mining CHALLENGE_OPEN_WINDOWS: a challenge can be voted on in the window it was
 *  opened in and the two after. */
export const CHALLENGE_OPEN_WINDOWS = 2;
/** Enough SOL on the signing key for the bond, the record's deposit and fees. */
export const CHALLENGE_AFFORD_LAMPORTS = CHALLENGE_BOND_LAMPORTS + 0.01 * LAMPORTS_PER_SOL;

export const challengePda = (mining: PublicKey, fact: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("challenge"), fact.toBuffer()], mining)[0];
export const juryVotePda = (mining: PublicKey, challenge: PublicKey, keeper: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("jury_vote"), challenge.toBuffer(), keeper.toBuffer()], mining)[0];

export type Truth = { true: true } | { true: false; why: string } | { true: null; why: string };

/**
 * Whether a fact record says what the chain says: that transaction, from that wallet
 * (its fee payer), landed in that slot, and succeeded. Read at `commitment` (37G: the
 * production and 10x builds read only finalized blocks). A transaction the node knows
 * but hasn't finalized yet is "not yet" - neither true nor false.
 */
export async function factTruth(
  conn: Connection, f: { wallet: PublicKey; txSignature: number[] | Uint8Array; landingSlot: anchor.BN | number },
  commitment: "confirmed" | "finalized"
): Promise<Truth> {
  const sig = anchor.utils.bytes.bs58.encode(Buffer.from(f.txSignature as any));
  const tx = await conn.getTransaction(sig, { commitment, maxSupportedTransactionVersion: 0 });
  if (!tx) {
    if (commitment === "finalized" && (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))) {
      return { true: null, why: "not final yet" };
    }
    return { true: false, why: "no such transaction" };
  }
  if (tx.meta?.err) return { true: false, why: "the transaction failed" };
  if (!tx.transaction.message.staticAccountKeys[0].equals(f.wallet)) return { true: false, why: "another wallet paid for it" };
  const slot = typeof f.landingSlot === "number" ? f.landingSlot : f.landingSlot.toNumber();
  if (tx.slot !== slot) return { true: false, why: `it landed at slot ${tx.slot}, not ${slot}` };
  return { true: true };
}

/** What the owner of an operator is told (keeper.ts / indexer.ts pass their alerter). */
export type Tell = (key: string, title: string, message: string) => void;

export interface ChallengeCtx {
  conn: Connection;
  p: Programs;
  a: Pdas;
  me: Keypair;
  name: string;
  commitment: "confirmed" | "finalized";
  /** Seconds between the two looks before calling a fact false. */
  recheckSecs: number;
  /** ziran-mining JUDGING_MAX_SECS for this build (39L). */
  judgingMaxSecs: number;
  log: (s: string) => void;
  tell: Tell;
  /** Sends a transaction-making step and says whether it went through; "benign" = not
   *  needed any more (someone else did it). Never throws. */
  act: (chore: string, fn: () => Promise<unknown>) => Promise<boolean | "benign">;
  /** Wallet tallies (69D): this operator's own node, and what the indexers hand over for
   *  one wallet's tally in a window (`reached`: how many answered at all). */
  tallyChain?: TallyChain;
  tallyLists?: (window: number, wallet: string) => Promise<{ lists: SignedTally[]; reached: number }>;
}

const asTruth = (v: Verdict): Truth => (v.ok === true ? { true: true } : v.ok === null ? { true: null, why: v.why } : { true: false, why: v.why });

/** A tally's window as it was voted on, and its wallet's blessing slot. */
async function tallyGround(c: ChallengeCtx, t: WalletTallyRecord): Promise<{ w: WindowSpan; blessedAtSlot: number } | null> {
  const w: any = await c.p.mining.account.miningWindow.fetchNullable(c.a.window(t.windowIndex));
  const b: any = await c.p.mining.account.blessingRecord.fetchNullable(c.a.blessing(t.wallet));
  if (!w || !b || "open" in w.status) return null;
  return { w: { openedAtSlot: w.openedAtSlot.toNumber(), closedAtSlot: w.closedAtSlot.toNumber() }, blessedAtSlot: b.blessedAtSlot.toNumber() };
}

/** Whether a confirmed tally holds up, with every entry opened (69D, 68A kind 2). */
export async function tallyTruth(c: ChallengeCtx, t: WalletTallyRecord): Promise<{ truth: Truth; verdict?: Verdict; list?: Tally | null }> {
  if (!c.tallyChain || !c.tallyLists) return { truth: { true: null, why: "not set up for tallies" } };
  const g = await tallyGround(c, t);
  if (!g) return { truth: { true: null, why: "its window or blessing can't be read" } };
  const { lists, reached } = await c.tallyLists(t.windowIndex, t.wallet.toBase58());
  const r = await wholeTallyTruth(c.tallyChain, t, g.w, g.blessedAtSlot, lists, reached);
  return { truth: asTruth(r.verdict), verdict: r.verdict, list: r.tally };
}

/**
 * 69D: looks at one confirmed tally this keeper never checked and challenges it if it is
 * false on two looks - pointing at the false entry where one is to blame (68A kind 1),
 * the whole tally otherwise (kind 2). Returns as Suspicions.consider.
 */
export class TallySuspicions {
  private readonly firstFalse = new Map<string, number>();

  async consider(c: ChallengeCtx, key: PublicKey, t: WalletTallyRecord, now: number): Promise<"true" | "challenged" | "pending" | "skipped"> {
    const id = key.toBase58();
    const { truth, verdict, list } = await tallyTruth(c, t);
    if (truth.true === true) { this.firstFalse.delete(id); return "true"; }
    if (truth.true === null) return "pending";
    const first = this.firstFalse.get(id);
    if (first === undefined) {
      this.firstFalse.set(id, now);
      c.log(`tally ${id.slice(0, 8)} (window ${t.windowIndex}, wallet ${t.wallet.toBase58().slice(0, 8)}) doesn't hold up (${truth.why}): looking again in ${c.recheckSecs} s`);
      return "pending";
    }
    if (now < first + c.recheckSecs) return "pending";
    this.firstFalse.delete(id);
    const challenge = challengePda(c.p.mining.programId, key);
    if (await c.conn.getAccountInfo(challenge)) return "skipped";
    if ((await c.conn.getBalance(c.me.publicKey)) < CHALLENGE_AFFORD_LAMPORTS) {
      c.log(`FALSE TALLY ${id} in window ${t.windowIndex} (${truth.why}) - but this signing key can't afford the 0.05 SOL bond`);
      c.tell(`false-tally-${id}`, "false tally - no bond", `${c.name} found a confirmed wallet tally that is false (${id}, window ${t.windowIndex}: ${truth.why}) but its signing key holds too little for the 0.05 SOL bond to challenge it.`);
      return "skipped";
    }
    // One entry to blame: point at it, with its proof against the fingerprint.
    const bad = verdict && verdict.ok === false && verdict.bad !== undefined && list ? verdict.bad : null;
    const entry = bad === null || !list ? null : {
      index: bad, txSignature: Array.from(list.counted[bad].signature), landingSlot: new anchor.BN(list.counted[bad].slot),
      siblings: proof(list.leaves, bad).map((x) => Array.from(x)),
    };
    const kind = entry ? `entry ${bad! + 1}` : "the whole tally";
    const ok = await c.act(`challenge:${id.slice(0, 8)}`, () =>
      c.p.mining.methods.challengeTally(entry).accounts({
        challenger: c.me.publicKey, config: c.a.config, tally: key, keeperRegistry: c.a.keeperRegistry, challenge, systemProgram: SystemProgram.programId,
      }).remainingAccounts(t.votes.map((v) => ({ pubkey: c.a.keeperOperator(v), isSigner: false, isWritable: false }))).rpc()
    );
    if (ok === true) {
      c.log(`CHALLENGED tally ${id} in window ${t.windowIndex} (${kind}): ${truth.why} (0.05 SOL bond)`);
      c.tell(`challenged-${id}`, "challenged a false tally", `${c.name} challenged a confirmed wallet tally that doesn't hold up (${id}, window ${t.windowIndex}, ${kind}: ${truth.why}). The bond of 0.05 SOL comes back if the keepers uphold it.`);
      return "challenged";
    }
    return ok === "benign" ? "skipped" : "pending";
  }
}

/** A challenge's truth as a juror sees it: a tally's (by its kind, 68A) or a fact's. */
async function challengeTruth(c: ChallengeCtx, ch: any): Promise<Truth> {
  const info = await c.conn.getAccountInfo(ch.fact);
  if (!info || !info.data.subarray(0, 8).equals(WALLET_TALLY_TAG)) {
    // A fact - or a tally record already closed (nothing to judge it by then).
    if (!info && (await c.p.mining.account.miningWindow.fetchNullable(c.a.window(Number(ch.windowIndex))))?.tallies) return { true: null, why: "the tally's record is closed" };
    return factTruth(c.conn, { wallet: ch.wallet, txSignature: ch.txSignature, landingSlot: ch.landingSlot }, c.commitment);
  }
  const t = decodeWalletTally(info.data);
  const whole = Buffer.from(ch.txSignature).every((b) => b === 0) && Number(ch.landingSlot) === 0;
  if (whole) return (await tallyTruth(c, t)).truth;
  if (!c.tallyChain) return { true: null, why: "not set up for tallies" };
  return asTruth(await entryTruth(c.tallyChain, t.wallet, Buffer.from(ch.txSignature), Number(ch.landingSlot)));
}

/**
 * Looks at one confirmed fact this operator never checked and challenges it if it is
 * false on two looks. Returns "true" (the fact holds), "challenged", "pending" (look
 * again later) or "skipped" (someone else challenged it first, or it can't afford to).
 */
export class Suspicions {
  private readonly firstFalse = new Map<string, number>();

  async consider(
    c: ChallengeCtx, factKey: PublicKey, fact: any, now: number
  ): Promise<"true" | "challenged" | "pending" | "skipped"> {
    const truth = await factTruth(c.conn, fact, c.commitment);
    const id = factKey.toBase58();
    if (truth.true === true) {
      this.firstFalse.delete(id);
      return "true";
    }
    if (truth.true === null) return "pending";
    const first = this.firstFalse.get(id);
    if (first === undefined) {
      this.firstFalse.set(id, now);
      c.log(`fact ${id.slice(0, 8)} (window ${fact.windowIndex}) doesn't match the chain (${truth.why}): looking again in ${c.recheckSecs} s`);
      return "pending";
    }
    if (now < first + c.recheckSecs) return "pending";
    this.firstFalse.delete(id);
    const challenge = challengePda(c.p.mining.programId, factKey);
    if (await c.conn.getAccountInfo(challenge)) return "skipped"; // someone was quicker
    const balance = await c.conn.getBalance(c.me.publicKey);
    if (balance < CHALLENGE_AFFORD_LAMPORTS) {
      c.log(`FALSE FACT ${id} in window ${fact.windowIndex} (${truth.why}) - but this signing key can't afford the 0.05 SOL bond`);
      c.tell(`false-fact-${id}`, "false fact - no bond", `${c.name} found a confirmed fact that is false (${id}, window ${fact.windowIndex}: ${truth.why}) but its signing key holds too little for the 0.05 SOL bond to challenge it. Anyone can challenge it until its window's facts close.`);
      return "skipped";
    }
    const ok = await c.act(`challenge:${id.slice(0, 8)}`, () =>
      c.p.mining.methods.challengeFact().accounts({
        challenger: c.me.publicKey, config: c.a.config, fact: factKey, keeperRegistry: c.a.keeperRegistry,
        challenge, systemProgram: SystemProgram.programId,
      })
        // Item 14: every voucher's registration, in order - only those still on the
        // duty list come off the jury.
        .remainingAccounts((fact.votes as PublicKey[]).map((v) => ({ pubkey: c.a.keeperOperator(v), isSigner: false, isWritable: false })))
        .rpc()
    );
    if (ok === true) {
      c.log(`CHALLENGED fact ${id} in window ${fact.windowIndex}: ${truth.why} (0.05 SOL bond)`);
      c.tell(`challenged-${id}`, "challenged a false fact", `${c.name} challenged a confirmed fact that isn't on the chain as recorded (${id}, window ${fact.windowIndex}: ${truth.why}). The bond of 0.05 SOL comes back if the keepers uphold it.`);
      return "challenged";
    }
    return ok === "benign" ? "skipped" : "pending";
  }
}

/**
 * A keeper's part once challenges are open: judge the ones it may judge, carry out the
 * upheld ones, close the finished ones, take back its receipts. Called only while the
 * settings record counts an open challenge (37C), at most once per quiet interval.
 */
export class Jury {
  private readonly suspicions = new Map<string, { at: number }>();
  private readonly toldTrue = new Set<string>();
  private readonly toldUpheld = new Set<string>();
  /** When this keeper first saw each challenge upheld (for the step-in delay). */
  private readonly upheldSeen = new Map<string, number>();
  /** Receipts this keeper holds, by challenge, with the window each challenge was opened in. */
  private readonly receipts = new Set<string>();
  private readonly openedIn = new Map<string, number>();

  constructor(private readonly stepInSecs: () => number) {}

  /** Whether this keeper still has receipts to take back (it keeps looking until it has). */
  holdsReceipts() {
    return this.receipts.size > 0;
  }

  async tick(c: ChallengeCtx, now: number, newestWindow: number, seasoned: boolean, listed: PublicKey[]) {
    const me = c.me.publicKey;
    const all = await c.p.mining.account.challenge.all();
    const open = new Set(all.map((x: any) => x.publicKey.toBase58()));
    for (const { publicKey: key, account: ch } of all as any[]) {
      const id = key.toBase58();
      const short = id.slice(0, 8);
      const vouchers: PublicKey[] = ch.vouchers.slice(0, ch.vouchersLen);
      const lapsed = !ch.upheld && (newestWindow > ch.openedInWindow.toNumber() + CHALLENGE_OPEN_WINDOWS || now >= ch.openedAt.toNumber() + c.judgingMaxSecs);
      const mine = ch.challenger.equals(me);
      const mayStepIn = (since: number) => mine || now >= since + this.stepInSecs();

      if (ch.upheld) {
        const since = this.upheldSeen.get(id) ?? now;
        this.upheldSeen.set(id, since);
        // A vote that landed though its sender never heard back: the receipt says so.
        if (!mine && !this.receipts.has(id) && !this.upheldSeen.has(`looked:${id}`)) {
          this.upheldSeen.set(`looked:${id}`, now);
          if (await c.conn.getAccountInfo(juryVotePda(c.p.mining.programId, key, me))) {
            this.receipts.add(id);
            this.openedIn.set(id, ch.openedInWindow.toNumber());
          }
        }
        if (!this.toldUpheld.has(id) && (mine || this.receipts.has(id))) {
          this.toldUpheld.add(id);
          c.tell(`upheld-${id}`, "challenge upheld", `A challenge ${mine ? `${c.name} raised` : `${c.name} judged`} was upheld: ${vouchers.length} keeper(s) that vouched for a false fact (window ${ch.windowIndex}) lose their stakes.`);
        }
        if (!mayStepIn(since)) continue;
        // Every keeper that vouched, one a call (36F); then the challenge closes.
        let left = 0;
        for (const [k, voucher] of vouchers.entries()) {
          if (ch.handled & (1 << k)) continue;
          left++;
          const lastListed = listed[listed.length - 1];
          const done = await c.act(`slash:${short}:${voucher.toBase58().slice(0, 8)}`, () =>
            c.p.mining.methods.slashFalseVoucher().accounts({
              challenge: key, keeper: voucher, keeperOperator: c.a.keeperOperator(voucher), keeperRegistry: c.a.keeperRegistry,
              keeperList: c.a.keeperList, movedOperator: !lastListed || lastListed.equals(voucher) ? null : c.a.keeperOperator(lastListed),
              slasher: c.a.slasher, pendingSol: c.a.pendingSol, ziranKeeperProgram: c.p.keeper.programId,
            }).rpc()
          );
          if (done === true) {
            left--;
            c.log(`slashed keeper ${voucher.toBase58()}: it vouched for the false fact of challenge ${short}`);
          }
          // The duty list changes with each one: read it again before the next.
          listed = await listedNow(c);
        }
        if (left === 0) await this.close(c, key, ch);
        continue;
      }
      if (lapsed) {
        const since = this.upheldSeen.get(id) ?? now;
        this.upheldSeen.set(id, since);
        if (mayStepIn(since)) await this.close(c, key, ch);
        continue;
      }
      // Open: judge it, if this keeper may and hasn't.
      if (!seasoned || vouchers.some((v) => v.equals(me)) || this.receipts.has(id)) continue;
      const receipt = juryVotePda(c.p.mining.programId, key, me);
      if (await c.conn.getAccountInfo(receipt)) { this.receipts.add(id); continue; }
      const truth = await challengeTruth(c, ch);
      if (truth.true === null) continue;
      if (truth.true === true) {
        this.suspicions.delete(id);
        if (!this.toldTrue.has(id)) {
          this.toldTrue.add(id);
          c.log(`challenge ${short} is of a fact that is TRUE (window ${ch.windowIndex}): no vote`);
          c.tell(`true-challenged-${id}`, "a true fact was challenged", `${c.name} found that challenge ${id} (window ${ch.windowIndex}) is of a fact that IS on the chain as recorded. It gets no vote from this keeper; if nobody upholds it, it lapses and the challenger's bond goes to the treasury. A challenge of a true fact may be an attempt on honest keepers' stakes.`);
        }
        continue;
      }
      // False: on a second look, a little later, vote.
      const s = this.suspicions.get(id);
      if (!s) { this.suspicions.set(id, { at: now }); continue; }
      if (now < s.at + c.recheckSecs) continue;
      const ok = await c.act(`juror:${short}`, () =>
        c.p.mining.methods.voteChallenge().accounts({
          keeper: me, keeperOperator: c.a.keeperOperator(me), work: c.a.keeperWork(me), config: c.a.config,
          challenge: key, receipt, challenger: ch.challenger, systemProgram: SystemProgram.programId,
        }).rpc()
      );
      if (ok === true) {
        this.receipts.add(id);
        this.openedIn.set(id, ch.openedInWindow.toNumber());
        this.suspicions.delete(id);
        c.log(`voted: challenge ${short} - the fact is false (${truth.why})`);
      }
    }
    // Receipts of challenges that are finished (or closed already): their deposits back.
    for (const id of [...this.receipts]) {
      const key = new PublicKey(id);
      const info = open.has(id) ? await c.p.mining.account.challenge.fetchNullable(key) : null;
      const finished = !info || info.upheld || newestWindow > info.openedInWindow.toNumber() + CHALLENGE_OPEN_WINDOWS || now >= info.openedAt.toNumber() + c.judgingMaxSecs;
      if (!finished) continue;
      // Upheld - perhaps by this very keeper's vote a moment ago, or closed before it looked
      // again (gone before it could lapse, so it was upheld): its owner hears it before the
      // receipt goes.
      const opened = this.openedIn.get(id);
      const upheld = info ? info.upheld : opened !== undefined && newestWindow <= opened + CHALLENGE_OPEN_WINDOWS;
      if (upheld && !this.toldUpheld.has(id)) {
        this.toldUpheld.add(id);
        c.tell(`upheld-${id}`, "challenge upheld", `A challenge ${c.name} judged was upheld: the keepers that vouched for a false fact (window ${info ? info.windowIndex : "?"}) lose their stakes.`);
      }
      const receipt = juryVotePda(c.p.mining.programId, key, me);
      if (!(await c.conn.getAccountInfo(receipt))) { this.receipts.delete(id); continue; }
      const ok = await c.act(`receipt:${id.slice(0, 8)}`, () =>
        c.p.mining.methods.closeJuryVote().accounts({ keeper: me, config: c.a.config, receipt, challenge: key }).rpc()
      );
      if (ok !== false) this.receipts.delete(id);
    }
  }

  private async close(c: ChallengeCtx, key: PublicKey, ch: any) {
    const ok = await c.act(`closechallenge:${key.toBase58().slice(0, 8)}`, () =>
      c.p.mining.methods.closeChallenge().accounts({ config: c.a.config, challenge: key, challenger: ch.challenger, pendingSol: c.a.pendingSol }).rpc()
    );
    if (ok === true) c.log(`closed challenge ${key.toBase58().slice(0, 8)} (${ch.upheld ? "upheld, every keeper that vouched dealt with" : "lapsed: its bond went to the treasury"})`);
  }
}

function listedNow(c: ChallengeCtx): Promise<PublicKey[]> {
  return listedKeepers(c.conn, c.p, c.a.keeperList);
}
