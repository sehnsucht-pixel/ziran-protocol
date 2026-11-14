// My NFTs: each one's chapter, maturation and last seat - and settling it (85F).
import { walletFirst } from "../words";
import { PLAY_BUILD, WALLET_CHAIN } from "../buildenv";
import { OtherWalletNote } from "../otherwallet";
import { browserStore } from "../proofstore";
import { realName } from "../realwallet";
import { nftWalletKey, noteNftWallet } from "../walletmemo";
import { useEffect, useState } from "react";
import { LOTTERY, NO_WINDOW, chapterComplete, matchesOf, seatPay } from "../../../client/src";
import { forgetHeld, heldNfts, problemOf, revealedBy, usePoll, useChain } from "../chain";
import { amount } from "../format";
import { Icon, Note } from "../ui";
import { chapterCells } from "../collect";
import { TRANSMUTE_COST_WORDS } from "../transmute";
import { NftCard } from "./NftCard";
import NftDetail from "./NftDetail";

/** #/nfts/<number> opens one NFT in full (93C). */
function detailNumber(): number | null {
  const m = /^#\/?nfts\/(\d+)/.exec(window.location.hash);
  return m ? Number(m[1]) : null;
}

export default function Nfts() {
  const [detail, setDetail] = useState<number | null>(detailNumber);
  useEffect(() => {
    const on = () => setDetail(detailNumber());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  if (detail !== null) return <NftDetail number={detail} />;
  return <NftList />;
}

function NftList() {
  const { z, wallet, ziran, now, refresh, clock } = useChain();
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  // The chapter shown alone, from the collection grid (110D); null shows them all.
  const [only, setOnly] = useState<number | null>(null);
  const list = usePoll(z && wallet ? async () => {
    const held = await heldNfts(z, wallet.publicKey);
    // The wallet that holds NFTs here, remembered for the warning on another (132D).
    if (wallet.kind === "wallet") noteNftWallet(browserStore(), nftWalletKey(z), { address: wallet.publicKey.toBase58(), name: realName() ?? "a wallet" }, held.length);
    const out = [];
    // Their records in one read per hundred, and each unpaid seat's window once (114F).
    const recs: any[] = [];
    for (let i = 0; i < held.length; i += 100) recs.push(...(await z.acct.nftRecord.fetchMultiple(held.slice(i, i + 100).map((n) => z.addr.nftRecord(n.number)))));
    const entries = new Map<number, Awaited<ReturnType<typeof z.entry>>>();
    for (const [i, n] of held.entries()) {
      const r = recs[i];
      if (!r) continue;
      const s = r.seat;
      let pay: bigint | null = null, matches = 0, lottery = false, ready = false;
      if (s.window !== NO_WINDOW && !s.settled) {
        if (!entries.has(s.window)) entries.set(s.window, await z.entry(s.window));
        const e = entries.get(s.window)!;
        if (e.rollCaptured) {
          ready = true;
          // 115A: a window whose roll aged out pays participation only.
          matches = e.agedOut ? 0 : matchesOf((s.bytes as number[]).slice(0, s.proofs), e.rollByte);
          lottery = !e.agedOut && e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
          pay = seatPay(s.proofs, matches, lottery ? e.seats : 0, BigInt(s.maturation.toString()), e.nftCount, e.proofs, e.matches);
        }
      }
      const mine = r.lastHolder.equals(wallet.publicKey);
      out.push({ ...n, heldSince: r.heldSince.toNumber(), mine, seat: s, pay, matches, lottery, ready, holder: s.holder, transmuted: r.transmutedAt.toNumber() !== 0 });
    }
    return out;
  } : null, 15_000, [wallet?.publicKey.toBase58()]);
  if (!z) return null;
  const settle = async (number: number) => {
    if (!wallet) return;
    setBusy(number); setMsg(null);
    try {
      await z.settle(wallet, number);
      setMsg(`#${number}'s seat paid.`);
      forgetHeld();
      refresh();
    } catch (e) { setMsg(problemOf(e)); } finally { setBusy(null); }
  };
  const period = z.maturationPeriod;
  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">My NFTs</span>
          <h1>Your chapter NFTs</h1>
          <p>Each NFT carries the chapter it was drawn in. It matures from 50% to 100% while you hold it; selling it starts the new holder at 50%.</p>
        </div>
        <div className="stat" style={{ alignItems: "flex-end" }}>
          <span className="l">ZIRAN in this wallet</span>
          <span className="v num">{ziran === null ? "–" : amount(Number(ziran) / 1e9)}</span>
        </div>
      </div>
      <OtherWalletNote />
      {!wallet ? <Note>{walletFirst({ play: PLAY_BUILD, chain: WALLET_CHAIN })}</Note>
        : !list ? <p className="empty">Reading…</p>
        : list.length === 0 ? <Note icon="gift">You don't hold an NFT yet. Go to <a href="#/mint">Mint</a> and start making tickets.</Note>
        : (
          <>
          <Collection chapters={list.map((n) => n.chapter)} first={z.timing.first} current={currentWindow(clock, z.timing.first)} only={only} setOnly={setOnly} />
          <div className="nftgrid">
            {list.filter((n) => only === null || n.chapter === only).map((n) => {
              const mat = n.mine ? Math.min(1, 0.5 + 0.5 * Math.max(0, now - n.heldSince) / period) : 0.5;
              const s = n.seat;
              return (
                <div className="card nft" key={n.number}>
                  <NftCard number={n.number} chapter={n.chapter} revealed={revealedBy(clock, z.timing.first)} size={160} transmuted={n.transmuted} />
                  <div className="rows">
                    <div className="row"><span className="k">Maturation</span><span className="num">{Math.round(mat * 1000) / 10}%</span></div>
                    <div className="row"><span className="k">Last seat</span><span className="num">{s.window === NO_WINDOW ? "none yet" : `window ${s.window + 1} · ${s.proofs}/50`}</span></div>
                    {s.window !== NO_WINDOW && (
                      <div className="row"><span className="k">Pay</span><span className="num">
                        {s.settled ? "paid" : clock?.kind === "window" && clock.window === s.window ? "mining now" : !n.ready ? "waiting for its roll" : `${amount(Number(n.pay!) / 1e9)} ZIRAN`}
                      </span></div>
                    )}
                    {n.ready && !s.settled && (n.matches > 0 || n.lottery) && (
                      <div className="row"><span className="k">Won</span><span className="num" style={{ color: "var(--glow)" }}>{[n.matches ? `${n.matches} hash match${n.matches > 1 ? "es" : ""}` : "", n.lottery ? "the lottery" : ""].filter(Boolean).join(" + ")}</span></div>
                    )}
                  </div>
                  {n.ready && !s.settled && (
                    <button className="btn btn-p" disabled={busy === n.number} onClick={() => settle(n.number)}>{busy === n.number ? "Paying…" : "Settle: collect pay"}</button>
                  )}
                  {!n.transmuted && chapterComplete(z.timing, n.chapter, now) && (
                    <a className="btn btn-g" href={`#/nfts/${n.number}`} title={`Chapter ${n.chapter} is complete: it can be transmuted (${TRANSMUTE_COST_WORDS}, burned)`}>Transmute…</a>
                  )}
                  <a className="btn btn-g" href={`#/nfts/${n.number}`}>Details and pay history</a>
                </div>
              );
            })}
          </div>
          </>
        )}
      {msg && <p className="small" role="status">{msg}</p>}
    </div>
  );
}

/** The window open now, or the next to open: chapters up to its own are drawn (110D). */
function currentWindow(clock: ReturnType<typeof useChain>["clock"], first: number): number {
  if (!clock) return first - 1;
  return clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next - 1 : clock.kind === "complete" ? 5287 : first - 1;
}

/** Your chapters, 9 by 9 (110D, 110E): held, drawn but not yours, or not drawn yet. */
function Collection({ chapters, first, current, only, setOnly }: { chapters: number[]; first: number; current: number; only: number | null; setOnly: (c: number | null) => void }) {
  const cells = chapterCells(chapters, first, current);
  const held = cells.filter((c) => c.state === "held").length;
  return (
    <section className="card" aria-labelledby="col-h">
      <div className="ch">
        <h3 id="col-h">Your chapters</h3>
        <span className="tag c num">{held} of 81 chapters</span>
      </div>
      <div className="colgrid" role="group" aria-label="The 81 chapters: tap one you hold to show only its NFTs">
        {cells.map((c) => c.state === "held" ? (
          <button key={c.chapter} className={only === c.chapter ? "colc held on" : "colc held"} onClick={() => setOnly(only === c.chapter ? null : c.chapter)} aria-pressed={only === c.chapter} aria-label={`Chapter ${c.chapter}: you hold ${c.count}`} title={`Chapter ${c.chapter}: you hold ${c.count}`}>
            <span className="num">{c.chapter}</span>{c.count > 1 && <span className="colk">×{c.count}</span>}
          </button>
        ) : (
          <span key={c.chapter} className={`colc ${c.state}`} aria-label={`Chapter ${c.chapter}: ${c.state === "drawn" ? "drawn, not yours" : "not drawn yet"}`} title={`Chapter ${c.chapter}: ${c.state === "drawn" ? "drawn, not yours" : "not drawn yet"}`}>
            {c.state === "locked" ? <Icon name="lock" size={11} /> : <span className="num">{c.chapter}</span>}
          </span>
        ))}
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>
        {only !== null ? <>Showing chapter {only} only. <button className="linkb" onClick={() => setOnly(null)}>Show all</button> · </> : null}
        For collectors: holding more chapters earns nothing extra.
      </p>
    </section>
  );
}
