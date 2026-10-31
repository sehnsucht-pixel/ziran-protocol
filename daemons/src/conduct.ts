// A keeper's part in holding indexers to account (decisions 13K-13M, 15A-15G; dev
// 2026-10-06; the programs' side is ziran-mining's indexer_conduct.rs).
//
//   - REACHED (13M): the keeper remembers which indexers gave it a properly signed
//     answer lately and, while on duty, marks them once a period - in the same
//     transaction as its own heartbeat when that is due (keeper.ts), alone otherwise.
//   - BAD FACTS (13K, 15B): a report an indexer signed that the chain shows to be an
//     invention is put on the chain as an accusation, with the indexer's signature;
//     the keepers on duty judge it, each from its own node.
//
// What counts as an invention (15B): no block was made at the slot named; the block
// there doesn't hold the transaction; or another wallet paid for it. Nothing else - a
// failed transaction or a wallet blessed too late is turned away, not accused.
//
// Never on one look, and never from a node that is behind (15D): the stretch of the
// chain must be final on this keeper's own node, the node must actually hold it, and a
// second look `recheckSecs` later must say the same. "Can't tell" is never "false".
//
// Per-wallet reports (68D, 68F, 69E): a tally an indexer signed whose list holds an
// invented entry (the same grounds) is accused with the signed tally as evidence. Judged:
// the accused indexer must hand over the list behind its report; every entry is judged
// as above. An indexer that answers but leaves that list out (or hands over another) is
// refusing - false. One that can't be reached is "can't tell", never "false".

import * as anchor from "@coral-xyz/anchor";
import { Connection, Ed25519Program, Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createHash } from "crypto";
import { IndexerAddress, Pdas, errorCode } from "./chain";
import { Report, SignedReport, SignedTally, readIndexer, readTallies, reportMessage, reportSignedBy, signatureBytes, tallyMessage, tallySignedBy } from "./reports";
import { TALLY_ACCUSATION, tallyFromList, unpackTally } from "./tallywork";

/** What a keeper needs to see of the chain to judge a report. */
export interface BlockView {
  /** The newest slot this node holds as final. */
  finalizedSlot(): Promise<number>;
  /** The slots in [from, to] at which a final block exists on this node. */
  blocks(from: number, to: number): Promise<number[]>;
  /** The signatures of the transactions in the block at `slot`; null if it can't be read. */
  signaturesIn(slot: number): Promise<string[] | null>;
  /** Who paid for the transaction (its first signer); null if it can't be read. */
  feePayer(signature: string): Promise<string | null>;
}

export type Verdict = { verdict: "invented"; why: string } | { verdict: "true" } | { verdict: "unsure"; why: string };

/** How far either side of the slot the node must hold blocks before "no block there" is believed. */
export const SPAN_SLOTS = 16;

/** Judges one report against the chain (15B, 15D). */
export async function judge(v: BlockView, r: Report): Promise<Verdict> {
  const final = await v.finalizedSlot();
  if (r.slot > final) return { verdict: "unsure", why: "that slot isn't final on this node yet" };
  const blocks = await v.blocks(Math.max(0, r.slot - SPAN_SLOTS), r.slot + SPAN_SLOTS);
  const there = blocks.includes(r.slot);
  // The node must hold this stretch: the block itself, or blocks on both sides of it.
  if (!there && !(blocks.some((b) => b < r.slot) && blocks.some((b) => b > r.slot))) {
    return { verdict: "unsure", why: "this node doesn't hold that stretch of the chain" };
  }
  if (!there) return { verdict: "invented", why: `no block was made at slot ${r.slot}` };
  const signatures = await v.signaturesIn(r.slot);
  if (!signatures) return { verdict: "unsure", why: "the block at that slot couldn't be read" };
  if (!signatures.includes(r.signature)) return { verdict: "invented", why: `the block at slot ${r.slot} doesn't hold that transaction` };
  const payer = await v.feePayer(r.signature);
  if (!payer) return { verdict: "unsure", why: "the transaction couldn't be read" };
  if (payer !== r.wallet) return { verdict: "invented", why: "another wallet paid for that transaction" };
  return { verdict: "true" };
}

