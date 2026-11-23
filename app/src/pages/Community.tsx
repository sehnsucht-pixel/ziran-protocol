// Community (103D, 103F): the protocol as a whole - the supply (76P, the Supply page's
// numbers), each window's NFTs, seats, proofs, tickets and difficulty from the almanac, the
// lifetime totals the NFTs carry, who holds the NFTs, and the NFTs that have earned most.
// Everything is read from what the chain keeps; nothing is scanned from history.
import { useState } from "react";
import { DRAWS_PER_WINDOW, LOTTERY, allNftTotals, drawTimes, holderSpread, readEntries } from "../../../client/src";
import { supplyFrom, withLatest } from "../communityreads";
import { problemOf, usePoll, useChain, useViewSnap } from "../chain";
import { amount, compact, pct } from "../format";
import { BarRow, Note, Stat, Tabs } from "../ui";
import { HealthCard, HelpCard } from "./Keep";

const PER_WINDOW = 100_000_000 / 5288;
/** In place of the whole-collection panels until they're read (152I-A). */
const NOT_READ = "Not read yet: tap Show above.";
type Metric = "nfts" | "seats" | "proofs" | "tickets" | "difficulty";
const METRICS: [Metric, string][] = [["nfts", "NFTs"], ["seats", "Seats"], ["proofs", "Proofs"], ["tickets", "Tickets"], ["difficulty", "Difficulty"]];

