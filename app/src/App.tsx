// The TAO app (step 6b-i): the twelve pages of design/ui, reading live from the results
// server, plus the results view (6a) as its own page. Read-only: nothing here signs a
// transaction. Whatever needs a signing wallet is shown switched off until step 6b-ii.

import { useEffect, useState } from "react";
import { DataProvider, useData, useWalletList } from "./data";
import { buildBadge, dayChange, taoUsd } from "./derive";
import { ago, pct, shortKey, usd, words } from "./format";
import { Icon } from "./ui";
import Home from "./pages/Home";
import Swap from "./pages/Swap";
import Liquidity from "./pages/Liquidity";
import Mining from "./pages/Mining";
import Personal from "./pages/Personal";
import Community from "./pages/Community";
import Chapters from "./pages/Chapters";
import Treasury from "./pages/Treasury";
import AssetBacking from "./pages/AssetBacking";
import Keepers from "./pages/Keepers";
import Governance from "./pages/Governance";
import HowTo from "./pages/HowTo";
import Results from "./pages/Results";

const PAGES: { route: string; label: string; icon: string; sep?: boolean; page: () => JSX.Element }[] = [
  { route: "", label: "Home", icon: "home", page: Home },
  { route: "swap", label: "Swap", icon: "swap", page: Swap },
  { route: "liquidity", label: "Liquidity", icon: "drop", sep: true, page: Liquidity },
  { route: "mining", label: "Mining", icon: "mine", page: Mining },
  { route: "personal", label: "Personal Stats", icon: "user", page: Personal },
  { route: "community", label: "Community Stats", icon: "users", sep: true, page: Community },
  { route: "chapters", label: "Chapters", icon: "book", page: Chapters },
  { route: "treasury", label: "Treasury", icon: "vault", page: Treasury },
  { route: "backing", label: "Asset Backing", icon: "shield", sep: true, page: AssetBacking },
  { route: "keepers", label: "Keepers", icon: "server", page: Keepers },
  { route: "governance", label: "Governance", icon: "vote", page: Governance },
  { route: "how", label: "How To", icon: "info", sep: true, page: HowTo },
  { route: "results", label: "Results", icon: "chart", page: Results },
];