/** `judge`'s view of the chain through a node. */
export function blockView(conn: Connection): BlockView {
  return {
    finalizedSlot: () => conn.getSlot("finalized"),
    blocks: (from, to) => conn.getBlocks(from, to, "finalized"),
    signaturesIn: async (slot) => {
      try {
        const b = await conn.getBlockSignatures(slot, "finalized");
        return b?.signatures ?? null;
      } catch {
        return null;
      }
    },
    feePayer: async (signature) => {
      try {
        const tx = await conn.getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
        return tx ? tx.transaction.message.staticAccountKeys[0].toBase58() : null;
      } catch {
        return null;
      }
    },
  };
}

/** Two looks, `recheckSecs` apart, that both say "invented" (15D). Keyed by whatever
 *  names the report; remembers the first look. */
export class TwoLooks {
  private readonly first = new Map<string, number>();
  constructor(private readonly recheckSecs: number) {}
  /** Tells this look's verdict; true only when an earlier look, long enough ago, agreed. */
  confirmed(key: string, verdict: Verdict, nowMs: number): boolean {
    if (verdict.verdict !== "invented") {
      // "True" clears it for good; "unsure" keeps an earlier look (the node may be catching up).
      if (verdict.verdict === "true") this.first.delete(key);
      return false;
    }
    const at = this.first.get(key);
    if (at === undefined) { this.first.set(key, nowMs); return false; }
    return nowMs - at >= this.recheckSecs * 1000;
  }
  forget(key: string) { this.first.delete(key); }
  get size() { return this.first.size; }
}

const ACCUSATION_OPEN_WINDOWS = 2; // ziran-mining's constant (15E)
const ACCUSE_WITHIN_WINDOWS = 2; // ziran-mining's constant (39N)
const MAX_MARKS_PER_TX = 12; // with the heartbeat alongside, well inside one transaction
const short = (k: string) => `${k.slice(0, 4)}..${k.slice(-4)}`;

/** A report to look into: one transaction (`report`), or - in a tally window - a signed
 *  tally with the entry found false (`tally`, `bad`), judged as that entry's report. */
interface Suspect { indexer: string; window: number; openedAtSlot: number; report: SignedReport; since: number; tally?: SignedTally }

export interface ConductDeps {
  conn: Connection;
  p: any;
  a: Pdas;
  hot: Keypair;
  log: (text: string) => void;
  alert: (key: string, title: string, message: string) => void;
  /** How long between the two looks (15D), and how fresh a good answer must be to mark. */
  recheckSecs: () => number;
  /** ziran-mining JUDGING_MAX_SECS for this build (39L). */
  judgingMaxSecs: () => number;
  freshMs: () => number;
  /** Staggers keepers so they don't all open the same accusation at once. */
  stepSecs: () => number;
  /** 45F: how often, at most, to search for accusations this keeper may have to judge. */
  searchEveryMs: () => number;
  /** 69E: where an indexer is read (its recorded address), if this keeper knows it. */
  indexerUrl?: (signing: string) => string | null;
}

export class Conduct {
  /** When each indexer last gave a properly signed answer (ms). */
  private readonly lastGood = new Map<string, number>();
  /** The period each indexer was last marked in by this keeper. */
  private readonly markedIn = new Map<string, number>();
  /** Reports to look into, by indexer and window: one per pair is enough (15C). */
  private readonly suspects = new Map<string, Suspect>();
  private looks: TwoLooks | null = null;
  private readonly view: BlockView;
  private readonly slasher: PublicKey;
  private readonly said = new Set<string>();
  /** 45F: when the program was last searched for accusations (never: -Infinity). */
  private searchedAt = -Infinity;
  /** 45F: this keeper's own accusations not yet closed (it reads these at their addresses). */
  private readonly mine = new Set<string>();
  /** 45F: by window, whether this keeper was on duty for it (unknown: not in the map). */
  private readonly dutySeen = new Map<number, boolean>();
  /** Whole-program searches made (for the tests). */
  readonly stats = { searches: 0 };

  constructor(private readonly d: ConductDeps) {
    this.view = blockView(d.conn);
    this.slasher = PublicKey.findProgramAddressSync([Buffer.from("slasher")], d.p.mining.programId)[0];
  }

  private get twoLooks() { return (this.looks ??= new TwoLooks(this.d.recheckSecs())); }

  /** The indexer `signing` just gave a properly signed answer. */
  reached(signing: string) { this.lastGood.set(signing, Date.now()); }

