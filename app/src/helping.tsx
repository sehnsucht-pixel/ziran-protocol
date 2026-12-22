// Helping keep the protocol moving (107A-107J): this browser's chore helper, and the quick
// health check the nav shows. Like mining, the helper lives above the pages, so it keeps
// going on any page while the site is open; whether it's on is remembered (107G).
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, type Keypair } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { type BackupState, CHECK_MS, ChoreBackup, ChoreRunner, quickHealth, type HealthItem, type Level } from "../../client/src";
import { backupChain, backupNode, chainNow, problemOf, useChain, canWork } from "./chain";
import {
  EMPTY_LAMPORTS, helperKey, helperOn, helperStats, keepHelperStats, makeHelperKey, nextStats, removeHelperKey, setHelperOn, type HelperStats,
} from "./helper";
import { after, limit } from "./timer";
import { PLAY_BUILD } from "./buildenv";

interface Helping {
  key: Keypair | null;
  on: boolean;
  setOn: (on: boolean) => void;
  /** Whether chores are being done now: on, funded, and the chain loaded. */
  working: boolean;
  /** The helper's balance, in lamports. */
  balance: number | null;
  stats: HelperStats;
  /** The last few chores this browser did. */
  recent: string[];
  make: () => Keypair | null;
  /** From the practice wallet (the play build). Real wallets send to the helper's address. */
  fund: (sol: number) => Promise<void>;
  /** Everything left on the helper, less the fee, to `to`. */
  withdraw: (to: PublicKey) => Promise<void>;
  /** Forget the helper key - only when it's empty. */
  forget: () => void;
  /** The quick health check (107I), for the nav and the Health card. */
  health: { level: Level; items: HealthItem[] } | null;
  message: string | null;
  /** The way round your own node when it isn't answering (169C). */
  backup: BackupState;
}

const Ctx = createContext<Helping | null>(null);
export const useHelping = (): Helping => useContext(Ctx)!;

