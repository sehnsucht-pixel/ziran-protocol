// What every page reads: the results server's views, fetched on a timer and shared, and
// which wallet the pages show: the page's own wallet - this browser's practice wallet
// (wallet.ts) on a practice chain, the connected real wallet (realwallet.ts) on devnet
// (51B, 51D) - or another wallet being watched. Nothing here signs or sends anything;
// act.tsx does that.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { get, type Alert, type AppInfo, type Chapter, type History, type PracticeInfo, type State, type WalletList, type WalletView } from "./api";
import { practiceAddress } from "./wallet";
import { useRealWallet, type RealWallet } from "./realwallet";

export function usePoll<T>(path: string | null, everyMs: number, again = 0): { data: T | null; error: string | null; at: number } {
  const [s, set] = useState<{ data: T | null; error: string | null; at: number }>({ data: null, error: null, at: 0 });
  // `again` changing asks for one read right now, keeping what is shown until it arrives.
  useEffect(() => {
    if (!path || again === 0) return;
    let live = true;
    get<T>(path).then((data) => { if (live) set({ data, error: null, at: Date.now() }); }).catch(() => { /* the timer's next read will say */ });
    return () => { live = false; };
  }, [again]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!path) {
      set({ data: null, error: null, at: 0 });
      return;
    }
    let live = true;
    set((p) => ({ ...p, data: null }));
    const tick = async () => {
      try {
        const data = await get<T>(path);
        if (live) set({ data, error: null, at: Date.now() });
      } catch (e: any) {
        if (live) set((p) => ({ ...p, error: String(e?.message ?? e) }));
      }
    };
    tick();
    const id = setInterval(tick, everyMs);
    return () => { live = false; clearInterval(id); };
  }, [path, everyMs]);
  return s;
}

/** Chain time now, estimated from the last reading (countdowns tick between readings). */
function useChainNow(state: State | null): number {
  const [, setT] = useState(0);
  useEffect(() => { const id = setInterval(() => setT((t) => t + 1), 1000); return () => clearInterval(id); }, []);
  if (!state) return Math.floor(Date.now() / 1000);
  return state.now + (Math.floor(Date.now() / 1000) - state.servedAt);
}

export interface Data {
  s: State | null;
  hist: History | null;
  app: AppInfo | null;
  chapters: Chapter[] | null;
  alerts: Alert[];
  /** The wallet the pages show: another wallet being watched, else this browser's practice
   *  wallet, else null. */
  watched: string | null;
  wallet: WalletView | null;
  walletError: string | null;
  /** Watch another wallet (read-only); null goes back to the practice wallet, if any. */
  watch: (address: string | null) => void;
  /** The page's own wallet: this browser's practice wallet on a practice chain, the
   *  connected real wallet on devnet; null elsewhere or when there is none. */
  own: string | null;
  /** 51D: how the page signs here ("practice", "wallet") or null (it only reads). */
  signing: "practice" | "wallet" | null;
  /** "practice wallet" or "wallet", for the page's words. */
  ownWord: string;
  /** The real wallets in this browser, and the connected one (used on devnet). */
  real: RealWallet;
  /** The practice wallet's own view (also while another wallet is being watched). */
  ownWallet: WalletView | null;
  /** True when the wallet shown is the practice wallet. */
  isOwn: boolean;
  /** Call after the practice wallet was made, restored or removed. */
  ownChanged: () => void;
  /** What the server says about the chain; null until read. */
  practice: PracticeInfo | null;
  /** The wallet sheet (top right), which any page can open. */
  sheet: boolean;
  openSheet: (open: boolean) => void;
  /** Reads the chain and the wallet again right now (after the wallet did something). */
  refresh: () => void;
  now: number;
  /** "live", "stale" (no fresh reading for 15 s) or "down" (never reached the server). */
  link: "connecting" | "live" | "stale" | "down";
  error: string | null;
  lastAt: number;
}

const Ctx = createContext<Data | null>(null);
const KEY = "ziran.watched";

export function DataProvider({ children }: { children: ReactNode }) {
  const [again, setAgain] = useState(0);
  const st = usePoll<State>("/api/state", 3000, again);
  const hist = usePoll<History>("/api/history", 10000);
  const app = usePoll<AppInfo>("/api/app", 10000);
  // The chapters are read every 10 seconds, and again at once whenever a character is revealed.
  const chapters = usePoll<Chapter[]>("/api/chapters", 10000, st.data?.protocol.charactersRevealed ?? 0);
  const alerts = usePoll<Alert[]>("/api/alerts", 10000);
  // The regular check is "light" (51F): the blockhash and the like come with each send.
  const practice = usePoll<PracticeInfo>("/api/practice?light=1", 30000);
  const [watching, setWatching] = useState<string | null>(() => {
    try { return localStorage.getItem(KEY); } catch { return null; }
  });
  const [stored, setStored] = useState<string | null>(practiceAddress);
  const [sheet, openSheet] = useState(false);
  // The practice wallet counts only on a practice chain (OOOOOOOOO): anywhere else a key
  // left in this browser is ignored. On devnet the page's wallet is the connected one (51D).
  const real = useRealWallet();
  const signing = practice.data ? (practice.data.signing ?? (practice.data.practice ? "practice" : null)) : null;
  const own = signing === "practice" ? stored : signing === "wallet" ? real.address : null;
  const watched = watching && watching !== own ? watching : own;
  const wallet = usePoll<WalletView>(watched ? `/api/wallet?address=${encodeURIComponent(watched)}` : null, 3000, again);
  const other = usePoll<WalletView>(own && watched !== own ? `/api/wallet?address=${encodeURIComponent(own)}` : null, 3000);
  const now = useChainNow(st.data);
  const stale = st.at > 0 && Date.now() - st.at > 15000;
  const value = useMemo<Data>(() => ({
    s: st.data, hist: hist.data, app: app.data, chapters: chapters.data, alerts: alerts.data ?? [],
    watched, wallet: wallet.data && wallet.data.address === watched ? wallet.data : null, walletError: wallet.error,
    watch: (address) => {
      try { if (address) localStorage.setItem(KEY, address); else localStorage.removeItem(KEY); } catch { /* private mode */ }
      setWatching(address);
    },
    own, isOwn: !!own && watched === own, signing, ownWord: signing === "wallet" ? "wallet" : "practice wallet", real,
    ownWallet: !own ? null : watched === own ? (wallet.data && wallet.data.address === own ? wallet.data : null) : other.data && other.data.address === own ? other.data : null,
    ownChanged: () => setStored(practiceAddress()),
    practice: practice.data, sheet, openSheet,
    refresh: () => setAgain((n) => n + 1),
    now, link: st.data ? (stale || st.error ? "stale" : "live") : st.error ? "down" : "connecting", error: st.error, lastAt: st.at,
  }), [st.data, st.error, st.at, hist.data, app.data, chapters.data, alerts.data, watched, wallet.data, wallet.error, now, stale, own, other.data, practice.data, sheet, signing, real]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData(): Data {
  const d = useContext(Ctx);
  if (!d) throw new Error("no data provider");
  return d;
}

export function useWalletList(open: boolean) {
  return usePoll<WalletList>(open ? "/api/wallets" : null, 15000);
}