  /** 69E: a tally an indexer signed whose entry `bad` this keeper's own check turned away
   *  as something that isn't there - looked into as that entry's report. */
  suspectTally(indexer: string, window: number, openedAtSlot: number, tally: SignedTally, bad: number) {
    const key = `${indexer}:${window}`;
    const [signature, slot] = tally.entries[bad] ?? [];
    if (signature === undefined || this.suspects.has(key)) return;
    this.suspects.set(key, { indexer, window, openedAtSlot, report: { wallet: tally.wallet, signature, slot, sig: "" }, since: Date.now(), tally });
  }

  /** 69E: an accusation about a per-wallet report, judged: the accused indexer's list
   *  behind it, and every entry in it (15B). */
  private async judgeTally(x: any): Promise<Verdict> {
    const indexer = (x.indexer as PublicKey).toBase58();
    const wallet = (x.wallet as PublicKey).toBase58();
    const packed = unpackTally(Buffer.from(x.txSignature));
    const url = this.d.indexerUrl?.(indexer) ?? null;
    if (!url) return { verdict: "unsure", why: "this keeper doesn't know where that indexer is read" };
    let tallies: SignedTally[];
    try {
      tallies = (await readTallies(url, indexer, Number(x.windowIndex), wallet)).tallies;
    } catch (e: any) {
      return { verdict: "unsure", why: `the indexer doesn't answer (${String(e?.message ?? e).slice(0, 60)})` };
    }
    const st = tallies.find((t) => t.wallet === wallet && t.root === packed.root.toString("hex") && t.attempts === packed.attempts && t.firstSlot === packed.firstSlot && t.lastSlot === packed.lastSlot);
    if (!st) return { verdict: "invented", why: "it answers, but won't hand over the list behind its report" };
    if (!tallyFromList(st)) return { verdict: "invented", why: "the list it hands over isn't the one its report signs" };
    for (const [signature, slot] of st.entries) {
      const v = await judge(this.view, { wallet, signature, slot });
      if (v.verdict !== "true") return v.verdict === "invented" ? { verdict: "invented", why: `an entry of its list: ${v.why}` } : v;
    }
    return { verdict: "true" };
  }

  /** A report this keeper's own check of the chain turned away as something that isn't
   *  there (keeper.ts `verify`): kept to be looked into properly. */
  suspect(indexer: string, window: number, openedAtSlot: number, report: SignedReport) {
    const key = `${indexer}:${window}`;
    if (!this.suspects.has(key)) this.suspects.set(key, { indexer, window, openedAtSlot, report, since: Date.now() });
  }

  // --- reached -------------------------------------------------------------------------

  /** Asks the indexers that haven't answered lately (nothing else asks them between
   *  windows, in a chapter's meditation or the Genesis countdown). */
  async ping(list: IndexerAddress[], window: number) {
    const stale = list.filter((x) => Date.now() - (this.lastGood.get(x.signing) ?? 0) > this.d.freshMs() / 2);
    await Promise.all(stale.map(async (x) => {
      try { await readIndexer(x.url, x.signing, window, 3000, 1024 * 1024); this.reached(x.signing); } catch { /* not reached */ }
    }));
  }

  /** How many of these indexers gave this keeper a properly signed answer within the last
   *  `freshMs` (19B: a keeper starts Genesis only when at least one does). */
  answering(list: IndexerAddress[]): number {
    return list.filter((x) => Date.now() - (this.lastGood.get(x.signing) ?? 0) <= this.d.freshMs()).length;
  }

  /** The indexers to mark now: answered properly within the last `freshMs`, and not yet
   *  marked by this keeper in `period`. */
  toMark(list: IndexerAddress[], period: number): string[] {
    return list.map((x) => x.signing)
      .filter((s) => Date.now() - (this.lastGood.get(s) ?? 0) <= this.d.freshMs() && this.markedIn.get(s) !== period)
      .slice(0, MAX_MARKS_PER_TX);
  }

  /** The instruction that marks `signings` (13M). `newestWindow`: next_window_index - 1,
   *  or null before any window exists. It does nothing - and fails nothing - if this
   *  keeper turns out not to be on duty. */
  async markInstruction(signings: string[], newestWindow: number | null): Promise<TransactionInstruction> {
    const { p, a, hot } = this.d;
    return p.mining.methods.markIndexers().accounts({
      keeper: hot.publicKey, keeperOperator: a.keeperOperator(hot.publicKey), config: a.config,
      window: newestWindow === null ? null : a.window(newestWindow), keeperRegistry: a.keeperRegistry,
      slasher: this.slasher, ziranIndexerProgram: p.indexer.programId,
    }).remainingAccounts(signings.map((s) => ({ pubkey: a.indexerOperator(new PublicKey(s)), isSigner: false, isWritable: true }))).instruction();
  }

