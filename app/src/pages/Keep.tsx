// Keeping the protocol moving (107G, 107I), on the Community page: how healthy it is right
// now, and this browser's chore helper.
import { walletFirst } from "../words";
import { callsAMonth } from "../ownnode";
import { NodeNeeded } from "../nodesetup";
import { PublicKey } from "@solana/web3.js";
import { useEffect, useRef, useState } from "react";
import { baseAddress, callCounts, callSummary, resetCalls } from "../callcount";
import { SETTLE_LOOKBACK, fullHealth, newHealthCache, type Level } from "../../../client/src";
import { chainNow, problemOf, usePoll, useChain, useViewSnap, canSearch, canWork } from "../chain";
import { PLAY_BUILD, WALLET_CHAIN } from "../buildenv";
import { practiceWalletAllowed } from "../build";
import { amount, duration, shortKey } from "../format";
import { LOW_SOL, SUGGESTED_SOL } from "../helper";
import { useHelping } from "../helping";
import { useMiningKey } from "../miningkey";
import { Icon, Note } from "../ui";

const tagOf = (l: Level) => (l === "good" ? "tag g" : l === "late" ? "tag w" : "tag r");
const wordOf = (l: Level) => (l === "good" ? "On time" : l === "late" ? "Late" : "Stuck");
const sol = (lamports: number) => amount(lamports / 1e9);

