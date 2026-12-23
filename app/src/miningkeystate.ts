// The mining key's rules for the site (142), kept apart from the page so the tests can check
// them without a browser.
import type { PublicKey } from "@solana/web3.js";

/** 142D: suggested to put on the key when turning it on, and the balance it warns below - and
 *  stops making new tickets below; proofs, mints and refunds carry on. Measured on a local chain
 *  (tests/ziran/mining-key.ts): a ticket's rent about 0.0015 SOL, back when it loses; a win
 *  about 0.0047 more (the NFT and its record, which stay with the NFT); a fee 0.000006. */
export const MINING_SUGGESTED_SOL = 0.05;
export const MINING_LOW_SOL = 0.01;
/** How often the page looks at the wallet's record again (142F): a key removed or replaced
 *  from another browser stops this one's work within this long. */
export const RECHECK_MS = 5 * 60_000;
/** A first look that fails is tried again after this long, not in five minutes (172E). */
export const KEY_RETRY_MS = 5_000;
/** How long work waits to learn whether this browser's key is the wallet's (172E). */
export const KEY_WAIT_MS = 45_000;

export type MiningKeyState =
  /** The program here has no mining key (the site before the fresh deploy, 126P). */
  | "unavailable"
  /** No wallet, or still reading. */
  | "unknown"
  /** The wallet has named no key. */
  | "off"
  /** The wallet's key is this browser's: it works. */
  | "on"
  /** The wallet has named another browser's key (or this browser forgot its own). */
  | "elsewhere";

/** What the wallet's record means for this browser (142F). */
export function miningKeyState(has: boolean, wallet: PublicKey | null, named: PublicKey | null | undefined, mine: PublicKey | null): MiningKeyState {
  if (!has) return "unavailable";
  if (!wallet || named === undefined) return "unknown";
  if (named === null) return "off";
  return mine && named.equals(mine) ? "on" : "elsewhere";
}

/** 142G: what the key can and can't do, said on the card. */
export const MINING_KEY_SAFETY =
  "This key can make tickets, mint and send proofs for you. It can't move, sell or burn your NFTs, and never holds your pay. If someone copied it from this browser, they could spend only the SOL on it.";
/** 142C: the honest limit. */
export const MINING_KEY_LIMIT =
  "It works only while a tab with this site is open: closing the tab, or the computer sleeping, stops it. To mine unattended, leave a tab open on a computer that stays on.";