  marked(signings: string[], period: number) { for (const s of signings) this.markedIn.set(s, period); }

  // --- bad facts -----------------------------------------------------------------------

  private once(text: string) {
    if (this.said.has(text)) return;
    this.said.add(text);
    if (this.said.size > 2000) this.said.clear();
    this.d.log(text);
  }

  /**
   * 45F: whether to search the whole program for accusations now. There is no count of
   * them on the chain, so: always the first time (that finds this keeper's own, too);
   * every time while this keeper has a report of its own to look into (then it must know
   * whether someone has already accused that indexer for that window); and otherwise only
   * while it may sit on a judging committee - those are the keepers on duty for the
   * window an accusation is opened in, and one lapses two windows later, so: on duty for
   * one of the last three windows (or not known) - and at most every `searchEveryMs`.
   * Between searches its own accusations are read at their addresses.
   */
  private searchDue(newestWindow: number, onDuty: PublicKey[], me: PublicKey): boolean {
    if (onDuty.length) this.dutySeen.set(newestWindow, onDuty.some((k) => k.equals(me)));
    for (const w of [...this.dutySeen.keys()]) if (w < newestWindow - 5) this.dutySeen.delete(w);
    if (this.searchedAt === -Infinity || this.suspects.size > 0) return true;
    const mayJudge = [0, 1, 2].some((back) => this.dutySeen.get(newestWindow - back) !== false);
    return mayJudge && Date.now() - this.searchedAt >= this.d.searchEveryMs();
  }