export function HelpingProvider({ children }: { children: ReactNode }) {
  const { z, view, conn, wallet, refresh } = useChain();
  const [key, setKey] = useState<Keypair | null>(() => helperKey());
  const [on, setOnState] = useState(() => helperOn() && !!helperKey());
  const [balance, setBalance] = useState<number | null>(null);
  const [stats, setStats] = useState<HelperStats>(() => helperStats());
  const [recent, setRecent] = useState<string[]>([]);
  const [health, setHealth] = useState<Helping["health"]>(null);
  const [message, setMessage] = useState<string | null>(null);
  const runnerRef = useRef<ChoreRunner | null>(null);
  const counted = useRef({ done: 0, others: 0 });
  const [backup, setBackup] = useState<BackupState>("off");
  const viewRef = useRef(view);
  viewRef.current = view;

  const setOn = useCallback((v: boolean) => { setHelperOn(v); setOnState(v); }, []);
  const funded = balance !== null && balance >= EMPTY_LAMPORTS;
  // Helping is work: it needs your own node (136B).
  const working = on && !!key && !!z && funded && canWork();

  // The helper's balance, with every reading of the shared view (114F); drops are counted
  // as spending (107G).
  useEffect(() => {
    if (!key || !view) { setBalance(null); return; }
    const unwatch = view.watch(key.publicKey);
    const un = view.subscribe(() => {
      const b = view.lamports(key.publicKey);
      if (b === undefined) return;
      setBalance(b ?? 0);
      setStats((s) => { const n = nextStats(s, b ?? 0); keepHelperStats(n); return n; });
    });
    void view.refresh().catch(() => undefined);
    return () => { un(); unwatch(); };
  }, [key, view]);

  const say = useCallback((s: string) => setRecent((r) => [`${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })} ${s}`, ...r].slice(0, 8)), []);

  // The runner: on while working, doing its passes from the shared view's readings (114F);
  // its chores counted into the stats. Only one tab in this browser helps at a time (the
  // others would wait the same turns and send twice), through a lock the browser keeps.
  useEffect(() => {
    if (!working || !z || !key || !view) return;
    const r = new ChoreRunner(z, key, say, { view });
    runnerRef.current = r;
    counted.current = { done: 0, others: 0 };
    let release: (() => void) | null = null;
    const locks = (navigator as any).locks;
    if (locks?.request) {
      void locks.request("ziran-helper", () => new Promise<void>((done) => { release = done; r.follow(); }));
    } else r.follow();
    const t = setInterval(() => {
      const d = r.done.length - counted.current.done, o = r.othersFirst - counted.current.others;
      if (d || o) {
        counted.current = { done: r.done.length, others: r.othersFirst };
        setStats((s) => { const n = { ...s, done: s.done + d, othersFirst: s.othersFirst + o }; keepHelperStats(n); return n; });
      }
    }, 2_000);
    return () => { r.dispose(); (release as (() => void) | null)?.(); clearInterval(t); runnerRef.current = null; };
  }, [working, z, key, view, say]);

  // 169C: while your own node gives no reading, the opens, closes and rolls go through the
  // public node, by a second runner that does nothing else. It doesn't wait for the page's own
  // chain to load: a page opened while the node is out needs it as much. The balance last known
  // decides whether there's SOL for it.
  const known = balance ?? stats.lastBalance;
  const canPay = known === null || known >= EMPTY_LAMPORTS;
  useEffect(() => {
    const url = backupNode();
    if (!on || !key || !canPay || !url) return;
    let done = false, cancel = () => {};
    let release: (() => void) | null = null;
    const b = new ChoreBackup(
      () => viewRef.current?.snap?.readAt ?? null,
      async () => {
        const c = await backupChain(url);
        const r = new ChoreRunner(c.z, key, (s) => say(`${s} (public node)`), { view: c.view, basics: true });
        let n = 0, others = 0;
        const t = setInterval(() => {
          const d = r.done.length - n, o = r.othersFirst - others;
          if (!d && !o) return;
          n += d; others += o;
          setStats((s) => { const x = { ...s, done: s.done + d, othersFirst: s.othersFirst + o }; keepHelperStats(x); return x; });
        }, 2_000);
        r.follow();
        c.view.start();
        return { lastReading: () => c.view.snap?.readAt ?? null, stop: () => { r.dispose(); c.view.stop(); clearInterval(t); } };
      },
      setBackup,
    );
    const loop = () => { cancel = after(CHECK_MS, () => { void b.check(); if (!done) loop(); }); };
    // One tab in this browser at a time, as with the helper itself.
    const locks = (navigator as any).locks;
    if (locks?.request) void locks.request("ziran-helper-backup", () => (done ? undefined : new Promise<void>((r) => { release = r; loop(); })));
    else loop();
    return () => { done = true; cancel(); b.end(); (release as (() => void) | null)?.(); };
  }, [on, key, canPay, say]);

  // The quick health check (107I), from the shared view's readings: no reads of its own
  // (114F); worked out at most every 5 s.
  useEffect(() => {
    if (!z || !view) return;
    let last = 0, stop = false;
    const un = view.subscribe(() => {
      if (Date.now() - last < 5_000) return;
      last = Date.now();
      void limit(quickHealth(z, chainNow(), view.reader()), "the health check").then((h) => { if (!stop) setHealth(h); }).catch(() => undefined);
    });
    return () => { stop = true; un(); };
  }, [z, view]);

  const make = useCallback(() => {
    const k = makeHelperKey();
    setKey(k);
    if (!k) setMessage("This browser won't keep a helper key (private browsing?).");
    return k;
  }, []);

  const fund = useCallback(async (sol: number) => {
    if (!z || !wallet) throw new Error(PLAY_BUILD ? "Make a practice wallet first." : "Connect a wallet first.");
    const k = key ?? make();
    if (!k) throw new Error("This browser won't keep a helper key.");
    const lamports = Math.round(sol * LAMPORTS_PER_SOL);
    await z.sendAs(wallet, [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: k.publicKey, lamports })]);
    setMessage(`${sol} SOL put on the helper.`);
    refresh();
  }, [z, wallet, key, make, refresh]);

  const withdraw = useCallback(async (to: PublicKey) => {
    if (!z || !key) return;
    setOn(false);
    runnerRef.current?.stop();
    const b = await conn.getBalance(key.publicKey, "confirmed");
    // The fee: 5,000 lamports a signature, and the priority price (127A) on a compute limit set
    // small for a transfer - 1 lamport. Without the limit the price was asked on the default
    // 200,000 units (200 lamports), more than was held back, and the send was refused (142, found).
    const fee = 5_000 + 1;
    if (b <= fee) { setMessage("Nothing left to send back."); return; }
    try {
      await z.send([SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: to, lamports: b - fee })], [key], 1_000);
      setMessage(`${((b - fee) / LAMPORTS_PER_SOL).toFixed(6)} SOL sent back.`);
      setBalance(0);
      setStats((s) => { const n = { ...s, lastBalance: 0 }; keepHelperStats(n); return n; });
      refresh();
    } catch (e) {
      setMessage(`Not sent back: ${problemOf(e)}`);
    }
  }, [z, key, conn, setOn, refresh]);

  const forget = useCallback(() => {
    if (balance !== null && balance > 5_000) { setMessage("Send its SOL back first."); return; }
    removeHelperKey();
    setKey(null);
    setOnState(false);
    setStats(helperStats());
    setRecent([]);
  }, [balance]);

  return (
    <Ctx.Provider value={{ key, on, setOn, working, balance, stats, recent, make, fund, withdraw, forget, health, message, backup }}>
      {children}
    </Ctx.Provider>
  );
}
