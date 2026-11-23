// What the Community page shows from the shared reading (152H-A, 152H-C), kept apart from the
// page so the tests can check it without a browser.
import { unpackMint } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import type { ViewSnapshot, WindowEntry } from "../../client/src";

/** ZIRAN's supply and the NFT counts from a shared reading (152H-A), once it carries both. */
export function supplyFrom(mint: PublicKey, snap: ViewSnapshot | null) {
  const info = snap?.accounts.get(mint.toBase58());
  const l = snap?.ledger;
  if (!info || !l) return null;
  const m = unpackMint(mint, info, info.owner);
  return {
    supply: Number(m.supply) / 1e9, nfts: (l.nftCount - l.burned) as number, minted: l.nftCount as number, burned: l.burned as number,
    transmuted: l.transmuted as number, transmuteBurned: Number(l.transmuteBurned.toString()) / 1e9,
  };
}

/** Closed windows' entries as last read, with the shared reading's newer copies in place (152H-C). */
export function withLatest<E extends WindowEntry & { window: number }>(read: E[], snap: ViewSnapshot | null): E[] {
  if (!snap) return read;
  return read.map((e) => { const n = snap.entries.get(e.window); return n ? { ...e, ...n, window: e.window } : e; });
}
