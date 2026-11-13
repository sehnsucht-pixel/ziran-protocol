// A real wallet - Phantom, Solflare, Backpack, or any other that follows the Wallet Standard
// (51B; 114C). On devnet the site signs with the browser's own wallet instead of a practice
// wallet: the wallet keeps its key and asks its owner to approve in its own window. The page
// builds the transactions, the wallet signs them - several at once where the work allows, one
// approval for all (114B) - and the page sends them to the chain itself.
//
// Wallets announce themselves to the page (the Wallet Standard's register event); nothing
// here names a particular wallet, so any standard Solana wallet shows up by itself. The
// wallet chosen last is remembered (its name only) and reconnected quietly on the next
// visit if the wallet allows it.

import { useEffect, useState } from "react";
import { PublicKey, Transaction } from "@solana/web3.js";
import type { Signer } from "../../client/src";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import {
  StandardConnect, StandardDisconnect, StandardEvents,
  type StandardConnectFeature, type StandardDisconnectFeature, type StandardEventsFeature,
} from "@wallet-standard/features";
import { SolanaSignTransaction, type SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { WALLET_CHAIN } from "./buildenv";
import { WALLET_WAIT_MS, noAnswer, withTimeout } from "./site";
import { accountNow, walletWords } from "./asking";

/** The chain the wallet is asked to sign for: the build's (120M, O-10). */
export const DEVNET = WALLET_CHAIN;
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
/** The connected wallet's name (Phantom, Solflare...), or null (132C). */
export const realName = (): string | null => current?.wallet.name ?? null;

/** Approvals asked for so far, and those waiting for their owner now (the work loops treat a
 *  wait for approval as progress, not a stall). */
export const approvals = { asked: 0, waiting: 0, since: 0 };

/** The connected wallet as a signer (114B): `signAll` asks for one approval for all the
 *  transactions given. Null when no wallet is connected. */
export function realSigner(): Signer | null {
  const c = current;
  if (!c) return null;
  return {
    publicKey: new PublicKey(c.account.address),
    kind: "wallet",
    signAll: async (txs: Transaction[]) => {
      if (!current || current.account.address !== c.account.address) throw new Error("The wallet changed - nothing was sent.");
      // One approval open at a time (120C): another waits its turn rather than stacking windows.
      if (approvals.waiting > 0) throw new Error("Another approval is already open in your wallet - nothing more is asked until it's done.");
      // The wallet's own account object as it is now (131A): a wallet may make a new one for the
      // same address after a reconnect or a refresh, and some (Solflare) refuse an old one with
      // "Invalid account", before any window opens.
      const account = accountNow(c.wallet.accounts, c.account.address);
      if (!account) throw new Error(`${c.wallet.name} isn't sharing this account with the site anymore - connect it again. Nothing was sent.`);
      if (current?.wallet === c.wallet && current.account !== account) current = { wallet: c.wallet, account };
      const feature = c.wallet.features[SolanaSignTransaction] as SolanaSignTransactionFeature[typeof SolanaSignTransaction];
      const inputs = txs.map((tx) => ({ account, transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }), chain: DEVNET }));
      approvals.asked++;
      if (approvals.waiting++ === 0) approvals.since = Date.now();
      changed();
      try {
        const out = await feature.signTransaction(...inputs);
        return out.map((o) => Transaction.from(o.signedTransaction));
      } catch (e: any) {
        // 128D: the wallet's own words go along, so "declined" after pressing a wallet's
        // Confirm shows what the wallet really answered.
        console.warn("The wallet answered:", e);
        const words = walletWords(c.wallet.name, e);
        throw new Error(declined(e) ? `You declined it in your wallet. Nothing was sent. (${words})` : `Your wallet didn't sign it (${words})`);
      } finally {
        approvals.waiting--;
        changed();
      }
    },
  };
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
    /** Approvals waiting for the owner now. */
    waiting: approvals.waiting,
    connect: (w: Wallet) => connect(w),
    disconnect,
  };
}

export type RealWallet = ReturnType<typeof useRealWallet>;
