// Check it yourself (109A-109D): a window, its draws and its seats worked out again from what
// the chain keeps, with this library's copy of the program's rules, and compared with what
// the program recorded. The same checks run in the site, from `client/bin/verify.ts` and in
// the tests.
//
// What the chain keeps sets how deep each check can go:
// - every window, for good: its counts, its roll's one byte and its lottery seat's place;
// - each draw, for about a day (its record position is then reused): its whole roll;
// - each NFT's latest seat, until it starts its next one: its proofs' win bytes;
// - every settled seat, for good, as an event in its transaction: proofs, matches, lottery
//   and pay - but not the NFT's maturation then, so older seats get a range check.
// A roll itself is a hash of 32 slots' hashes, which the chain only keeps for about 3.4
// minutes; only someone watching then can work it out again (the witness, 109B).
import { sha256 } from "@noble/hashes/sha256";
import { utils } from "@coral-xyz/anchor";
import { PublicKey, SYSVAR_SLOT_HASHES_PUBKEY, type Connection } from "@solana/web3.js";
import { LOTTERY, type WindowEntry } from "./accounts";
import { DRAWS_PER_WINDOW, MATURATION_ONE, SEAT_PROOF_CAP, SHARDS, TICKETS_PER_SLOT_CAP } from "./constants";
import { matchesOf, seatPay } from "./pay";
import { isWinner, winnersOf } from "./puzzles";
import { chapterOf, drawIndex, nftSlotsForChapter } from "./schedule";
import { SEAT_WINDOW_OFFSET } from "./chores";
import type { Payment, Seat, Ziran } from "./ziran";

/** Where an NFT record keeps the window and draw it was born in (after the 8-byte
 *  discriminator, the asset, the number and the chapter). */
export const BORN_WINDOW_OFFSET = 45;
export const BORN_DRAW_OFFSET = 49;
/** The slots a roll mixes (the program's ROLL_SLOTS). */
export const ROLL_SLOTS = 32;

/** One check: passed, failed, or couldn't be made (`ok: null`, with why). */
export interface Check {
  what: string;
  ok: boolean | null;
  detail: string;
}

const test = (what: string, ok: boolean, detail: string): Check => ({ what, ok, detail });
const cannot = (what: string, detail: string): Check => ({ what, ok: null, detail });

// --- The roll (109B) -----------------------------------------------------------------

export interface SlotHash { slot: number; hash: Uint8Array }

/** The SlotHashes sysvar as stored: produced slots, newest first. */
export function decodeSlotHashes(data: Uint8Array): SlotHash[] {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = Number(dv.getBigUint64(0, true));
  const out: SlotHash[] = [];
  for (let i = 0; i < n; i++) {
    const at = 8 + i * 40;
    if (at + 40 > data.length) break;
    out.push({ slot: Number(dv.getBigUint64(at, true)), hash: data.slice(at + 8, at + 40) });
  }
  return out;
}

export async function readSlotHashes(conn: Connection): Promise<SlotHash[]> {
  const a = await conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY, "confirmed");
  if (!a) throw new Error("no SlotHashes sysvar");
  return decodeSlotHashes(a.data);
}

/** The roll from the first 32 produced slots at or after `target` - the program's
 *  `draws::roll_from_entries`: "not yet" until there are 32, "expired" once the oldest kept
 *  slot is past the target. */
export function rollFromSlotHashes(entries: SlotHash[], target: number): Uint8Array | "not yet" | "expired" {
  if (entries.length === 0) return "not yet";
  if (entries[entries.length - 1].slot > target) return "expired";
  const at = entries.filter((e) => e.slot >= target); // newest first, so a prefix
  if (at.length < ROLL_SLOTS) return "not yet";
  const used = at.slice(at.length - ROLL_SLOTS).reverse(); // oldest first
  const all = new Uint8Array(ROLL_SLOTS * 32);
  used.forEach((e, k) => all.set(e.hash, k * 32));
  return sha256(all);
}

/** The window lottery's seat from a roll and the shards' seat counts at the close - the
 *  program's `capture_window_roll`. */
export function lotterySeatOf(roll: Uint8Array, shardSeats: number[]): { shard: number; place: number } | null {
  const total = shardSeats.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  let j = new DataView(roll.buffer, roll.byteOffset).getBigUint64(8, true) % BigInt(total);
  for (let part = 0; part < shardSeats.length; part++) {
    if (j < BigInt(shardSeats[part])) return { shard: part, place: Number(j) };
    j -= BigInt(shardSeats[part]);
  }
  return null;
}

// --- A window's own numbers (109A, check 4) ----------------------------------------------

