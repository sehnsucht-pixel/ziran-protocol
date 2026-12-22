// Addresses (82F, 83H, 84G) and reading the program's accounts without the whole
// almanac: one window's 80-byte entry at a time.
import { Connection, PublicKey } from "@solana/web3.js";
import { CORE_PROGRAM_ID, SHARD_RING } from "./constants";

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

export class Addresses {
  constructor(readonly programId: PublicKey) {}
  pda(...seeds: (Buffer | Uint8Array)[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }
  get genesis() { return this.pda(Buffer.from("genesis")); }
  get ledger() { return this.pda(Buffer.from("ledger")); }
  get ziranMint() { return this.pda(Buffer.from("ziran_mint")); }
  get mintAuthority() { return this.pda(Buffer.from("mint_authority")); }
  get collection() { return this.pda(Buffer.from("collection")); }
  get nftAuthority() { return this.pda(Buffer.from("nft_authority")); }
  drawRecord(position: number) { return this.pda(Buffer.from("draw"), Buffer.from([position])); }
  ticket(window: number, draw: number, owner: PublicKey, nonce: Uint8Array) {
    return this.pda(Buffer.from("ticket"), u32(window), Buffer.from([draw]), owner.toBuffer(), Buffer.from(nonce));
  }
  asset(number: number) { return this.pda(Buffer.from("nft"), u32(number)); }
  nftRecord(number: number) { return this.pda(Buffer.from("nft_record"), u32(number)); }
  /** A wallet's minting record (147D): the latest window it minted in. */
  walletRecord(wallet: PublicKey) { return this.pda(Buffer.from("wallet_record"), wallet.toBuffer()); }
  shard(window: number, part: number) {
    return this.pda(Buffer.from("shard"), Buffer.from([window % SHARD_RING]), Buffer.from([part]));
  }
  partOf(asset: PublicKey): number {
    return asset.toBuffer()[0] % 16;
  }
  core() { return CORE_PROGRAM_ID; }
}

/** One window's entry in the almanac (state.rs WindowEntry, 80 bytes). */
export interface WindowEntry {
  seed: Uint8Array;
  openedSlot: number;
  openedAt: number;
  closedSlot: number;
  nftCount: number;
  seats: number;
  proofs: number;
  lotteryPlace: number;
  lotteryShard: number;
  rollByte: number;
  rollCaptured: boolean;
  lottery: number;
  /** 1 if its roll aged out uncaptured (115A; the field counted re-arms before, 102B). */
  rearms: number;
  /** Whether its roll aged out uncaptured (115A): hash and lottery pay void. */
  agedOut: boolean;
  /** The highest difficulty its draws asked, and its tickets in all, counted as each draw closes (103E). */
  maxDifficulty: number;
  tickets: number;
  /** Its proofs that won the hash, all seats, counted when its roll was captured (120J). */
  matches: number;
  /** The chain's pace measured when it opened (148A): slots per 1,000 seconds; 0 if opened
   *  before 148, or never. Its rolls' fixed slots are counted at it (`rollPace`). */
  pace: number;
}

export const ENTRY_SIZE = 88;
export const LOTTERY = { pending: 0, drawn: 1, none: 2, void: 3 } as const;

export function decodeEntry(d: Buffer): WindowEntry {
  return {
    seed: Uint8Array.from(d.subarray(0, 32)),
    openedSlot: Number(d.readBigUInt64LE(32)),
    openedAt: Number(d.readBigInt64LE(40)),
    closedSlot: Number(d.readBigUInt64LE(48)),
    nftCount: d.readUInt32LE(56),
    seats: d.readUInt32LE(60),
    proofs: d.readUInt32LE(64),
    lotteryPlace: d.readUInt32LE(68),
    lotteryShard: d[72],
    rollByte: d[73],
    rollCaptured: d[74] === 1,
    lottery: d[75],
    rearms: d[76],
    agedOut: d[76] !== 0,
    maxDifficulty: d[77],
    tickets: d.readUInt16LE(78),
    matches: d.readUInt32LE(80),
    pace: d.readUInt32LE(84),
  };
}

export async function readEntry(conn: Connection, almanac: PublicKey, window: number): Promise<WindowEntry> {
  const a = await conn.getAccountInfo(almanac, { commitment: "confirmed", dataSlice: { offset: 8 + window * ENTRY_SIZE, length: ENTRY_SIZE } });
  if (!a) throw new Error("no almanac");
  return decodeEntry(a.data);
}

/** Whether a Core NFT's address holds what a burn leaves (106C, 106D): Core's own one-byte
 *  account marked burned (Key::Uninitialized), or nothing at all. */
export async function coreBurned(conn: Connection, asset: PublicKey): Promise<boolean> {
  return burnRemains(await conn.getAccountInfo(asset, "confirmed"));
}

/** The same, from an account already read - whole, or its first 2 bytes or more (169B). */
export function burnRemains(a: { owner: PublicKey; data: Buffer | Uint8Array } | null): boolean {
  if (!a) return true;
  return a.owner.equals(CORE_PROGRAM_ID) && a.data.length === 1 && a.data[0] === 0;
}

/** A Core collection's counts: NFTs ever minted into it, and those that still exist (Core
 *  lowers the second on every burn, through the program or from a wallet). */
export async function collectionCounts(conn: Connection, collection: PublicKey): Promise<{ minted: number; current: number }> {
  const a = await conn.getAccountInfo(collection, "confirmed");
  if (!a) throw new Error("no collection");
  return collectionCountsFrom(a.data);
}

/** The same counts from the collection account's bytes (154G: from a shared reading). */
export function collectionCountsFrom(data: Buffer | Uint8Array): { minted: number; current: number } {
  const d = Buffer.from(data);
  let o = 1 + 32; // key, update authority
  o += 4 + d.readUInt32LE(o); // name
  o += 4 + d.readUInt32LE(o); // uri
  return { minted: d.readUInt32LE(o), current: d.readUInt32LE(o + 4) };
}

/** The owner of a Core NFT, read from its account (84D). */
export async function coreOwner(conn: Connection, asset: PublicKey): Promise<PublicKey | null> {
  const a = await conn.getAccountInfo(asset, "confirmed");
  if (!a || a.data[0] !== 1) return null;
  return new PublicKey(a.data.subarray(1, 33));
}

/** Whether a wallet whose latest mint was in `lastMintWindow` (null: never) may still mint, or
 *  enter a draw, in `window` (147A, 147C) - the program's `WalletRecord::may_mint_in`. */
export function mayMintIn(lastMintWindow: number | null, window: number): boolean {
  return lastMintWindow === null || window > lastMintWindow;
}