  /** One pass: open an accusation for a confirmed invention, vote on the others'
   *  accusations this keeper judges, close its own once they are settled. */
  async tick(newestWindow: number, onDuty: PublicKey[]) {
    const { p, a, hot } = this.d;
    const me = hot.publicKey;
    let all: any[] = [];
    if (this.searchDue(newestWindow, onDuty, me)) {
      all = await p.mining.account.accusation.all();
      this.stats.searches++;
      this.searchedAt = Date.now();
      this.mine.clear();
      for (const x of all) if ((x.account.accuser as PublicKey).equals(me)) this.mine.add(x.publicKey.toBase58());
    } else if (this.mine.size) {
      // Only its own, to close once settled: read at their addresses.
      const keys = [...this.mine].map((k) => new PublicKey(k));
      const found: any[] = await p.mining.account.accusation.fetchMultiple(keys);
      keys.forEach((k, j) => { if (!found[j]) this.mine.delete(k.toBase58()); });
      all = keys.map((publicKey, j) => ({ publicKey, account: found[j] })).filter((x) => x.account);
    }
    const nowSecs = Math.floor(Date.now() / 1000);
    const lapsed = (x: any) => !x.upheld && (newestWindow > Number(x.openedInWindow) + ACCUSATION_OPEN_WINDOWS || nowSecs >= Number(x.openedAt) + this.d.judgingMaxSecs());
    const strike = (x: any) => ({
      indexerOperator: a.indexerOperator(x.indexer as PublicKey), indexerRegistry: a.indexerRegistry, pendingSol: a.pendingSol,
      slasher: this.slasher, ziranIndexerProgram: p.indexer.programId,
    });

    // Close this keeper's own, once decided or lapsed: the deposit comes back.
    for (const acc of all) {
      const x = acc.account;
      if (!(x.accuser as PublicKey).equals(me) || !(x.upheld || lapsed(x))) continue;
      try {
        await p.mining.methods.closeAccusation().accounts({ config: a.config, accusation: acc.publicKey, accuser: me }).rpc();
        this.mine.delete(acc.publicKey.toBase58());
        this.d.log(`closed the accusation against indexer ${short(x.indexer.toBase58())} (window ${Number(x.windowIndex)}): ${x.upheld ? "upheld" : `lapsed with ${x.votes.length} of ${x.committeeLen} keepers agreeing`}; its deposit is back`);
      } catch (e: any) {
        this.once(`closing an accusation: ${errorCode(e)}`);
      }
    }

    // Vote on the others' that this keeper judges, from its own look at the chain.
    for (const acc of all) {
      const x = acc.account;
      if (x.upheld || lapsed(x)) continue;
      const committee: PublicKey[] = x.committee.slice(0, x.committeeLen);
      if (!committee.some((k) => k.equals(me)) || (x.votes as PublicKey[]).some((k) => k.equals(me))) continue;
      const isTally = BigInt(x.landingSlot.toString()) === TALLY_ACCUSATION;
      const report: Report = { wallet: x.wallet.toBase58(), signature: anchor.utils.bytes.bs58.encode(Buffer.from(x.txSignature)), slot: Number(x.landingSlot) };
      const key = `vote:${acc.publicKey.toBase58()}`;
      let verdict: Verdict;
      try { verdict = isTally ? await this.judgeTally(x) : await judge(this.view, report); } catch (e: any) { verdict = { verdict: "unsure", why: errorCode(e) }; }
      if (!this.twoLooks.confirmed(key, verdict, Date.now())) {
        if (verdict.verdict === "true") this.once(`an accusation against indexer ${short(x.indexer.toBase58())} (window ${Number(x.windowIndex)}) names a report this keeper finds true: not voting for it`);
        continue;
      }
      try {
        await p.mining.methods.voteAccusation().accounts({ keeper: me, keeperOperator: a.keeperOperator(me), config: a.config, accusation: acc.publicKey, ...strike(x) }).rpc();
        this.twoLooks.forget(key);
        this.d.log(`agreed that indexer ${short(x.indexer.toBase58())}'s ${isTally ? `tally for wallet ${report.wallet.slice(0, 8)}` : `report ${report.signature.slice(0, 8)}`} for window ${Number(x.windowIndex)} is false: ${(verdict as any).why}`);
      } catch (e: any) {
        // Decided, lapsed or already voted in the moment between reading it and voting: nothing to say.
        const code = errorCode(e);
        if (!["AccusationSettled", "AccusationLapsed", "DuplicateVote"].includes(code) && !code.startsWith("lost a race")) this.once(`voting on an accusation against ${short(x.indexer.toBase58())}: ${code}`);
      }
    }

    // Open one for each confirmed invention - one per indexer and window (15C).
    const pos = onDuty.findIndex((k) => k.equals(me));
    for (const [key, s] of [...this.suspects]) {
      const drop = () => { this.suspects.delete(key); this.twoLooks.forget(`open:${key}`); };
      // 39N: only a report about the current window or the two before can be accused.
      if (newestWindow > s.window + ACCUSE_WITHIN_WINDOWS) { drop(); continue; }
      if (all.some((acc) => acc.account.indexer.toBase58() === s.indexer && Number(acc.account.windowIndex) === s.window)) { drop(); continue; }
      let verdict: Verdict;
      try { verdict = await judge(this.view, s.report); } catch (e: any) { verdict = { verdict: "unsure", why: errorCode(e) }; }
      if (verdict.verdict === "true") { drop(); continue; }
      if (!this.twoLooks.confirmed(`open:${key}`, verdict, Date.now())) continue;
      // Only a keeper on duty can open one; the others wait their turn, a step apart.
      if (pos < 0 || Date.now() - s.since < (this.d.recheckSecs() + pos * this.d.stepSecs()) * 1000) continue;
      const op: any = await p.indexer.account.indexerOperator.fetchNullable(a.indexerOperator(new PublicKey(s.indexer)));
      if (!op || "slashed" in op.status) { drop(); continue; }
      // 39O: a strike counts against the window it is upheld in. This window has already
      // cost the indexer one: try again in the next (while the report is still recent).
      if ((op.strikeWindows as any[]).slice(0, op.strikeCount).some((w) => Number(w) === newestWindow)) continue;
      if (s.tally) { await this.accuseTally(s, verdict, newestWindow, drop); continue; }
      // The evidence: the indexer's own signature over exactly this report.
      if (!reportSignedBy(s.indexer, s.window, s.openedAtSlot, s.report)) {
        this.once(`indexer ${short(s.indexer)} gave a false report for window ${s.window} whose own signature isn't good: it can't be put on the chain as evidence`);
        drop();
        continue;
      }
      const message = reportMessage(s.window, s.openedAtSlot, s.report);
      const hash = createHash("sha256").update(message).digest();
      const indexer = new PublicKey(s.indexer);
      const accusation = PublicKey.findProgramAddressSync([Buffer.from("accusation"), indexer.toBuffer(), hash], p.mining.programId)[0];
      try {
        await p.mining.methods
          .accuseIndexer(new PublicKey(s.report.wallet), Array.from(signatureBytes(s.report.signature)!), new anchor.BN(s.report.slot), Array.from(hash))
          .accounts({
            keeper: me, keeperOperator: a.keeperOperator(me), config: a.config, reportWindow: a.window(s.window), dutyWindow: a.window(newestWindow),
            accusation, ...strike({ indexer }), instructions: SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId,
          })
          .preInstructions([Ed25519Program.createInstructionWithPublicKey({ publicKey: indexer.toBytes(), message, signature: Buffer.from(s.report.sig, "base64") })])
          .rpc();
        const why = (verdict as any).why;
        this.d.log(`ACCUSED indexer ${short(s.indexer)}: it signed a report for window ${s.window} (transaction ${s.report.signature.slice(0, 8)}, slot ${s.report.slot}) that is false - ${why}. The keepers on duty judge it.`);
        this.d.alert(`accused:${s.indexer}:${s.window}`, "an indexer reported something false", `indexer ${s.indexer} signed a false report for window ${s.window}: ${why}`);
        this.mine.add(accusation.toBase58());
        drop();
      } catch (e: any) {
        const code = errorCode(e);
        if (code.includes("already in use")) drop(); // another keeper opened the same one
        else this.once(`accusing indexer ${short(s.indexer)} (window ${s.window}): ${code}`);
      }
    }
  }
  /** 68F, 69E: opens an accusation over a signed tally whose entry was found invented. */
  private async accuseTally(s: Suspect, verdict: Verdict, newestWindow: number, drop: () => void) {
    const { p, a, hot } = this.d;
    const t = s.tally!;
    if (!tallySignedBy(s.indexer, s.window, s.openedAtSlot, t)) {
      this.once(`indexer ${short(s.indexer)} gave a false tally for window ${s.window} whose own signature isn't good: it can't be put on the chain as evidence`);
      drop();
      return;
    }
    const message = tallyMessage(s.window, s.openedAtSlot, t);
    const hash = createHash("sha256").update(message).digest();
    const indexer = new PublicKey(s.indexer);
    const accusation = PublicKey.findProgramAddressSync([Buffer.from("accusation"), indexer.toBuffer(), hash], p.mining.programId)[0];
    const report = { attempts: t.attempts, root: Array.from(Buffer.from(t.root, "hex")), firstSlot: new anchor.BN(t.firstSlot), lastSlot: new anchor.BN(t.lastSlot) };
    try {
      await p.mining.methods
        .accuseIndexerTally(new PublicKey(t.wallet), report, Array.from(hash))
        .accounts({
          keeper: hot.publicKey, keeperOperator: a.keeperOperator(hot.publicKey), config: a.config, reportWindow: a.window(s.window), dutyWindow: a.window(newestWindow),
          accusation, indexerOperator: a.indexerOperator(indexer), indexerRegistry: a.indexerRegistry, pendingSol: a.pendingSol,
          slasher: this.slasher, ziranIndexerProgram: p.indexer.programId, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId,
        })
        .preInstructions([Ed25519Program.createInstructionWithPublicKey({ publicKey: indexer.toBytes(), message, signature: Buffer.from(t.sig, "base64") })])
        .rpc();
      const why = (verdict as any).why;
      this.d.log(`ACCUSED indexer ${short(s.indexer)}: it signed a tally for wallet ${t.wallet.slice(0, 8)} in window ${s.window} whose list holds a false entry (transaction ${s.report.signature.slice(0, 8)}, slot ${s.report.slot}) - ${why}. The keepers on duty judge it.`);
      this.d.alert(`accused:${s.indexer}:${s.window}`, "an indexer reported something false", `indexer ${s.indexer} signed a false tally for window ${s.window}: ${why}`);
      this.mine.add(accusation.toBase58());
      drop();
    } catch (e: any) {
      const code = errorCode(e);
      if (code.includes("already in use")) drop();
      else this.once(`accusing indexer ${short(s.indexer)} (window ${s.window}, a tally): ${code}`);
    }
  }

}