/** Whether a window's recorded numbers agree with each other and with its chapter. */
export function windowNumberChecks(window: number, e: WindowEntry, bornHere: number): Check[] {
  const chapter = chapterOf(window)?.chapter ?? 0;
  const slots = nftSlotsForChapter(chapter);
  const out: Check[] = [];
  if (e.closedSlot === 0) return [cannot("The window's numbers", "it hasn't closed yet")];
  out.push(test("At most 50 proofs a seat", e.proofs <= SEAT_PROOF_CAP * e.seats, `${e.proofs.toLocaleString()} proofs in ${e.seats.toLocaleString()} seats (most possible ${(SEAT_PROOF_CAP * e.seats).toLocaleString()})`));
  out.push(test("No more seats than NFTs", e.seats <= e.nftCount, `${e.seats.toLocaleString()} seats, ${e.nftCount.toLocaleString()} NFTs at the close`));
  out.push(test("No more NFTs born than its slots", bornHere <= slots, `${bornHere} born in it, ${slots} slots in chapter ${chapter}`));
  out.push(test("At most 81 tickets per NFT slot", e.tickets <= TICKETS_PER_SLOT_CAP * slots, `${e.tickets.toLocaleString()} tickets for ${slots} slots`));
  if (!e.rollCaptured) out.push(cannot("The lottery seat", "its roll hasn't been taken yet"));
  else if (e.lottery === LOTTERY.drawn) out.push(test("The lottery seat is one of the seats", e.lotteryShard < SHARDS && e.lotteryPlace < e.seats && e.seats > 0, `shard ${e.lotteryShard}, place ${e.lotteryPlace}, of ${e.seats} seats`));
  else if (e.lottery === LOTTERY.none) out.push(test("No lottery when no seat mined", e.seats === 0, `${e.seats} seats`));
  else if (e.lottery === LOTTERY.void) out.push(cannot("The lottery seat", "the window was closed too late to count its seats, so it has no lottery"));
  return out;
}

// --- A draw (109A, check 1) ----------------------------------------------------------------

export interface DrawFacts {
  draw: number;
  slots: number;
  tickets: number;
  roll: Uint8Array;
  rollCaptured: boolean;
  winners: number;
  minted: number;
}

/** A draw's winners from its roll, the ticket numbers that won, and its NFTs. */
export function drawChecks(r: DrawFacts, born: number, perNft: number): { checks: Check[]; winning: number[] } {
  const label = `Draw ${r.draw + 1}`;
  if (!r.rollCaptured) return { checks: [cannot(label, "its roll hasn't been taken yet")], winning: [] };
  const winners = winnersOf(r.roll, r.tickets, r.slots, perNft);
  const winning: number[] = [];
  for (let i = 0; i < r.tickets && winning.length < winners; i++) if (isWinner(r.roll, r.tickets, winners, i)) winning.push(i);
  return {
    winning,
    checks: [
      test(`${label}: its winners from the roll`, winners === r.winners, `${r.tickets} tickets for ${r.slots} slots, one NFT per ${perNft} tickets: ${winners} worked out, ${r.winners} recorded`),
      test(`${label}: no more tickets than 81 a slot`, r.tickets <= TICKETS_PER_SLOT_CAP * r.slots, `${r.tickets} tickets, ${r.slots} slots`),
      test(`${label}: no more NFTs than winners`, r.minted <= r.winners, `${r.minted} minted, ${r.winners} winners`),
      test(`${label}: its NFTs are on the chain`, born === r.minted, `${born} NFT records born in it, ${r.minted} recorded as minted`),
    ],
  };
}

// --- Seats (109A, checks 2 and 3) ----------------------------------------------------------

/** A seat its NFT still holds, worked out in full: its matches against the window's roll
 *  byte, and its pay to the base unit, against its settle event if it has been paid. */
export function heldSeatCheck(number: number, s: Seat, e: WindowEntry, paid?: Payment): { check: Check; matches: number; pay: bigint; won: boolean } {
  const bytes = Array.from(s.bytes).slice(0, s.proofs) as number[];
  const matches = matchesOf(bytes, e.rollByte);
  const won = e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
  const pay = seatPay(s.proofs, matches, won ? e.seats : 0, s.maturation, e.nftCount);
  const what = `NFT #${number}'s seat`;
  const sums = `${s.proofs} proofs, ${matches} matching the roll${won ? ", the lottery seat" : ""}, at ${(Number(s.maturation) / Number(MATURATION_ONE) * 100).toFixed(1)}% maturation`;
  if (!paid) return { matches, pay, won, check: cannot(what, `${sums}: ${exactZiran(pay)} due; not paid yet`) };
  const ok = paid.paid === pay && paid.matches === matches && paid.proofs === s.proofs && paid.lottery === won;
  return { matches, pay, won, check: test(what, ok, `${sums}: ${exactZiran(pay)} worked out, ${exactZiran(paid.paid)} paid${paid.matches !== matches ? ` (the program counted ${paid.matches} matching)` : ""}`) };
}

