// The chain, as the pages see it (89B): the program through the client library, the
// chain's clock, the practice wallet and its balances. Everything is read straight from
// the chain - there is no server in between.
import { nodeProblem, savedNode } from "./ownnode";
import { browserStore } from "./proofstore";
import { countingFetch, setAccountNames } from "./callcount";
import { AnchorProvider, Program, utils } from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import idl from "./generated/ziran.json";
import { CORE_PROGRAM_ID, ENTRY_SIZE, OWN_BATCH, PUBLIC_BATCH, ChainView, limitBatches, Clock, type Signer, type ViewSnapshot, Ziran, clockAt, errorName, heldByNumber, isRateLimit, keypairSigner } from "../../client/src";
import { limit, sleep } from "./timer";
import { createPracticeWallet, practiceKeypair } from "./wallet";
import { realSigner, useRealWallet, type RealWallet } from "./realwallet";
import { chainRefusal, chooseRpc, practiceWalletAllowed, shownRpc } from "./build";
import { FIXED_RPC, PLAY_BUILD, WALLET_CHAIN } from "./buildenv";
import { startCollection } from "./collection";

/** The chain's address (102D): in the play build, `?rpc=` if given, otherwise port 8899 on
 *  the site's own host; in any other build, its one fixed chain. */
export function rpcUrl(): string {
  // Your own node when one is saved here (136B); else the build's node - the chain's public one,
  // for looking (136F). The play build keeps its own chain.
  if (!PLAY_BUILD) { const own = ownNode(); if (own) return own; }
  return chooseRpc(PLAY_BUILD, window.location.search, window.location.protocol, window.location.hostname, FIXED_RPC);
}

/** Why the program didn't load, in words (157C). A node refusing this site or over its limit is
 *  said as such before anything else: Solana's public mainnet node answers websites "403 Access
 *  forbidden", and that once read as "Genesis hasn't been set up" (2026-11-28). */
export function loadProblem(e: unknown, node: string): string {
  const s = String((e as any)?.message ?? e);
  if (/\b40[13]\b|forbidden|unauthori[sz]ed/i.test(s)) return `The node at ${node} refused this site (${/\b401\b|unauthori/i.test(s) ? "401" : "403"}).`;
  if (/\b429\b|too many requests/i.test(s)) return `The node at ${node} is over its limit just now.`;
  if (/fetch|Failed|network/i.test(s)) return `Can't reach the chain at ${node}.`;
  return "The chain is up, but Genesis hasn't been set up on it yet.";
}

/** What the node test searches for (171D): this program's ledger, by its kind's 8-byte mark. */
export const LEDGER_SEARCH = {
  id: (idl as any).address as string,
  mark: utils.bytes.bs58.encode(Buffer.from((((idl as any).accounts ?? []) as { name: string; discriminator: number[] }[]).find((a) => a.name.toLowerCase() === "ledger")?.discriminator ?? [])),
};

/** The node saved in this browser for this build's chain (136B), or null. */
export const ownNode = (): string | null => (PLAY_BUILD ? null : savedNode(browserStore(), WALLET_CHAIN));
/** Whether this page may do work - tickets, mining, helping (136B): the play build always; any
 *  other only with your own node, since the public node is for looking. */
export const canWork = (): boolean => PLAY_BUILD || ownNode() !== null;
/** Whether this page may make program-wide searches (164C): the public node refuses them. */
export const canSearch = canWork;
/** Accounts per batched read on this page's node (164A). */
export const batchLimit = (): number => (canWork() ? OWN_BATCH : PUBLIC_BATCH);

