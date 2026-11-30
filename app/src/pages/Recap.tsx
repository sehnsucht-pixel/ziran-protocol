// The last window, on Home (110A-110C, 110J): its character and everyone's part, your part,
// and the share card when you helped reveal it. Hidden per window with its ✕.
import { useState } from "react";
import { LOTTERY, TEXT, bornIn, chapterOf, entryFinal, type WindowEntry } from "../../../client/src";
import { canSearch, usePoll, useChain } from "../chain";
import { endsChapter, recapCandidates } from "../collect";
import { amount } from "../format";
import { myPart } from "../mypart";
import { SharePanel } from "../share";
import { Icon } from "../ui";

/** Finished windows' cards, kept for the visit (136A); and the last scan of a window's NFTs. */
const finished = new Map<number, { w: number; e: WindowEntry; born: number[] | null }>();
const bornRead = new Map<number, { at: number; born: number[] }>();

const hiddenKey = (z: { program: { programId: { toBase58(): string } }; timing: { start: number } }) => `ziran.recap.hidden.${z.program.programId.toBase58()}.${z.timing.start}`;
const hiddenFor = (key: string) => { try { return Number(localStorage.getItem(key) ?? -1); } catch { return -1; } };

export function Recap() {
  const { z, clock, wallet } = useChain();
  const [hidden, setHidden] = useState(-1);
  const [sharing, setSharing] = useState(false);
  const cands = z ? recapCandidates(clock, z.timing.first) : [];
  // The newest closed window whose roll is in.
  const pick = usePoll(z && cands.length ? async () => {
    for (const w of cands) {
      // A finished window's NFTs born in it can't change (136A): scanned once a visit, not
      // every 30 s. Its record comes from the page's memory (138A, 138B).
      const kept = finished.get(w);
      if (kept) return kept;
      const e = await z.entry(w);
      if (e.closedSlot && e.rollCaptured) {
        // Wins can still be minted after the close, so until it's final the NFTs born in it
        // are scanned every 5 minutes, not every 30 s.
        const recent = bornRead.get(w);
        // A search of the program's records: not on a public node, which refuses it (164C).
        const born = !canSearch() ? null : recent && Date.now() - recent.at < 5 * 60_000 ? recent.born : await bornIn(z, w);
        if (born && (!recent || recent.born !== born)) bornRead.set(w, { at: Date.now(), born });
        const p = { w, e, born };
        if (entryFinal(z.timing, w, e, Date.now() / 1000)) finished.set(w, p);
        return p;
      }
    }
    return null;
  } : null, 30_000, [cands[0]]);
  const w = pick?.w;
  const mine = usePoll(z && wallet && w !== undefined ? () => myPart(z, wallet, w) : null, 60_000, [w, wallet?.publicKey.toBase58()]);
  if (!z || !pick || pick.w === hidden || pick.w === hiddenFor(hiddenKey(z))) return null;
  const { e, born } = pick;
  const ch = chapterOf(pick.w)!;
  const part = mine && mine.window === pick.w ? mine : null;
  const pay = part ? part.seats.reduce((a, s) => a + s.pay, 0n) : 0n;
  const hide = () => { try { localStorage.setItem(hiddenKey(z), String(pick.w)); } catch { /* this visit */ } setHidden(pick.w); };

  return (
    <section className="card hi recap" aria-labelledby="recap-h">
      <div className="ch">
        <h3 id="recap-h">The last window</h3>
        <button className="btn btn-g sm" onClick={hide} aria-label="Hide this until the next window"><Icon name="x" size={14} /></button>
      </div>
      <div className="recap-in">
        <a className="cjk recap-glyph" href={`#/char/${pick.w + 1}`} title="Open its page">{TEXT[pick.w]}</a>
        <div style={{ minWidth: 0 }}>
          <p><b>Character {(pick.w + 1).toLocaleString()}</b> · chapter {ch.chapter}{endsChapter(pick.w) && <> · <b>Chapter {ch.chapter} complete</b> - <a href={`/chapters/tao_chapter_${ch.chapter}.html`} target="_blank" rel="noreferrer">read it</a></>}</p>
          <p className="small muted" style={{ marginTop: 4 }}>
            Revealed by {e.seats.toLocaleString()} seat{e.seats === 1 ? "" : "s"} with {e.proofs.toLocaleString()} proofs {born ? <> · {born.length ? `${born.length} NFT${born.length === 1 ? "" : "s"} born in it` : "no NFTs born in it"}</> : null} · lottery {e.lottery === LOTTERY.drawn ? "drawn" : "none"}
          </p>
          {wallet && (
            <p className="small" style={{ marginTop: 8 }}>
              {!part ? "Reading your part…"
                : part.seats.length ? <>Your part: {part.seats.map((s) => `#${s.number} ${s.proofs} proofs${s.matches ? `, ${s.matches} hash win${s.matches === 1 ? "" : "s"}` : ""}${s.lottery ? ", the lottery" : ""}`).join(" · ")} - {amount(Number(pay) / 1e9)} ZIRAN {part.seats.every((s) => s.settled) ? "paid" : "due"}</>
                : part.recordPaid && BigInt(part.recordPaid) > 0n ? <>Your part: {amount(Number(BigInt(part.recordPaid)) / 1e9)} ZIRAN paid, by your record on You.</>
                : "You had no seat in it."}
              {part && part.held > part.looked && <span className="muted"> (the first {part.looked} of your {part.held} NFTs looked at)</span>}
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            <a className="btn btn-g sm" href={`#/char/${pick.w + 1}`}>Its page</a>
            {part?.helped && <button className="btn btn-p sm" onClick={() => setSharing((s) => !s)}>{sharing ? "Close" : "Share that you helped"}</button>}
          </div>
        </div>
      </div>
      {sharing && part?.helped && <SharePanel window={pick.w} seatsInWindow={e.seats} nfts={part.seats.map((s) => s.number)} />}
    </section>
  );
}
