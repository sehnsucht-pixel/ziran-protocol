// The practice wallet (step 6b-ii-a; decisions OOOOOOOOO and TTTTTTTTT).
//
// A wallet whose key is kept in this browser's own storage, for the practice chain only.
// That is not how a real wallet keeps a key: anything that can read this browser's storage
// can read it. It is acceptable here because the practice chain's SOL and ZIRAN are play
// money, and the app offers this wallet only when the results server says the chain is a
// practice chain. On devnet and mainnet a real wallet (one that keeps its own key) signs.
//
// One practice wallet per browser. Clearing the browser's data removes it, so it can be
// backed up (the key as a file, in the same form as a Solana key file) and restored - which
// is also how a phone and a laptop share one wallet.

import { Keypair, type Transaction } from "@solana/web3.js";

const KEY = "ziran.practice.key";

function read(): Keypair | null {
  try {
    const text = localStorage.getItem(KEY);
    return text ? keyFromText(text) : null;
  } catch {
    return null;
  }
}

/** A key as text: the 64 numbers of a Solana key file. Null if it isn't one. */
export function keyFromText(text: string): Keypair | null {
  try {
    const list = JSON.parse(text.trim());
    if (!Array.isArray(list) || list.length !== 64 || !list.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return null;
    // fromSecretKey checks that the public half matches the secret half.
    return Keypair.fromSecretKey(Uint8Array.from(list));
  } catch {
    return null;
  }
}

export const keyToText = (k: Keypair) => JSON.stringify(Array.from(k.secretKey));

/** The practice wallet's address, or null if this browser has none. */
export function practiceAddress(): string | null {
  return read()?.publicKey.toBase58() ?? null;
}

/** Makes this browser's practice wallet. Returns its address, or null if the browser won't
 *  store anything (private browsing in some browsers). */
export function createPracticeWallet(): string | null {
  return store(Keypair.generate());
}

/** Puts a backed-up key into this browser, replacing any practice wallet it has. */
export function restorePracticeWallet(text: string): string | null {
  const k = keyFromText(text);
  return k ? store(k) : null;
}

function store(k: Keypair): string | null {
  try {
    localStorage.setItem(KEY, keyToText(k));
    return read()?.publicKey.equals(k.publicKey) ? k.publicKey.toBase58() : null;
  } catch {
    return null;
  }
}

/** The key as text, for a backup. */
export function backupText(): string | null {
  const k = read();
  return k ? keyToText(k) : null;
}

export function removePracticeWallet() {
  try { localStorage.removeItem(KEY); } catch { /* nothing stored */ }
}

/** Signs with the practice wallet. Throws if the transaction is for another wallet. */
export function signWithPracticeWallet(tx: Transaction): Uint8Array {
  const k = read();
  if (!k) throw new Error("This browser has no practice wallet.");
  if (!tx.feePayer || !tx.feePayer.equals(k.publicKey)) throw new Error("That transaction is for another wallet.");
  tx.sign(k);
  return tx.serialize();
}

/** The practice wallet's key, for signing on the play chain (89F). Null if there is none. */
export function practiceKeypair(): Keypair | null {
  return read();
}
