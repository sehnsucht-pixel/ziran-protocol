// The wallet that last held NFTs in this browser (126M, 132D), so a page connected with a
// different one can say so. Kept in this browser only, per chain; replaced as soon as the
// connected wallet is seen holding NFTs.
import type { Store } from "./proofstore";

export interface NftWallet { address: string; name: string }

export const nftWalletKey = (z: { program: { programId: { toBase58(): string } }; timing: { start: number } }) =>
  `ziran.nftwallet.${z.program.programId.toBase58()}.${z.timing.start}`;

/** The connected wallet was seen holding `count` NFTs: if any, it becomes the one remembered. */
export function noteNftWallet(store: Store | null, key: string, w: NftWallet, count: number) {
  if (!store || count <= 0) return;
  try { store.setItem(key, JSON.stringify(w)); } catch { /* storage off: no warning, nothing else changes */ }
}

export function lastNftWallet(store: Store | null, key: string): NftWallet | null {
  try {
    const t = store?.getItem(key);
    if (!t) return null;
    const w = JSON.parse(t);
    return typeof w?.address === "string" && typeof w?.name === "string" ? w : null;
  } catch {
    return null;
  }
}

/** The warning for a page connected with `address`, or null when it's the one that held NFTs
 *  last (or none is remembered). `short` shortens an address. */
export function otherWalletLine(last: NftWallet | null, address: string, short: (a: string) => string): string | null {
  if (!last || last.address === address) return null;
  return `Connected: ${short(address)}. NFTs were last mined here with ${short(last.address)} (${last.name}). Switch wallets if you meant that one.`;
}