/** An older settled seat, its win bytes gone: its pay must be what its proofs, matches and
 *  lottery earn at some maturation from 50% to 100% (a range, not a recompute). */
export function settledSeatRange(number: number, p: Payment, e: WindowEntry): Check {
  const lot = p.lottery ? e.seats : 0;
  const lo = seatPay(p.proofs, p.matches, lot, MATURATION_ONE / 2n, e.nftCount);
  const hi = seatPay(p.proofs, p.matches, lot, MATURATION_ONE, e.nftCount);
  return test(`NFT #${number}'s seat (range)`, p.paid >= lo && p.paid <= hi && p.proofs <= SEAT_PROOF_CAP && p.matches <= p.proofs, `${p.proofs} proofs, ${p.matches} matching${p.lottery ? ", the lottery" : ""}: ${exactZiran(p.paid)} paid, between ${exactZiran(lo)} (50%) and ${exactZiran(hi)} (100%)`);
}

// --- A whole window ------------------------------------------------------------------------

export interface WindowCheck {
  window: number;
  entry: WindowEntry;
  checks: Check[];
  /** Ticket numbers that won, by draw, for draws still kept. */
  winning: Record<number, number[]>;
  /** NFTs born in this window. */
  born: number[];
  /** Seats NFTs still hold for this window, worked out. */
  held: { number: number; holder: PublicKey; proofs: number; matches: number; pay: bigint; won: boolean; settled: boolean }[];
}

/** ZIRAN to the base unit: "8,822.806342624 ZIRAN". */
export function exactZiran(units: bigint): string {
  const whole = units / 1_000_000_000n, frac = units % 1_000_000_000n;
  return `${whole.toLocaleString("en-US")}.${frac.toString().padStart(9, "0")} ZIRAN`;
}

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** NFT numbers born in `window` (and, given, its draw `draw`). */
export async function bornIn(z: Ziran, window: number, draw?: number): Promise<number[]> {
  const f: any[] = [{ memcmp: { offset: BORN_WINDOW_OFFSET, bytes: utils.bytes.bs58.encode(u32(window)) } }];
  if (draw !== undefined) f.push({ memcmp: { offset: BORN_DRAW_OFFSET, bytes: utils.bytes.bs58.encode(Buffer.from([draw])) } });
  const rows: { account: any }[] = await z.acct.nftRecord.all(f);
  return rows.filter((r) => r.account.window === window && (draw === undefined || r.account.draw === draw)).map((r) => r.account.number as number).sort((a, b) => a - b);
}

/** Everything that can be checked about `window` now. `payments` looks up how much of each
 *  held, settled seat's settle event to read (it costs a lookup per NFT). */
export async function verifyWindow(z: Ziran, window: number, opts: { payments?: boolean; limitSeats?: number } = {}): Promise<WindowCheck> {
  const e = await z.entry(window);
  const born = await bornIn(z, window);
  const checks = windowNumberChecks(window, e, born.length);
  const winning: Record<number, number[]> = {};

  // Draws still in the record ring.
  let kept = 0;
  for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
    if (z.slotsIn(window, d) === 0) continue;
    const r: any = await z.drawRecord(window, d);
    if (!r || !r.inUse || Number(r.draw.toString()) !== drawIndex(window, d)) continue;
    kept++;
    const facts: DrawFacts = { draw: d, slots: r.slots, tickets: r.tickets, roll: Uint8Array.from(r.roll), rollCaptured: r.rollCaptured, winners: r.winners, minted: r.minted };
    const got = drawChecks(facts, (await bornIn(z, window, d)).length, z.ticketsPerNft);
    checks.push(...got.checks);
    winning[d] = got.winning;
  }
  if (kept === 0 && e.openedSlot !== 0) checks.push(cannot("Its draws", "their records have been reused for later draws (each is kept about a day); the window's own numbers above still hold"));

  // Seats NFTs still hold for this window.
  const held: WindowCheck["held"] = [];
  if (e.closedSlot !== 0 && e.rollCaptured) {
    const rows: { account: any }[] = await z.acct.nftRecord.all([{ memcmp: { offset: SEAT_WINDOW_OFFSET, bytes: utils.bytes.bs58.encode(u32(window)) } }]);
    const seats = rows.filter((r) => r.account.seat.window === window && r.account.seat.proofs > 0).sort((a, b) => a.account.number - b.account.number).slice(0, opts.limitSeats ?? 500);
    for (const r of seats) {
      const number = r.account.number as number;
      const s = await z.seat(number);
      let paid: Payment | undefined;
      if (s.settled && opts.payments !== false) {
        const h = await z.payHistory(number, { want: 3, scan: 10 });
        paid = h.payments.find((p) => p.window === window);
      }
      const c = heldSeatCheck(number, s, e, paid);
      if (s.settled && !paid && opts.payments !== false) c.check = cannot(c.check.what, `${c.check.detail.replace(/; not paid yet$/, "")}; its settle event wasn't found in its recent history`);
      checks.push(c.check);
      held.push({ number, holder: s.holder, proofs: s.proofs, matches: c.matches, pay: c.pay, won: c.won, settled: s.settled });
    }
    if (seats.length === 0 && e.seats > 0) checks.push(cannot("Its seats", "every NFT that mined it has moved on to a later seat, so their proofs' win bytes are gone; settled seats are range-checked from their NFTs' pay history"));
  }
  return { window, entry: e, checks, winning, born, held };
}

