// One NFT in full (93A-93C): its card, where and when it was minted, who holds it and how
// matured it is, its lifetime totals (kept on the NFT itself, 93B) and its pay history,
// read from the chain's log of each payment only when asked (93A). Any NFT by number -
// yours or someone else's - so a buyer can see what an NFT has earned before buying it.
// Opened at #/nfts/<number>.
import { PublicKey } from "@solana/web3.js";
import { useState } from "react";
import { NO_WINDOW, coreOwner, type Payment } from "../../../client/src";
import { problemOf, revealedBy, usePoll, useChain } from "../chain";
import { amount, dateTime, shortKey } from "../format";
import { Note, Stat } from "../ui";
import { NftCard } from "./NftCard";

export default function NftDetail({ number }: { number: number }) {
  const { z, now, clock, wallet } = useChain();
  const info = usePoll(z ? async () => {
    const r = await z.acct.nftRecord.fetchNullable(z.addr.nftRecord(number));
    if (!r) return null;
    const owner = await coreOwner(z.conn, z.addr.asset(number));
    return { r, owner, totals: await z.totals(number) };
  } : null, 6000, [number]);
  const [history, setHistory] = useState<Payment[] | null>(null);
  const [next, setNext] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!z) return null;
  const back = <a className="small" href="#/nfts">← All your NFTs</a>;
  if (info === undefined) return <div className="page"><p className="empty">Reading…</p>{back}</div>;
  if (info === null) return <div className="page"><Note>There is no NFT #{number} yet.</Note>{back}</div>;
  const { r, owner, totals } = info;
  const lastHolder = r.lastHolder as PublicKey;
  const sameHolder = owner && owner.equals(lastHolder);
  // Maturation for whoever holds it now, as the program will measure it at its next seat (84E).
  const mat = sameHolder ? Math.min(1, 0.5 + 0.5 * Math.max(0, now - r.heldSince.toNumber()) / z.maturationPeriod) : 0.5;
  const mine = wallet && owner && owner.equals(wallet.publicKey);
  const s = r.seat;
  const load = async (more: boolean) => {
    setLoading(true); setProblem(null);
    try {
      const page = await z.payHistory(number, { before: more ? next : undefined, want: 10 });
      setHistory((h) => (more && h ? [...h, ...page.payments] : page.payments));
      setNext(page.next);
    } catch (e) {
      setProblem(problemOf(e));
    } finally { setLoading(false); }
  };
  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">NFT #{number}</span>
          <h1>Chapter {r.chapter}, #{number}</h1>
          <p>Minted in window {r.window + 1}, draw {r.draw + 1}, on {dateTime(r.mintedAt.toNumber())}.</p>
        </div>
        {back}
      </div>

      <section className="nftdetail">
        <div className="card nft"><NftCard number={number} chapter={r.chapter} revealed={revealedBy(clock, z.timing.first)} size={200} /></div>
        <div className="card">
          <div className="ch"><h3>Now</h3>{mine && <span className="tag g">yours</span>}</div>
          <div className="rows">
            <div className="row"><span className="k">Held by</span><span className="num">{owner ? shortKey(owner.toBase58()) : "–"}</span></div>
            <div className="row"><span className="k">Maturation</span><span className="num">{Math.round(mat * 1000) / 10}%{sameHolder ? "" : " (a new holder starts at 50%)"}</span></div>
            {sameHolder && <div className="row"><span className="k">Held since</span><span className="num">{dateTime(r.heldSince.toNumber())}</span></div>}
            <div className="row"><span className="k">Last seat</span><span className="num">{s.window === NO_WINDOW ? "none yet" : `window ${s.window + 1} · ${s.proofs}/50 · ${s.settled ? "paid" : "not paid yet"}`}</span></div>
          </div>
        </div>
      </section>

      <section className="g4">
        <Stat label="Earned in all" value={amount(Number(totals.paid) / 1e9)} sub="ZIRAN paid to its seats" icon="flame" />
        <Stat label="Seats paid" value={totals.seats.toLocaleString()} sub="windows it mined" icon="check" />
        <Stat label="Hash wins" value={totals.hashWins.toLocaleString()} sub={`of ${totals.proofs.toLocaleString()} proofs`} icon="bolt" />
        <Stat label="Lotteries won" value={totals.lotteryWins.toLocaleString()} sub="windows" icon="gift" />
      </section>

      <section className="card" aria-labelledby="hist-h">
        <div className="ch"><h3 id="hist-h">Pay history</h3>{history && <span className="small muted">{history.length} shown</span>}</div>
        {history === null ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
            <p className="muted small">Read from the chain's own record of each payment, when you ask: about one lookup per transaction the NFT took part in.</p>
            <button className="btn btn-g" disabled={loading || totals.seats === 0} onClick={() => load(false)}>{loading ? "Reading…" : totals.seats === 0 ? "Nothing paid yet" : "Show its payments"}</button>
          </div>
        ) : history.length === 0 ? <p className="empty">No payments found. (A node that doesn't keep old transactions can't show them; the totals above are kept on the NFT itself.)</p> : (
          <>
            <div className="rows">
              {history.map((p) => (
                <div className="row" key={p.signature}>
                  <span className="small">Window {p.window + 1} · {p.proofs}/50{p.matches ? ` · ${p.matches} hash win${p.matches > 1 ? "s" : ""}` : ""}{p.lottery ? " · lottery" : ""}<span className="muted"> · to {shortKey(p.holder.toBase58())}{p.at ? ` · ${dateTime(p.at)}` : ""}</span></span>
                  <span className="num">{amount(Number(p.paid) / 1e9)} ZIRAN</span>
                </div>
              ))}
            </div>
            {next && <button className="btn btn-g" style={{ marginTop: 12 }} disabled={loading} onClick={() => load(true)}>{loading ? "Reading…" : "Show more"}</button>}
          </>
        )}
        {problem && <p className="small" style={{ color: "var(--warn)" }} role="status">{problem}</p>}
      </section>
    </div>
  );
}
