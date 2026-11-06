// The chain, as the pages see it (89B): the program through the client library, the
// chain's clock, the practice wallet and its balances. Everything is read straight from
// the chain - there is no server in between.
import { AnchorProvider, Program } from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import idl from "./generated/ziran.json";
import { CORE_PROGRAM_ID, Clock, Ziran, clockAt, errorName } from "../../client/src";
import { limit, sleep } from "./timer";
import { createPracticeWallet, practiceKeypair } from "./wallet";
import { chooseRpc, practiceWalletAllowed } from "./build";
import { FIXED_RPC, PLAY_BUILD } from "./buildenv";

/** The chain's address (102D): in the play build, `?rpc=` if given, otherwise port 8899 on
 *  the site's own host; in any other build, its one fixed chain. */
export function rpcUrl(): string {
  return chooseRpc(PLAY_BUILD, window.location.search, window.location.protocol, window.location.hostname, FIXED_RPC);
}

export interface Chain {
  z: Ziran | null;
  problem: string | null;
  conn: Connection;
  /** The chain's time now, in seconds (kept in step with its blocks). */
  now: number;
  clock: Clock | null;
  wallet: Keypair | null;
  makeWallet: () => void;
  setWallet: (k: Keypair | null) => void;
  sol: number | null;
  ziran: bigint | null;
  /** Ask everything that reads the chain to read it again now. */
  refresh: () => void;
  version: number;
}

const Ctx = createContext<Chain | null>(null);
export const useChain = (): Chain => useContext(Ctx)!;

// The chain's clock less the device's, kept by the sync below. The work loops read the
// time through chainNow() at every step (92B), not through the page's once-a-second
// render, which a hidden tab slows to about once a minute.
let offsetSecs = 0;
/** The chain's time now, in seconds, read fresh. */
export const chainNow = (): number => Math.floor(Date.now() / 1000 + offsetSecs);

/** A wallet for Anchor that never signs: the site signs with the practice key itself. */
function readOnly(pk: PublicKey) {
  return {
    publicKey: pk,
    signTransaction: async <T extends Transaction>(t: T) => t,
    signAllTransactions: async <T extends Transaction>(ts: T[]) => ts,
  };
}