/** The page in the address bar: #/mining, #/mining/blessing ... */
function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [r, set] = useState(read);
  useEffect(() => {
    const on = () => { set(read()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return r;
}

export default function App() {
  return <DataProvider><Shell /></DataProvider>;
}

function Shell() {
  const route = useRoute();
  const page = PAGES.find((p) => p.route === (route[0] ?? "")) ?? PAGES[0];
  const Page = page.page;
  useEffect(() => { document.title = page.route ? `TAO Protocol · ${page.label}` : "TAO Protocol"; }, [page]);
  return (
    <div className="app">
      <div className="look"><Nav current={page.route} label={page.label} /></div>
      {page.route === "results"
        ? <div className="results grow"><Page /></div>
        : <div className="look grow"><main className="wrap"><Page /></main></div>}
      <div className="look"><Foot /></div>
    </div>
  );
}

function Nav({ current, label }: { current: string; label: string }) {
  const d = useData();
  const [menu, setMenu] = useState(false);
  const [picker, setPicker] = useState(false);
  useEffect(() => { setMenu(false); }, [current]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);
  const s = d.s;
  const badge = s ? buildBadge(s) : null;
  const price = s ? taoUsd(s) : null;
  const change = dayChange(d.hist, d.app, d.now);
  // One word on the protocol's state, with a colored dot - never the color alone.
  const watchers = s?.keepers.filter((k) => k.watcher) ?? [];
  const health: [string, string] = d.link === "down" ? ["b", "No connection"] : d.link === "connecting" ? ["n", "Connecting"]
    : d.link === "stale" ? ["w", `Last update ${ago(Math.round((Date.now() - d.lastAt) / 1000))}`]
    : s!.protocol.woundDown ? ["b", "Wound down"] : s!.protocol.paused ? ["b", "Paused"]
    : watchers.some((k) => !k.watcher!.ok) ? ["w", "A watcher sees a problem"] : s!.protocol.pauseSignals > 0 ? ["w", "Pause signalled"]
    : s!.protocol.phase === "preGenesis" ? ["n", "Before Genesis"] : ["", "Protocol healthy"];
  return (
    <header className="nav">
      <div className="nav-in">
        <div className="brandw">
          <button className="brand" onClick={() => setMenu((m) => !m)} aria-label="Open the page menu" aria-expanded={menu}>
            <img src="/brand/dao_logo_transparent_128x128.png" alt="" width={34} height={34} />
            <span className="bt">TAO Protocol</span><span className="bp">/</span><span className="bc">{label}</span><Icon name="chev" size={16} />
          </button>
          {menu && (
            <nav className="menu" aria-label="Pages">
              {PAGES.map((p) => (
                <span key={p.route} style={{ display: "contents" }}>
                  <a className={p.route === current ? "mi on" : "mi"} href={`#/${p.route}`} onClick={() => setMenu(false)}><Icon name={p.icon} /><span>{p.label}</span></a>
                  {p.sep && <div className="msep" />}
                </span>
              ))}
            </nav>
          )}
        </div>
        <div className="nav-r">
          {badge && <span className="pill">{badge}</span>}
          <div className="health" title={health[1]}><i className={`dot ${health[0]}`} /><span>{health[1]}</span></div>
          <div className="price">
            <span className="l">TAO</span>
            <span className="v num">{usd(price)}{change !== null && <> <span className={change >= 0 ? "up" : "down"}>{change >= 0 ? "+" : ""}{pct(change)}</span></>}</span>
          </div>
          <button className={d.watched ? "btn btn-g wbtn" : "btn btn-p wbtn"} onClick={() => setPicker(true)}>
            <Icon name={d.watched ? "eye" : "wallet"} size={16} />
            {d.watched ? <><span className="wl2">Watching</span> <span className="num">{shortKey(d.watched)}</span></> : "Watch a wallet"}
          </button>
        </div>
      </div>
      {picker && <WalletPicker close={() => setPicker(false)} />}
    </header>
  );
}

/** Pick a wallet to watch: paste an address, or choose one (a simulation's users during a
 *  run, otherwise the blessed wallets). Watching only reads; it can't do anything. */
export function WalletPicker({ close }: { close: () => void }) {
  const d = useData();
  const list = useWalletList(true);
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("all");
  const valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text.trim());
  const pick = (a: string | null) => { d.watch(a); close(); };
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [close]);
  const all = list.data?.wallets ?? [];
  const types = [...new Set(all.map((w) => w.type))];
  const shown = all.filter((w) => filter === "all" || w.type === filter);
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet" role="dialog" aria-label="Watch a wallet">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ fontSize: 20, fontWeight: 500 }}>Watch a wallet</h2>
          <button className="btn btn-g sm" onClick={close} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>
        <p className="small ink2">
          The pages show this wallet's blessing, attempts, rewards and balances. Watching only reads the chain: nothing can be sent or
          signed from here. Connecting a wallet of your own comes in the next step.
        </p>
        <form style={{ display: "flex", gap: 10 }} onSubmit={(e) => { e.preventDefault(); if (valid) pick(text.trim()); }}>
          <input className="txt num" placeholder="A Solana wallet address" value={text} onChange={(e) => setText(e.target.value)} aria-label="Wallet address" autoFocus />
          <button className="btn btn-p" disabled={!valid}>Watch</button>
        </form>
        {all.length > 0 && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <span className="sec">{list.data!.source === "simulation" ? "This simulation's users" : "Blessed wallets"} · <span className="num">{all.length}</span></span>
              {types.length > 1 && (
                <select className="txt" style={{ width: "auto", minHeight: 36 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="User type">
                  <option value="all">All types</option>
                  {types.map((t) => <option key={t} value={t}>{words(t)}</option>)}
                </select>
              )}
            </div>
            <div className="wlist">
              {shown.slice(0, 300).map((w) => (
                <button key={w.address} className={w.address === d.watched ? "wl on" : "wl"} onClick={() => pick(w.address)}>
                  <span>{words(w.label)}{!w.blessed && <span className="muted small"> · not blessed</span>}</span>
                  <span className="num ink2">{shortKey(w.address)}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {list.data && all.length === 0 && <p className="empty">No blessed wallets yet. Paste any address above.</p>}
        {d.watched && <button className="btn btn-g" onClick={() => pick(null)}>Stop watching {shortKey(d.watched)}</button>}
      </div>
    </div>
  );
}

function Foot() {
  const { s, chapters } = useData();
  const cur = chapters?.find((c) => c.revealed < c.length);
  return (
    <footer className="foot">
      <div className="wrap">
        <span>TAO Protocol{s ? ` · ${words(s.protocol.phase)}` : ""}{s && s.protocol.phase === "genesis" && cur ? ` · chapter ${cur.chapter} of 81` : ""}</span>
        <span>No team. No pre-mine. The code is the treasury's only key.</span>
      </div>
    </footer>
  );
}
