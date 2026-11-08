// One NFT in full (93A-93C): its card, where and when it was minted, who holds it and how
// matured it is, its lifetime totals (kept on the NFT itself, 93B) and its pay history,
// read from the chain's log of each payment only when asked (93A). Any NFT by number -
// yours or someone else's - so a buyer can see what an NFT has earned before buying it.
// Opened at #/nfts/<number>. Its holder can burn it here (106C, 106F); a burn from a wallet
// shows as such until it's counted, which anyone can do from here too (106D). Once its
// chapter is complete its holder can transmute it here (116A-116L).
import { PublicKey } from "@solana/web3.js";
import { useState } from "react";
import { NO_WINDOW, chapterComplete, coreBurned, coreOwner, type Payment } from "../../../client/src";
import { TRANSMUTE_COST_WORDS, transmuteState, transmutedPage, transmutedStill } from "../transmute";
import { TRANSMUTED_ART } from "../transmuteart";
import { forgetHeld, problemOf, revealedBy, usePoll, useChain } from "../chain";
import { amount, dateTime, shortKey } from "../format";
import { Note, Stat } from "../ui";
import { NftCard } from "./NftCard";

export default function NftDetail({ number }: { number: number }) {
  const { z, now, clock, wallet, ziran, refresh } = useChain();
  const info = usePoll(z ? async () => {
    const r = await z.acct.nftRecord.fetchNullable(z.addr.nftRecord(number));
    if (!r) return null;
    const owner = await coreOwner(z.conn, z.addr.asset(number));
    const counted = r.burnedAt.toNumber() !== 0;
    const gone = !counted && !owner && (await coreBurned(z.conn, z.addr.asset(number)));
    const ready = owner ? await z.burnReadiness(number) : null;
    return { r, owner, totals: await z.totals(number), counted, gone, ready };
  } : null, 15_000, [number]);
  const [burning, setBurning] = useState<"idle" | "confirm" | "busy">("idle");
  const [transmuting, setTransmuting] = useState<"idle" | "confirm" | "busy">("idle");
  const [history, setHistory] = useState<Payment[] | null>(null);
  const [next, setNext] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!z) return null;
  const back = <a className="small" href="#/nfts">← All your NFTs</a>;
  if (info === undefined) return <div className="page"><p className="empty">Reading…</p>{back}</div>;
  if (info === null) return <div className="page"><Note>There is no NFT #{number} yet.</Note>{back}</div>;
  const { r, owner, totals, counted, gone, ready } = info;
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
  const burnIt = async () => {
    if (!wallet) return;
    setBurning("busy"); setProblem(null);
    try {
      await z.burn(wallet, number);
      forgetHeld();
      refresh();
    } catch (e) {
      setProblem(problemOf(e));
    } finally { setBurning("idle"); }
  };
  const countIt = async () => {
    if (!wallet) return;
    setBurning("busy"); setProblem(null);
    try {
      await z.recordBurn(wallet, number);
      forgetHeld();
      refresh();
    } catch (e) {
      setProblem(problemOf(e));
    } finally { setBurning("idle"); }
  };
  const transmuted = r.transmutedAt.toNumber() !== 0;
  const tState = transmuteState({ chapter: r.chapter, transmuted, burned: counted || gone, complete: chapterComplete(z.timing, r.chapter, now), balance: ziran ?? 0n });
  const still = transmuted ? transmutedStill(r.chapter, TRANSMUTED_ART) : null;
  const opened = transmuted ? transmutedPage(r.chapter, TRANSMUTED_ART) : null;
  const transmuteIt = async () => {
    if (!wallet) return;
    setTransmuting("busy"); setProblem(null);
    try {
      await z.transmute(wallet, number);
      forgetHeld();
      refresh();
    } catch (e) {
      setProblem(problemOf(e));
    } finally { setTransmuting("idle"); }
  };
  const payIt = async () => {
    if (!wallet) return;
    setBurning("busy"); setProblem(null);
    try {
      await z.settle(wallet, number);
      forgetHeld();
      refresh();
    } catch (e) {
      setProblem(problemOf(e));
    } finally { setBurning("idle"); }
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

      {counted && (
        <Note icon="flame">
          Burned on {dateTime(r.burnedAt.toNumber())}. It no longer shares in any window's reward, so every NFT left gets a little more. Its record stays: what it earned is below.
          {s.window !== NO_WINDOW && !s.settled && <> Its last seat (window {s.window + 1}) is still to be paid to {shortKey(s.holder.toBase58())}. <button className="btn btn-g" disabled={!wallet || burning === "busy"} onClick={payIt}>Pay it</button></>}
        </Note>
      )}
      {gone && (
        <Note icon="flame">
          Burned from a wallet, not counted yet: until it is, every window still divides its reward as if this NFT existed. The site's chores count it within a minute or so; anyone can do it now.{" "}
          <button className="btn btn-g" disabled={!wallet || burning === "busy"} onClick={countIt}>{burning === "busy" ? "Counting…" : "Count the burn"}</button>
        </Note>
      )}

      <section className="nftdetail">
        <div className="card nft">
          {still ? <img src={still} alt={`NFT #${number}: chapter ${r.chapter}, transmuted`} style={{ display: "block", width: "100%", maxWidth: 260, borderRadius: 12 }} />
            : <NftCard number={number} chapter={r.chapter} revealed={revealedBy(clock, z.timing.first)} size={200} transmuted={transmuted} />}
          {transmuted && <span className="tag g" style={{ marginTop: 8 }}>transmuted</span>}
          {opened && <a className="small" href={opened} target="_blank" rel="noreferrer">Open its art</a>}
        </div>
        <div className="card">
          <div className="ch"><h3>Now</h3>{mine && <span className="tag g">yours</span>}</div>
          <div className="rows">
            <div className="row"><span className="k">Held by</span><span className="num">{owner ? shortKey(owner.toBase58()) : counted || gone ? "nobody - burned" : "–"}</span></div>
{!(counted || gone) && <div className="row"><span className="k">Maturation</span><span className="num">{Math.round(mat * 1000) / 10}%{sameHolder ? "" : " (a new holder starts at 50%)"}</span></div>}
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

      {mine && !counted && !gone && (
        <section className="card" aria-labelledby="transmute-h">
          <div className="ch"><h3 id="transmute-h">Transmute</h3>{transmuted && <span className="tag g">done</span>}</div>
          <p className="muted small">Once its chapter is complete, an NFT can be transmuted: it then shows its chapter opened, in the chapter page's colours. It burns {TRANSMUTE_COST_WORDS} - nobody receives it. Mining, pay and maturation don't change.</p>
          {transmuted ? (
            <p className="small" style={{ marginTop: 10 }}>Transmuted on {dateTime(r.transmutedAt.toNumber())}.</p>
          ) : !tState.can ? (
            <p className="small" style={{ marginTop: 10 }}>{tState.line}</p>
          ) : transmuting === "confirm" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10, alignItems: "flex-start" }}>
              <p className="small" style={{ color: "var(--warn)" }}><b>This can't be undone.</b> {TRANSMUTE_COST_WORDS} is burned for good. #{number} stays yours and mines and earns exactly as before; it stays transmuted if you sell it.</p>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn btn-p" onClick={transmuteIt}>Transmute #{number}</button>
                <button className="btn btn-g" onClick={() => setTransmuting("idle")}>Not now</button>
              </div>
            </div>
          ) : (
            <button className="btn btn-g" style={{ marginTop: 10 }} disabled={transmuting === "busy"} onClick={() => setTransmuting("confirm")}>{transmuting === "busy" ? "Transmuting…" : "Transmute…"}</button>
          )}
        </section>
      )}

      {mine && ready && (
        <section className="card" aria-labelledby="burn-h">
          <div className="ch"><h3 id="burn-h">Burn this NFT</h3></div>
          <p className="muted small">Each window's reward is shared by every NFT that exists. Burning one you can't fill gives everyone's seats - your other NFTs' included - a bigger share. Its record and what it has earned stay on the chain.</p>
          {!ready.ok ? (
            <p className="small" style={{ marginTop: 10 }}>Not yet: {ready.why}.</p>
          ) : burning === "confirm" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10, alignItems: "flex-start" }}>
              <div className="rows" style={{ alignSelf: "stretch" }}>
                <div className="row"><span className="k">It has earned</span><span className="num">{amount(Number(totals.paid) / 1e9)} ZIRAN in {totals.seats.toLocaleString()} seats</span></div>
                <div className="row"><span className="k">Its maturation</span><span className="num">{Math.round(mat * 1000) / 10}% - lost with it</span></div>
                {ready.settleFirst && <div className="row"><span className="k">Its last seat</span><span className="num">paid to you first, in the same step</span></div>}
              </div>
              <p className="small" style={{ color: "var(--warn)" }}><b>This can't be undone.</b> The NFT is destroyed; its rent comes back to you.</p>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn btn-p" onClick={burnIt}>Burn #{number}</button>
                <button className="btn btn-g" onClick={() => setBurning("idle")}>Keep it</button>
              </div>
            </div>
          ) : (
            <button className="btn btn-g" style={{ marginTop: 10 }} disabled={burning === "busy"} onClick={() => setBurning("confirm")}>{burning === "busy" ? "Burning…" : "Burn…"}</button>
          )}
        </section>
      )}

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
