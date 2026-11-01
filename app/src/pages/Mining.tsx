// Mining: this window (the ring and its countdown, the watched wallet's attempts and odds),
// the blessing, the network's statistics, and a wallet monitor. Mining is passive: a
// blessed wallet's ordinary transactions are its attempts, so there is no "mine" button.

import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, Gate, signAndSend } from "../act";
import { useData } from "../data";
import type { WalletTallyView, WalletView } from "../api";
import { BLESSING_RECORD_DEPOSIT, SIGNATURE_FEE, TOKEN_ACCOUNT_DEPOSIT, accelerateInstruction, blessInstruction, transactionOf } from "../tx";
import { currentChapter, ziranPerParticipant, windowElapsed } from "../derive";
import { ago, amount, chineseNumber, countdown, day, duration, pct, shortKey, span, units, windowName, words } from "../format";
import { winChance } from "../math";
import { REST_GLYPH, restElapsed, restOf } from "../rest";
import { BarRow, Icon, Loading, Note, Ring, Row, Stat, Tabs } from "../ui";

type Tab = "overview" | "blessing" | "stats" | "monitor";
const TABS: [Tab, string][] = [["overview", "This window"], ["blessing", "Blessing"], ["stats", "Statistics"], ["monitor", "Monitor"]];

export default function Mining() {
  const d = useData();
  const { s } = d;
  const fromHash = (): Tab => (TABS.find(([k]) => k === window.location.hash.split("/")[2])?.[0] ?? "overview");
  const [tab, setTab] = useState<Tab>(fromHash);
  useEffect(() => {
    const on = () => setTab(fromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const go = (t: Tab) => { window.history.replaceState(null, "", t === "overview" ? "#/mining" : `#/mining/${t}`); setTab(t); };
  if (!s || !d.chapters) return <Loading />;
  const eternal = s.protocol.phase === "eternalJourney";
  return (
    <div className="page">
      <div className="ph">
        <div><div className="eyebrow">{eternal ? "The Eternal Journey" : "Genesis mining"}</div><h1>Mining</h1>
          <p>81 chapters · {s.protocol.totalCharacters.toLocaleString()} characters · one character each {windowName(s.build.windowSecs)} window</p></div>
        <Tabs value={tab} onChange={go} items={TABS} />
      </div>
      {tab === "overview" && <Overview />}
      {tab === "blessing" && <Blessing />}
      {tab === "stats" && <Statistics />}
      {tab === "monitor" && <Monitor />}
    </div>
  );
}

/** A fact's place in the count: how many keepers have voted, then the roll. */
function factTag(f: { confirmed: boolean; resolved: boolean; won: boolean | null }) {
  if (f.resolved) return f.won ? <span className="tag g"><Icon name="check" size={12} />Match</span> : <span className="tag">No match</span>;
  return f.confirmed ? <span className="tag">Awaiting the roll</span> : <span className="tag w">Confirming</span>;
}

/** 70B: a wallet's attempts in a window counted one wallet at a time - what the indexers
 *  have seen while it's open; then, while it is counted (the next window already open), its
 *  tally and the keepers' votes, each counted transaction's guess after the roll, and
 *  whether a match has been proven (the win counts only then). */
function TallyPanel({ cur, open }: { cur: NonNullable<WalletView["current"]>; open: boolean }) {
  const { s, app } = useData();
  const t = cur.tally!;
  const prev = cur.previous;
  if (!open) return <CountedTally t={t} committee={cur.committee} votesNeeded={cur.votesNeeded} />;
  const seen = t.seen ?? [];
  return <>
    {t.seen === null ? <p className="empty">No indexer answers right now, so this window's transactions can't be listed.</p>
      : seen.length === 0 ? <p className="empty">No transaction seen yet this window. Indexers look within their next pass.</p>
      : <>
        {seen.slice(-8).reverse().map((f) => (
          <div className="tx" key={f.sig}>
            <span className="num ink2" title={f.sig}>{shortKey(f.sig)}</span>
            <span className="small">Seen by the indexers</span>
            <span className="small muted">{ago(Math.max(0, (s!.slot - f.slot) * 0.4))}</span>
            <span className="tag w">Counted at close</span>
          </div>
        ))}
        {seen.length > 8 && <div className="small muted" style={{ paddingTop: 12 }}>+ {seen.length - 8} more</div>}
      </>}
    <p className="small muted" style={{ marginTop: 12 }}>This window is counted one wallet at a time: when it closes, keepers check the wallet's whole list and vote on it once. Only the first {app?.constants.maxAttemptsPerWindow ?? 50} transactions count.</p>
    {prev && <div style={{ marginTop: 18 }}>
      <div className="ch"><h3>Window {prev.window.toLocaleString()}, being counted</h3><span className="tag">{words(prev.status)}</span></div>
      {prev.deadlineSlot ? <div className="rows"><Row k="Keepers' votes accepted">{s!.slot <= prev.deadlineSlot
        ? `for about ${duration((prev.deadlineSlot - s!.slot) * 0.4)} more`
        : "no longer - the deadline has passed"}{prev.graceSlots ? ` (${duration(prev.graceSlots * 0.4)} after the close)` : ""}</Row></div> : null}
      <CountedTally t={prev.tally} committee={prev.committee} votesNeeded={prev.votesNeeded} />
    </div>}
  </>;
}

/** A closed window's tally for one wallet: the votes, the roll, each entry's guess, the proof. */
function CountedTally({ t, committee, votesNeeded }: { t: WalletTallyView; committee: number; votesNeeded: number }) {
  const hex = (v: number | null) => (v === null ? "?" : v.toString(16));
  const r = t.record;
  return <>
    <div className="rows">
      <Row k="The wallet's tally">{r ? `${r.attempts} attempt${r.attempts === 1 ? "" : "s"}` : "none voted on yet"}</Row>
      <Row k="Keepers' votes">{!r ? "—" : r.confirmed ? `confirmed (${r.votes} of ${committee})` : `${r.votes} of the ${votesNeeded} it needs`}</Row>
      {r && r.versions > 1 && <Row k="Versions voted on">{r.versions} (only one can be confirmed)</Row>}
      <Row k="Roll">{!t.rolled ? "after the reporting deadline" : `target ${hex(t.target)}`}</Row>
      <Row k="Hash win">{!t.rolled ? "—" : t.proven ? "proven" : t.matched === null ? (r?.confirmed ? "list not to hand" : "—") : t.matched ? "matched - waiting for a keeper to prove it" : "no match"}</Row>
    </div>
    {t.entries && t.entries.length > 0 && <div style={{ marginTop: 12 }}>
      {t.entries.slice().reverse().slice(0, 8).map((e) => (
        <div className="tx" key={e.sig}>
          <span className="num ink2" title={e.sig}>{shortKey(e.sig)}</span>
          <span className="small">{e.guess === null ? "Counted" : <>Outcome <span className={e.match ? "nib m" : "nib"}>{hex(e.guess)}</span></>}</span>
          <span className="small muted num">slot {e.slot.toLocaleString()}</span>
          {e.match ? <span className="tag g"><Icon name="check" size={12} />Match</span> : <span className="tag">{e.guess === null ? "Awaiting the roll" : "No match"}</span>}
        </div>
      ))}
      {t.entries.length > 8 && <div className="small muted" style={{ paddingTop: 12 }}>+ {t.entries.length - 8} more</div>}
    </div>}
  </>;
}

function Overview() {
  const { s, chapters, app, hist, wallet, watched, now } = useData();
  const w = s!.current;
  const open = w?.status === "open";
  const odds = app?.constants.oddsDenominator ?? 16;
  const reward = app ? units(app.constants.rewardPerCharacter, 9) : null;
  const split = app?.constants.splitBps;
  const settled = (hist?.windows ?? []).filter((x) => !x.ceremonial);
  const last = settled[settled.length - 1];
  const cur = wallet?.current;
  const n = cur?.attempts ?? 0;
  const left = !w ? Math.max(0, s!.protocol.genesisStartsAt - now) : open ? w.closesAt - now : Math.max(0, s!.protocol.nextWindowEarliestAt - now);
  const elapsed = windowElapsed(s!, now);
  const rest = restOf(w, chapters!, s!.protocol.windowOpen, s!.protocol.nextWindowEarliestAt, now);
  const title = w ? chapters![w.chapter - 1]?.title : "";
  const given = wallet?.blessing ? units(wallet.blessing.solGiven, 9) : 0;
  const mined = wallet ? units(wallet.totals.matured, 9) : 0;
  return (
    <>
      <section className="card hi" style={{ padding: 32 }}>
        <div className="mhero">
          {rest
            ? <Ring rest glyph={REST_GLYPH} waiting={false} elapsed={restElapsed(rest, now)} label="Rest: the meditation between chapters" />
            : <Ring glyph={!w ? "道" : open ? "?" : w.character || "道"} waiting={open} elapsed={elapsed} label={open ? "Hidden until the window closes" : "The latest character revealed"} />}
          <div className="col" style={{ gap: 10 }}>
            {w ? <>
              <div className="muted small" style={{ letterSpacing: ".08em", textTransform: "uppercase" }}>
                {w.ceremonial ? "Ceremonial window" : <><span className="cjk">第{chineseNumber(w.chapter)}章</span> · Chapter {w.chapter}{title ? ` · ${title}` : ""}</>}
              </div>
              <div style={{ fontSize: 26, fontWeight: 500 }}>
                {rest ? <>Meditation: chapter <span className="num">{rest.chapter}</span> is complete</>
                  : open ? <>Character <span className="num">{(s!.protocol.charactersRevealed + 1).toLocaleString()}</span> is being mined</>
                  : <>Window <span className="num">{w.index.toLocaleString()}</span> {w.status === "settled" ? "is settled" : "has closed"}</>}
              </div>
              <div className="small ink2">
                {rest ? `Mining rests between chapters. The last character revealed was ${w.character}; ${w.status === "settled" ? "every reward for it has been paid" : "keepers are finishing its count, roll and payouts"}. Transactions made now aren't attempts: no window is open.`
                  : open ? "It's revealed when the window closes. Then one roll decides every attempt at once."
                  : w.status === "settled" ? `Revealed ${w.character}. Every reward for it has been paid.` : `Revealed ${w.character}. Keepers are finishing the count, the roll and the payouts.`}
              </div>
              <div className="col" style={{ gap: 14, marginTop: 8 }}>
                {open && <BarRow label="Window elapsed" share={elapsed ?? 0} right={`${countdown(now - w.openedAt)} of ${countdown(w.closesAt - w.openedAt)}`} />}
                {w.blessingSlots > 0 && <BarRow label="Blessing slots used" share={w.blessingsUsed / w.blessingSlots} right={`${w.blessingsUsed} of ${w.blessingSlots}`} />}
              </div>
            </> : <>
              <div style={{ fontSize: 26, fontWeight: 500 }}>Genesis hasn't begun</div>
              <div className="small ink2">The first window opens when the countdown ends.</div>
            </>}
          </div>
          <div className="col" style={{ gap: 14, width: "100%" }}>
            <div className="timer">
              <span className="small muted"><Icon name="clock" size={14} /> {!w ? (s!.protocol.phase === "preGenesis" ? "Genesis not started: waiting for operators" : "Genesis begins in") : rest ? (rest.next === null ? "Mining resumes in" : `Chapter ${rest.next} begins in`) : open ? "Revealed in" : "Next window in"}</span>
              <span className="t num">{open && left <= 0 ? "closing…" : left > 0 ? countdown(left) : s!.protocol.phase === "preGenesis" ? "—" : "opening…"}</span>
            </div>
            {w && <div className="rows">
              <Row k={open ? "Taking part so far" : "Took part"}>{w.participants.toLocaleString()} wallet{w.participants === 1 ? "" : "s"}</Row>
              <Row k={open ? "Attempts counted so far" : "Attempts counted"}>{w.tallies && open ? "counted at close" : (w.attemptsCounted ?? w.factsConfirmed).toLocaleString()}</Row>
              {!open && <Row k="Hash winners">{w.hashWinners.toLocaleString()}</Row>}
              <Row k="Reward this character">{w.ceremonial ? "none (ceremonial)" : reward !== null ? `${amount(reward)} ZIRAN` : "—"}</Row>
            </div>}
          </div>
        </div>
      </section>
      <div className="split">
        <section className="card">
          <div className="ch"><h3>{watched ? "This wallet's attempts this window" : "Your attempts this window"}</h3>{cur && <span className="tag c">{cur.counting === "wallet" && open ? `${cur.tally?.seen?.length ?? 0} seen` : `${n} counted`}</span>}</div>
          {!watched ? <p className="empty">Watch a wallet (top right) to see its attempts as the keepers count them.</p>
            : !wallet ? <p className="empty">Reading the wallet…</p>
            : !wallet.blessing ? <p className="empty">This wallet isn't blessed, so its transactions aren't attempts.</p>
            : cur?.counting === "wallet" && cur.tally ? <TallyPanel cur={cur} open={open} />
            : !cur || cur.facts.length === 0 ? <p className="empty">{open ? "No transaction reported yet this window. Indexers report within their next pass." : "No attempts in this window."}</p>
            : <>
              {cur.facts.slice(0, 8).map((f) => (
                <div className="tx" key={f.sig}>
                  <span className="num ink2" title={f.sig}>{shortKey(f.sig)}</span>
                  <span className="small">{f.confirmed ? `Counted by ${f.votes} of ${cur.committee} keepers` : `Reported: ${f.votes} of the ${cur.votesNeeded} votes it needs`}</span>
                  <span className="small muted">{ago(Math.max(0, (s!.slot - f.slot) * 0.4))}</span>
                  {factTag(f)}
                </div>
              ))}
              {cur.factCount > 8 && <div className="small muted" style={{ paddingTop: 12 }}>+ {cur.factCount - 8} more</div>}
            </>}
        </section>
        <section className="card">
          <div className="ch"><h3>{watched ? "Its odds this window" : "Your odds this window"}</h3></div>
          <div className="rows">
            <Row k="Chance of at least one hash win">{n > 0 ? pct(winChance(n, odds), 0) : "—"}</Row>
            <Row k="Hash pool, split among winners">{reward !== null && split ? `${amount((reward * split.hash) / 10_000)} ZIRAN` : "—"}</Row>
            <Row k="If no match: participation weight">{n > 0 ? <>{n}<sup>0.7</sup> = {Math.pow(n, 0.7).toFixed(1)}</> : "—"}</Row>
            <Row k="Lottery ticket">{w && cur?.counted ? `1 of ${Math.max(1, w.participants).toLocaleString()}` : "—"}</Row>
            <Row k="Maturation applied to the reward">{wallet?.blessing ? pct(wallet.blessing.maturation) : "—"}</Row>
          </div>
          <p className="small muted" style={{ marginTop: 12 }}>More attempts raise the chance of a hash win, but every winner splits the same pool. A wallet with no match this window still earns participation, by its attempts^0.7.</p>
        </section>
      </div>
      <div className="g4">
        <Stat icon="users" label="Blessed wallets" value={s!.protocol.blessedWallets.toLocaleString()} sub={w ? `${w.participants.toLocaleString()} ${open ? "taking part now" : "took part in the last window"}` : "none taking part yet"} />
        <Stat icon="mine" label="ZIRAN per participant" value={ziranPerParticipant(last, app) === null ? "—" : amount(ziranPerParticipant(last, app)!)} sub={last ? `window ${last.idx}, on average, before maturation` : "no window has settled yet"} />
        <Stat icon="swap" label="ZIRAN per SOL given" value={given > 0 && mined > 0 ? amount(mined / given) : "—"} sub={wallet?.blessing ? "this wallet, all time (gift and boosts)" : "watch a blessed wallet"} />
        <Stat icon="clock" label="Avg chapter time" value={app?.chapters.avgSecs ? span(app.chapters.avgSecs) : "—"} sub={app?.chapters.finished ? `over ${app.chapters.finished} finished chapter${app.chapters.finished === 1 ? "" : "s"}` : "no chapter has finished yet"} />
      </div>
    </>
  );
}

/** What a blessing takes in SOL besides the gift: Solana's deposits. The wallet's ZIRAN account
 *  is opened with the blessing unless it already has one (it does if it bought ZIRAN first). */
const blessingDeposits = (hasZiranAccount: boolean | undefined) => BLESSING_RECORD_DEPOSIT + (hasZiranAccount ? 0 : TOKEN_ACCOUNT_DEPOSIT);

/** Receiving a blessing with the practice wallet: the gate in front of the button. */
function BlessButton({ onAsk }: { onAsk: () => void }) {
  const { s, app, ownWallet, chapters, now } = useData();
  const w = s!.current;
  const resting = !!chapters && !!restOf(w, chapters, s!.protocol.windowOpen, s!.protocol.nextWindowEarliestAt, now);
  const open = !!w && w.status === "open";
  const giftLamports = BigInt(app?.constants.blessingLamports ?? "100000000");
  const needs = giftLamports + BigInt(blessingDeposits(ownWallet?.hasZiranAccount) + SIGNATURE_FEE);
  const closed = s!.protocol.paused ? "The protocol is paused" : s!.protocol.woundDown ? "The protocol has been wound down"
    : s!.protocol.phase !== "genesis" ? (s!.protocol.phase === "eternalJourney" ? "Blessing ended with Genesis" : "Blessings open when Genesis begins")
    : resting ? "Blessings rest during the meditation" : !open ? "Blessings open with the next window" : w!.blessingsUsed >= w!.blessingSlots ? "This window's blessing slots are all taken" : null;
  return (
    <Gate what="receive your blessing" needs={closed ? undefined : needs}>
      {closed
        ? <button className="btn btn-d block lg" disabled><Icon name="clock" size={15} />{closed}</button>
        : <button className="btn btn-p block lg" onClick={onAsk}><Icon name="gift" size={16} />Receive your blessing</button>}
    </Gate>
  );
}

/** The blessing's confirmation step. It stays open after the blessing lands (the page
 *  behind it changes to "Blessing active" at once), until it is closed. */
function BlessConfirm({ gift, close }: { gift: number; close: () => void }) {
  const { s, app, own, ownWallet } = useData();
  const w = s!.current;
  // What it cost is fixed when the sheet opens: afterwards the wallet has its ZIRAN account.
  const [deposits] = useState(() => blessingDeposits(ownWallet?.hasZiranAccount));
  const [slot] = useState(() => (w ? `slot ${w.blessingsUsed + 1} of ${w.blessingSlots} in window ${w.index}` : "—"));
  if (!own || !w) return null;
  return (
        <Confirm title="Receive your blessing" close={close}
          leaves={[
            ["Blessing gift (becomes the protocol's liquidity)", `${amount(gift)} SOL`],
            [deposits === BLESSING_RECORD_DEPOSIT ? "Solana's deposit for your blessing record" : "Solana's deposits for your blessing record and ZIRAN account", `${amount(deposits / 1e9)} SOL`],
            ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
          ]}
          arrives={[
            ["A blessed wallet, for good", slot],
            ["Maturation starts at", app ? pct(Number(app.constants.maturation.start) / Number(app.constants.maturation.one), 0) : "50%"],
          ]}
          note={<>You hold {ownWallet ? amount(units(ownWallet.sol, 9)) : "—"} SOL. The gift isn't refundable. From then on, every successful transaction this wallet pays the fee for while a window is open is a mining attempt (its first {app?.constants.maxAttemptsPerWindow ?? 50} in a window count).</>}
          done="Your wallet is blessed."
          run={() => signAndSend((info) => transactionOf(blessInstruction(info.programs, new PublicKey(own), w.index), new PublicKey(own), info.blockhash))} />
  );
}

/** The Blessing tab. The confirmation sheet lives here, above both of the tab's faces, so it
 *  survives the change from "Receive your blessing" to "Blessing active". */
function Blessing() {
  const { app, own } = useData();
  const [asking, ask] = useState(false);
  // An acceleration's figures, fixed when its sheet opens (the cost rises the moment it lands).
  const [boost, setBoost] = useState<null | Boost>(null);
  return (
    <>
      {asking && <BlessConfirm gift={app ? units(app.constants.blessingLamports, 9) : 0.1} close={() => ask(false)} />}
      {boost && own && (
        <Confirm title="Accelerate maturation" close={() => setBoost(null)}
          leaves={[
            [`Acceleration ${boost.number} of ${boost.max} (becomes the protocol's liquidity)`, `${amount(Number(boost.cost) / 1e9)} SOL`],
            ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
          ]}
          arrives={[
            ["Maturation, at once", `${pct(boost.from)} → ${pct(Math.min(1, boost.from + boost.bonus))}`],
            ["The next acceleration", boost.number >= boost.max || boost.after === null ? "none: this is the last one" : Math.min(1, boost.from + boost.bonus) >= 1 ? "none: the wallet is then fully matured" : `${amount(Number(boost.after) / 1e9)} SOL, after a ${span(boost.cooldownSecs)} cooldown`],
          ]}
          note={<>Each acceleration costs {boost.step} the one before. It isn't refundable. Maturation also rises by itself with time; this only brings it forward.</>}
          done="Accelerated."
          run={() => signAndSend((info) => transactionOf(accelerateInstruction(info.programs, new PublicKey(own)), new PublicKey(own), info.blockhash))} />
      )}
      <BlessingBody onAsk={() => ask(true)} onBoost={setBoost} />
    </>
  );
}

interface Boost { cost: bigint; after: bigint | null; step: string; number: number; max: number; from: number; bonus: number; cooldownSecs: number }

/** 40A: how much more each acceleration costs than the last, in words ("1.5 times"), from the chain's genesis record. */
const stepWords = (m?: { stepNum: string; stepDen: string }) => {
  const x = m ? Number(m.stepNum) / Number(m.stepDen) : 1.5;
  return x === 2 ? "twice" : `${x.toLocaleString("en-US", { maximumFractionDigits: 3 })} times`;
};

function BlessingBody({ onAsk, onBoost }: { onAsk: () => void; onBoost: (b: Boost) => void }) {
  const { s, wallet, watched, isOwn, app, now } = useData();
  const w = s!.current;
  const b = wallet?.blessing;
  const gift = app ? units(app.constants.blessingLamports, 9) : 0.1;
  const m = app?.constants.maturation;
  const slotsLeft = w && w.status === "open" ? w.blessingSlots - w.blessingsUsed : null;
  if (!b) {
    return (
      <section className="card hi col" style={{ maxWidth: 760, margin: "0 auto", width: "100%", padding: 36, gap: 24 }}>
        <div style={{ textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <span className="chipc" style={{ width: 56, height: 56, borderRadius: 16 }}><Icon name="gift" size={26} /></span>
          <h2 style={{ fontSize: 26, fontWeight: 500 }}>Receive your blessing</h2>
          <p className="ink2">{watched && wallet && !isOwn ? `The wallet you're watching (${shortKey(watched)}) isn't blessed.` : "Begin your journey on the path"}</p>
        </div>
        <div className="g3">
          <div className="feat"><span className="chipc"><Icon name="gift" /></span><div><h3>A one-time gift</h3><p>{amount(gift)} SOL blesses your wallet for good. It becomes the protocol's own liquidity (part may first top up the deposit float).</p></div></div>
          <div className="feat"><span className="chipc"><Icon name="bolt" /></span><div><h3>Passive mining</h3><p>Every successful transaction you pay the fee for while a window is open, after blessing, is an attempt. Nothing to run.</p></div></div>
          <div className="feat"><span className="chipc"><Icon name="book" /></span><div><h3>Reveal wisdom</h3><p>Help reveal the Tao Te Ching, one character each window.</p></div></div>
        </div>
        <div className="giftbox">
          <div><div style={{ fontWeight: 500 }}>Blessing gift</div>
            <div className="small muted">One per wallet · non-refundable · {slotsLeft === null ? "blessings open with the next window" : `${slotsLeft} of ${w!.blessingSlots} slots left this window`}</div></div>
          <div className="num" style={{ fontSize: 24 }}>{amount(gift)} SOL</div>
        </div>
        <BlessButton onAsk={onAsk} />
      </section>
    );
  }
  const next = b.nextAcceleration;
  const mined = units(wallet!.totals.matured, 9), given = units(b.solGiven, 9);
  return (
    <div className="g2">
      <section className="card hi col" style={{ gap: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <span className="chipc" style={{ width: 52, height: 52 }}><Icon name="gift" size={24} /></span>
          <div><h2 style={{ fontSize: 22, fontWeight: 500 }}>Blessing active</h2><p className="ink2 small num">{shortKey(wallet!.address)} · blessed in window {b.blessedInWindow}</p></div>
        </div>
        <div className="g2" style={{ gap: 14 }}>
          <Stat card={false} big={false} label="Blessed since" value={day(b.blessedAt)} />
          <Stat card={false} big={false} label="Time on the path" value={span(now - b.blessedAt)} />
          <Stat card={false} big={false} label="ZIRAN mined" value={amount(mined)} />
          <Stat card={false} big={false} label="ZIRAN per SOL given" value={given > 0 && mined > 0 ? amount(mined / given) : "—"} />
        </div>
        <div>
          <BarRow glow label="Wallet maturation" share={b.maturation} right={pct(b.maturation)} />
          <div className="small muted" style={{ marginTop: 8 }}>
            {m ? `${pct(Number(m.start) / Number(m.one), 0)} at blessing → 100% after ${span(m.periodSecs)}.` : ""} The unmatured part of each reward goes to the treasury.
            {b.maturation < 1 ? ` Fully matured in ${span(Math.max(0, b.fullyMaturedAt - now))} without further accelerations.` : ""}
          </div>
        </div>
      </section>
      <section className="card col" style={{ gap: 18 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}><span className="chipc"><Icon name="bolt" /></span><h3 style={{ fontSize: 17, fontWeight: 500 }}>Maturation acceleration</h3></div>
        <div className="g2" style={{ gap: 14 }}>
          <Stat card={false} big={false} label="Accelerations used" value={`${b.accelerations} / ${m?.max ?? 7}`} />
          <Stat card={false} big={false} label="Next cost" value={next.costLamports ? `${amount(units(next.costLamports, 9))} SOL` : "—"} />
        </div>
        <p className="small ink2">Each acceleration adds {m ? pct(Number(m.bonus) / Number(m.one), 0) : "5%"} maturation at once. Each costs {stepWords(m)} the one before, and there's a {m ? span(m.cooldownSecs) : "3-day"} cooldown between them.</p>
        {next.costLamports && !next.available && next.at !== undefined && (
          <div className="timer"><span className="small muted">Next acceleration available in</span><span className="num" style={{ fontSize: 22 }}>{span(next.at - now)}</span></div>
        )}
        {!next.costLamports || !next.available
          ? <button className="btn btn-d block lg" disabled><Icon name="clock" size={15} />{next.why === "all used" ? "All accelerations used" : next.why === "fully matured" ? "Already fully matured" : "On cooldown"}</button>
          : s!.protocol.paused || s!.protocol.woundDown || s!.protocol.phase !== "genesis"
          ? <button className="btn btn-d block lg" disabled><Icon name="clock" size={15} />{s!.protocol.paused ? "The protocol is paused" : s!.protocol.woundDown ? "The protocol has been wound down" : "Acceleration ended with Genesis"}</button>
          : (
            <Gate what="accelerate" needs={BigInt(next.costLamports) + BigInt(SIGNATURE_FEE)}>
              <button className="btn btn-p block lg" onClick={() => onBoost({
                cost: BigInt(next.costLamports!), after: next.afterLamports ? BigInt(next.afterLamports) : null, step: stepWords(m),
                number: b.accelerations + 1, max: m?.max ?? 7, from: b.maturation,
                bonus: m ? Number(m.bonus) / Number(m.one) : 0.05, cooldownSecs: m?.cooldownSecs ?? 0,
              })}><Icon name="bolt" size={16} />Accelerate for {amount(units(next.costLamports, 9))} SOL</button>
            </Gate>
          )}
      </section>
    </div>
  );
}

function Statistics() {
  const { s, app, hist, chapters } = useData();
  const c = app?.community;
  const settled = (hist?.windows ?? []).filter((x) => !x.ceremonial);
  const last = settled[settled.length - 1];
  const busiest = settled.reduce<typeof last | undefined>((a, x) => (!a || x.facts > a.facts ? x : a), undefined);
  const ch = currentChapter(chapters);
  const blessingsThisChapter = ch ? settled.filter((x) => x.chapter === ch.chapter).reduce((a, x) => a + x.blessings, 0) + (s!.current?.chapter === ch.chapter && s!.current.status !== "settled" ? s!.current.blessingsUsed : 0) : 0;
  const pace = app?.constants.pace ?? 1;
  return (
    <>
      <div className="g2">
        <section className="card"><div className="ch"><h3>Network statistics</h3></div><div className="rows">
          <Row k="Blessed wallets">{s!.protocol.blessedWallets.toLocaleString()}</Row>
          <Row k="Attempts counted, all time">{c ? c.lifetime.attempts.toLocaleString() : "—"}</Row>
          <Row k="Hash wins (a wallet in a window)">{c ? c.lifetime.hashWins.toLocaleString() : "—"}</Row>
          <Row k="ZIRAN per participant, last window">{ziranPerParticipant(last, app) === null ? "—" : amount(ziranPerParticipant(last, app)!)}</Row>
          <Row k={`Attempts in the last 24 h${pace !== 1 ? ` (${span(app!.constants.daySecs)} here)` : ""}`}>{c ? c.periods.day.attempts.toLocaleString() : "—"}</Row>
          <Row k="Busiest window">{busiest ? `${busiest.facts.toLocaleString()} attempts · window ${busiest.idx}` : "—"}</Row>
        </div></section>
        <section className="card"><div className="ch"><h3>Chapter progress</h3></div><div className="rows">
          <Row k="Current chapter">{ch ? `${ch.chapter} of 81` : "all 81 revealed"}</Row>
          <Row k="Characters revealed">{s!.protocol.charactersRevealed.toLocaleString()} / {s!.protocol.totalCharacters.toLocaleString()}</Row>
          <Row k="Avg chapter time">{app?.chapters.avgSecs ? span(app.chapters.avgSecs) : "—"}</Row>
          <Row k="Fastest chapter">{app?.chapters.fastest ? `${span(app.chapters.fastest.secs)} · ch. ${app.chapters.fastest.chapter}` : "—"}</Row>
          <Row k="Slowest chapter">{app?.chapters.slowest ? `${span(app.chapters.slowest.secs)} · ch. ${app.chapters.slowest.chapter}` : "—"}</Row>
          <Row k="Blessings this chapter">{blessingsThisChapter.toLocaleString()}</Row>
        </div></section>
      </div>
      <section className="card"><div className="ch"><h3>How hard wallets mine</h3><span className="small muted">every wallet in every window it took part in</span></div>
        {c?.demographics ? (
          <div className="col">
            <BarRow label="Casual (1–5 attempts a window)" share={c.demographics.casual} />
            <BarRow label="Active (6–30 a window)" share={c.demographics.active} />
            <BarRow label="Intense (31+ a window)" share={c.demographics.intense} />
          </div>
        ) : <p className="empty">Appears once a window with participants settles.</p>}
      </section>
    </>
  );
}

function Monitor() {
  const { s, wallet, watched, watch, app, walletError } = useData();
  const [text, setText] = useState(watched ?? "");
  useEffect(() => { setText(watched ?? ""); }, [watched]);
  const valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text.trim());
  const odds = app?.constants.oddsDenominator ?? 16;
  const w = s!.current;
  const open = w?.status === "open";
  const n = wallet?.current?.attempts ?? 0;
  const lf = wallet?.lastFacts;
  const hex = (v: number | null) => (v === null ? "?" : v.toString(16));
  const given = wallet?.blessing ? units(wallet.blessing.solGiven, 9) : 0;
  const mined = wallet ? units(wallet.totals.matured, 9) : 0;
  return (
    <>
      <div className="split">
        <section className="card col">
          <div><h2 style={{ fontSize: 18, fontWeight: 500 }}>Wallet monitor</h2><p className="small ink2">Watch any wallet's attempts in the current window.</p></div>
          <form className="col" onSubmit={(e) => { e.preventDefault(); if (valid) watch(text.trim()); }}>
            <label className="small muted" htmlFor="mw">Solana wallet address</label>
            <input className="txt num" id="mw" value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste an address" />
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button className="btn btn-p" disabled={!valid || text.trim() === watched}>Start monitoring</button>
              {watched && <button type="button" className="btn btn-g" onClick={() => watch(null)}>Stop monitoring</button>}
            </div>
          </form>
          {walletError && watched && <p className="small down">Can't read that wallet: {walletError}</p>}
          <Note>A transaction counts if it succeeds, the wallet pays its fee, and it lands while the window is open, after the wallet's blessing; only the first {app?.constants.maxAttemptsPerWindow ?? 50} in a window count. Its outcome is rolled once the window's reporting deadline has passed.</Note>
        </section>
        <section className="card hi" style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
          <div className={open ? "ring sm wait" : "ring sm"}><span className="gl">{!w ? "道" : open ? "?" : w.character || "道"}</span></div>
          <div className="rows" style={{ flex: 1, minWidth: 220 }}>
            <Row k={open ? "Now mining" : "Last revealed"}>{w ? (open ? `character ${(s!.protocol.charactersRevealed + 1).toLocaleString()}` : `${w.character} · window ${w.index}`) : "—"}</Row>
            <Row k="Hex target">{open ? "shown at close" : lf && lf.window === w?.index ? hex(lf.target) : "—"}</Row>
            <Row k="Attempts counted">{wallet ? n : "—"}</Row>
            <Row k="Chance of a hash win">{n > 0 ? pct(winChance(n, odds), 0) : "—"}</Row>
          </div>
        </section>
      </div>
      <div className="g4">
        <Stat label="Attempts" value={wallet ? wallet.totals.attempts.toLocaleString() : "—"} sub="counted, in settled windows" />
        <Stat label="Windows with a hash win" value={wallet ? wallet.totals.hashWinWindows.toLocaleString() : "—"} sub={wallet ? `of ${wallet.totals.windows.toLocaleString()} taken part in` : "watch a wallet"} />
        <Stat label="ZIRAN per SOL given" value={given > 0 && mined > 0 ? amount(mined / given) : "—"} sub={wallet?.blessing ? `${amount(given)} SOL: gift and boosts` : "—"} />
        <Stat label="ZIRAN mined" value={wallet ? amount(mined) : "—"} sub="hash wins, participation and lottery" />
      </div>
      <section className="card">
        <div className="ch"><h3>Transaction history</h3>{lf && <span className="small muted">Window {lf.window} · settled · revealed {lf.character}</span>}</div>
        {!watched ? <p className="empty">Start monitoring a wallet to see its transactions and their outcomes.</p>
          : lf && lf.counting === "wallet" && !lf.listKept ? <p className="empty">This site didn't keep the list behind the wallet's tally for window {lf.window} (no indexer handed it over in time), so its transactions can't be shown - only its count.</p>
          : !lf || lf.facts.length === 0 ? <p className="empty">{wallet ? "No settled window with this wallet's transactions on record yet." : "Reading the wallet…"}</p>
          : lf.facts.map((f) => (
            <div className="tx" key={f.sig}>
              <span className="num ink2" title={f.sig}>{shortKey(f.sig)}</span>
              <span className="small">{f.guess === null ? "Not rolled (it wasn't confirmed in time)" : <>Outcome <span className={f.won ? "nib m" : "nib"}>{hex(f.guess)}</span> · target <span className="nib">{hex(lf.target)}</span></>}</span>
              <span className="small muted num">slot {f.slot.toLocaleString()}</span>
              {f.won ? <span className="tag g"><Icon name="check" size={12} />Match</span> : <span className="tag">{f.guess === null ? "Not counted" : "No match"}</span>}
            </div>
          ))}
        {lf && lf.counting === "wallet" && lf.listKept && lf.facts.some((f) => f.won) && !lf.proven && <p className="small down" style={{ marginTop: 12 }}>A transaction matched, but no keeper proved it before the window was finalized, so it wasn't counted as a hash win.</p>}
      </section>
    </>
  );
}
