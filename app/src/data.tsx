// What every page reads: the results server's views, fetched on a timer and shared.
// Read-only - nothing here signs or sends anything.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { get, type Alert, type AppInfo, type Chapter, type History, type State, type WalletList, type WalletView } from "./api";

export function usePoll<T>(path: string | null, everyMs: number): { data: T | null; error: string | null; at: number } {
  const [s, set] = useState<{ data: T | null; error: string | null; at: number }>({ data: null, error: null, at: 0 });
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
  /** The wallet being watched (read-only), or null. */
  watched: string | null;
  wallet: WalletView | null;
  walletError: string | null;
  watch: (address: string | null) => void;
  now: number;
  /** "live", "stale" (no fresh reading for 15 s) or "down" (never reached the server). */
  link: "connecting" | "live" | "stale" | "down";
  error: string | null;
  lastAt: number;
}

const Ctx = createContext<Data | null>(null);
const KEY = "tao.watched";

export function DataProvider({ children }: { children: ReactNode }) {
  const st = usePoll<State>("/api/state", 3000);
  const hist = usePoll<History>("/api/history", 10000);
  const app = usePoll<AppInfo>("/api/app", 10000);
  const chapters = usePoll<Chapter[]>("/api/chapters", 10000);
  const alerts = usePoll<Alert[]>("/api/alerts", 10000);
  const [watched, setWatched] = useState<string | null>(() => {
    try { return localStorage.getItem(KEY); } catch { return null; }
  });
  const wallet = usePoll<WalletView>(watched ? `/api/wallet?address=${encodeURIComponent(watched)}` : null, 3000);
  const now = useChainNow(st.data);
  const stale = st.at > 0 && Date.now() - st.at > 15000;
  const value = useMemo<Data>(() => ({
    s: st.data, hist: hist.data, app: app.data, chapters: chapters.data, alerts: alerts.data ?? [],
    watched, wallet: wallet.data && wallet.data.address === watched ? wallet.data : null, walletError: wallet.error,
    watch: (address) => {
      try { if (address) localStorage.setItem(KEY, address); else localStorage.removeItem(KEY); } catch { /* private mode */ }
      setWatched(address);
    },
    now, link: st.data ? (stale || st.error ? "stale" : "live") : st.error ? "down" : "connecting", error: st.error, lastAt: st.at,
  }), [st.data, st.error, st.at, hist.data, app.data, chapters.data, alerts.data, watched, wallet.data, wallet.error, now, stale]);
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