export interface Chain {
  z: Ziran | null;
  /** The one shared reading of the chain near now (114F): everything near the current
   *  window, the ledger and the balances, read together at the protocol's own pace. */
  view: ChainView | null;
  problem: string | null;
  conn: Connection;
  /** The chain's time now, in seconds (kept in step with its blocks). */
  now: number;
  clock: Clock | null;
  /** Who signs (114B): the play build's practice wallet, or the connected real wallet. */
  wallet: Signer | null;
  /** The play build's practice key (its backup); null in any other build. */
  practiceKey: Keypair | null;
  makeWallet: () => void;
  setWallet: (k: Keypair | null) => void;
  /** Real wallets in this browser and the connected one (any build but the play build). */
  real: RealWallet;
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
/** The build's public node, for the helper's opens, closes and rolls while your own node isn't
 *  answering (169C); null where there's none to turn to: the play build, a page without its own
 *  node (it's on the public one already), or an own node that is the public one. */
export function backupNode(play = PLAY_BUILD, own = ownNode(), fixed = FIXED_RPC): string | null {
  if (play || !own) return null;
  try { return new URL(own).host === new URL(fixed).host ? null : fixed; } catch { return null; }
}

/** The program through the public node, and a reading of the chain of its own (169C). */
export async function backupChain(url: string): Promise<{ z: Ziran; view: ChainView }> {
  const conn = limitBatches(new Connection(url, { commitment: "confirmed", fetch: countingFetch(globalThis.fetch.bind(globalThis)) }), PUBLIC_BATCH);
  const provider = new AnchorProvider(conn, readOnly(Keypair.generate().publicKey) as any, { commitment: "confirmed" });
  const z = await limit(new Ziran(new Program(idl as any, provider)).load(), "the public node");
  const refused = chainRefusal(PLAY_BUILD, url, z.testBuild);
  if (refused) throw new Error(refused);
  z.entryCache = new Map();
  // Every 20 s in a hidden tab too: a roll can be captured for under two minutes.
  return { z, view: new ChainView(z, { hiddenIdleMs: 20_000, isHidden: () => document.visibilityState === "hidden", sleep }) };
}

/** The chain's time now, in seconds, read fresh. */
export const chainNow = (): number => Math.floor(Date.now() / 1000 + offsetSecs);

/** A wallet for Anchor that never signs: the site signs through its own signers. */
function readOnly(pk: PublicKey) {
  return {
    publicKey: pk,
    signTransaction: async <T extends Transaction>(t: T) => t,
    signAllTransactions: async <T extends Transaction>(ts: T[]) => ts,
  };
}

export function ChainProvider({ children }: { children: ReactNode }) {
  // Every call counted as it goes, for the Health card's "This page's calls" (136E).
  // Batched reads split to the node's limit (164A).
  const conn = useMemo(() => limitBatches(new Connection(rpcUrl(), { commitment: "confirmed", fetch: countingFetch(globalThis.fetch.bind(globalThis)) }), batchLimit()), []);
  const [z, setZ] = useState<Ziran | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState(0);
  const [practiceKey, setWallet] = useState<Keypair | null>(() => (practiceWalletAllowed(PLAY_BUILD) ? practiceKeypair() : null));
  const real = useRealWallet();
  // One signer object per address, so everything keyed on the wallet keeps still (114B).
  const wallet = useMemo<Signer | null>(
    () => (PLAY_BUILD ? (practiceKey ? keypairSigner(practiceKey) : null) : real.address ? realSigner() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [practiceKey, real.address],
  );
  const [sol, setSol] = useState<number | null>(null);
  const [ziran, setZiran] = useState<bigint | null>(null);
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<ChainView | null>(null);
  const viewRef = useRef<ChainView | null>(null);
  const refresh = useCallback(() => { setVersion((v) => v + 1); void viewRef.current?.refresh().catch(() => undefined); }, []);

  // What the call counter names accounts by (137A): the protocol's fixed accounts and this
  // wallet's, the program's account kinds, and other programs by owner.
  useEffect(() => {
    if (!z) return;
    const kinds = new Map<string, string>();
    const say: Record<string, string> = { Almanac: "the almanac", DrawRecord: "a draw record", GenesisRecord: "the genesis record", Ledger: "the ledger", NftRecord: "an NFT record", Shard: "a seat shard", Ticket: "a ticket" };
    for (const a of ((z.program.idl as any).accounts ?? []) as { name: string; discriminator?: number[] }[]) {
      if (a.discriminator) kinds.set(a.discriminator.map((x) => x.toString(16).padStart(2, "0")).join(""), say[a.name] ?? a.name);
    }
    const fixed = new Map<string, string>([
      [z.almanac.toBase58(), "the almanac"],
      [z.addr.ledger.toBase58(), "the ledger"],
      [z.addr.genesis.toBase58(), "the genesis record"],
      [z.addr.ziranMint.toBase58(), "the ZIRAN mint"],
      [z.addr.collection.toBase58(), "the NFT collection"],
    ]);
    if (wallet) {
      fixed.set(wallet.publicKey.toBase58(), "your wallet");
      fixed.set(z.ziranAccount(wallet.publicKey).toBase58(), "your ZIRAN account");
    }
    setAccountNames({
      fixed,
      kinds,
      program: z.program.programId.toBase58(),
      almanac: z.almanac.toBase58(),
      entrySize: ENTRY_SIZE,
      owners: new Map([
        ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "a token account"],
        ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "a token account"],
        [CORE_PROGRAM_ID.toBase58(), "an NFT (Core)"],
        ["11111111111111111111111111111111", "a wallet"],
      ]),
    });
  }, [z, wallet]);