export function HealthCard() {
  const { z, view } = useChain();
  // From the shared view where it can; close times kept; scans every 5 minutes (137C).
  const cache = useRef(newHealthCache());
  // 154G: the collection rides in the shared reading, for the look for burns.
  useViewSnap(z ? [z.addr.collection] : []);
  const h = usePoll(z ? () => fullHealth(z, chainNow(), 6, view ? view.reader() : z, cache.current, Date.now(), canSearch()) : null, 60_000);
  // The seats and burns come from program-wide searches, which a public node refuses (164C).
  const NEEDS_NODE = "needs your own node";
  if (!z) return null;
  return (
    <section className="card" id="health" aria-labelledby="health-h">
      <div className="ch">
        <h3 id="health-h">Health</h3>
        {h && <span className={tagOf(h.level)}>{wordOf(h.level)}</span>}
      </div>
      {!h ? <p className="empty">Checking…</p> : (
        <>
          <div className="rows">
            {/* Windows always; draws only when something's wrong with one (the rest summed up). */}
            {h.now.filter((i) => !/draw/.test(i.what) || i.level !== "good").map((i) => (
              <div className="row" key={i.what}>
                <span className="k">{i.what}</span>
                <span className="small" style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>{i.detail}{i.level !== "good" && <span className={tagOf(i.level)}>{wordOf(i.level)}</span>}</span>
              </div>
            ))}
            {(() => {
              const draws = h.now.filter((i) => /draw/.test(i.what));
              const ok = draws.filter((i) => i.level === "good").length;
              return draws.length > 0 && <div className="row"><span className="k">Draws near now</span><span className="small">{ok === draws.length ? `all ${draws.length} on time` : `${ok} of ${draws.length} on time`}</span></div>;
            })()}
          </div>
          {h.windows.length > 0 && (
            <>
              <h4 className="small muted" style={{ margin: "16px 0 6px", fontWeight: 500 }}>The last windows</h4>
              <div className="rows">
                {h.windows.map((w) => (
                  <div className="row" key={w.window}>
                    <span className="k">Window {w.window + 1}</span>
                    <span className="small num" style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                      {w.closedAfter === null ? "closed" : `closed ${duration(w.closedAfter)} after its end`}
                      {" · "}{w.rollCaptured ? (w.rearms ? "roll aged out: hash and lottery void" : "rolled") : "roll waiting"}
                      {/* 148C: when its roll was due, counted at the pace it measured. */}
                      {w.rollDueAfter !== null && ` · roll due ${duration(Math.max(0, Math.round(w.rollDueAfter)))} after its end`}
                      {w.level !== "good" && <span className={tagOf(w.level)}>{wordOf(w.level)}</span>}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="rows" style={{ marginTop: 12 }}>
            <div className="row"><span className="k">Seats waiting to be paid</span><span className="num">{!h.searched ? NEEDS_NODE : <>{h.seatsWaiting.toLocaleString()}</>}{h.searched && h.seatsWaitingLong ? ` · ${h.seatsWaitingLong.toLocaleString()} for more than 2 windows` : ""}</span></div>
            <div className="row"><span className="k">Unpaid seats older than {SETTLE_LOOKBACK} windows</span><span className="num">{!h.searched ? NEEDS_NODE : h.seatsOlder.toLocaleString()}</span></div>
            {/* Which windows, and what each waits for (139D). */}
            {h.olderWindows.map((o) => (
              <div className="row" key={o.window}>
                <span className="k" style={{ paddingLeft: 12 }}>Window {o.window + 1}: {o.seats} seat{o.seats === 1 ? "" : "s"}</span>
                <span className="num">{o.waiting ? `waiting for ${o.waiting} - helpers do it` : "paid when the NFT mines again"}</span>
              </div>
            ))}
            <div className="row"><span className="k">Burns not yet counted</span><span className="num">{!h.searched ? NEEDS_NODE : h.burnsUncounted.toLocaleString()}</span></div>
            {/* 148C: the chain's pace as the newest window measured it; rolls are timed by it. */}
            {h.paceMs !== null && <div className="row"><span className="k">The chain's pace</span><span className="num">{Math.round(h.paceMs)} ms a block</span></div>}
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>Read from the chain: whether each window and draw was opened, closed and rolled in good time. Anyone can do these chores, so it shows what was done and how late, not who did it. Helpers settle seats waiting more than 2 windows, except where the holder has no ZIRAN account yet (making one would cost the helper its rent). <a href="#/how/chores">How this works</a></p>
        </>
      )}
      <PageCalls />
    </section>
  );
}

const SHOW_CALLS = "ziran.calls.show";

/** This page's calls to the node (136E), behind a switch: total, per minute, an hour at that
 *  rate, and by kind - counted in this tab since it opened or the last Reset. */
function PageCalls() {
  const [show, setShow] = useState(() => { try { return localStorage.getItem(SHOW_CALLS) === "1"; } catch { return false; } });
  const [, tick] = useState(0);
  useEffect(() => {
    if (!show) return;
    const t = setInterval(() => tick((n) => n + 1), 5_000);
    return () => clearInterval(t);
  }, [show]);
  const turn = (on: boolean) => { try { if (on) localStorage.setItem(SHOW_CALLS, "1"); else localStorage.removeItem(SHOW_CALLS); } catch { /* this visit */ } setShow(on); };
  const s = callSummary(callCounts());
  return (
    <div style={{ marginTop: 14 }}>
      <label className="awake">
        <input type="checkbox" checked={show} onChange={(e) => turn(e.target.checked)} />
        Show this page's calls
      </label>
      {show && (
        <div style={{ marginTop: 10 }}>
          <div className="rows">
            <div className="row"><span className="k">Calls since {s.minutes < 1 ? "just now" : `${duration(Math.round(s.minutes * 60))} ago`}</span><span className="num">{s.total.toLocaleString()}</span></div>
            <div className="row"><span className="k">A minute</span><span className="num">{s.perMinute.toFixed(1)}</span></div>
            <div className="row"><span className="k">An hour, at this rate</span><span className="num">{Math.round(s.perHour).toLocaleString()}</span></div>
            {/* What a node plan has to cover (136G): all day, every day, at this rate. */}
            <div className="row"><span className="k">A month, all day at this rate</span><span className="num">{callsAMonth(s.perHour).toLocaleString()}</span></div>
            {s.kinds.map((k) => (
              <div className="row" key={k.method}><span className="k num" style={{ fontSize: 12 }}>{k.method}</span><span className="num">{k.n.toLocaleString()} · {k.perMinute.toFixed(1)}/min</span></div>
            ))}
          </div>
          {s.readKinds.length > 0 && (
            <>
              <p className="small muted" style={{ margin: "12px 0 4px" }}>Single reads (getAccountInfo), by what they read</p>
              <div className="rows">
                {s.readKinds.map((k) => (
                  <div className="row" key={k.name}><span className="k">{k.name}</span><span className="num">{k.n.toLocaleString()} · {k.perMinute.toFixed(1)}/min</span></div>
                ))}
              </div>
              <p className="small muted" style={{ margin: "12px 0 4px" }}>The accounts read most</p>
              <div className="rows">
                {s.topAccounts.map((a) => (
                  <div className="row" key={a.address}><span className="k">{a.name} <span className="num muted" style={{ fontSize: 12 }}>{shortKey(baseAddress(a.address))}</span></span><span className="num">{a.n.toLocaleString()} · {a.perMinute.toFixed(1)}/min</span></div>
                ))}
              </div>
            </>
          )}
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
            <button className="btn btn-g" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => { resetCalls(); tick((n) => n + 1); }}>Reset</button>
            <span className="small muted">Every call this tab makes to the node - reads, sends, a helper key's chores - counted here only, nothing sent anywhere. A reload starts over. Other tabs count their own.</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function HelpCard() {
  const { wallet } = useChain();
  const hp = useHelping();
  const mk = useMiningKey();
  const [amt, setAmt] = useState(String(SUGGESTED_SOL));
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const play = practiceWalletAllowed(PLAY_BUILD);
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await f(); } catch (e) { setMsg(problemOf(e)); } finally { setBusy(false); }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setMsg("Address copied."); } catch { setMsg("Select and copy the address by hand."); }
  };
  const bal = hp.balance;
  const addr = hp.key?.publicKey.toBase58() ?? "";
  return (
    <section className="card hi" aria-labelledby="help-h">
      <div className="ch">
        <h3 id="help-h">Help keep it moving</h3>
        <span className={hp.working ? "tag g" : hp.on ? "tag w" : "tag"}>{hp.working ? "Helping" : hp.on ? "Waiting for SOL" : "Off"}</span>
      </div>
      <p className="muted small">Windows and draws only open, close and get their rolls when someone sends those chores - there are no operators. Switch this on and this browser takes its turn at them while the site is open, with other helpers taking theirs. A small helper key kept in this browser signs them, so your wallet isn't asked each time; it holds only the SOL you put on it for fees. Helping is a gift: the protocol pays helpers nothing.</p>

      {!hp.key ? (
        <div style={{ marginTop: 12 }}>
          <button className="btn btn-p" onClick={() => hp.make()}><Icon name="shield" size={16} />Make a helper key</button>
        </div>
      ) : (
        <>
          <div className="rows" style={{ marginTop: 12 }}>
            <div className="row"><span className="k">Helper key</span><button className="btn btn-g num" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => copy(addr)}>{shortKey(addr)}</button></div>
            <div className="row"><span className="k">On it</span><span className="num">{bal === null ? "…" : `${sol(bal)} SOL`}</span></div>
            <div className="row"><span className="k">Chores done by this browser</span><span className="num">{hp.stats.done.toLocaleString()}</span></div>
            <div className="row"><span className="k">Done by another helper first</span><span className="num">{hp.stats.othersFirst.toLocaleString()}</span></div>
            <div className="row"><span className="k">SOL spent</span><span className="num">{sol(hp.stats.spent)} SOL</span></div>
          </div>
          {bal !== null && bal / 1e9 < LOW_SOL && <Note icon="alert">{bal / 1e9 < 0.00002 ? "The helper has no SOL for fees yet." : `Low: under ${LOW_SOL} SOL left for fees.`} {play || wallet ? "Put some on it below." : "Send some to its address from your wallet."}</Note>}

          {mk.state === "on" && <Note icon="info">This key is also your wallet's mining key (Mine while I'm away, on Mine and Mint): the SOL on it pays for your tickets and wins too.</Note>}
          {!canWork() && <div style={{ marginTop: 14 }}><NodeNeeded what="Helping" /></div>}
          <div hidden={!canWork()} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 14 }}>
            <button className={hp.on ? "btn btn-g" : "btn btn-p"} onClick={() => hp.setOn(!hp.on)}>
              <Icon name={hp.on ? "x" : "check"} size={16} />{hp.on ? "Stop helping" : "Start helping"}
            </button>
            <span className="small muted">About 0.001 SOL a day if one helper did every chore; shared among helpers, less. Opening a draw at a never-used record position also costs about 0.0017 SOL of rent, once per position for the protocol's life.</span>
          </div>

          {play || wallet ? (
            <div className="field" style={{ marginTop: 14 }}>
              <label htmlFor="fund">{play ? "Put practice SOL on the helper (from your practice wallet)" : "Put SOL on the helper from your wallet (it asks you to approve, once)"}</label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input id="fund" value={amt} onChange={(e) => setAmt(e.target.value)} inputMode="decimal" style={{ background: "transparent", color: "inherit", border: 0, font: "14px 'Geist Mono', monospace", width: 120 }} />
                <button className="btn btn-g" disabled={busy || !wallet || !(Number(amt) > 0)} onClick={() => run(() => hp.fund(Number(amt)))}>{busy ? "Sending…" : "Put it on"}</button>
                <button className="btn btn-g" disabled={busy || !wallet || !bal} onClick={() => run(async () => {
                  // 142E: while it's the wallet's mining key, turned off first (one approval), so
                  // it doesn't go on making tickets with nothing to pay for them.
                  if (mk.state === "on") await mk.turnOff();
                  await hp.withdraw(wallet!.publicKey);
                })}>{mk.state === "on" ? "Turn off mining while away and send it all back" : "Send it all back"}</button>
              </div>
              {!wallet && <span className="small muted">{walletFirst({ play: PLAY_BUILD, chain: WALLET_CHAIN })}</span>}
            </div>
          ) : (
            <div className="field" style={{ marginTop: 14 }}>
              <label>To fund it, send SOL to the helper's address from your wallet ({SUGGESTED_SOL} SOL is plenty for a long while):</label>
              <code className="num small" style={{ overflowWrap: "anywhere" }}>{addr}</code>
              <label htmlFor="back">Send what's left back to</label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input id="back" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Your wallet's address" style={{ background: "transparent", color: "inherit", border: 0, font: "13px 'Geist Mono', monospace", flex: 1, minWidth: 200 }} />
                <button className="btn btn-g" disabled={busy || !bal || !to.trim()} onClick={() => run(async () => {
                  let pk: PublicKey;
                  try { pk = new PublicKey(to.trim()); } catch { throw new Error("That isn't a wallet address."); }
                  await hp.withdraw(pk);
                })}>Send it back</button>
              </div>
            </div>
          )}

          {hp.recent.length > 0 && (
            <div className="rows" style={{ marginTop: 12 }}>
              {hp.recent.map((r) => <div className="row" key={r}><span className="small num">{r}</span></div>)}
            </div>
          )}
          {bal !== null && bal <= 5_000 && !hp.on && (
            <button className="btn btn-g" style={{ marginTop: 12 }} onClick={() => hp.forget()}>Forget the helper key</button>
          )}
        </>
      )}
      {(msg || hp.message) && <p className="small" role="status" style={{ marginTop: 8 }}>{msg ?? hp.message}</p>}
    </section>
  );
}
