// Mine (89G): your NFTs' seats this window, the distributor and the miner's speed, and a
// live view of the hashing (92G): a few of the hashes being tried against the target, and
// each proof dropping into its seat. The character itself stays hidden (92L).
import { walletFirst } from "../words";
import { PLAY_BUILD, WALLET_CHAIN } from "../buildenv";
import { NodeNeeded } from "../nodesetup";
import { MiningKeyCard } from "../miningkeycard";
import { AlertSwitches } from "../alertswitches";
import { minerLine, minerStatus, minerTag, stuckLine } from "../minerstatus";
import { OtherWalletNote } from "../otherwallet";
import { chapterOf, windowEnd } from "../../../client/src";
import { useActivity } from "../activity";
import { useChain, canWork } from "../chain";
import { useFeed, type Feed } from "../feed";
import { countdown } from "../format";
import { Icon, Note, Stat } from "../ui";
import { AwakeSwitch, CoresChoice, Latest } from "./Mint";

export default function Mine() {
  const { z, now, clock, wallet } = useChain();
  const act = useActivity();
  const feed = useFeed();
  if (!z || !clock) return null;
  const w = clock.kind === "window" ? clock.window : null;
  const end = w !== null ? windowEnd(z.timing, w)! : null;
  const seatSecs = act.seatRate > 0 ? (50 * 2 ** z.seatBits) / act.seatRate : null;
  const full = act.seats.filter((s) => s.state === "full").length;
  // What the miner is really doing (126L, 132A).
  const status = minerStatus(act.mining, w, act.heldCount, act.seats);
  const tag = minerTag(status);
  const statusLine = minerLine(status, end !== null ? countdown(Math.max(0, end - now)) : "");
  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">Mine</span>
          <h1>Fill your seats</h1>
          <p>Each NFT has a seat in every window: up to 50 proofs whose hash matches the character being revealed. A full seat earns its whole share; more speed only fills it sooner. <a href="#/how/seats" className="small">How this works</a></p>
        </div>
      </div>
      <OtherWalletNote />

      <section className="g4">
        <Stat label="Window" value={w !== null ? `${w + 1}` : "–"} sub={w !== null ? `chapter ${chapterOf(w)?.chapter} · ${countdown(end! - now)} left` : clock.kind} icon="clock" />
        <Stat label="Seats full" value={act.mining || act.seats.length ? `${full} of ${act.seats.length}` : "–"} sub="this window" icon="check" />
        <Stat label="Speed" value={act.seatRate > 0 ? `${(act.seatRate / 1e6).toFixed(1)} M/s` : "–"} sub="hashes a second, all workers" icon="bolt" />
        <Stat label="One seat" value={seatSecs === null ? "–" : seatSecs < 1 ? "under 1s" : countdown(Math.round(seatSecs))} sub={`at ${z.seatBits} bits, this device`} icon="mine" />
      </section>

      <section className="card hi">
        <div className="ch">
          <h3>Miner</h3>
          <span className={tag.on ? "tag g" : "tag"}>{tag.text}</span>
        </div>
        {stuckLine(act.stuckSeats) && <Note icon="info">{stuckLine(act.stuckSeats)}</Note>}
        {statusLine && wallet && <Note icon={status.kind === "no-nfts" ? "gift" : "info"}>{statusLine}{status.kind === "no-nfts" && <> <a href="#/mint">Go to Mint</a></>}</Note>}
        {!wallet ? <Note>{walletFirst({ play: PLAY_BUILD, chain: WALLET_CHAIN }, "then mint an NFT on Mint")}</Note> : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <p className="muted small">
              {act.signsWithWallet
                ? "It works your most-matured NFTs first (their proofs pay more) and sends your seats together, for one approval in your wallet: when every seat is full, or two minutes before the window ends. Each NFT's unpaid last seat is paid in the same approval. Keep this tab open, and in front on a phone."
                : "It works your most-matured NFTs first (their proofs pay more), sends each seat when it reaches 50, sends what it has 30 seconds before the window ends, and pays your last seats with their next proofs. Keep this tab in front on a phone."}
            </p>
            {!canWork() && <NodeNeeded what="Mining" />}
            <div hidden={!canWork()} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <button className={act.mining ? "btn btn-g" : "btn btn-p"} onClick={() => act.setMining(!act.mining)}>
                <Icon name={act.mining ? "x" : "mine"} size={16} />{act.mining ? "Stop mining" : "Start mining"}
              </button>
              {act.mining && (
                <button className="btn" onClick={act.sendNow} disabled={act.unsent === 0 || act.sendingNow} title="Sends every seat's proofs found so far; mining carries on for seats that aren't full">
                  <Icon name="check" size={16} />{act.sendingNow ? "Sending…" : `Send what I have now${act.unsent ? ` (${act.unsent})` : ""}`}
                </button>
              )}
              <CoresChoice />
              <AwakeSwitch />
              <AlertSwitches />
            </div>
            {act.mining && (
              <p className="muted small">
                Proofs are kept on this device as they're found, so a reload, a closed tab or a slept phone picks them up again if you're back before the window ends. Proofs only count once they're on the chain before the window closes: if you're leaving, send what you have now.
              </p>
            )}
            {act.otherTabs > 0 && (
              <Note>
                Another tab of this browser is mining this wallet too. Tabs on one device share its cores, so a second adds nothing and can work the same seats.{" "}
                <button className="btn btn-g" onClick={() => act.setMining(false)}>Stop mining in this tab</button>
              </Note>
            )}
            <p className="muted small">
              A second device: it always makes more tickets. It fills more seats only when you hold more NFTs than one device fills in a window - a seat takes 50 proofs whoever finds them, and more speed only fills it sooner. Two devices start on different NFTs where they can.
            </p>
          </div>
        )}
      </section>

      <MiningKeyCard />

      {status.kind === "running" && w !== null && feed.window === w && feed.target !== null && <LiveHashes feed={feed} rate={act.seatRate} />}

      <Latest />

      {act.mining && (
        <section className="card">
          <div className="ch"><h3>Your seats this window</h3></div>
          {act.seats.length === 0 ? <p className="empty">{w === null ? "No window is open." : "You don't hold an NFT yet. Mint one first."}</p> : (
            <div className="seats">
              {act.seats.map((s) => {
                const n = Math.min(50, s.onChain + (s.state === "full" ? 0 : s.found));
                return (
                  <div className={`seat ${s.state}${feed.landed[s.number] ? " landed" : ""}`} key={`${s.number}-${feed.landed[s.number] ?? 0}`}>
                    <div className="seat-h"><span className="num">#{s.number}</span><span className="small muted">ch {s.chapter} · {Math.round(s.maturation * 100)}%</span></div>
                    <div className="bar glow" role="meter" aria-valuenow={n} aria-valuemin={0} aria-valuemax={50} aria-label={`NFT ${s.number}: ${n} of 50 proofs`}><div style={{ width: `${(n / 50) * 100}%` }} /></div>
                    <div className="seat-f small"><span className="num">{s.state === "full" ? (s.onChain >= 50 ? "50" : s.onChain) : n} / 50</span><span className="muted">{label(s.state)}</span></div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function label(s: string): string {
  return { waiting: "waiting", mining: "mining", sending: "sending", full: "done", paying: "paying last seat" }[s] ?? s;
}

/** The first `bits` bits of a 32-bit number as 0s and 1s, in fours; with `against`, the
 *  matching start lit, the first miss marked, the rest dim. */
function Bits({ value, bits, against, className = "" }: { value: number; bits: number; against?: number; className?: string }) {
  const s = (value >>> 0).toString(2).padStart(32, "0").slice(0, bits);
  const match = against === undefined ? bits : Math.min(bits, Math.clz32((value ^ against) >>> 0));
  const groups: JSX.Element[] = [];
  for (let g = 0; g < bits; g += 4) {
    groups.push(
      <span className="hgrp" key={g}>
        {[...s.slice(g, g + 4)].map((b, j) => {
          const i = g + j;
          const cls = against === undefined ? "" : i < match ? "m" : i === match ? "x" : "r";
          return <span key={i} className={cls}>{b}</span>;
        })}
      </span>,
    );
  }
  return <div className={`bits ${className}`}>{groups}</div>;
}

function LiveHashes({ feed, rate }: { feed: Feed; rate: number }) {
  const t = feed.target!;
  return (
    <section className="card" aria-labelledby="live-h">
      <div className="ch">
        <h3 id="live-h">Watching the hashes</h3>
        <span className="tag c num">{rate > 0 ? `${(rate / 1e6).toFixed(1)} M a second` : "starting…"}</span>
      </div>
      <div className="live">
        <div style={{ minWidth: 0 }}>
          <p className="muted small" style={{ marginBottom: 10 }}>Every hash is a guess. A proof is one whose first {feed.bits} bits match the target: the hidden character's own hash. The character isn't shown until its window closes. A few of the guesses, as they happen:</p>
          <div className="hrow"><Bits value={t} bits={feed.bits} className="tgt" /><span className="k">target</span></div>
          <div className="hlist" aria-live="off">
            {feed.samples.length === 0 && <p className="empty">Waiting for the first hashes…</p>}
            {feed.samples.map((s) => (
              <div className={s.proof ? "hrow proof" : "hrow"} key={s.key}>
                <Bits value={s.h0} bits={feed.bits} against={t} />
                <span className="k num">{s.proof ? `proof → #${s.nft}` : `${s.match} of ${feed.bits}`}</span>
              </div>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div><span className="eyeb">Proofs found</span><div className="meterbig num">{feed.proofs}</div><span className="small muted">by this page this window, all your NFTs</span></div>
          <div><span className="eyeb">Closest guess</span><div className="meterbig num">{feed.best}<span className="small muted"> of {feed.bits}</span></div><span className="small muted">bits, of the guesses shown</span></div>
        </div>
      </div>
    </section>
  );
}