  // Load the program: wait for the play chain and its genesis record.
  useEffect(() => {
    let stop = false;
    const provider = new AnchorProvider(conn, readOnly(Keypair.generate().publicKey) as any, { commitment: "confirmed" });
    const program = new Program(idl as any, provider);
    (async () => {
      while (!stop) {
        try {
          const loaded = await new Ziran(program).load();
          // Window records kept in the page (138A, 138B): read at most every 10 s, final ones once.
          loaded.entryCache = new Map();
          // A build for the real chain doesn't work with a test or play build of the
          // program (120F): its genesis record says which it is.
          const refused = chainRefusal(PLAY_BUILD, rpcUrl(), loaded.testBuild);
          if (refused) { if (!stop) setProblem(refused); return; }
          if (!stop) { setZ(loaded); setProblem(null); }
          return;
        } catch (e) {
          if (!stop) setProblem(loadProblem(e, shownRpc(rpcUrl())));
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
    return () => { stop = true; };
  }, [conn]);

  // Every NFT's totals and holders, read in the background from soon after the site opens
  // (163B), so Community has them when it's opened.
  useEffect(() => {
    if (!z) return;
    return startCollection(z, { sleep, now: () => Date.now(), hidden: () => document.visibilityState === "hidden", store: browserStore(), describe: (e) => problemOf(e), batch: batchLimit() });
  }, [z]);

  // The shared view (114F): read at the protocol's pace, a minute between reads in a hidden
  // tab, and at once when the tab is shown again. It keeps the chain's clock too.
  useEffect(() => {
    if (!z) return;
    const v = new ChainView(z, { isHidden: () => document.visibilityState === "hidden", sleep });
    viewRef.current = v;
    setView(v);
    const un = v.subscribe(() => {
      if (offsetSecs !== v.offsetSecs) { offsetSecs = v.offsetSecs; setOffset(offsetSecs); }
    });
    const onShow = () => { if (document.visibilityState === "visible") void v.refresh().catch(() => undefined); };
    document.addEventListener("visibilitychange", onShow);
    v.start();
    return () => { un(); v.stop(); document.removeEventListener("visibilitychange", onShow); viewRef.current = null; setView(null); };
  }, [z]);

  // Tick every second, for the countdowns.
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // Balances: the wallet's SOL and ZIRAN come with every reading of the view.
  useEffect(() => {
    if (!wallet || !z || !view) { setSol(null); setZiran(null); return; }
    const ata = z.ziranAccount(wallet.publicKey);
    const unA = view.watch(wallet.publicKey), unB = view.watch(ata);
    const un = view.subscribe(() => {
      const lamports = view.lamports(wallet.publicKey);
      const units = view.tokenAmount(ata);
      // A newly watched account arrives with the next reading.
      if (lamports === undefined || units === undefined) return;
      setSol((lamports ?? 0) / LAMPORTS_PER_SOL);
      setZiran(units);
    });
    void view.refresh().catch(() => undefined);
    return () => { un(); unA(); unB(); };
  }, [wallet, z, view]);

  const now = Math.floor(Date.now() / 1000 + offset);
  void tick;
  const clock = z ? clockAt(z.timing, now) : null;
  const makeWallet = useCallback(() => {
    if (!practiceWalletAllowed(PLAY_BUILD)) return; // 102D: only the play build keeps a key
    createPracticeWallet();
    setWallet(practiceKeypair());
  }, []);
  return (
    <Ctx.Provider value={{ z, view, problem, conn, now, clock, wallet, practiceKey, makeWallet, setWallet, real, sol, ziran, refresh, version }}>
      {children}
    </Ctx.Provider>
  );
}

/** The shared view's latest reading (152H), and any accounts a part asks it to carry along -
 *  read with the view's own calls, so none of its own. Updates with each reading. */
export function useViewSnap(watch: PublicKey[] = []): ViewSnapshot | null {
  const { view } = useChain();
  const [snap, setSnap] = useState<ViewSnapshot | null>(null);
  const keys = watch.map((k) => k.toBase58()).join(",");
  useEffect(() => {
    if (!view) { setSnap(null); return; }
    const unwatch = watch.map((k) => view.watch(k));
    const un = view.subscribe(setSnap);
    // A newly watched account comes with the next reading: ask for it soon rather than at idle pace.
    if (watch.length) view.hurry(1);
    return () => { un(); unwatch.forEach((u) => u()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, keys]);
  return snap;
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
    // Nothing is read while the tab is hidden (114F); it reads again as soon as it's shown.
    const go = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const r = await readRef.current!();
        if (!stop) setV(r);
      } catch { /* the next pass will try again */ }
    };
    go();
    const i = setInterval(go, ms);
    const onShow = () => { if (document.visibilityState === "visible") void go(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { stop = true; clearInterval(i); document.removeEventListener("visibilitychange", onShow); };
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

/** Every Ziran NFT a wallet holds (114G). Through the chain node's asset lookup where it has
 *  one (Helius's getAssetsByOwner: one call, however many NFTs exist); without it, or when it
 *  fails, by asking who holds each NFT, by number (170A), which any node can answer. The play
 *  chain scans Core's accounts instead. Kept for 5 minutes per wallet (152H-D: it changes only
 *  when an NFT is minted, burned, sent or received), and dropped at once after a mint, burn or
 *  send of your own. Parts asking at the same time share one reading. */
export async function heldNfts(z: Ziran, owner: PublicKey): Promise<HeldNft[]> {
  const key = `${owner.toBase58()}:${heldVersion}`;
  const hit = heldCache.get(key);
  if (hit && Date.now() - hit.at < HELD_KEEP_MS) return hit.list;
  if (heldReading?.key === key && Date.now() - heldReading.at < HELD_GIVE_UP_MS) return heldReading.list;
  const reading = { key, at: Date.now(), list: readHeld(z, owner) };
  heldReading = reading;
  try {
    const list = await reading.list;
    heldCache.clear();
    heldCache.set(key, { at: Date.now(), list });
    return list;
  } finally {
    if (heldReading === reading) heldReading = null;
  }
}
async function readHeld(z: Ziran, owner: PublicKey): Promise<HeldNft[]> {
  const found = await heldByAssetLookup(z, owner);
  if (found) return found;
  // 120D (O-04): only the play chain scans Core's accounts - on devnet or mainnet that scan
  // covers every Core NFT of every project, which public nodes refuse.
  return scanAllowed() ? heldByScan(z, owner) : heldByNumber(z, owner, { sleep });
}
const heldCache = new Map<string, { at: number; list: HeldNft[] }>();
let heldReading: { key: string; at: number; list: Promise<HeldNft[]> } | null = null;
/** A reading that hasn't answered in this long isn't waited on: the next ask starts another. */
const HELD_GIVE_UP_MS = 90_000;
/** How long a wallet's NFTs are kept before they're looked up again (152H-D). */
export const HELD_KEEP_MS = 5 * 60_000;
let heldVersion = 0;
/** Forget the held NFTs read so far (after your own mint, burn or transfer). */
export function forgetHeld() { heldVersion++; }

/** Whether Core's accounts may be scanned for a wallet's NFTs (120D): on the play chain, or
 *  any chain on this same machine (a local check of a devnet-style build) - never a public node. */
function scanAllowed(): boolean {
  if (PLAY_BUILD) return true;
  try { return ["127.0.0.1", "localhost"].includes(new URL(FIXED_RPC).hostname); } catch { return false; }
}

/** Whether this chain node has the asset lookup: unknown until first asked. */
let assetLookup: boolean | undefined;
const parseName = (name: string | undefined) => /Chapter (\d+) · #(\d+)/.exec(name ?? "");

/** The wallet's NFTs by the node's asset lookup, or null if it has none or it failed. */
async function heldByAssetLookup(z: Ziran, owner: PublicKey): Promise<HeldNft[] | null> {
  if (assetLookup === false) return null;
  const out: HeldNft[] = [];
  const collection = z.addr.collection.toBase58();
  for (let page = 1; page < 50; page++) {
    let body: any;
    try {
      // Through the call counter too (137B): it goes around the connection.
      const r = await limit(countingFetch(globalThis.fetch.bind(globalThis))(z.conn.rpcEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAssetsByOwner", params: { ownerAddress: owner.toBase58(), page, limit: 1000 } }),
      }), "the NFT lookup", 8_000);
      // Over its limit just now: that says nothing about whether it has the lookup.
      if (r.status === 429) return null;
      body = await r.json();
    } catch {
      // Unreachable: on the play chain, scan from now on; elsewhere try it again next time.
      if (assetLookup === undefined && scanAllowed()) assetLookup = false;
      return null;
    }
    if (!body?.result || body.error) {
      // No such method here, or not on this plan: found the other way from now on.
      if (assetLookup === undefined && !isRateLimit(body?.error)) assetLookup = false;
      return null;
    }
    assetLookup = true;
    const items: any[] = body.result.items ?? [];
    for (const a of items) {
      if (a?.burnt) continue;
      if (!(a?.grouping ?? []).some((g: any) => g?.group_key === "collection" && g?.group_value === collection)) continue;
      const m = parseName(a?.content?.metadata?.name);
      if (m) out.push({ chapter: Number(m[1]), number: Number(m[2]), asset: new PublicKey(a.id) });
    }
    if (items.length < 1000) break;
  }
  return out.sort((a, b) => a.number - b.number);
}

async function heldByScan(z: Ziran, owner: PublicKey): Promise<HeldNft[]> {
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
    const m = parseName(d.subarray(70, 70 + n).toString("utf8"));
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
/** `byKey`: the mining key signed it (142B), so a shortfall is the key's, not the wallet's. */
export function problemOf(e: unknown, byKey = false): string {
  if ((e as any)?.name === "NoAnswer") return `${(e as Error).message} - trying again`;
  // The node itself (136C): over its limit, refused, out of reach - said plainly.
  const node = nodeProblem(e, ownNode() !== null);
  if (node) return node;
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
    NotTheMiningKey: "This browser's key isn't your wallet's mining key any more (changed in another browser?) - this page stops using it within 5 minutes.",
    HolderHasNoZiranAccount: "The seat's holder has no ZIRAN account yet, and only they or the NFT's holder can open one.",
  };
  if (words[n]) return words[n];
  if (/insufficient|0x1\b|Attempt to debit/i.test(String((e as any)?.message ?? e))) return byKey ? "The mining key is out of SOL - put more on it (Mine while I'm away)." : PLAY_BUILD ? "Not enough practice SOL. Use “Get practice SOL”." : "Not enough SOL in your wallet for this.";
  return n.length > 120 ? n.slice(0, 120) + "…" : n;
}
