// Home: the character being revealed, the clock, and how to take part.
import { CHAPTER_LENGTHS, TEXT, chapterOf, drawTimes, windowEnd, windowStart } from "../../../client/src";
import { useActivity } from "../activity";
import { useChain } from "../chain";
import { chineseNumber, countdown } from "../format";
import { BarRow, Icon, Ring } from "../ui";

export default function Home() {
  const { z, now, clock, wallet } = useChain();
  const act = useActivity();
  if (!z || !clock) return null;
  const t = z.timing;
  let glyph = "道", label = "", elapsed: number | null = null, rest = false, waiting = false, eyebrow = "", sub = "";
  let revealed = t.first;
  if (clock.kind === "countdown") {
    waiting = true; glyph = TEXT[t.first]; label = "Genesis begins soon";
    eyebrow = "Countdown"; sub = `Genesis begins in ${countdown(t.start - now)}`;
  } else if (clock.kind === "window") {
    const w = clock.window;
    revealed = w;
    const s = windowStart(t, w)!, e = windowEnd(t, w)!;
    glyph = TEXT[w]; label = `Character ${w + 1}`; elapsed = (now - s) / (e - s);
    const d = Math.min(5, Math.floor((now - s) / (t.windowSecs / 6)));
    const dt = drawTimes(t, w, d)!;
    eyebrow = `Window ${w + 1} of 5,288`;
    sub = `${countdown(e - now)} left · draw ${d + 1} of 6 ends in ${countdown(dt.end - now)}`;
  } else if (clock.kind === "meditation") {
    revealed = clock.next;
    rest = true; glyph = "息"; label = "Meditation";
    const end = windowStart(t, clock.next);
    const s = windowEnd(t, clock.next - 1)!;
    elapsed = end ? (now - s) / (end - s) : null;
    eyebrow = `Meditation after chapter ${chapterOf(clock.next - 1)?.chapter}`;
    sub = end ? `Chapter ${chapterOf(clock.next)?.chapter} begins in ${countdown(end - now)}` : "";
  } else {
    revealed = 5288; glyph = "道"; label = "Complete"; eyebrow = "Every character revealed"; sub = "The Eternal Journey";
  }
  const ch = chapterOf(Math.min(revealed, 5287));
  const chapterText = ch ? TEXT.slice(startOfChapter(ch.chapter), revealed).join("") : "";
  return (
    <div className="page">
      <section className="stage">
        <span className="eyeb">{eyebrow}</span>
        <Ring glyph={glyph} waiting={waiting} elapsed={elapsed} label={label} rest={rest} />
        <p className="ink2 num" style={{ minHeight: "1.5em" }}>{sub}</p>
      </section>

      {ch && (
        <section className="card hi" aria-labelledby="chap-h">
          <div className="ch">
            <h3 id="chap-h" className="cjk">第{chineseNumber(ch.chapter)}章 <span className="muted small" style={{ fontFamily: "inherit" }}>Chapter {ch.chapter}</span></h3>
            <span className="tag c num">{revealed - startOfChapter(ch.chapter)} of {lengthOf(ch.chapter)} revealed</span>
          </div>
          <p className="cjk" style={{ fontSize: 26, lineHeight: 1.7, letterSpacing: ".08em", overflowWrap: "anywhere" }}>
            {chapterText || <span className="muted">Nothing revealed in this chapter yet.</span>}
            {clock.kind === "window" && <span style={{ color: "var(--glow)", textShadow: "0 0 12px rgba(127,227,255,.6)" }}>{TEXT[clock.window]}</span>}
          </p>
          <div style={{ marginTop: 18 }}>
            <BarRow label="The whole text" share={revealed / 5288} right={`${revealed.toLocaleString()} / 5,288 characters`} glow />
          </div>
        </section>
      )}

      <section className="g3">
        <a className="card" href="#/mint" style={{ color: "inherit" }}>
          <span className="sec">1 · Mint</span>
          <h3 style={{ margin: "10px 0 6px" }}>Earn an NFT</h3>
          <p className="muted small">Each window has six draws. Your device works a puzzle for tickets; the draw picks winners, and a win mints you a chapter NFT.</p>
          <p className="small" style={{ marginTop: 12, color: "var(--glow)" }}>{act.ticketing ? "Making tickets now" : "Go to Mint"} <Icon name="arrowr" size={14} /></p>
        </a>
        <a className="card" href="#/mine" style={{ color: "inherit" }}>
          <span className="sec">2 · Mine</span>
          <h3 style={{ margin: "10px 0 6px" }}>Fill your seats</h3>
          <p className="muted small">Every NFT has a seat each window: 50 proofs tied to the character being revealed. A full seat earns its share of the window's ZIRAN.</p>
          <p className="small" style={{ marginTop: 12, color: "var(--glow)" }}>{act.mining ? "Mining now" : "Go to Mine"} <Icon name="arrowr" size={14} /></p>
        </a>
        <a className="card" href="#/nfts" style={{ color: "inherit" }}>
          <span className="sec">3 · Collect</span>
          <h3 style={{ margin: "10px 0 6px" }}>Get paid</h3>
          <p className="muted small">After each window its roll decides hash wins and the lottery. Your pay is minted to you when your seat is settled; the miner does it for you.</p>
          <p className="small" style={{ marginTop: 12, color: "var(--glow)" }}>{wallet ? "See your NFTs" : "Make a practice wallet first"} <Icon name="arrowr" size={14} /></p>
        </a>
      </section>

      {act.log.length > 0 && (
        <section className="card" aria-labelledby="log-h">
          <div className="ch"><h3 id="log-h">What the site did for you</h3></div>
          <div className="rows">
            {act.log.slice(0, 8).map((l) => (
              <div className="row" key={l.at + l.text}>
                <span className="small" style={{ color: l.kind === "good" ? "var(--good)" : l.kind === "bad" ? "var(--warn)" : undefined }}>{l.text}</span>
                <span className="small muted num">{new Date(l.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** The first character of a chapter (1..81), and its length. */
export function startOfChapter(chapter: number): number {
  return CHAPTER_LENGTHS.slice(0, chapter - 1).reduce((a, b) => a + b, 0);
}
export const lengthOf = (chapter: number): number => CHAPTER_LENGTHS[chapter - 1];
