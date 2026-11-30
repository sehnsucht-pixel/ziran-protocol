// Each character's own page (109E-109G), at #/char/<number> (counting from 1, as the site
// shows it): its window as the chain keeps it, the NFTs born in it, and your own seats there.
// A character still hidden shows nothing of itself. (Check it yourself was removed, 113A.)
import { useEffect, useState } from "react";
import {
  LOTTERY, TEXT, bornIn, chapterOf, heldSeatsIn, windowEnd, windowStart, type WindowEntry,
} from "../../../client/src";
import { canSearch, usePoll, useChain } from "../chain";
import { amount, dateTime, duration, units } from "../format";
import { cacheKey, cached } from "../historycache";
import { Icon, Note, Stat } from "../ui";
import { lengthOf, startOfChapter } from "./Home";
import { GoToCharacter } from "../charlinks";
import { myPart } from "../mypart";
import { SharePanel } from "../share";

/** The character number in #/char/<n>, or null. */
function shownNumber(): number | null {
  const n = Number(window.location.hash.replace(/^#\/?/, "").split("/")[1]);
  return Number.isInteger(n) && n >= 1 && n <= 5288 ? n : null;
}


function rollWord(e: WindowEntry): string {
  if (e.closedSlot === 0) return "not closed yet";
  if (!e.rollCaptured) return "waiting for its roll";
  return e.agedOut ? "aged out uncaptured: hash and lottery pay void" : "taken on time";
}
function lotteryWord(e: WindowEntry): string {
  if (!e.rollCaptured) return "after the roll";
  return e.lottery === LOTTERY.drawn ? `drawn: shard ${e.lotteryShard}, place ${e.lotteryPlace}` : e.lottery === LOTTERY.none ? "none: no seat mined it" : e.lottery === LOTTERY.void ? "none: closed too late to count its seats" : "pending";
}

export default function Char() {
  const { z, clock, wallet } = useChain();
  const [n, setN] = useState(shownNumber);
  useEffect(() => {
    const on = () => setN(shownNumber());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const w = n === null ? null : n - 1;
  const revealed = !z || !clock ? 0 : clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next : clock.kind === "complete" ? 5288 : z.timing.first;
  const shown = w !== null && z !== null && w >= z.timing.first && w < revealed;
  const entry = usePoll(z && shown ? () => z.entry(w!) : null, 30_000, [w, shown]);
  const closedAt = usePoll(z && entry && entry.closedSlot ? () => z.conn.getBlockTime(entry.closedSlot) : null, 300_000, [entry?.closedSlot]);
  // NFTs born here and seats still held (113B).
  const polled = usePoll(z && shown ? async () => {
    const e = await z.entry(w!);
    // Both lists search the program's records: not on a public node, which refuses that (164C).
    if (!canSearch()) return { window: w!, born: null, held: null };
    return { window: w!, born: await bornIn(z, w!), held: await heldSeatsIn(z, w!, e) };
  } : null, 60_000, [w, shown]);
  const quick = polled && polled.window === w ? polled : undefined;
  // Your seats here (110B), from your NFTs' seats and pay records; and the card (110J).
  const partPolled = usePoll(z && wallet && shown ? () => myPart(z, wallet, w!) : null, 60_000, [w, shown, wallet?.publicKey.toBase58()]);
  const [sharing, setSharing] = useState(false);
  if (!z || !clock) return null;

  if (n === null) return <div className="page"><Note icon="alert">No such character: characters are numbered 1 to 5,288.</Note><GoToCharacter revealed={revealed} /></div>;
  if (!shown) {
    return (
      <div className="page">
        <div className="ph"><div><span className="eyebrow">Character {n.toLocaleString()} of 5,288</span><h1>Not revealed yet</h1>
          <p>{w! < z.timing.first ? "This chain's Genesis started after this character." : "Its window hasn't ended: a character is revealed when its window closes."}</p></div></div>
        <GoToCharacter revealed={revealed} />
      </div>
    );
  }

  const ch = chapterOf(w!)!;
  const inChapter = w! - startOfChapter(ch.chapter) + 1;
  const part = partPolled && partPolled.window === w ? partPolled : undefined;
  const hist = wallet ? cached(cacheKey(z, wallet.publicKey.toBase58())) : undefined;
  const heldWins = (quick?.held ?? []).reduce((a, h) => a + h.matches, 0);
  const NEEDS_NODE = "needs your own node (wallet panel, top right)";

  return (
    <div className="page">
      <div className="ph">
        <div style={{ display: "flex", gap: 20, alignItems: "center" }}>
          <span className="cjk charbig" aria-label={`The character ${TEXT[w!]}`}>{TEXT[w!]}</span>
          <div>
            <span className="eyebrow">Character {n.toLocaleString()} of 5,288</span>
            <h1>Chapter {ch.chapter}, character {inChapter} of {lengthOf(ch.chapter)}</h1>
            <p>Revealed when window {n.toLocaleString()} closed. Everything here is read from the chain.</p>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {w! > z.timing.first && <a className="btn btn-g sm" href={`#/char/${n - 1}`} aria-label="The character before"><Icon name="arrow" size={14} />{(n - 1).toLocaleString()}</a>}
          {w! + 1 < revealed && <a className="btn btn-g sm" href={`#/char/${n + 1}`} aria-label="The character after">{(n + 1).toLocaleString()}<Icon name="arrowr" size={14} /></a>}
        </div>
      </div>

      {entry && (
        <section className="g4">
          <Stat label="NFTs at the close" value={entry.closedSlot ? entry.nftCount.toLocaleString() : "…"} icon="gift" />
          <Stat label="Seats that mined it" value={entry.closedSlot ? entry.seats.toLocaleString() : "…"} icon="user" />
          <Stat label="Proofs" value={entry.closedSlot ? entry.proofs.toLocaleString() : "…"} icon="mine" />
          <Stat label="Tickets" value={entry.tickets.toLocaleString()} sub={`hardest draw ${entry.maxDifficulty} bits`} icon="bolt" />
        </section>
      )}

      <section className="g2">
        <section className="card" aria-labelledby="win-h">
          <div className="ch"><h3 id="win-h">Its window</h3></div>
          {entry && (
            <div className="rows">
              <div className="row"><span className="k">Opened</span><span className="small">{entry.openedSlot ? dateTime(entry.openedAt) : "never"}</span></div>
              <div className="row"><span className="k">Ended</span><span className="small">{dateTime(windowEnd(z.timing, w!)!)} · {duration(z.timing.windowSecs)} after {dateTime(windowStart(z.timing, w!)!)}</span></div>
              <div className="row"><span className="k">Closed</span><span className="small">{!entry.closedSlot ? "not yet" : closedAt ? `${duration(closedAt - windowEnd(z.timing, w!)!)} after its end, slot ${entry.closedSlot.toLocaleString()}` : `slot ${entry.closedSlot.toLocaleString()}`}</span></div>
              <div className="row"><span className="k">Its roll</span><span className="small">{rollWord(entry)}</span></div>
              <div className="row"><span className="k">The lottery</span><span className="small">{lotteryWord(entry)}</span></div>
              <div className="row"><span className="k">Born in it</span><span className="small">{!quick ? "…" : !quick.born ? NEEDS_NODE : quick.born.length ? quick.born.map((b, i) => <span key={b}>{i > 0 && " "}<a href={`#/nfts/${b}`}>#{b}</a></span>) : "no NFTs"}</span></div>
              <div className="row"><span className="k">Hash wins</span><span className="small">{!quick ? "…" : !quick.held ? NEEDS_NODE : quick.held.length ? `${heldWins} among the ${quick.held.length} seats NFTs still hold` : "not counted"}</span></div>
            </div>
          )}
          <p className="small muted" style={{ marginTop: 10 }}>Hash wins are counted only for seats NFTs still hold here: once an NFT mines a later window, this seat's proofs are kept only in its pay record, which isn't indexed by window.</p>
        </section>

        <section className="card" aria-labelledby="you-h">
          <div className="ch"><h3 id="you-h">Your seats here</h3></div>
          {!wallet ? <p className="small muted">Make or connect a wallet to see your own seats.</p> : (
            <div className="rows">
              {!part && <p className="small muted">Reading your seats…</p>}
              {part?.seats.map((h) => (
                <div className="row" key={h.number}>
                  <span className="k"><a href={`#/nfts/${h.number}`}>#{h.number}</a> · {h.proofs} proofs, {h.matches} hash win{h.matches === 1 ? "" : "s"}{h.lottery ? ", the lottery" : ""}</span>
                  <span className="small num">{amount(Number(h.pay) / 1e9)} ZIRAN {h.settled ? "paid" : "due"}</span>
                </div>
              ))}
              {part?.recordPaid && <div className="row"><span className="k">Paid to you for this window, by your record</span><span className="small num">{amount(units(part.recordPaid, 9))} ZIRAN</span></div>}
              {part && !part.seats.length && !part.recordPaid && <p className="small muted">{hist ? "You had no seat in this window." : "None found among your NFTs. Open You to read your whole record."}</p>}
              {part && part.held > part.looked && <p className="small muted">The first {part.looked} of your {part.held} NFTs were looked at.</p>}
            </div>
          )}
          {part?.helped && (
            <div style={{ marginTop: 12 }}>
              <button className="btn btn-p sm" onClick={() => setSharing((s) => !s)}>{sharing ? "Close" : "Share that you helped reveal it"}</button>
              {sharing && entry && <SharePanel window={w!} seatsInWindow={entry.seats} nfts={part.seats.map((s) => s.number)} />}
            </div>
          )}
        </section>
      </section>
    </div>
  );
}
