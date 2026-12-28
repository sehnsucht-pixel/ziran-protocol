// Mint (89H): the draw now running, making tickets, and your tickets.
import { MINER_FILES, MINER_RELEASE_URL, MINER_STEPS_URL, MINER_URL, minerFileUrl } from "../links";
import { useEffect, useState } from "react";
import { DEFAULT_LIMIT, limitFrom, limitWords, tooFew } from "../ticketlimit";
import { lowSol, walletFirst } from "../words";
import { PLAY_BUILD, WALLET_CHAIN } from "../buildenv";
import { MiningKeyCard } from "../miningkeycard";
import { NodeNeeded } from "../nodesetup";
import { AlertSwitches } from "../alertswitches";
import { DRAWS_PER_WINDOW, TICKETS_PER_SLOT_CAP, WALLET_BATCH_MAX, chapterOf, drawIndex, drawTimes, windowStart } from "../../../client/src";
import { useActivity } from "../activity";
import { useChain, canWork } from "../chain";
import { countdown, duration, shortKey } from "../format";
import { heldLine } from "../ticketstore";
import { Icon, Note, Stat } from "../ui";

/** A ticket account's size on the chain, for its rent. */
const TICKET_BYTES = 86;

/** The addresses the native miner answers without being told (tools/ziran-miner, 98C). */
const OWN_SITES = ["https://ziranprotocol.org", "https://www.ziranprotocol.org", "https://devnet.ziranprotocol.org"];