/** The range check for an NFT's older settled seats, from its pay history (109A, check 3). */
export async function verifyPayHistory(z: Ziran, number: number, want = 10): Promise<Check[]> {
  const h = await z.payHistory(number, { want });
  const out: Check[] = [];
  const s = await z.seat(number);
  for (const p of h.payments) {
    const e = await z.entry(p.window);
    if (s.window === p.window && s.settled) out.push(heldSeatCheck(number, s, e, p).check);
    else out.push(settledSeatRange(number, p, e));
  }
  return out;
}

// --- The witness (109B) --------------------------------------------------------------------

/** What a watcher worked out for a roll while its slots were still kept. */
export interface Witnessed {
  /** "w<window>" or "d<window>.<draw>". */
  key: string;
  /** The slot the roll counts from (the close, or its re-arm). */
  closedSlot: number;
  roll: number[];
  /** A window's lottery seat as the roll picks it, from the shards then. */
  lottery?: { shard: number; place: number } | null;
  at: number;
  /** Whether it matched the recorded roll, once the program had taken it - kept, since a
   *  draw's record is reused about a day later (109B). */
  matched?: boolean;
}

/** Work out the roll for `closedSlot` if the chain still keeps its slots, or say why not. */
export async function witnessRoll(conn: Connection, closedSlot: number): Promise<Uint8Array | "not yet" | "expired"> {
  return rollFromSlotHashes(await readSlotHashes(conn), closedSlot + 1);
}

/** A witnessed roll against what the program recorded. */
export function witnessCheck(w: Witnessed, recorded: { closedSlot: number; rollCaptured: boolean; roll?: Uint8Array; entry?: WindowEntry }): Check {
  const what = w.key.startsWith("w") ? "The window's roll, witnessed" : `Draw ${Number(w.key.split(".")[1]) + 1}'s roll, witnessed`;
  if (recorded.closedSlot !== w.closedSlot) return cannot(what, "the roll was re-armed after this browser worked it out, so it counts from later slots");
  if (!recorded.rollCaptured) return cannot(what, "worked out by this browser; the program hasn't taken it yet");
  if (recorded.roll) {
    const same = recorded.roll.every((b, i) => b === w.roll[i]);
    return test(what, same, `this browser's sha256 of the 32 slots after ${w.closedSlot} ${same ? "equals" : "differs from"} the recorded roll`);
  }
  const e = recorded.entry!;
  const byteOk = e.rollByte === w.roll[0];
  const lotOk = w.lottery === undefined || (w.lottery === null ? e.lottery !== LOTTERY.drawn : e.lottery === LOTTERY.drawn && e.lotteryShard === w.lottery.shard && e.lotteryPlace === w.lottery.place);
  return test(what, byteOk && lotOk, `this browser's roll gives byte ${w.roll[0]} (recorded ${e.rollByte})${w.lottery ? ` and the lottery seat shard ${w.lottery.shard}, place ${w.lottery.place} (recorded ${e.lotteryShard}, ${e.lotteryPlace})` : ""}`);
}

/** Look at the last two windows and their draws, and witness any roll whose slots are kept
 *  now (109B). `known` is what's been witnessed already, by key and slot; returns the new. */
