// The Ziran site (89A): mint NFTs, mine with them, watch the Tao Te Ching revealed.
// On the play chain a practice wallet in the browser signs everything (89F).
import { nodeOutWords } from "./words";
import { DISCORD_URL } from "./links";
import { MiningKeyProvider } from "./miningkey";
import { NodeSetup } from "./nodesetup";
import { useEffect, useState } from "react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { ActivityProvider, useActivity } from "./activity";
import { HelpingProvider, useHelping } from "./helping";
import { ChainProvider, problemOf, rpcUrl, useChain } from "./chain";
import { TEST_CHAIN_REFUSED, practiceWalletAllowed, shownRpc } from "./build";
import { approvals, realName, useRealWallet } from "./realwallet";
import { browserStore } from "./proofstore";
import { alertTitle, alertsFor, chime, notifyOn, soundOn } from "./approvalalert";
import { PLAY_BUILD, WALLET_CHAIN } from "./buildenv";
import { amount, shortKey } from "./format";
import { Icon } from "./ui";
import { backupText, practiceKeypair, removePracticeWallet, restorePracticeWallet } from "./wallet";
import Home from "./pages/Home";
import Mint from "./pages/Mint";
import Mine from "./pages/Mine";
import Nfts from "./pages/Nfts";
import You from "./pages/You";
import Community from "./pages/Community";
import Chapters from "./pages/Chapters";
import How from "./pages/How";
import Char from "./pages/Char";

const PAGES: { route: string; label: string; icon: string; sep?: boolean; hidden?: boolean; page: () => JSX.Element | null }[] = [
  { route: "", label: "Home", icon: "home", page: Home },
  { route: "mint", label: "Mint", icon: "gift", page: Mint },
  { route: "mine", label: "Mine", icon: "mine", page: Mine },
  { route: "nfts", label: "My NFTs", icon: "user", page: Nfts },
  { route: "you", label: "You", icon: "chart", sep: true, page: You },
  { route: "community", label: "Community", icon: "chart", page: Community },
  { route: "chapters", label: "Chapters", icon: "book", page: Chapters },
  { route: "how", label: "How it works", icon: "info", page: How },
  // Each character's own page (109E), opened from the characters themselves, not the menu.
  { route: "char", label: "Character", icon: "book", hidden: true, page: Char },
];