export default function Mint() {
  const { z, now, clock, wallet, sol } = useChain();
  const act = useActivity();
  const w = clock?.kind === "window" ? clock.window : null;
  const d = z && w !== null ? Math.min(5, Math.floor((now - windowStart(z.timing, w)!) / (z.timing.windowSecs / 6))) : null;
  // The running draw, from the shared view's latest reading (114F): no reads of its own.
  const { view } = useChain();
  const rec = view && w !== null && d !== null ? view.drawRecord(w, d) : undefined;
  const bits = view && w !== null && d !== null ? view.ticketDifficulty(w, d) : undefined;
  const draw = rec === undefined || bits === undefined || w === null || d === null ? undefined
    : { tickets: rec && rec.inUse && rec.draw.toNumber() === drawIndex(w, d) ? rec.tickets : 0, bits };
  // Your tickets, as the wins loop last read them.
  const tickets = act.myTickets;
  if (!z || !clock) return null;
  const ch = w !== null ? chapterOf(w) : null;
  const slots = w !== null && d !== null ? z.slotsIn(w, d) : 0;
  const dt = w !== null && d !== null ? drawTimes(z.timing, w, d) : null;
  // Each ticket's chance (93E, 95D): the draw's slots shared among its tickets, but never
  // better than one in `ticketsPerNft`.
  const per = 1 / Math.max(1, z.ticketsPerNft);
  const odds = draw && slots ? Math.min(per, draw.tickets <= slots ? 1 : slots / draw.tickets) : null;
  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">Mint</span>
          <h1>Earn a chapter NFT</h1>
          {/* 111B: chapter 9's first line, the point of minting only what you can mine. */}
          <blockquote className="lao">
            <p>“To hold and fill a vessel to the brim is not as good as stopping in time.”</p>
            <cite>Lao Tzu, Tao Te Ching, chapter 9</cite>
          </blockquote>
          <p className="small" style={{ marginTop: 10 }}><b>Each window's reward is shared by every NFT in existence. An NFT you can't fill earns nothing and makes everyone's share smaller, yours included. Mint only what you can mine.</b></p>
        </div>
      </div>

      {w === null ? (
        <Note icon="clock">{clock.kind === "meditation" ? "It's a meditation between chapters: no draws until the next chapter begins." : clock.kind === "countdown" ? "Genesis hasn't begun yet. Draws start with the first window." : "Genesis is complete: there are no more draws."}</Note>
      ) : (
        <section className="g4">
          <Stat label={<>Draw now</>} value={`${(d ?? 0) + 1} of ${DRAWS_PER_WINDOW}`} sub={`window ${w + 1}, chapter ${ch?.chapter}`} icon="clock" />
          <Stat label="Ends in" value={dt ? countdown(dt.end - now) : "–"} sub={`draws last ${duration(z.timing.windowSecs / 6)}`} icon="clock" />
          <Stat label="NFTs in this draw" value={slots} sub={draw ? `${draw.tickets} of at most ${(slots * TICKETS_PER_SLOT_CAP).toLocaleString()} tickets in` : "…"} icon="gift" />
          <Stat label="Difficulty" value={draw ? `${draw.bits} bits` : "…"} sub={odds === null ? "–" : `each ticket's chance now: ${odds * 100 < 1 ? (odds * 100).toFixed(1) : Math.round(odds * 100)}%${odds === per && z.ticketsPerNft > 1 ? ` (at most 1 in ${z.ticketsPerNft})` : ""}`} icon="bolt" />
        </section>
      )}

      {/* 111A: how the draws work, just before making tickets for them. */}
      <p className="muted" style={{ marginBottom: -12 }}>Six draws a window. Your device works a drillx puzzle for each ticket; when the draw ends, blocks nobody could see decide which tickets win. A draw mints at most one NFT for every {z.ticketsPerNft} tickets, so even a quiet draw is a lottery. <a href="#/how/tickets" className="small">How this works</a></p>

      <section className="card hi">
        <div className="ch">
          <h3>Make tickets</h3>
          <span className="tag num">{act.ticketing && act.drawTickets?.resting ? `${act.drawTickets.n} of ${act.ticketLimit ?? act.drawTickets.n} in: resting until the next draw` : act.ticketRate > 0 ? `${act.ticketRate.toFixed(1)} tries a second` : act.ticketing ? "starting…" : "stopped"}</span>
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <span className="small">{act.native
            ? <><span className="tag g">Native miner connected</span> <span className="muted num">{act.native.threads} threads · {Math.round(act.native.rate).toLocaleString()} tries a second</span></>
            : <span className="muted">Making tickets in this browser. <a href="#/mint" onClick={(e) => { e.preventDefault(); document.getElementById("native-h")?.scrollIntoView({ behavior: "smooth" }); }}>A native miner</a> on a laptop or desktop is many times faster.</span>}</span>
        </div>
        {!wallet ? (
          <Note>{walletFirst({ play: PLAY_BUILD, chain: WALLET_CHAIN })}</Note>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <p className="muted small">While this runs, your device makes tickets for each draw that has NFTs and sends them in. Wins are minted to you and losing tickets' rent comes back, automatically. A ticket costs about 0.0006 SOL of rent (returned) and a small fee.</p>
            {sol !== null && sol < 0.05 && <Note icon="info">{lowSol({ play: PLAY_BUILD, chain: WALLET_CHAIN })}</Note>}
            {!canWork() && <NodeNeeded what="Making tickets" />}
            <div hidden={!canWork()} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <button className={act.ticketing ? "btn btn-g" : "btn btn-p"} onClick={() => act.setTicketing(!act.ticketing)}>
                <Icon name={act.ticketing ? "x" : "gift"} size={16} />{act.ticketing ? "Stop making tickets" : "Start making tickets"}
              </button>
              {act.ticketing && act.signsWithWallet && (
                <button className="btn" onClick={act.sendTicketsNow} disabled={act.ticketsHeld === 0 || act.sendingTicketsNow} title="Sends the tickets solved so far for one approval, even one; ticket making carries on">
                  <Icon name="check" size={16} />{act.sendingTicketsNow ? "Sending…" : `Send tickets now${act.ticketsHeld ? ` (${act.ticketsHeld})` : ""}`}
                </button>
              )}
              <CoresChoice />
              <AwakeSwitch />
              <AlertSwitches />
              <span className="small muted">Tickets made this visit: <span className="num">{act.ticketsMade}</span></span>
            </div>
            <div hidden={!canWork()}><TicketLimit others={Math.max(0, (draw?.tickets ?? 0) - (w !== null && d !== null && act.drawTickets?.draw === drawIndex(w, d) ? act.drawTickets.n : 0))} slots={slots} per={z.ticketsPerNft} /></div>
            {act.ticketing && act.signsWithWallet && (() => {
              // What the held tickets are waiting for (126F, 130A).
              const line = heldLine(act.ticketsHeld, act.ticketsSendBy, act.ticketsAwaiting, WALLET_BATCH_MAX,
                (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
              return line && <p className="small" style={{ margin: 0 }}><Icon name="info" size={14} /> {line}</p>;
            })()}
            {act.ticketing && act.signsWithWallet && (
              <p className="muted small" style={{ margin: 0 }}>
                Solved tickets are kept on this device until they're sent, so a reload or a closed tab picks them up again if you're back before the draw ends.
              </p>
            )}
            {act.otherTicketTabs > 0 && (
              <Note>
                Another tab of this browser is making tickets for this wallet too. Tabs on one device share its cores, so a second adds nothing and the same kept tickets could be sent twice.{" "}
                <button className="btn btn-g" onClick={() => act.setTicketing(false)}>Stop making tickets in this tab</button>
              </Note>
            )}
          </div>
        )}
      </section>

      <MiningKeyCard />

      <Latest />

      {!act.native && (
        <section className="card" aria-labelledby="native-h">
          <div className="ch"><h3 id="native-h">The native miner</h3><span className="tag">optional</span></div>
          <p className="muted small">A small program for laptops and desktops that makes tickets at full speed - about 60 times this browser on the same machine. It only solves puzzles: this page still sends your tickets and your wallet still signs them; it holds no key and no SOL. Run it on the same computer as this browser and this page finds it by itself.</p>
          {/* 176: the downloads, built by GitHub from the public source (175). */}
          <p className="small" style={{ marginTop: 12 }}><b>Download for:</b></p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 6 }}>
            {MINER_FILES.map((f) => <a key={f.file} className="btn" style={{ border: "1px solid currentColor" }} href={minerFileUrl(f.file)} rel="noreferrer">{f.label}</a>)}
          </div>
          {/* 175C: the warnings said plainly. */}
          <p className="small" style={{ marginTop: 10 }}><b>Windows and Mac will warn that the publisher is unknown</b>, because these files aren't signed. Take that seriously: get them only from these links, and check your file against <a href={MINER_RELEASE_URL} target="_blank" rel="noreferrer">its checksum</a> before you run it. <a href={MINER_STEPS_URL} target="_blank" rel="noreferrer">Steps for each system</a>.</p>
          <p className="small muted" style={{ marginTop: 6 }}>GitHub builds them from <a href={MINER_URL} target="_blank" rel="noreferrer">the public source</a>, or you can build it yourself.</p>
          {/* Ziran's own addresses are trusted by the miner as it is (98C); any other needs naming. */}
          <p className="small muted" style={{ marginTop: 8 }}>Already have it? {OWN_SITES.includes(window.location.origin) ? "On Windows, double-click it. On Mac or Linux, in a terminal from its folder:" : "Start it with this page's address allowed:"}</p>
          <pre className="small num" style={{ overflowX: "auto", padding: "10px 12px", borderRadius: 8, background: "var(--s2)", marginTop: 6 }}>{OWN_SITES.includes(window.location.origin) ? "./ziran-miner" : `ziran-miner --allow-origin ${window.location.origin}`}</pre>
          {/* 120G: the page looks for it only when asked. */}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
            <label className="awake">
              <input type="checkbox" checked={act.nativeOn} onChange={(e) => act.setNativeOn(e.target.checked)} />
              Use my native miner
            </label>
            {act.nativeOn && act.nativeMissed && <button className="btn" onClick={act.lookAgain}>Look again</button>}
          </div>
          <p className="small muted" style={{ marginTop: 6 }}>Only then does this page look for it on this computer. Your browser may ask whether the site may reach apps on this device: that's the miner - allow it.</p>
        </section>
      )}

      {wallet && (
        <section className="card">
          <div className="ch"><h3>Your tickets</h3><span className="small muted">{shortKey(wallet.publicKey.toBase58())}</span></div>
          {act.ticketTrouble && <Note icon="alert">{act.ticketTrouble}</Note>}
          {act.ticketsLooking && <p className="small muted">Looking through your wallet's transactions for tickets sent from another browser: {act.ticketsLooking.done.toLocaleString()} of {act.ticketsLooking.of.toLocaleString()}.</p>}
          {!tickets ? <p className="empty">{act.ticketTrouble ? "Not read yet." : "Reading…"}</p> : tickets.length === 0 ? (
            <p className="empty">No tickets waiting. Won tickets become NFTs and losing ones are refunded, so this list empties itself.</p>
          ) : (
            <div className="rows">
              {tickets.map((t) => (
                <div className="row" key={t.key}>
                  <span>Window {t.window + 1} · draw {t.draw + 1} · {t.number < 0 ? "ticket in, numbered when the draw ends" : <>ticket {t.number + 1}{t.of ? ` of ${t.of}` : ""}</>}</span>
                  <span className={t.state === "won" ? "tag g" : t.state === "lost" ? "tag" : t.state === "expired" || t.state === "lapsed" ? "tag w" : "tag c"}>
                    {t.state === "won" ? "Won: minting" : t.state === "lost" ? "Didn't win: refunding" : t.state === "expired" ? "Expired: refunding" : t.state === "lapsed" ? "Won, but this wallet already minted in this window: refunding" : "Waiting for the draw"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** The site's latest steps for you (wins, refunds, seats, pay). */
export function Latest({ title = "Latest", count = 6 }: { title?: string; count?: number }) {
  const act = useActivity();
  if (!act.log.length) return null;
  return (
    <section className="card" aria-label={title}>
      <div className="ch"><h3>{title}</h3></div>
      <div className="rows">
        {act.log.slice(0, count).map((l) => (
          <div className="row" key={l.at + l.text}>
            <span className="small" style={{ color: l.kind === "good" ? "var(--good)" : l.kind === "bad" ? "var(--warn)" : undefined }}>{l.text}</span>
            <span className="small muted num">{new Date(l.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The most tickets a draw (173A, 173D): kept in this browser, so each device has its own. */
function TicketLimit({ others, slots, per }: { others: number; slots: number; per: number }) {
  const act = useActivity();
  const { z } = useChain();
  const limited = act.ticketLimit !== null;
  const [text, setText] = useState(String(act.ticketLimit ?? DEFAULT_LIMIT));
  const [rent, setRent] = useState(0.00055);
  useEffect(() => {
    let stop = false;
    void z?.conn.getMinimumBalanceForRentExemption(TICKET_BYTES).then((l) => { if (!stop) setRent(l / 1e9); }).catch(() => undefined);
    return () => { stop = true; };
  }, [z]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <label htmlFor="ticket-limit" className="small">Tickets per draw</label>
        <input id="ticket-limit" className="txt num" style={{ width: 96, minHeight: 40 }} inputMode="numeric" disabled={!limited} value={limited ? text : ""} placeholder={limited ? "" : "no limit"}
          onChange={(e) => { setText(e.target.value); const n = limitFrom(e.target.value); if (n !== null) act.setTicketLimit(n); }}
          onBlur={() => setText(String(act.ticketLimit ?? DEFAULT_LIMIT))} />
        <label className="awake"><input type="checkbox" checked={!limited} onChange={(e) => act.setTicketLimit(e.target.checked ? null : limitFrom(text) ?? DEFAULT_LIMIT)} />No limit</label>
        {act.ticketing && act.drawTickets && <span className="small muted num">{act.drawTickets.n}{limited ? ` of ${act.ticketLimit}` : ""} in this draw</span>}
      </div>
      <span className="small muted">{limitWords(act.ticketLimit, { others, slots, per, rent })}</span>
      {tooFew(act.ticketLimit, per) && <Note icon="alert">A draw mints one NFT for every {per} tickets, so fewer than {per} can come to nothing even if nobody else enters.</Note>}
    </div>
  );
}

/** How hard the browser works (87B, 118B): all threads but one, or half. The browser reports
 *  threads, not cores - most phones and many laptops have 8. Once warm, many devices run
 *  about as fast on half (laptops slow down with heat; phones' extra cores are slow ones). */
export function CoresChoice() {
  const act = useActivity();
  const n = Math.max(1, navigator.hardwareConcurrency || 2);
  const most = Math.max(1, n - 1), gentle = Math.max(1, Math.floor(n / 2));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div className="tabs" role="group" aria-label="How hard to work">
        <button className={act.cores === "most" ? "tab on" : "tab"} aria-pressed={act.cores === "most"} onClick={() => act.setCores("most")}>Full speed ({most} of {n})</button>
        <button className={act.cores === "gentle" ? "tab on" : "tab"} aria-pressed={act.cores === "gentle"} onClick={() => act.setCores("gentle")}>Gentle ({gentle} of {n})</button>
      </div>
      <span className="small muted">Threads this device reports. Once warm, many laptops and phones run about as fast on Gentle, and cooler: watch the speed and pick what works.</span>
    </div>
  );
}

/** Keep the screen on while working (92E): phones pause a page's work when the screen
 *  sleeps. Browsers only allow it on an https:// address (or this machine). */
export function AwakeSwitch() {
  const act = useActivity();
  const why = act.awake === "unavailable"
    ? "Not possible on this address: browsers only keep the screen on for https:// pages."
    : act.awake === "waiting" ? "The browser said not now (battery saver?); trying again when you come back to this tab."
    : act.awake === "holding" ? "The screen stays on while the site works." : "The screen may sleep, which pauses the work on a phone.";
  return (
    <label className="awake" title={why}>
      <input type="checkbox" checked={act.keepAwake} onChange={(e) => act.setKeepAwake(e.target.checked)} />
      Keep screen awake
      {act.keepAwake && act.awake === "unavailable" && <span className="muted">(needs https)</span>}
      {act.keepAwake && act.awake === "holding" && <span className="tag g" style={{ fontSize: 11 }}>on</span>}
    </label>
  );
}
