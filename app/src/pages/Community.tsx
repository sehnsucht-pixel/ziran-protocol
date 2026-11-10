// Community (103D, 103F): the protocol as a whole - the supply (76P, the Supply page's
// numbers), each window's NFTs, seats, proofs, tickets and difficulty from the almanac, the
// lifetime totals the NFTs carry, who holds the NFTs, and the NFTs that have earned most.
// Everything is read from what the chain keeps; nothing is scanned from history.
import { getMint } from "@solana/spl-token";
import { useState } from "react";
import { DRAWS_PER_WINDOW, LOTTERY, allNftTotals, drawTimes, holderSpread, readEntries } from "../../../client/src";
import { usePoll, useChain } from "../chain";
import { amount, compact, pct } from "../format";
import { BarRow, Note, Stat, Tabs } from "../ui";
import { HealthCard, HelpCard } from "./Keep";

const PER_WINDOW = 100_000_000 / 5288;
type Metric = "nfts" | "seats" | "proofs" | "tickets" | "difficulty";
const METRICS: [Metric, string][] = [["nfts", "NFTs"], ["seats", "Seats"], ["proofs", "Proofs"], ["tickets", "Tickets"], ["difficulty", "Difficulty"]];

export default function Community() {
  const { z, clock, now } = useChain();
  const [metric, setMetric] = useState<Metric>("seats");
  const revealed = clock && z ? (clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next : clock.kind === "complete" ? 5288 : z.timing.first) : 0;
  const lastClosed = revealed - 1; // windows before the one being mined have ended

  const s = usePoll(z ? async () => {
    const m = await getMint(z.conn, z.addr.ziranMint, "confirmed");
    const l = await z.ledger();
    return {
      supply: Number(m.supply) / 1e9, nfts: (l.nftCount - l.burned) as number, minted: l.nftCount as number, burned: l.burned as number,
      transmuted: l.transmuted as number, transmuteBurned: Number(l.transmuteBurned.toString()) / 1e9,
    };
  } : null, 30_000);
  const windows = usePoll(z && lastClosed >= z.timing.first ? () => readEntries(z, z.timing.first, lastClosed) : null, 60_000, [lastClosed]);
  // The two whole-collection scans: every 2 minutes (114F).
  // Every NFT's totals and who holds them: read once a visit, then every 10 minutes (120D) -
  // they move slowly, and each read covers every NFT.
  const nfts = usePoll(z ? () => allNftTotals(z) : null, 600_000);
  const spread = usePoll(z ? () => holderSpread(z) : null, 600_000);
  if (!z || !clock) return null;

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
        <Stat label="Holders" value={spread ? spread.holders.toLocaleString() : "…"} sub={spread ? `the largest holds ${spread.most.toLocaleString()}` : "reading…"} icon="user" />
        <Stat label="Hash wins" value={nfts ? hashWins.toLocaleString() : "…"} sub={nfts ? `of ${proofs.toLocaleString()} paid proofs · ${lotteries} lotteries` : "reading…"} icon="bolt" />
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

      <section className="g2">
        <section className="card">
          <div className="ch"><h3>Who holds the NFTs</h3></div>
          {!spread ? <p className="empty">Reading…</p> : spread.nfts === 0 ? <p className="empty">No NFTs yet.</p> : (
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
        {!nfts ? <p className="empty">Reading…</p> : top.length === 0 ? <p className="empty">No seat has been paid yet.</p> : (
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