function useRoute(): string {
  // #/supply grew into #/community (103F): old links still land there.
  const read = () => { const r = window.location.hash.replace(/^#\/?/, "").split("/")[0] ?? ""; return r === "supply" ? "community" : r; };
  const [r, set] = useState(read);
  useEffect(() => {
    const on = () => { set(read()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return r;
}

export default function App() {
  return (
    <ChainProvider>
      <HelpingProvider>
        <MiningKeyProvider>
          <ActivityProvider>
            <Shell />
          </ActivityProvider>
        </MiningKeyProvider>
      </HelpingProvider>
    </ChainProvider>
  );
}

function Shell() {
  const route = useRoute();
  const page = PAGES.find((p) => p.route === route) ?? PAGES[0];
  const Page = page.page;
  const { z, problem } = useChain();
  const [sheet, setSheet] = useState(false);
  useEffect(() => { document.title = page.route ? `Ziran Protocol · ${page.label}` : "Ziran Protocol"; }, [page]);
  return (
    <div className="app">
      <div className="look"><Nav current={page.route} label={page.label} openWallet={() => setSheet(true)} /></div>
      <div className="look grow">
        <main className="wrap">
          <ApprovalWaiting />
          <NodeOut />
          {z ? <Page /> : <Waiting problem={problem} />}
        </main>
      </div>
      <div className="look"><Foot /></div>
      {sheet && <div className="look"><WalletSheet close={() => setSheet(false)} /></div>}
    </div>
  );
}

function Waiting({ problem }: { problem: string | null }) {
  return (
    <div className="page" style={{ alignItems: "center", textAlign: "center", paddingTop: 120 }}>
      <img src="/brand/dao_logo_transparent_128x128.png" width={72} height={72} alt="" style={{ filter: "drop-shadow(0 0 12px rgba(127,227,255,.5))" }} />
      <p className="muted">{problem ?? "Reading the chain…"}</p>
      {problem && PLAY_BUILD && <p className="small muted">The play chain runs on the tower: <span className="num">deploy/play.sh start</span>. This page keeps trying.</p>}
      {problem && !PLAY_BUILD && problem !== TEST_CHAIN_REFUSED && <p className="small muted">This page keeps trying.</p>}
    </div>
  );
}

function Nav({ current, label, openWallet }: { current: string; label: string; openWallet: () => void }) {
  const [open, setOpen] = useState(false);
  const { wallet, sol, clock, z } = useChain();
  const act = useActivity();
  const hp = useHelping();
  // 107I: the protocol's chores late or stuck - amber, linking to the Health card.
  const late = hp.health && hp.health.level !== "good";
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".brandw")) setOpen(false); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open]);
  const status = !clock ? null
    : clock.kind === "window" ? `Window ${clock.window + 1}`
    : clock.kind === "meditation" ? "Meditation"
    : clock.kind === "countdown" ? "Countdown" : "Complete";
  return (
    <header className="nav">
      <div className="nav-in">
        <div className="brandw">
          <button className="brand" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
            <img src="/brand/dao_logo_transparent_64x64.png" alt="" />
            <span className="bt">Ziran</span><span className="bp">/</span><span className="bc">{label}</span>
            <Icon name="chev" size={16} />
          </button>
          {open && (
            <nav className="menu" role="menu">
              {PAGES.filter((p) => !p.hidden).map((p) => (
                <span key={p.route} style={{ display: "contents" }}>
                  <a role="menuitem" className={p.route === current ? "mi on" : "mi"} href={`#/${p.route}`} onClick={() => setOpen(false)}>
                    <Icon name={p.icon} size={17} />{p.label}
                  </a>
                  {p.sep && <div className="msep" />}
                </span>
              ))}
            </nav>
          )}
        </div>
        <div className="nav-r">
          {z?.testBuild && <span className="pill">Play chain</span>}
          {status && (late
            ? <a className="health" href="#/community" onClick={() => setTimeout(() => document.getElementById("health")?.scrollIntoView({ behavior: "smooth" }), 300)} title="Some of the protocol's chores are late: see Health" style={{ color: "var(--warn)" }}><span className="dot w" /><span>{status} · {hp.health!.level === "stuck" ? "stuck" : "late"}</span></a>
            : <span className="health"><span className={act.mining || act.ticketing || hp.working ? "dot" : "dot n"} /><span>{status}{act.mining ? " · mining" : ""}{act.ticketing ? " · tickets" : ""}{hp.working ? " · helping" : ""}</span></span>)}
          <button className="btn btn-g" onClick={openWallet} style={{ minHeight: 40 }}>
            <Icon name="user" size={16} />
            {wallet ? (
              // Which wallet, plainly (126M, 132C): its name and short address beside the SOL -
              // on a phone the address and SOL only.
              <span className="num">
                {wallet.kind === "wallet" && realName() && <span className="wname">{realName()} · </span>}
                {sol === null ? shortKey(wallet.publicKey.toBase58()) : <><span className="waddr">{shortKey(wallet.publicKey.toBase58())} · </span>{amount(sol)} SOL</>}
              </span>
            ) : "Wallet"}
          </button>
        </div>
      </div>
    </header>
  );
}

function WalletSheet({ close }: { close: () => void }) {
  const { wallet, makeWallet, setWallet, sol, ziran, conn, refresh } = useChain();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [restore, setRestore] = useState("");
  const [showKey, setShowKey] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [close]);
  const airdrop = async () => {
    if (!wallet) return;
    setBusy(true); setMsg(null);
    try {
      const sig = await conn.requestAirdrop(wallet.publicKey, 5 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
      setMsg("5 practice SOL arrived.");
      refresh();
    } catch (e) {
      setMsg(`No practice SOL: ${problemOf(e)}`);
    } finally { setBusy(false); }
  };
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); setMsg(`${what} copied.`); } catch { setMsg(`Select and copy the ${what.toLowerCase()} by hand.`); }
  };
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="wallet-h">
        <div className="ch" style={{ marginBottom: 0 }}>
          <h3 id="wallet-h">{PLAY_BUILD ? "Practice wallet" : "Wallet"}</h3>
          <button className="btn btn-g" onClick={close} aria-label="Close" style={{ minHeight: 36, padding: "0 10px" }}><Icon name="x" size={16} /></button>
        </div>
        {!practiceWalletAllowed(PLAY_BUILD) ? (
          <>
            <RealWalletPanel />
            {/* Your own node (136B), below the wallet. */}
            <div style={{ marginTop: 16 }}><NodeSetup /></div>
          </>
        ) : !wallet ? (
          <>
            <p className="muted small">A wallet kept in this browser, for the play chain only. Its SOL and ZIRAN are play money. Real wallets (Phantom, Backpack, Solflare) come with devnet.</p>
            <button className="btn btn-p" onClick={makeWallet}>Make a practice wallet</button>
            <div className="field">
              <label htmlFor="restore">Or restore one from its backup</label>
              <textarea id="restore" rows={3} value={restore} onChange={(e) => setRestore(e.target.value)} placeholder="[12, 34, …]" style={{ background: "transparent", color: "inherit", border: 0, font: "13px 'Geist Mono', monospace", resize: "vertical" }} />
              <button className="btn btn-g" disabled={!restore.trim()} onClick={() => { if (restorePracticeWallet(restore)) { setWallet(practiceKeypair()); setRestore(""); } else setMsg("That isn't a wallet backup."); }}>Restore</button>
            </div>
          </>
        ) : (
          <>
            <div className="rows">
              <div className="row"><span className="k">Address</span><button className="btn btn-g num" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => copy(wallet.publicKey.toBase58(), "Address")}>{shortKey(wallet.publicKey.toBase58())}</button></div>
              <div className="row"><span className="k">SOL</span><span className="num">{sol === null ? "…" : amount(sol)}</span></div>
              <div className="row"><span className="k">ZIRAN</span><span className="num">{ziran === null ? "…" : amount(Number(ziran) / 1e9)}</span></div>
            </div>
            <button className="btn btn-p" onClick={airdrop} disabled={busy}>{busy ? "Asking the chain…" : "Get practice SOL"}</button>
            <p className="small muted">Tickets, NFTs and seats cost a little SOL in fees and rent. Most of the rent comes back.</p>
            <div className="g2">
              <button className="btn btn-g" onClick={() => setShowKey((s) => !s)}>{showKey ? "Hide backup" : "Back up"}</button>
              <button className="btn btn-g" onClick={() => { removePracticeWallet(); setWallet(null); }}>Remove from this browser</button>
            </div>
            {showKey && (
              <div className="field">
                <label>Backup: this is the wallet's key. Keep it to use the same wallet on your phone.</label>
                <code className="num small" style={{ overflowWrap: "anywhere" }}>{backupText()}</code>
                <button className="btn btn-g" onClick={() => copy(backupText() ?? "", "Backup")}>Copy</button>
              </div>
            )}
          </>
        )}
        {msg && <p className="small" role="status">{msg}</p>}
      </div>
    </div>
  );
}

