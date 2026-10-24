// A real wallet - Phantom, Solflare, Backpack, or any other that follows the Wallet Standard
// (51B; dev, 2026-10-18). On devnet the app signs with the browser's own wallet instead of
// the practice wallet: the wallet keeps its key and asks its owner to approve each
// transaction in its own window. The page builds the same transaction as before (tx.ts),
// the wallet signs it, and the results server checks it and passes it on (51C) - the same
// route and the same checks as the practice wallet's.
//
// Wallets announce themselves to the page (the Wallet Standard's register event); nothing
// here names a particular wallet, so any standard Solana wallet shows up by itself. The
// wallet chosen last is remembered (its name only) and reconnected quietly on the next
// visit if the wallet allows it.

import { useEffect, useState } from "react";
import type { Transaction } from "@solana/web3.js";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import {
  StandardConnect, StandardDisconnect, StandardEvents,
  type StandardConnectFeature, type StandardDisconnectFeature, type StandardEventsFeature,
} from "@wallet-standard/features";
import { SolanaSignTransaction, type SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { WALLET_WAIT_MS, noAnswer, withTimeout } from "./site";

/** The chain the wallet is asked to sign for. */
export const DEVNET = "solana:devnet";
const REMEMBER = "ziran.wallet.name";

/** A wallet the app can use: it connects, and it signs a Solana transaction without sending it. */
export function usable(w: Wallet): boolean {
  return StandardConnect in w.features && SolanaSignTransaction in w.features && w.chains.some((c) => c.startsWith("solana:"));
}

interface Connected { wallet: Wallet; account: WalletAccount }

// One connection for the whole page, with listeners (the React hook below follows it).
let current: Connected | null = null;
let stopEvents: (() => void) | null = null;
const listeners = new Set<() => void>();
const changed = () => { for (const f of listeners) f(); };

function set(c: Connected | null) {
  stopEvents?.();
  stopEvents = null;
  current = c;
  if (c && StandardEvents in c.wallet.features) {
    // The owner may switch accounts or disconnect in the wallet itself.
    stopEvents = (c.wallet.features[StandardEvents] as StandardEventsFeature[typeof StandardEvents]).on("change", (p) => {
      if (!current || current.wallet !== c.wallet || !p.accounts) return;
      const next = c.wallet.accounts.find((a) => a.chains.some((ch) => ch.startsWith("solana:"))) ?? null;
      current = next ? { wallet: c.wallet, account: next } : null;
      changed();
    });
  }
  changed();
}

/** Connects `w`. `silent`: only if the wallet already trusts this page (no window opens). */
export async function connect(w: Wallet, silent = false): Promise<string | null> {
  const feature = w.features[StandardConnect] as StandardConnectFeature[typeof StandardConnect];
  // 52I: a wallet that never answers (as Phantom does on a plain http page) is said so after 30 s.
  const asked = feature.connect(silent ? { silent: true } : undefined);
  const { accounts } = silent ? await asked : await withTimeout(asked, WALLET_WAIT_MS, noAnswer(w.name));
  const account = accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? null;
  if (!account) {
    if (!silent) throw new Error(`${w.name} didn't share a Solana account.`);
    return null;
  }
  try { localStorage.setItem(REMEMBER, w.name); } catch { /* private mode */ }
  set({ wallet: w, account });
  return account.address;
}

export async function disconnect() {
  const c = current;
  try { localStorage.removeItem(REMEMBER); } catch { /* private mode */ }
  set(null);
  if (c && StandardDisconnect in c.wallet.features) {
    try { await (c.wallet.features[StandardDisconnect] as StandardDisconnectFeature[typeof StandardDisconnect]).disconnect(); } catch { /* already gone */ }
  }
}

/** The connected wallet's address, or null. */
export const realAddress = (): string | null => current?.account.address ?? null;

/** Has the connected wallet sign the transaction (its window asks its owner). Returns the
 *  signed transaction's bytes. Throws in plain words if the owner declines. */
export async function signWithRealWallet(tx: Transaction): Promise<Uint8Array> {
  const c = current;
  if (!c) throw new Error("No wallet is connected.");
  if (!tx.feePayer || tx.feePayer.toBase58() !== c.account.address) throw new Error("That transaction is for another wallet.");
  const feature = c.wallet.features[SolanaSignTransaction] as SolanaSignTransactionFeature[typeof SolanaSignTransaction];
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  try {
    const [out] = await feature.signTransaction({ account: c.account, transaction: bytes, chain: DEVNET });
    return out.signedTransaction;
  } catch (e: any) {
    throw new Error(declined(e) ? "You declined it in your wallet. Nothing was sent." : `Your wallet didn't sign it: ${e?.message ?? e}`);
  }
}

/** A wallet's "the user said no" (wallets word it differently; 4001 is the usual code). */
export const declined = (e: any): boolean => e?.code === 4001 || /reject|declin|denied|cancel/i.test(String(e?.message ?? e));

/** The page's view of real wallets: the ones in this browser, and the connected one. */
export function useRealWallet() {
  const [wallets, setWallets] = useState<Wallet[]>(() => getWallets().get().filter(usable));
  const [, tick] = useState(0);
  useEffect(() => {
    const api = getWallets();
    const read = () => setWallets(api.get().filter(usable));
    const offs = [api.on("register", read), api.on("unregister", read)];
    const on = () => tick((n) => n + 1);
    listeners.add(on);
    read();
    return () => { for (const off of offs) off(); listeners.delete(on); };
  }, []);
  // Reconnect quietly to the wallet chosen last, once it has announced itself.
  useEffect(() => {
    if (current) return;
    let name: string | null = null;
    try { name = localStorage.getItem(REMEMBER); } catch { /* private mode */ }
    const w = name ? wallets.find((x) => x.name === name) : undefined;
    if (w) connect(w, true).catch(() => { /* it asks again when chosen */ });
  }, [wallets]);
  return {
    wallets,
    wallet: current?.wallet ?? null,
    address: current?.account.address ?? null,
    connect: (w: Wallet) => connect(w),
    disconnect,
  };
}

export type RealWallet = ReturnType<typeof useRealWallet>;
