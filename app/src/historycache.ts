// A wallet's history as this browser keeps it (103A): the You page reads and adds to it; a
// character's page reads it for "your seats here" (109E).
import type { PublicKey } from "@solana/web3.js";
import type { WalletHistory } from "../../client/src";

export function cacheKey(z: { program: { programId: PublicKey }; timing: { start: number } }, wallet: string) {
  // A fresh chain is a new game: its own key, so an old chain's history is never mixed in.
  return `ziran.history.${z.program.programId.toBase58()}.${z.timing.start}.${wallet}`;
}
export function cached(key: string): WalletHistory | undefined {
  try {
    const t = localStorage.getItem(key);
    return t ? (JSON.parse(t) as WalletHistory) : undefined;
  } catch {
    return undefined;
  }
}
export function keep(key: string, h: WalletHistory) {
  try { localStorage.setItem(key, JSON.stringify(h)); } catch { /* storage full or off: read again next time */ }
}