/** A real wallet (114C): any Solana wallet in this browser that follows the Wallet Standard -
 *  Phantom, Solflare, Backpack and others show up by themselves. */
function RealWalletPanel() {
  const { real, sol, ziran, z } = useChain();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setMsg("Address copied."); } catch { setMsg("Select and copy the address by hand."); }
  };
  if (real.address) {
    return (
      <>
        <div className="rows">
          <div className="row"><span className="k">Wallet</span><span>{real.wallet?.name}</span></div>
          <div className="row"><span className="k">Address</span><button className="btn btn-g num" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => copy(real.address!)}>{shortKey(real.address)}</button></div>
          <div className="row"><span className="k">SOL</span><span className="num">{sol === null ? "…" : amount(sol)}</span></div>
          <div className="row"><span className="k">ZIRAN</span><span className="num">{ziran === null ? "…" : amount(Number(ziran) / 1e9)}</span></div>
        </div>
        <p className="small muted">
          Your wallet keeps its key and asks you to approve, one approval at a time. The site asks for work together: tickets up to
          eight at a time, a window's proofs (an unpaid last seat is paid in the same approval), wins - never more than eight
          to an approval, as some wallets refuse bigger batches; more come as a second approval straight after. Keep this
          tab open and approve within about a minute - a slower approval is built again and asked once more; tickets or proofs left
          unapproved when their draw or window ends are lost.
        </p>
        {/* 157D: devnet only - on mainnet SOL is real. */}
        {z && !z.testBuild && String(WALLET_CHAIN).includes("devnet") && <p className="small muted">Devnet SOL is free: a faucet such as faucet.quicknode.com/solana/devnet sends some to your address.</p>}
        <button className="btn btn-g" onClick={() => real.disconnect()}>Disconnect</button>
        {msg && <p className="small" role="status">{msg}</p>}
      </>
    );
  }
  if (!real.wallets.length) {
    return <p className="muted small">No Solana wallet found in this browser. Install one - Phantom, Solflare or Backpack - then reload this page. On a phone, open this site in your wallet app's own browser.</p>;
  }
  return (
    <>
      <p className="muted small">This site keeps no wallet keys. Connect a wallet; it asks you to approve everything the site sends for you. (A helper key, if you make one on Community, holds only a little SOL for chores.)</p>
      {real.wallets.map((w) => (
        <button key={w.name} className="btn btn-g" disabled={busy !== null} onClick={async () => {
          setBusy(w.name); setMsg(null);
          try { await real.connect(w); } catch (e) { setMsg(problemOf(e)); } finally { setBusy(null); }
        }}>
          {w.icon && <img src={w.icon} alt="" width={18} height={18} />}
          {busy === w.name ? `Asking ${w.name}…` : `Connect ${w.name}`}
        </button>
      ))}
      {msg && <p className="small" role="status">{msg}</p>}
    </>
  );
}

