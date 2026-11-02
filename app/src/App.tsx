// The Ziran Protocol app (step 6b-i): the twelve pages of design/ui, reading live from the results
// server, plus the results view (6a) as its own page. Since step 6b-ii-a a practice wallet
// (wallet.ts, practice chain only) can act: blessing so far. Whatever isn't built yet is
// shown switched off.

import { insecurePage } from "./site";
import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, signAndSend } from "./act";
import { SIGNATURE_FEE, addressOf, exchangeQuote, exchangeTransaction, maxSend, sendSolProblem, sendSolTransaction, unwrapTransaction } from "./tx";
import { DataProvider, useData, useWalletList } from "./data";
import { buildBadge, dayChange, ziranUsd } from "./derive";
import { post } from "./api";
import { amount, ago, pct, shortKey, units, usd, words } from "./format";
import { restOf } from "./rest";
import { Icon } from "./ui";
import { backupText, createPracticeWallet, removePracticeWallet, restorePracticeWallet } from "./wallet";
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
  const d = useData();
  const route = useRoute();
  const page = PAGES.find((p) => p.route === (route[0] ?? "")) ?? PAGES[0];
  const Page = page.page;
  useEffect(() => { document.title = page.route ? `Ziran Protocol · ${page.label}` : "Ziran Protocol"; }, [page]);
  return (
    <div className="app">
      <div className="look"><Nav current={page.route} label={page.label} /></div>
      {page.route === "results"
        ? <div className="results grow"><Page /></div>
        : <div className="look grow"><main className="wrap"><Page /></main></div>}
      <div className="look"><Foot /></div>
      {/* Outside the header: its blur would otherwise confine the sheet to the header's own box. */}
      {d.sheet && <div className="look"><WalletPicker close={() => d.openSheet(false)} /></div>}
    </div>
  );
}

function Nav({ current, label }: { current: string; label: string }) {
  const d = useData();
  const [menu, setMenu] = useState(false);
  useEffect(() => { setMenu(false); }, [current]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);
  const s = d.s;
  const badge = s ? buildBadge(s) : null;
  const rest = s && d.chapters ? restOf(s.current, d.chapters, s.protocol.windowOpen, s.protocol.nextWindowEarliestAt, d.now) : null;
  const price = s ? ziranUsd(s) : null;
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
            <span className="bt">Ziran Protocol</span><span className="bp">/</span><span className="bc">{label}</span><Icon name="chev" size={16} />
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
          {rest && <span className="pill rest" title={`Chapter ${rest.chapter} is complete. Mining rests until the meditation has passed.`}>Meditation</span>}
          <div className="health" title={health[1]}><i className={`dot ${health[0]}`} /><span>{health[1]}</span></div>
          <div className="price">
            <span className="l">ZIRAN</span>
            <span className="v num">{usd(price)}{change !== null && <> <span className={change >= 0 ? "up" : "down"}>{change >= 0 ? "+" : ""}{pct(change)}</span></>}</span>
          </div>
          <button className={d.watched ? "btn btn-g wbtn" : "btn btn-p wbtn"} onClick={() => d.openSheet(true)}>
            <Icon name={d.watched && !d.isOwn ? "eye" : "wallet"} size={16} />
            {d.isOwn ? <><span className="ptag">{d.signing === "wallet" ? "Devnet" : "Practice"}</span> <span className="num wl2">{shortKey(d.watched!)}</span></>
              : d.watched ? <><span className="wl2">Watching</span> <span className="num">{shortKey(d.watched)}</span></>
              : d.signing === "wallet" ? "Connect a wallet" : d.practice?.practice ? "Wallet" : "Watch a wallet"}
          </button>
        </div>
      </div>

    </header>
  );
}

