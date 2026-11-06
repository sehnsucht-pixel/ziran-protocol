// The chore helper's key (107A): made in this browser when its owner opts in to help keep
// the protocol moving, funded once from their wallet, and signing chores by itself after
// that - so no wallet window asks about each one.
//
// The one key this site keeps in a browser outside the play build. 102D says the devnet and
// mainnet site keeps no key; this is the exception the dev chose in 107A, and why it's safe
// enough: chores need no permission, so the key can only spend the SOL put on it for fees.
// It holds no NFTs or ZIRAN, can't touch the owner's wallet, and its leftover SOL can be
// sent back at any time. Anything that can read this browser's storage could spend that
// small amount - which is why the site suggests only a little (107B).
import { Keypair } from "@solana/web3.js";
import { keyFromText, keyToText } from "./wallet";

const KEY = "ziran.helper.key";
const ON = "ziran.helper.on";
const STATS = "ziran.helper.stats";

/** 107B: suggested to put on the helper, and the balance it warns below. */
export const SUGGESTED_SOL = 0.01;
export const LOW_SOL = 0.002;
/** Below this the helper stops sending: not enough left for a fee or two. */
export const EMPTY_LAMPORTS = 20_000;

export function helperKey(): Keypair | null {
  try {
    const t = localStorage.getItem(KEY);
    return t ? keyFromText(t) : null;
  } catch {
    return null;
  }
}

/** This browser's helper key, made if there isn't one. Null if the browser won't store it. */
export function makeHelperKey(): Keypair | null {
  const have = helperKey();
  if (have) return have;
  const k = Keypair.generate();
  try {
    localStorage.setItem(KEY, keyToText(k));
  } catch {
    return null;
  }
  return helperKey()?.publicKey.equals(k.publicKey) ? k : null;
}

/** Forget the helper key. Only once its SOL has been sent back (the page checks). */
export function removeHelperKey() {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(ON);
    localStorage.removeItem(STATS);
  } catch { /* nothing stored */ }
}

export function helperOn(): boolean {
  try { return localStorage.getItem(ON) === "1"; } catch { return false; }
}
export function setHelperOn(on: boolean) {
  try { localStorage.setItem(ON, on ? "1" : "0"); } catch { /* private mode */ }
}

/** What this browser's helper has done, kept across visits (107G). */
export interface HelperStats {
  /** Chores sent that went through. */
  done: number;
  /** Chores another helper did before this one's turn came. */
  othersFirst: number;
  /** SOL spent on fees and rent, in lamports: the balance's drops that weren't withdrawals. */
  spent: number;
  /** The balance last seen, to tell spending from funding. */
  lastBalance: number | null;
}

export function helperStats(): HelperStats {
  try {
    const t = localStorage.getItem(STATS);
    if (t) return { done: 0, othersFirst: 0, spent: 0, lastBalance: null, ...JSON.parse(t) };
  } catch { /* none kept */ }
  return { done: 0, othersFirst: 0, spent: 0, lastBalance: null };
}
export function keepHelperStats(s: HelperStats) {
  try { localStorage.setItem(STATS, JSON.stringify(s)); } catch { /* private mode */ }
}

/** A new balance seen: a drop is spending, a rise is funding (107G). */
export function nextStats(s: HelperStats, balance: number): HelperStats {
  const spent = s.lastBalance !== null && balance < s.lastBalance ? s.spent + (s.lastBalance - balance) : s.spent;
  return { ...s, spent, lastBalance: balance };
}