export default function Community() {
  const { z, clock, now } = useChain();
  const [metric, setMetric] = useState<Metric>("seats");
  const revealed = clock && z ? (clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next : clock.kind === "complete" ? 5288 : z.timing.first) : 0;
  const lastClosed = revealed - 1; // windows before the one being mined have ended

  // The supply and NFT counts ride on the shared reading (152H-A): the ledger is in it already,
  // and ZIRAN's mint comes along in the same call - no reads of their own.
  const snap = useViewSnap(z ? [z.addr.ziranMint] : []);
  const s = z ? supplyFrom(z.addr.ziranMint, snap) : null;
  // Every closed window's entry: read again once each window closes and every 10 minutes; the
  // ones the shared reading holds (the newest) are always its latest (152H-C).
  const read = usePoll(z && lastClosed >= z.timing.first ? () => readEntries(z, z.timing.first, lastClosed) : null, 600_000, [lastClosed]);
  const windows = read ? withLatest(read, snap) : undefined;
  // Every NFT's totals and who holds them cover every NFT there is - at the full 215,859 a
  // read is tens of megabytes, which public nodes refuse. Read only when asked, then kept for
  // the visit (152I-A).
  const [shown, setShown] = useState(false);
  const [nfts, setNfts] = useState<Awaited<ReturnType<typeof allNftTotals>>>();
  const [spread, setSpread] = useState<Awaited<ReturnType<typeof holderSpread>>>();
  const [scan, setScan] = useState<{ busy: boolean; problem: string | null }>({ busy: false, problem: null });
  const show = async () => {
    if (!z || scan.busy) return;
    setShown(true);
    setScan({ busy: true, problem: null });
    try {
      const [a, b] = await Promise.all([allNftTotals(z), holderSpread(z)]);
      setNfts(a);
      setSpread(b);
      setScan({ busy: false, problem: null });
    } catch (e) {
      setScan({ busy: false, problem: `The node didn't answer this read: ${problemOf(e)}. Some nodes refuse reads of every NFT at once.` });
    }
  };
  if (!z || !clock) return null;
  const waiting = shown ? (scan.busy ? "reading…" : scan.problem ? "not read" : "") : "tap Show below";

  // --- Supply (76P) ---
  const counted = revealed - z.timing.first;
  const offered = counted * PER_WINDOW;
  const left = (5288 - revealed) * PER_WINDOW;
  let nftsOffered = 0;
  for (let w = z.timing.first; w <= Math.min(revealed, 5287); w++) {
    for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
      const dt = drawTimes(z.timing, w, d);
      if (dt && dt.end <= now) nftsOffered += z.slotsIn(w, d);
    }
  }

  // --- Lifetime totals, from the NFTs' own records (93B) ---
  const sum = (f: (n: NonNullable<typeof nfts>[number]) => number) => (nfts ?? []).reduce((a, n) => a + f(n), 0);
  const seats = sum((n) => n.seats);
  const proofs = sum((n) => n.proofs);
  const hashWins = sum((n) => n.hashWins);
  const lotteries = (windows ?? []).filter((e) => e.lottery === LOTTERY.drawn).length;
  const agedOut = (windows ?? []).filter((e) => e.agedOut).length;
  const top = [...(nfts ?? [])].sort((a, b) => (b.paid > a.paid ? 1 : b.paid < a.paid ? -1 : a.number - b.number)).slice(0, 10).filter((n) => n.paid > 0n);

  // --- Each window (the last 60 closed) ---
  const recent = (windows ?? []).filter((e) => e.closedSlot !== 0).slice(-60);
  const value = (e: (typeof recent)[number]) =>
    metric === "nfts" ? e.nftCount : metric === "seats" ? e.seats : metric === "proofs" ? e.proofs : metric === "tickets" ? e.tickets : e.maxDifficulty;
  const most = recent.reduce((m, e) => Math.max(m, value(e)), 0);
  const label: Record<Metric, string> = {
    nfts: "NFTs that existed when it closed (each seat's budget is the window's reward divided by these)",
    seats: "Seats that mined it (NFTs with at least one proof)",
    proofs: "Proofs counted, at most 50 a seat",
    tickets: "Tickets its draws took",
    difficulty: "The highest ticket difficulty its draws asked, in bits",
  };

  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">Community</span>
          <h1>Everyone, together</h1>
          <p>The supply, each window's mining, who holds the NFTs and which have earned most - all read straight from the chain.</p>
        </div>
      </div>

      <section className="g4">
        <Stat label="ZIRAN in existence" value={s ? compact(s.supply) : "…"} sub={s ? `of ${compact(offered)} offered so far · ${s.transmuted.toLocaleString()} NFTs transmuted, ${compact(s.transmuteBurned)} ZIRAN burned` : `of ${compact(offered)} offered so far`} icon="flame" />
        <Stat label="NFTs" value={s ? s.nfts.toLocaleString() : "…"} sub={s ? `${s.minted.toLocaleString()} minted of ${nftsOffered.toLocaleString()} offered · ${s.burned.toLocaleString()} burned · 215,859 ever` : "reading…"} icon="gift" />
        <Stat label="Holders" value={spread ? spread.holders.toLocaleString() : "…"} sub={spread ? `the largest holds ${spread.most.toLocaleString()}` : waiting} icon="user" />
        <Stat label="Hash wins" value={nfts ? hashWins.toLocaleString() : "…"} sub={nfts ? `of ${proofs.toLocaleString()} paid proofs · ${lotteries} lotteries` : waiting} icon="bolt" />
      </section>

      <HealthCard />
      <HelpCard />

      <section className="card">
        <div className="ch"><h3>Each window</h3><Tabs value={metric} onChange={setMetric} items={METRICS} /></div>
        {!windows ? <p className="empty">Reading the almanac…</p> : recent.length === 0 ? <p className="empty">No window has closed yet.</p> : (
          <>
            <div role="group" aria-label={`${label[metric]}, for the last ${recent.length} windows: each opens its character`} style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 140, marginTop: 8 }}>
              {recent.map((e) => (
                <a key={e.window} className="wbar" href={`#/char/${e.window + 1}`} title={`Window ${e.window + 1}: ${value(e).toLocaleString()} - open its character`} aria-label={`Window ${e.window + 1}: ${value(e).toLocaleString()}`} style={{ flex: 1, minWidth: 2, maxWidth: 28, height: `${most ? Math.max(2, (value(e) / most) * 100) : 0}%`, background: "#1B9CCB", borderRadius: "2px 2px 0 0" }} />
              ))}
            </div>
            <div className="barl" style={{ marginTop: 6 }}><span className="small muted">window {recent[0].window + 1}</span><span className="small muted">window {recent[recent.length - 1].window + 1}</span></div>
            <p className="small muted" style={{ marginTop: 6 }}>{label[metric]}. The last {recent.length} closed window{recent.length === 1 ? "" : "s"}; the highest {most.toLocaleString()}. Tap a bar for its character's page.</p>
          </>
        )}
      </section>

      {!nfts && (
        <section className="card" id="every-nft">
          <div className="ch"><h3>Every NFT's totals and holders</h3>
            <button className="btn btn-g" style={{ minHeight: 32, padding: "0 12px", fontSize: 13 }} onClick={() => void show()} disabled={scan.busy}>{scan.busy ? "Reading…" : scan.problem ? "Try again" : "Show"}</button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Who holds the NFTs, the lifetime totals and the NFTs that have earned most come from one read of every NFT there is. That read grows with every mint, so it's made only when you ask, then kept while this page is open.</p>
          {scan.problem && <p className="small" style={{ marginTop: 8, color: "var(--warn)" }}>{scan.problem}</p>}
        </section>
      )}

      <section className="g2">
        <section className="card">
          <div className="ch"><h3>Who holds the NFTs</h3></div>
          {!spread ? <p className="empty">{NOT_READ}</p> : spread.nfts === 0 ? <p className="empty">No NFTs yet.</p> : (
            <div className="rows" style={{ gap: 14, display: "grid" }}>
              <BarRow label="The largest holder" share={spread.largest} right={pct(spread.largest)} />
              <BarRow label="The top 1% of holders" share={spread.top1pct} right={pct(spread.top1pct)} />
              <BarRow label="The top 10% of holders" share={spread.top10pct} right={pct(spread.top10pct)} />
              <BarRow label="The top 100 holders" share={spread.top100} right={pct(spread.top100)} glow />
            </div>
          )}
          <p className="small muted" style={{ marginTop: 12 }}>Shares of all {spread ? spread.nfts.toLocaleString() : "…"} NFTs, by wallet. One person can hold many wallets, so this is the least spread it could be hiding, not the most.</p>
        </section>

        <section className="card">
          <div className="ch"><h3>Lifetime</h3></div>
          <div className="rows">
            <div className="row"><span className="k">Seats paid</span><span className="num">{nfts ? seats.toLocaleString() : "…"}</span></div>
            <div className="row"><span className="k">Proofs in them</span><span className="num">{nfts ? proofs.toLocaleString() : "…"}</span></div>
            <div className="row"><span className="k">Hash wins</span><span className="num">{nfts ? `${hashWins.toLocaleString()} · expected about ${Math.round(proofs / 64).toLocaleString()}` : "…"}</span></div>
            <div className="row"><span className="k">Lotteries drawn</span><span className="num">{windows ? lotteries.toLocaleString() : "…"}</span></div>
            <div className="row"><span className="k">Rolls aged out (hash and lottery void)</span><span className="num">{windows ? (agedOut ? `${agedOut} window${agedOut === 1 ? "" : "s"}` : "none") : "…"}</span></div>
          </div>
          <p className="small muted" style={{ marginTop: 12 }}>ZIRAN paid and hash wins are kept on each NFT, not per window, so they're shown in all here.</p>
        </section>
      </section>

      <section className="card">
        <div className="ch"><h3>The NFTs that have earned most</h3></div>
        {!nfts ? <p className="empty">{NOT_READ}</p> : top.length === 0 ? <p className="empty">No seat has been paid yet.</p> : (
          <div className="rows">
            {top.map((n, i) => (
              <div className="row" key={n.number}>
                <span className="k">{i + 1}. <a href={`#/nfts/${n.number}`}>#{n.number}</a> · chapter {n.chapter}</span>
                <span className="num">{amount(Number(n.paid) / 1e9)} ZIRAN · {n.seats} seat{n.seats === 1 ? "" : "s"} · {n.hashWins} hash win{n.hashWins === 1 ? "" : "s"}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="ch"><h3>The most that can still exist</h3></div>
        <BarRow label="Minted, of what ended windows offered" share={s && offered ? s.supply / offered : 0} right={s && offered ? `${amount(s.supply)} of ${amount(offered)}` : "–"} glow />
        <div style={{ height: 12 }} />
        <BarRow label="Minted + everything still to offer, against 100M" share={s ? (s.supply + left) / 100_000_000 : 0} right={s ? `${compact(s.supply + left)} of 100M` : "–"} />
        <p className="small muted" style={{ marginTop: 12 }}>Each window offers {amount(PER_WINDOW)} ZIRAN to its seats. Empty seats and the unmatured part of pay are never minted, so the final supply depends on how many seats are filled.</p>
      </section>
      {z.timing.first > 0 && <Note>This play chain began at character {z.timing.first + 1}, so the windows before it offered nothing.</Note>}
    </div>
  );
}