/** Sending SOL from the page's own wallet (10Y): the address and amount, then its confirmation. */
function SendBox({ onSend, cancel }: { onSend: (to: string, lamports: bigint) => void; cancel: () => void }) {
  const d = useData();
  const [to, setTo] = useState("");
  const [much, setMuch] = useState("");
  const held = d.ownWallet ? BigInt(d.ownWallet.sol) : BigInt(0);
  // The amount typed, in lamports (9 decimal places at most), or null.
  const lamports = /^\d*\.?\d{0,9}$/.test(much.trim()) && much.trim() !== "" && much.trim() !== "." ? BigInt(Math.round(Number(much) * 1e9)) : null;
  const sendWhy = !d.own ? null : !to.trim() || lamports === null ? "" : sendSolProblem(new PublicKey(d.own), addressOf(to), lamports, held);
  return (
    <form className="col" style={{ gap: 10 }} onSubmit={(e) => { e.preventDefault(); if (sendWhy === null && lamports !== null) onSend(addressOf(to)!.toBase58(), lamports); }}>
      <span className="sec">Send SOL from this wallet</span>
      <input className="txt num" placeholder="The address to send to" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Address to send SOL to" autoFocus />
      <div style={{ display: "flex", gap: 10 }}>
        <input className="txt num" inputMode="decimal" placeholder="SOL" value={much} onChange={(e) => setMuch(e.target.value)} aria-label="SOL to send" style={{ flex: 1, minWidth: 0 }} />
        <button type="button" className="btn btn-g sm" onClick={() => setMuch(String(Number(maxSend(held)) / 1e9))}>Everything</button>
      </div>
      {sendWhy ? <span className="small down" role="alert">{sendWhy}</span> : <span className="small muted">Check the address against where it came from: a send can't be undone.</span>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="btn btn-p sm" disabled={sendWhy !== null || lamports === null}>Review the send</button>
        <button type="button" className="btn btn-g sm" onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}

/** 51B-51E: the browser's own wallet, on devnet: pick one of the wallets this browser has
 *  (any that follows the Wallet Standard - Phantom, Solflare, Backpack...), see what it
 *  holds, get devnet SOL from a public faucet (55A: QuickNode's), send SOL, disconnect. */
function RealWalletPanel({ onSend }: { onSend: (to: string, lamports: bigint) => void }) {
  const d = useData();
  const r = d.real;
  const [busy, setBusy] = useState<string | null>(null);
  const [said, say] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const sol = d.ownWallet ? units(d.ownWallet.sol, 9) : null;
  const held = d.ownWallet ? BigInt(d.ownWallet.sol) : BigInt(0);
  const pick = async (name: string) => {
    const w = r.wallets.find((x) => x.name === name);
    if (!w) return;
    setBusy(name); say(null);
    try {
      await r.connect(w);
      d.watch(null);
    } catch (e: any) {
      const m = String(e?.message ?? e);
      say({ ok: false, text: /reject|declin|denied|cancel/i.test(m) ? `You declined in ${name}.` : m.startsWith(`${name} didn't answer`) ? m : `${name} didn't connect: ${m}` });
    }
    setBusy(null);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(d.own!); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the address is shown to copy by hand */ }
  };
  return (
    <div className="pw">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span className="sec" style={{ whiteSpace: "nowrap" }}>Your wallet</span><span className="ptag">Devnet</span>
      </div>
      {!r.address && insecurePage(location.protocol, location.hostname) && (
        <p className="small" style={{ color: "var(--warn, #c98a2b)" }}>
          Wallets only connect on a secure page. This page's address starts with http:// - open the site's https:// address instead.
        </p>
      )}
      {!r.address ? (
        r.wallets.length === 0 ? (
          <p className="small ink2">
            No Solana wallet found in this browser. Install one - <a className="cy" href="https://phantom.com" target="_blank" rel="noreferrer">Phantom</a>,{" "}
            <a className="cy" href="https://solflare.com" target="_blank" rel="noreferrer">Solflare</a> or{" "}
            <a className="cy" href="https://backpack.app" target="_blank" rel="noreferrer">Backpack</a> - then reload this page. On a phone, open this page in the wallet app's own browser.
          </p>
        ) : (
          <>
            <p className="small ink2">Your wallet keeps its key; this page never sees it. Each transaction opens your wallet, and only goes out when you approve it there.</p>
            <div className="wlist">
              {r.wallets.map((w) => (
                <button key={w.name} className="wl" onClick={() => pick(w.name)} disabled={!!busy}>
                  <span style={{ display: "flex", alignItems: "center", gap: 10 }}>{w.icon && <img src={w.icon} alt="" width={22} height={22} />}{w.name}</span>
                  <span className="ink2 small">{busy === w.name ? "Waiting for the wallet…" : "Connect"}</span>
                </button>
              ))}
            </div>
          </>
        )
      ) : (
        <>
          <div className="num pwa" title="Your wallet's address">{r.address}</div>
          <div className="small ink2">
            {r.wallet?.name} · {sol === null ? "Reading its balance…" : <><span className="num">{amount(sol)}</span> SOL · <span className="num">{amount(units(d.ownWallet!.ziran, 9))}</span> ZIRAN · {d.ownWallet!.blessing ? "blessed" : "not blessed"}</>}
          </div>
          {sending ? <SendBox onSend={onSend} cancel={() => setSending(false)} /> : (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {d.practice?.faucetUrl && <a className="btn btn-p sm" href={d.practice.faucetUrl} target="_blank" rel="noreferrer" onClick={copy}>Get devnet SOL</a>}
              <button className="btn btn-g sm" onClick={copy}>{copied ? "Address copied" : "Copy address"}</button>
              {d.practice?.actions.includes("send SOL") && d.isOwn && <button className="btn btn-g sm" onClick={() => { say(null); setSending(true); }} disabled={held === BigInt(0)}>Send SOL</button>}
              <button className="btn btn-g sm" onClick={() => { void r.disconnect(); say({ ok: true, text: "Disconnected." }); }}>Disconnect</button>
            </div>
          )}
          {d.practice?.faucetUrl && !sending && (
            <p className="small muted">
              Devnet SOL is free test money from QuickNode's faucet (no account needed; one claim every 12 hours): "Get devnet SOL" copies your address and opens it - paste the address there and ask for SOL.
              About 0.5 SOL covers blessing, a few boosts, swaps and votes.
              Make sure your wallet is set to devnet (a "devnet" or "testnet mode" choice in its settings), so what it shows matches this page.
            </p>
          )}
          {!d.isOwn && <button className="btn btn-p" onClick={() => d.watch(null)}>Switch back to your wallet</button>}
        </>
      )}
      {said && <div className={said.ok ? "small ink2" : "small down"} role="status">{said.text}</div>}
    </div>
  );
}

/** This browser's practice wallet: make one, get practice SOL, back it up, restore it,
 *  remove it. Shown on a practice chain only. */
/** 75G/75H: what the wallet sheet converts - its wrapped SOL to SOL, or USDC for SOL. */
type Convert = { kind: "unwrap"; lamports: bigint } | NonNullable<ReturnType<typeof exchangeQuote>>;

function PracticeWallet({ onSend, onConvert }: { onSend: (to: string, lamports: bigint) => void; onConvert: (c: Convert) => void }) {
  const d = useData();
  // 75F-75H: an operator's pay arrives as wrapped SOL and USDC; shown here, with a way to
  // turn the wrapped SOL into plain SOL and to exchange the USDC for SOL.
  const wrapped = d.ownWallet ? BigInt(d.ownWallet.wrappedSol ?? "0") : BigInt(0);
  const usdcHeld = d.ownWallet ? BigInt(d.ownWallet.usdc ?? "0") : BigInt(0);
  const canUnwrap = !!d.practice?.actions.includes("unwrap SOL");
  const canExchange = !!d.practice?.actions.includes("exchange USDC for SOL");
  const quote = d.s ? exchangeQuote(d.s.pools, d.s.feeBps, usdcHeld) : null;
  const [sending, setSending] = useState(false);
  const canSend = !!d.practice?.actions.includes("send SOL");
  const held = d.ownWallet ? BigInt(d.ownWallet.sol) : BigInt(0);
  const [busy, setBusy] = useState(false);
  const [said, say] = useState<{ ok: boolean; text: string } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [text, setText] = useState("");
  const [removing, setRemoving] = useState(false);
  const cap = d.practice ? units(d.practice.faucet.capLamports, 9) : 5;
  const per = d.practice ? units(d.practice.faucet.lamports, 9) : 1;
  const sol = d.ownWallet ? units(d.ownWallet.sol, 9) : null;
  const create = () => {
    const a = createPracticeWallet();
    if (!a) return say({ ok: false, text: "This browser won't store a wallet (private browsing?)." });
    d.ownChanged(); d.watch(null);
    say({ ok: true, text: "Practice wallet created. Back it up if you want to keep it." });
  };
  const restore = (t: string) => {
    const a = restorePracticeWallet(t);
    if (!a) return say({ ok: false, text: "That isn't a wallet backup: it should be the backup file's contents, a list of 64 numbers." });
    d.ownChanged(); d.watch(null); setRestoring(false); setText("");
    say({ ok: true, text: `Restored ${shortKey(a)}.` });
  };
  const getSol = async () => {
    setBusy(true); say(null);
    try {
      await post("/api/practice-sol", { address: d.own });
      d.refresh();
      say({ ok: true, text: `${amount(per)} practice SOL is on its way.` });
    } catch (e: any) {
      say({ ok: false, text: String(e?.message ?? e) });
    }
    setBusy(false);
  };
  const backup = () => {
    const t = backupText();
    if (!t) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([t], { type: "application/json" }));
    a.download = `ziran-practice-wallet-${d.own!.slice(0, 6)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    say({ ok: true, text: "Backup saved to your downloads. Anyone with that file can use this practice wallet." });
  };
  const restoreBox = (
    <form className="col" style={{ gap: 10 }} onSubmit={(e) => { e.preventDefault(); restore(text); }}>
      <textarea className="txt num" rows={3} placeholder="Paste the backup file's contents, or choose the file" value={text} onChange={(e) => setText(e.target.value)} aria-label="Wallet backup" />
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <button className="btn btn-p sm" disabled={!text.trim()}>Restore</button>
        <label className="btn btn-g sm">Choose the file
          <input type="file" accept=".json,application/json" style={{ display: "none" }} onChange={async (e) => { const f = e.target.files?.[0]; if (f) restore(await f.text()); }} />
        </label>
        <button type="button" className="btn btn-g sm" onClick={() => setRestoring(false)}>Cancel</button>
      </div>
      {d.own && <span className="small muted">Restoring replaces the practice wallet in this browser.</span>}
    </form>
  );
  return (
    <div className="pw">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span className="sec" style={{ whiteSpace: "nowrap" }}>Your practice wallet</span><span className="ptag">Practice chain only</span>
      </div>
      {!d.own ? (
        <>
          <p className="small ink2">A wallet for this practice chain, kept in this browser. Its SOL and ZIRAN are play money. It lets you receive a blessing here as a real wallet will later.</p>
          {restoring ? restoreBox : (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button className="btn btn-p" onClick={create}><Icon name="plus" size={16} />Create a practice wallet</button>
              <button className="btn btn-g" onClick={() => setRestoring(true)}>Restore from a backup</button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="num pwa" title="Your practice wallet's address">{d.own}</div>
          <div className="small ink2">
            {sol === null ? "Reading its balance…" : <><span className="num">{amount(sol)}</span> SOL · <span className="num">{amount(units(d.ownWallet!.ziran, 9))}</span> ZIRAN · {d.ownWallet!.blessing ? "blessed" : "not blessed"}</>}
          </div>
          {d.isOwn && (wrapped > BigInt(0) || usdcHeld > BigInt(0)) && (
            <div className="rows">
              {wrapped > BigInt(0) && (
                <div className="row"><span className="k">Wrapped SOL <span className="muted">· SOL held as a token, as operator pay arrives</span></span>
                  <span className="num">{amount(units(d.ownWallet!.wrappedSol, 9))}{canUnwrap && <> <button className="btn btn-g sm" onClick={() => onConvert({ kind: "unwrap", lamports: wrapped })}>Unwrap</button></>}</span></div>
              )}
              {usdcHeld > BigInt(0) && (
                <div className="row"><span className="k">USDC</span>
                  <span className="num">{amount(units(d.ownWallet!.usdc, 6))}{canExchange && <> <button className="btn btn-g sm" disabled={!quote} title={quote ? undefined : "The pools aren't open yet"} onClick={() => quote && onConvert(quote)}>Exchange for SOL</button></>}</span></div>
              )}
            </div>
          )}
          {restoring ? restoreBox : sending ? <SendBox onSend={onSend} cancel={() => setSending(false)} /> : (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button className="btn btn-p sm" onClick={getSol} disabled={busy || (sol !== null && sol >= cap)} title={sol !== null && sol >= cap ? `Not while the wallet holds ${cap} SOL or more` : undefined}>
                {busy ? "Asking the faucet…" : `Get ${amount(per)} practice SOL`}
              </button>
              {canSend && d.isOwn && <button className="btn btn-g sm" onClick={() => { say(null); setSending(true); }} disabled={held === BigInt(0)}>Send SOL</button>}
              <button className="btn btn-g sm" onClick={backup}>Back up</button>
              <button className="btn btn-g sm" onClick={() => setRestoring(true)}>Restore</button>
              {removing
                ? <><button className="btn btn-g sm warn" onClick={() => { removePracticeWallet(); d.ownChanged(); setRemoving(false); say({ ok: true, text: "Removed from this browser." }); }}>Yes, remove it</button>
                  <button className="btn btn-g sm" onClick={() => setRemoving(false)}>Keep it</button></>
                : <button className="btn btn-g sm" onClick={() => setRemoving(true)}>Remove</button>}
            </div>
          )}
          {removing && <span className="small muted">Without a backup, a removed wallet and whatever it holds can't be reached again.</span>}
          {!d.isOwn && <button className="btn btn-p" onClick={() => d.watch(null)}>Switch back to your practice wallet</button>}
        </>
      )}
      {said && <div className={said.ok ? "small ink2" : "small down"} role="status">{said.text}</div>}
    </div>
  );
}

/** The wallet sheet: this browser's practice wallet (practice chain only), and picking a
 *  wallet to watch - paste an address, or choose one (a simulation's users during a run,
 *  otherwise the blessed wallets). Watching only reads; it can't do anything. */
export function WalletPicker({ close }: { close: () => void }) {
  const d = useData();
  const list = useWalletList(true);
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("all");
  const valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text.trim());
  const pick = (a: string | null) => { d.watch(a); close(); };
  const practice = !!d.practice?.practice;
  const real = d.signing === "wallet";
  const [send, setSend] = useState<{ to: string; lamports: bigint } | null>(null);
  const [convert, setConvert] = useState<Convert | null>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !send) close(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [close, send]);
  const all = list.data?.wallets ?? [];
  // The send's own confirmation takes the sheet's place while it is open.
  if (send && d.own) {
    const sol = (n: bigint) => `${amount(Number(n) / 1e9)} SOL`;
    return (
      <Confirm
        title="Send SOL"
        leaves={[["SOL sent", sol(send.lamports)], ["Transaction fee", sol(BigInt(SIGNATURE_FEE))]]}
        arrivesHead="Arrives at"
        arrives={[[send.to, sol(send.lamports)]]}
        note="A send can't be undone. Check every character of the address."
        done="Sent."
        run={() => signAndSend((info) => sendSolTransaction(new PublicKey(d.own!), new PublicKey(send.to), send.lamports, info.blockhash))}
        close={() => setSend(null)}
      />
    );
  }
  // 75G/75H: the conversion's own confirmation takes the sheet's place too.
  if (convert && d.own) {
    const sol = (n: bigint) => `${amount(Number(n) / 1e9)} SOL`;
    const own = new PublicKey(d.own);
    if (convert.kind === "unwrap") {
      return (
        <Confirm
          title="Unwrap SOL"
          leaves={[["Wrapped SOL", sol(convert.lamports)], ["Transaction fee", sol(BigInt(SIGNATURE_FEE))]]}
          arrivesHead="Arrives in this wallet"
          arrives={[["As plain SOL", `${sol(convert.lamports)}, plus the wrapped-SOL account's own deposit (about 0.002 SOL)`]]}
          note="Operator pay keeps arriving as wrapped SOL: the account is opened again with the next payout."
          done="Unwrapped."
          run={() => signAndSend((info) => unwrapTransaction(own, info.blockhash))}
          close={() => setConvert(null)}
        />
      );
    }
    return (
      <Confirm
        title="Exchange USDC for SOL"
        leaves={[["USDC", amount(Number(convert.usdc) / 1e6)], ["Transaction fee", sol(BigInt(SIGNATURE_FEE))]]}
        arrivesHead="Arrives in this wallet"
        arrives={[["SOL, about", sol(convert.outSol)], ["SOL, at least", sol(convert.minSol)]]}
        note={`Through the protocol's own pools: the USDC buys ZIRAN in ZIRAN/USDC, and that ZIRAN is sold for SOL in ZIRAN/SOL, in one transaction - both pools' swap fees apply, and either price moving more than 1% stops it with nothing done. Any ZIRAN the first swap gives beyond its 1% margin stays in this wallet.`}
        done="Exchanged."
        run={() => signAndSend((info) => {
          if (!info.usdcMint) throw new Error("This chain has no USDC yet.");
          return exchangeTransaction(info.programs, own, new PublicKey(info.usdcMint), convert.usdc, convert.minZiran, convert.minSol, info.blockhash);
        })}
        close={() => setConvert(null)}
      />
    );
  }
  const types = [...new Set(all.map((w) => w.type))];
  const shown = all.filter((w) => filter === "all" || w.type === filter);
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet" role="dialog" aria-label="Wallet">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ fontSize: 20, fontWeight: 500 }}>{practice || real ? "Wallet" : "Watch a wallet"}</h2>
          <button className="btn btn-g sm" onClick={close} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>
        {practice && <PracticeWallet onSend={(to, lamports) => setSend({ to, lamports })} onConvert={setConvert} />}
        {real && <RealWalletPanel onSend={(to, lamports) => setSend({ to, lamports })} />}
        {(practice || real) && <span className="sec">Watch another wallet</span>}
        <p className="small ink2">
          The pages show a watched wallet's blessing, attempts, rewards and balances. Watching only reads the chain: nothing can be sent or
          signed for a watched wallet.
        </p>
        <form style={{ display: "flex", gap: 10 }} onSubmit={(e) => { e.preventDefault(); if (valid) pick(text.trim()); }}>
          <input className="txt num" placeholder="A Solana wallet address" value={text} onChange={(e) => setText(e.target.value)} aria-label="Wallet address" autoFocus={!practice && !real} />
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
                  <span>{w.address === d.own ? `Your ${d.ownWord}` : words(w.label)}{!w.blessed && <span className="muted small"> · not blessed</span>}</span>
                  <span className="num ink2">{shortKey(w.address)}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {list.data && all.length === 0 && <p className="empty">No blessed wallets yet. Paste any address above.</p>}
        {d.watched && !d.isOwn && <button className="btn btn-g" onClick={() => pick(null)}>Stop watching {shortKey(d.watched)}</button>}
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
        <span>Ziran Protocol{s ? ` · ${words(s.protocol.phase)}` : ""}{s && s.protocol.phase === "genesis" && cur ? ` · chapter ${cur.chapter} of 81` : ""}</span>
        <span>No team. No pre-mine. The code is the treasury's only key.</span>
      </div>
    </footer>
  );
}
