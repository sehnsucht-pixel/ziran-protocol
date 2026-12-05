// You (103A-103C): one wallet's own record - its tickets, NFTs, mining, ZIRAN and costs -
// added up from its own transactions on the chain. This browser keeps the result and asks
// the chain only for newer transactions on the next visit. Any wallet can be looked up by
// address at #/you/<address>, the same way: nothing here is private, it's all on chain.
import { PublicKey } from "@solana/web3.js";
import { useEffect, useMemo, useState } from "react";
import { type WalletHistory, walletHistory } from "../../../client/src";
import { cacheKey, cached, keep } from "../historycache";
import { heldNfts, problemOf, usePoll, useChain } from "../chain";
import { amount, shortKey } from "../format";
import { BarRow, Note, Stat } from "../ui";

/** #/you/<address> looks up another wallet. */
function addressInHash(): string | null {
  const m = /^#\/?you\/([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(window.location.hash);
  return m ? m[1] : null;
}

/** Another wallet's first read stops at its newest this many transactions (120E). */
const FOREIGN_FIRST = 2_000;

const sol = (lamports: number) => amount(lamports / 1e9);
const zir = (raw: string | bigint) => amount(Number(BigInt(raw)) / 1e9);

export default function You() {
  const { z, wallet, now } = useChain();
  const [lookup, setLookup] = useState<string | null>(addressInHash);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    const on = () => setLookup(addressInHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const who = useMemo(() => {
    try { return lookup ? new PublicKey(lookup) : wallet?.publicKey ?? null; } catch { return null; }
  }, [lookup, wallet?.publicKey.toBase58()]);
  const [h, setH] = useState<WalletHistory | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<number | null>(null);

  // The history: what this browser kept, then anything newer from the chain. Your own wallet's
  // every 20 s; another wallet's only when asked, the newest 2,000 first (120E, O-05) - a link
  // to a busy address mustn't set every visitor's browser reading its whole history. One read
  // at a time: a tick while one is running is skipped.
  const own = !lookup || (wallet?.publicKey.toBase58() === lookup);
  const [asked, setAsked] = useState<{ max?: number } | null>(null);
  useEffect(() => { setAsked(null); }, [lookup]);
  useEffect(() => {
    if (!z || !who) return;
    let stop = false;
    let running = false;
    const key = cacheKey(z, who.toBase58());
    const start = cached(key);
    setH(start ?? null);
    if (!own && !asked) return;
    const read = async (from?: WalletHistory, max?: number) => {
      if (running) return from;
      running = true;
      // 165C: what's been counted so far is kept after each page, so a read that fails partway
      // (or a closed tab) carries on from there next time rather than starting over.
      let sofar = from;
      try {
        setProblem(null);
        const next = await walletHistory(z, who, from, {
          max,
          onProgress: (n) => { if (!stop) { setProgress(n); setWaiting(null); } },
          onPage: (p) => { sofar = p; keep(key, p); },
          onWait: (ms) => !stop && setWaiting(Math.round(ms / 1000)),
        });
        if (stop) return next;
        setProgress(null);
        setWaiting(null);
        setH(next);
        keep(key, next);
        return next;
      } catch (e) {
        if (!stop) { setProblem(problemOf(e)); setProgress(null); setWaiting(null); }
        return sofar;
      } finally {
        running = false;
      }
    };
    // "Read everything" starts again from the oldest, uncapped.
    let last = asked?.max === undefined && start?.capped ? undefined : start;
    void read(last, own ? undefined : asked?.max).then((n) => { last = n; });
    if (!own) return () => { stop = true; };
    const i = setInterval(() => { void read(last).then((n) => { last = n; }); }, 20_000);
    return () => { stop = true; clearInterval(i); };
  }, [z, who?.toBase58(), own, asked]);

  // NFTs held now, and each one's maturation, from the chain.
  const held = usePoll(z && who ? async () => {
    const list = await heldNfts(z, who);
    // Their records in batches of 100 (one request each), not one by one.
    const out: ((typeof list)[number] & { heldSince: number; sameHolder: boolean; mintedAt: number })[] = [];
    for (let i = 0; i < list.length; i += 100) {
      const part = list.slice(i, i + 100);
      const recs = await z.acct.nftRecord.fetchMultiple(part.map((n) => z.addr.nftRecord(n.number)));
      part.forEach((n, j) => {
        const r = recs[j];
        if (r) out.push({ ...n, heldSince: r.heldSince.toNumber(), sameHolder: r.lastHolder.equals(who), mintedAt: r.mintedAt.toNumber() });
      });
    }
    return out;
  } : null, 10_000, [who?.toBase58()]);

  if (!z) return null;
  const go = () => {
    const t = typed.trim();
    try { new PublicKey(t); window.location.hash = `#/you/${t}`; setTyped(""); } catch { setProblem("That isn't a wallet address."); }
  };
  const header = (
    <div className="ph">
      <div>
        <span className="eyebrow">You</span>
        <h1>{lookup ? `Wallet ${shortKey(lookup)}` : "Your record"}</h1>
        <p>Everything here is added up from the wallet's own transactions on the chain, so any wallet can be looked up the same way.</p>
      </div>
    </div>
  );
  const lookupBox = (
    <section className="card">
      <div className="field">
        <label htmlFor="who">Look up a wallet</label>
        <input id="who" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} placeholder="Its address" style={{ background: "transparent", color: "inherit", border: 0, font: "13px 'Geist Mono', monospace" }} />
        <button className="btn btn-g" disabled={!typed.trim()} onClick={go}>Look up</button>
      </div>
      {lookup && <p className="small"><a href="#/you">← Back to your own</a></p>}
    </section>
  );
  if (!who) return <div className="page">{header}<Note>Make or connect a wallet to see your record, or look one up by address.</Note>{lookupBox}</div>;
  // Another wallet: read on a button, the newest 2,000 first (120E).
  const readButtons = !own && (
    <section className="card">
      <p className="small muted">Another wallet's record is read from its own transactions when you ask - the newest {FOREIGN_FIRST.toLocaleString()} first.</p>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 10 }}>
        <button className="btn btn-g" disabled={progress !== null} onClick={() => setAsked({ max: FOREIGN_FIRST })}>{h ? "Read newer" : "Read its record"}</button>
        {h?.capped && <button className="btn" disabled={progress !== null} onClick={() => setAsked({})}>Read everything (may take a while)</button>}
      </div>
      {h?.capped && <p className="small muted" style={{ marginTop: 8 }}>Counted from its newest {FOREIGN_FIRST.toLocaleString()} transactions only.</p>}
    </section>
  );
  if (!h && !own && progress === null) return <div className="page">{header}{readButtons}{problem && <Note>{problem}</Note>}{lookupBox}</div>;
  if (!h) return <div className="page">{header}<p className="empty">{progress !== null ? `Reading this wallet's transactions… ${progress}` : "Reading this wallet's transactions…"}{waiting !== null && ` (the node is busy - waiting ${waiting} s and trying again)`}</p>{problem && <Note>{problem}</Note>}{lookupBox}</div>;

  // --- The numbers (103B) ---
  const draws = Object.keys(h.draws).length;
  const perNft = z.ticketsPerNft;
  const winRate = h.tickets ? h.minted.length / h.tickets : 0;
  const heldNums = new Set((held ?? []).map((n) => n.number));
  const gone = h.minted.filter((n) => !heldNums.has(n)).length;
  // Received: held, not minted here, and minted before the newest transaction counted - a
  // mint from the last few seconds isn't in the history yet, and isn't a gift.
  const received = (held ?? []).filter((n) => !h.minted.includes(n.number) && n.mintedAt <= (h.last ?? 0)).length;
  const fullness = h.seats ? h.seatProofs / h.seats : 0;
  const windows = Object.entries(h.perWindow).map(([w, v]) => ({ w: Number(w), v: BigInt(v) })).sort((a, b) => a.w - b.w);
  const best = windows.reduce<{ w: number; v: bigint } | null>((b, x) => (!b || x.v > b.v ? x : b), null);
  const recent = windows.slice(-30);
  const top = recent.reduce((m, x) => (x.v > m ? x.v : m), 0n);
  const net = h.rentBack - h.rentPaid - h.fees;
  const maturation = (since: number, same: boolean) => (same ? Math.min(1, 0.5 + 0.5 * Math.max(0, now - since) / z.maturationPeriod) : 0.5);

  return (
    <div className="page">
      {header}
      {problem && <Note>{problem}</Note>}
      {progress !== null && <p className="small muted">Still reading this wallet's transactions… {progress} so far; the numbers below count up to {h.last ? new Date(h.last * 1000).toLocaleString() : "the start"}{waiting !== null && ` (the node is busy - waiting ${waiting} s and trying again)`}.</p>}
      {readButtons}

      <section className="g4">
        <Stat label="ZIRAN earned" value={zir(h.paid)} sub={`over ${h.seats.toLocaleString()} paid seats`} icon="flame" />
        <Stat label="NFTs minted" value={h.minted.length.toLocaleString()} sub={`from ${h.tickets.toLocaleString()} tickets`} icon="gift" />
        <Stat label="NFTs held now" value={held ? held.length.toLocaleString() : "…"} sub={held ? `${gone} sold or sent · ${received} received` : "reading…"} icon="user" />
        <Stat label="Hash wins" value={h.hashWins.toLocaleString()} sub={`of ${h.seatProofs.toLocaleString()} paid proofs · ${h.lotteries} lotter${h.lotteries === 1 ? "y" : "ies"}`} icon="bolt" />
      </section>

      <section className="card">
        <div className="ch"><h3>Tickets</h3></div>
        <div className="rows">
          <div className="row"><span className="k">Tickets entered</span><span className="num">{h.tickets.toLocaleString()}</span></div>
          <div className="row"><span className="k">Draws entered</span><span className="num">{draws.toLocaleString()}{draws ? ` · ${(h.tickets / draws).toFixed(1)} tickets a draw` : ""}</span></div>
          <div className="row"><span className="k">Won (NFTs minted)</span><span className="num">{h.minted.length.toLocaleString()}</span></div>
        </div>
        <div style={{ marginTop: 14 }}>
          <BarRow label={`Win rate, against at most 1 in ${perNft}`} share={winRate * perNft} right={h.tickets ? `${(winRate * 100).toFixed(1)}% · expected at most ${(100 / perNft).toFixed(0)}%` : "–"} />
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>A ticket's chance is 1 in {perNft} in a quiet draw, and less in a busy one, where the draw's slots are shared among more tickets.</p>
      </section>

      <section className="card">
        <div className="ch"><h3>Mining</h3></div>
        <div className="rows">
          <div className="row"><span className="k">Proofs sent</span><span className="num">{h.proofs.toLocaleString()}</span></div>
          <div className="row"><span className="k">Seats paid</span><span className="num">{h.seats.toLocaleString()}</span></div>
          <div className="row"><span className="k">Hash wins</span><span className="num">{h.hashWins.toLocaleString()}{h.hashWins ? ` · 1 in ${(h.seatProofs / h.hashWins).toFixed(0)} paid proofs (expected 1 in 64)` : " (expected 1 in 64 proofs)"}</span></div>
          <div className="row"><span className="k">Lotteries won</span><span className="num">{h.lotteries.toLocaleString()}</span></div>
        </div>
        <div style={{ marginTop: 14 }}>
          <BarRow label="How full its paid seats were" share={fullness / 50} right={h.seats ? `${fullness.toFixed(1)} of 50 proofs a seat` : "–"} glow />
        </div>
      </section>

      <section className="card">
        <div className="ch"><h3>ZIRAN by window</h3>{best && (
          // The window in its own box and the amount with its unit, so the two numbers can't
          // read as one (the dev, 2026-11-05).
          <span className="small muted" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            Best <span className="tag num">Window {best.w + 1}</span> <span className="num">{zir(best.v)} ZIRAN</span>
          </span>
        )}</div>
        {recent.length === 0 ? <p className="empty">No seats paid yet.</p> : (
          <div role="img" aria-label={`ZIRAN earned in each of the last ${recent.length} windows with pay`} style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 120, marginTop: 8 }}>
            {recent.map((x) => (
              <div key={x.w} title={`Window ${x.w + 1}: ${zir(x.v)} ZIRAN`} style={{ flex: 1, minWidth: 2, maxWidth: 28, height: `${top ? Math.max(2, Number((x.v * 100n) / top)) : 0}%`, background: x === best ? "#7FE3FF" : "#1B9CCB", borderRadius: "2px 2px 0 0" }} />
            ))}
          </div>
        )}
        {recent.length > 0 && <p className="small muted" style={{ marginTop: 8 }}>{recent.length === 1 ? "The one window it was paid for so far." : `The last ${recent.length} windows it was paid for, oldest on the left; the best one bright.`}</p>}
      </section>

      <section className="card">
        <div className="ch"><h3>NFTs held, and their maturation</h3></div>
        {!held ? <p className="empty">Reading…</p> : held.length === 0 ? <p className="empty">None held now.</p> : (
          <div className="rows">
            {held.slice(0, 12).map((n) => (
              <div className="row" key={n.number}>
                <span className="k"><a href={`#/nfts/${n.number}`}>#{n.number}</a> · chapter {n.chapter}</span>
                <span className="num">{(maturation(n.heldSince, n.sameHolder) * 100).toFixed(1)}% matured</span>
              </div>
            ))}
            {held.length > 12 && <div className="row"><span className="k">and {(held.length - 12).toLocaleString()} more</span>{!lookup && <a className="small" href="#/nfts">All in My NFTs →</a>}</div>}
          </div>
        )}
      </section>

      <section className="card">
        <div className="ch"><h3>SOL spent</h3></div>
        <div className="rows">
          <div className="row"><span className="k">Fees</span><span className="num">{sol(h.fees)} SOL</span></div>
          <div className="row"><span className="k">Rent put down</span><span className="num">{sol(h.rentPaid)} SOL</span></div>
          <div className="row"><span className="k">Rent come back</span><span className="num">{sol(h.rentBack)} SOL</span></div>
          <div className="row"><span className="k">In all</span><span className="num">{net <= 0 ? `${sol(-net)} SOL spent` : `${sol(net)} SOL back`}</span></div>
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>Rent still out is mostly in its NFTs' records, which stay with the NFTs, and in tickets not yet refunded. Counted over {h.transactions.toLocaleString()} of its transactions with the program{h.byKey ? `, including its mining key's for it (${h.byKey.toLocaleString()} sent by the key, their fees and rent counted here)` : ""}.</p>
      </section>

      {lookupBox}
    </div>
  );
}
