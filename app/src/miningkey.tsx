// The mining key on the site (142A-142H): this browser's helper key (140D), named on chain as
// the connected wallet's mining key, makes its tickets, mints its wins and sends its proofs
// - signing by itself, so the wallet isn't asked - while a tab with the site is open (142C).
// The wallet approves twice in all: turning it on (named, the wallet's ZIRAN account opened if
// it isn't, SOL put on the key - one transaction) and turning it off.
import { LAMPORTS_PER_SOL, type Keypair, type PublicKey } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { keypairSigner, type Signer } from "../../client/src";
import { useChain, canWork } from "./chain";
import { useHelping } from "./helping";
import { limit } from "./timer";
import { MINING_LOW_SOL, RECHECK_MS, miningKeyState, type MiningKeyState } from "./miningkeystate";

export { MINING_LOW_SOL, MINING_SUGGESTED_SOL, type MiningKeyState } from "./miningkeystate";

interface MiningKey {
  state: MiningKeyState;
  /** The key the wallet names on chain, if any. */
  named: PublicKey | null;
  /** Signs the work for the wallet, when on: this browser's key. Null otherwise. */
  signer: Signer | null;
  /** The key's SOL, in lamports (the helper's balance - one key, 140D). */
  balance: number | null;
  /** Under MINING_LOW_SOL: new tickets wait (142D). */
  low: boolean;
  /** 142A: one approval - named, the ZIRAN account opened if needed, `sol` put on the key. */
  turnOn: (sol: number) => Promise<void>;
  /** 142E: one approval - the wallet's record removed, its rent back. */
  turnOff: () => Promise<void>;
  message: string | null;
}

const Ctx = createContext<MiningKey | null>(null);
export const useMiningKey = (): MiningKey => useContext(Ctx)!;

export function MiningKeyProvider({ children }: { children: ReactNode }) {
  const { z, wallet, refresh } = useChain();
  const hp = useHelping();
  const has = !!z?.hasMiningKey;
  // undefined: not read yet for this wallet.
  const [named, setNamed] = useState<PublicKey | null | undefined>(undefined);
  const [message, setMessage] = useState<string | null>(null);
  const [look, setLook] = useState(0);

  // The wallet's record, read when the page starts, the wallet changes, after turning it on or
  // off, and every five minutes (142F).
  useEffect(() => {
    setNamed(undefined);
    if (!z || !wallet || !has) return;
    let stop = false;
    const read = () => void limit(z.miningKeyOf(wallet.publicKey), "your mining key").then((k) => { if (!stop) setNamed(k); }).catch(() => undefined);
    read();
    const t = setInterval(read, RECHECK_MS);
    return () => { stop = true; clearInterval(t); };
  }, [z, wallet, has, look]);

  const key: Keypair | null = hp.key;
  const state = miningKeyState(has, wallet?.publicKey ?? null, named, key?.publicKey ?? null);
  // Work needs your own node (136B, 140E).
  const signer = useMemo(() => (state === "on" && key && canWork() ? keypairSigner(key) : null), [state, key]);
  const balance = state === "on" ? hp.balance : null;
  const low = balance !== null && balance < MINING_LOW_SOL * LAMPORTS_PER_SOL;

  const turnOn = useCallback(async (sol: number) => {
    if (!z || !wallet) throw new Error("Connect a wallet first.");
    if (!canWork()) throw new Error("Set your own node first.");
    const k = hp.key ?? hp.make();
    if (!k) throw new Error("This browser won't keep a key (private browsing?).");
    await z.sendAs(wallet, z.miningKeyOnIxs(wallet.publicKey, k.publicKey, Math.round(sol * LAMPORTS_PER_SOL)));
    setMessage(`Mining while you're away is on${sol > 0 ? `, with ${sol} SOL on the key` : ""}.`);
    setLook((n) => n + 1);
    refresh();
  }, [z, wallet, hp, refresh]);

  const turnOff = useCallback(async () => {
    if (!z || !wallet) throw new Error("Connect a wallet first.");
    await z.sendAs(wallet, [z.clearMiningKeyIx(wallet.publicKey)]);
    setMessage("Mining while you're away is off. Your wallet signs again; the key's SOL stays on it until you send it back.");
    setLook((n) => n + 1);
    refresh();
  }, [z, wallet, refresh]);

  return (
    <Ctx.Provider value={{ state, named: named ?? null, signer, balance, low, turnOn, turnOff, message }}>
      {children}
    </Ctx.Provider>
  );
}