function Foot() {
  const { z } = useChain();
  return (
    <footer className="foot">
      <div className="wrap">
        <span>Ziran Protocol · 道德經, revealed one character a window</span>
        {/* 151: the community's Discord, and the page with every official link. */}
        <span><a href={DISCORD_URL} target="_blank" rel="noreferrer">Discord</a> · <a href="#/how/links">Official links</a></span>
        <span className="num">{z ? `${z.testBuild ? "Play chain" : "Chain"} · ${shownRpc(rpcUrl())}` : shownRpc(rpcUrl())}</span>
      </div>
    </footer>
  );
}

/** Your own node isn't answering while this browser helps (169C): said on every page, with what
 *  still goes on through the public node and what waits. */
function NodeOut() {
  const { backup } = useHelping();
  if (backup === "off") return null;
  return (
    <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
      <Icon name="alert" size={16} />
      <span>{nodeOutWords(backup)}</span>
    </div>
  );
}

/** A wallet approval waiting for its owner (120C): approve within a minute - after that the
 *  chain no longer takes it, and the site asks once more on a fresh block. */
function ApprovalWaiting() {
  const rw = useRealWallet();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!rw.waiting) return;
    // 126N: when it opens with the page out of sight, a chime and (if turned on) a notification.
    const store = browserStore();
    const how = alertsFor(document.hidden, soundOn(store), notifyOn(store), typeof Notification === "undefined" ? null : Notification.permission);
    if (how.chime) chime();
    let note: Notification | null = null;
    if (how.notify) {
      try {
        note = new Notification(`Approve in ${rw.wallet?.name ?? "your wallet"}`, { body: "Ziran Protocol is waiting for your approval - within a minute.", tag: "ziran-approval" });
        note.onclick = () => { window.focus(); note?.close(); };
      } catch { /* not here */ }
    }
    // The tab's title says so while it waits (133A), kept up each second as pages change.
    const show = () => { document.title = alertTitle(document.title, true, rw.wallet?.name ?? null); };
    show();
    const t = setInterval(() => { show(); tick((n) => n + 1); }, 1000);
    return () => { clearInterval(t); note?.close(); document.title = alertTitle(document.title, false, null); };
  }, [rw.waiting]);
  if (!rw.waiting) return null;
  const secs = Math.round((Date.now() - approvals.since) / 1000);
  return (
    <p className="note" role="status" style={{ marginBottom: 12 }}>
      <span>Approve in {rw.wallet?.name ?? "your wallet"} - within a minute. {secs >= 60 ? "It took longer than the chain allows, so the site will ask once more on a fresh block." : `Waiting ${secs}s.`}</span>
    </p>
  );
}