export async function witnessNow(z: Ziran, current: number, known: (key: string, slot: number) => boolean): Promise<Witnessed[]> {
  const out: Witnessed[] = [];
  let hashes: SlotHash[] | null = null;
  const roll = async (slot: number) => {
    hashes ??= await readSlotHashes(z.conn);
    return rollFromSlotHashes(hashes, slot + 1);
  };
  for (const w of [current - 1, current]) {
    if (w < z.timing.first || w >= 5288) continue;
    const e = await z.entry(w);
    if (e.closedSlot !== 0 && !known(`w${w}`, e.closedSlot)) {
      const r = await roll(e.closedSlot);
      if (r instanceof Uint8Array) {
        let lottery: Witnessed["lottery"];
        try {
          const shards = await Promise.all(Array.from({ length: SHARDS }, async (_, part) => {
            const s: any = await z.acct.shard.fetchNullable(z.addr.shard(w, part));
            if (!s) return 0;
            if (!s.inUse || s.window !== w) throw new Error("reused");
            return s.seats as number;
          }));
          lottery = lotterySeatOf(r, shards);
        } catch { lottery = undefined; }
        out.push({ key: `w${w}`, closedSlot: e.closedSlot, roll: Array.from(r), lottery, at: Date.now() });
      }
    }
    for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
      if (z.slotsIn(w, d) === 0) continue;
      const rec: any = await z.drawRecord(w, d);
      if (!rec || !rec.inUse || Number(rec.draw.toString()) !== drawIndex(w, d)) continue;
      const slot = Number(rec.closedSlot.toString());
      if (slot === 0 || known(`d${w}.${d}`, slot)) continue;
      const r = await roll(slot);
      if (r instanceof Uint8Array) out.push({ key: `d${w}.${d}`, closedSlot: slot, roll: Array.from(r), at: Date.now() });
    }
  }
  return out;
}

/** Compare each witnessed roll the program has since taken with what it recorded, and keep
 *  the answer (109B); returns the list with `matched` filled in where it now can be. */
export async function settleWitnessed(z: Ziran, list: Witnessed[]): Promise<{ list: Witnessed[]; changed: boolean }> {
  let changed = false;
  const out: Witnessed[] = [];
  for (const w of list) {
    if (w.matched !== undefined) { out.push(w); continue; }
    const win = Number(w.key.slice(1).split(".")[0]);
    let c: Check | null = null;
    if (w.key.startsWith("w")) {
      const e = await z.entry(win);
      if (e.rollCaptured && e.closedSlot === w.closedSlot) c = witnessCheck(w, { closedSlot: e.closedSlot, rollCaptured: true, entry: e });
    } else {
      const d = Number(w.key.split(".")[1]);
      const rec: any = await z.drawRecord(win, d);
      if (rec && Number(rec.draw.toString()) === drawIndex(win, d) && rec.rollCaptured && Number(rec.closedSlot.toString()) === w.closedSlot) {
        c = witnessCheck(w, { closedSlot: w.closedSlot, rollCaptured: true, roll: Uint8Array.from(rec.roll) });
      }
    }
    if (c && c.ok !== null) { out.push({ ...w, matched: c.ok }); changed = true; } else out.push(w);
  }
  return { list: out, changed };
}

/** The checks this browser's witnesses allow for `window`. */
export async function witnessChecks(z: Ziran, window: number, seen: Witnessed[]): Promise<Check[]> {
  const out: Check[] = [];
  for (const w of seen) {
    if (w.key === `w${window}`) {
      const e = await z.entry(window);
      out.push(witnessCheck(w, { closedSlot: e.closedSlot, rollCaptured: e.rollCaptured, entry: e }));
    } else if (w.key.startsWith(`d${window}.`)) {
      const d = Number(w.key.split(".")[1]);
      const rec: any = await z.drawRecord(window, d);
      if (!rec || Number(rec.draw.toString()) !== drawIndex(window, d)) {
        const what = `Draw ${d + 1}'s roll, witnessed`;
        out.push(w.matched === undefined
          ? cannot(what, "its record was reused before this browser saw the roll taken")
          : test(what, w.matched, `this browser's roll ${w.matched ? "matched" : "differed from"} the recorded one while its record was kept`));
        continue;
      }
      out.push(witnessCheck(w, { closedSlot: Number(rec.closedSlot.toString()), rollCaptured: rec.rollCaptured, roll: Uint8Array.from(rec.roll) }));
    }
  }
  return out;
}

/** "3 passed · 1 can't be checked" and whether any failed. */
export function tally(checks: Check[]): { passed: number; failed: number; cannot: number } {
  return { passed: checks.filter((c) => c.ok === true).length, failed: checks.filter((c) => c.ok === false).length, cannot: checks.filter((c) => c.ok === null).length };
}