export function ChainProvider({ children }: { children: ReactNode }) {
  const conn = useMemo(() => new Connection(rpcUrl(), "confirmed"), []);
  const [z, setZ] = useState<Ziran | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState(0);
  const [wallet, setWallet] = useState<Keypair | null>(() => (practiceWalletAllowed(PLAY_BUILD) ? practiceKeypair() : null));
  const [sol, setSol] = useState<number | null>(null);
  const [ziran, setZiran] = useState<bigint | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // Load the program: wait for the play chain and its genesis record.
  useEffect(() => {
    let stop = false;
    const provider = new AnchorProvider(conn, readOnly(Keypair.generate().publicKey) as any, { commitment: "confirmed" });
    const program = new Program(idl as any, provider);
    (async () => {
      while (!stop) {
        try {
          const loaded = await new Ziran(program).load();
          if (!stop) { setZ(loaded); setProblem(null); }
          return;
        } catch (e) {
          if (!stop) setProblem(/fetch|Failed|network/i.test(String(e)) ? `Can't reach the chain at ${rpcUrl()}.` : "The chain is up, but Genesis hasn't been set up on it yet.");
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
    return () => { stop = true; };
  }, [conn]);

  // Keep in step with the chain's clock (its blocks' times), and tick every second.
  useEffect(() => {
    let stop = false;
    const sync = async () => {
      try {
        const t = await limit(conn.getBlockTime(await limit(conn.getSlot("confirmed"), "the slot")), "the block time");
        if (t && !stop) { offsetSecs = t - Date.now() / 1000; setOffset(offsetSecs); }
      } catch { /* the next sync will try again */ }
    };
    (async () => {
      while (!stop) { await sync(); await sleep(15_000); }
    })();
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => { stop = true; clearInterval(t); };
  }, [conn]);

  // Balances.
  useEffect(() => {
    if (!wallet || !z) { setSol(null); setZiran(null); return; }
    let stop = false;
    const read = async () => {
      try {
        const lamports = await conn.getBalance(wallet.publicKey, "confirmed");
        let units = 0n;
        const t = await conn.getTokenAccountBalance(z.ziranAccount(wallet.publicKey), "confirmed").catch(() => null);
        if (t) units = BigInt(t.value.amount);
        if (!stop) { setSol(lamports / LAMPORTS_PER_SOL); setZiran(units); }
      } catch { /* try again next time */ }
    };
    read();
    const i = setInterval(read, 5_000);
    return () => { stop = true; clearInterval(i); };
  }, [wallet, z, conn, version]);

  const now = Math.floor(Date.now() / 1000 + offset);
  void tick;
  const clock = z ? clockAt(z.timing, now) : null;
  const makeWallet = useCallback(() => {
    if (!practiceWalletAllowed(PLAY_BUILD)) return; // 102D: only the play build keeps a key
    createPracticeWallet();
    setWallet(practiceKeypair());
  }, []);
  return (
    <Ctx.Provider value={{ z, problem, conn, now, clock, wallet, makeWallet, setWallet, sol, ziran, refresh, version }}>
      {children}
    </Ctx.Provider>
  );
}

/** Re-run `read` every `ms` (and whenever the chain asks for a refresh); its latest value. */
export function usePoll<T>(read: (() => Promise<T>) | null, ms: number, deps: unknown[] = []): T | undefined {
  const { version } = useChain();
  const [v, setV] = useState<T>();
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!readRef.current) return;
    let stop = false;
    const go = async () => {
      try {
        const r = await readRef.current!();
        if (!stop) setV(r);
      } catch { /* the next pass will try again */ }
    };
    go();
    const i = setInterval(go, ms);
    return () => { stop = true; clearInterval(i); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, version, ...deps]);
  return v;
}

/** An NFT this wallet holds, from its Core account (name "Ziran · Chapter c · #n"). */
export interface HeldNft {
  number: number;
  chapter: number;
  asset: PublicKey;
}

/** Every Ziran NFT a wallet holds: Core accounts it owns in the collection. */
export async function heldNfts(z: Ziran, owner: PublicKey): Promise<HeldNft[]> {
  const accounts = await z.conn.getProgramAccounts(CORE_PROGRAM_ID, {
    commitment: "confirmed",
    filters: [
      { memcmp: { offset: 0, bytes: "2" } }, // an asset (Core's key 1, in base58)
      { memcmp: { offset: 1, bytes: owner.toBase58() } },
      { memcmp: { offset: 34, bytes: z.addr.collection.toBase58() } },
    ],
  });
  const out: HeldNft[] = [];
  for (const a of accounts) {
    const d = a.account.data;
    const n = d.readUInt32LE(66);
    const name = d.subarray(70, 70 + n).toString("utf8");
    const m = /Chapter (\d+) · #(\d+)/.exec(name);
    if (m) out.push({ chapter: Number(m[1]), number: Number(m[2]), asset: a.pubkey });
  }
  return out.sort((a, b) => a.number - b.number);
}

/** How many characters are revealed: everything before the window being mined (its own
 *  character stays hidden until it closes, 92L). */
export function revealedBy(clock: Clock | null, first: number): number {
  if (!clock) return first;
  return clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next : clock.kind === "complete" ? 5288 : first;
}

/** A failed action, in words. */
export function problemOf(e: unknown): string {
  if ((e as any)?.name === "NoAnswer") return `${(e as Error).message} - trying again`;
  const n = errorName(e);
  const words: Record<string, string> = {
    DrawOver: "That draw just ended.",
    WindowOver: "That window just ended.",
    SettleFirst: "This NFT's last seat has to be paid first.",
    NoRollYet: "The window's roll isn't in yet - a few seconds.",
    TooEasy: "The draw got harder while that ticket was being made.",
    AlreadySettled: "Already paid.",
    DrawFull: "This draw is full (81 tickets for each NFT). Tickets resume with the next draw.",
    SeatStillOpen: "Its seat's window hasn't closed yet - the burn can count once it has.",
    NftBurned: "This NFT has been burned.",
    NotBurned: "This NFT still exists - there's no burn to count.",
  };
  if (words[n]) return words[n];
  if (/insufficient|0x1\b|Attempt to debit/i.test(String((e as any)?.message ?? e))) return "Not enough practice SOL. Use “Get practice SOL”.";
  return n.length > 120 ? n.slice(0, 120) + "…" : n;
}
