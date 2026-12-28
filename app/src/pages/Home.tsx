// Home: the character being revealed, the clock, and how to take part. The character in
// its window stays hidden until the window closes (92L); the chapter's English unfolds
// with its characters (92F); a small view of your mining sits under the ring (92H).
import { walletFirstShort } from "../words";
import { PLAY_BUILD, WALLET_CHAIN } from "../buildenv";
import { CHAPTER_LENGTHS, TEXT, chapterOf, windowEnd, windowStart } from "../../../client/src";
import { useActivity } from "../activity";
import { useChain } from "../chain";
import { englishSoFar, hiddenDots } from "../english";
import { useFeed } from "../feed";
import { chineseNumber, countdown } from "../format";
import { BarRow, Icon, Ring } from "../ui";
import { CharLinks } from "../charlinks";
import { Recap } from "./Recap";
import { chapterGoogleUrl, chapterIcs } from "../calendar";
import { RevealLine } from "../revealline";

export default function Home() {
  const { z, now, clock, wallet } = useChain();
  const act = useActivity();
  const feed = useFeed();
  if (!z || !clock) return null;
  const t = z.timing;
  let glyph = "道", label = "", elapsed: number | null = null, rest = false, waiting = false, eyebrow = "", sub = "";
  let revealed = t.first;
  if (clock.kind === "countdown") {
    glyph = "道"; label = "Genesis begins soon";
    eyebrow = "Countdown"; sub = `Genesis begins in ${countdown(t.start - now)}`;
  } else if (clock.kind === "window") {
    const w = clock.window;
    revealed = w;
    const s = windowStart(t, w)!, e = windowEnd(t, w)!;
    // Hidden while it's mined - the reveal comes when the window closes (92L).
    waiting = true; glyph = "?"; label = `Character ${w + 1}: hidden until the window closes`; elapsed = (now - s) / (e - s);
    eyebrow = `Window ${w + 1} of 5,288`;
    // The window's time only: the draws' clock is on Mint (118A).
    sub = `${countdown(e - now)} left`;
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
  const nextStart = clock.kind === "meditation" ? windowStart(t, clock.next) : null;
  // In meditation it's the chapter just completed, shown whole (dev, 2026-10-03).
  const ch = chapterOf(Math.min(clock.kind === "meditation" ? clock.next - 1 : revealed, 5287));
  const chapterText = ch ? TEXT.slice(startOfChapter(ch.chapter), revealed).join("") : "";
  const shown = ch ? revealed - startOfChapter(ch.chapter) : 0;
  const eng = ch ? englishSoFar(ch.chapter, shown) : null;
  const proofsNow = act.seats.reduce((a, s) => a + Math.min(50, s.onChain + (s.state === "full" ? 0 : s.found)), 0);
  return (
    <div className="page">
      <section className="stage">
        <span className="eyeb">{eyebrow}</span>
        <RevealLine clock={clock} first={t.first}>
          <Ring glyph={glyph} waiting={waiting} elapsed={elapsed} label={label} rest={rest} />
        </RevealLine>
        <p className="ink2 num" style={{ minHeight: "1.5em" }}>{sub}</p>
        {nextStart !== null && <NextChapter chapter={chapterOf((clock as { next: number }).next)!.chapter} start={nextStart} now={now} />}
        {/* 177A: what this is, on the first screen. */}
        <p className="lead" style={{ maxWidth: 560, margin: 0, lineHeight: 1.6 }}>
          The Tao Te Ching, revealed one character every three hours by the people who mine it.
          {rest && <span className="muted"> 息 means rest, or breath: a 12-hour pause after each chapter.</span>}
        </p>
        {!wallet && <a className="btn btn-p" href="#/how/start">Start here</a>}
        {act.mining && clock.kind === "window" && (
          <a className="minestrip" href="#/mine" aria-label="Your mining this window: open Mine">
            <span className="pulse" aria-hidden="true" />
            <span>Mining</span>
            <span className="num">{act.seatRate > 0 ? `${(act.seatRate / 1e6).toFixed(1)} M hashes/s` : "starting…"}</span>
            <span className="num">{feed.window === clock.window ? `${proofsNow} proof${proofsNow === 1 ? "" : "s"} this window` : ""}</span>
            <Icon name="arrowr" size={14} />
          </a>
        )}
      </section>

      <Recap />

      {ch && (
        <section className="card hi" aria-labelledby="chap-h">
          <div className="ch">
            <h3 id="chap-h" className="cjk">第{chineseNumber(ch.chapter)}章 <span className="muted small" style={{ fontFamily: "inherit" }}>Chapter {ch.chapter}{eng?.title ? ` · ${eng.title}` : ""}</span></h3>
            <span className="tag c num">{shown} of {lengthOf(ch.chapter)} revealed</span>
          </div>
          <p className="cjk" style={{ fontSize: 26, lineHeight: 1.7, letterSpacing: ".08em", overflowWrap: "anywhere" }}>
            {chapterText ? <CharLinks from={startOfChapter(ch.chapter)} text={chapterText} /> : <span className="muted">Nothing revealed in this chapter yet.</span>}
            {clock.kind === "window" && <span className="hid" title="Being mined now: revealed when the window closes" aria-label="the character being mined, hidden">?</span>}
          </p>
          {eng && (
            <div style={{ marginTop: 14 }}>
              <span className="eyeb">{eng.hidden === 0 ? "The meaning" : "The meaning, unfolding"}</span>
              <p className="eng" style={{ marginTop: 6 }}>
                {eng.text || <span className="muted">The first words appear as the chapter's characters are revealed.</span>}
                {eng.hidden > 0 && <span className="h"> {hiddenDots(eng.hidden)}</span>}
              </p>
            </div>
          )}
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
          <p className="small" style={{ marginTop: 12, color: "var(--glow)" }}>{wallet ? "See your NFTs" : walletFirstShort({ play: PLAY_BUILD, chain: WALLET_CHAIN })} <Icon name="arrowr" size={14} /></p>
        </a>
      </section>
      <p className="small" style={{ marginTop: -12 }}><a href="#/how/start">New here? Start here <Icon name="arrowr" size={14} /></a></p>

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

/** The next chapter, in your own calendar (177C). */
function NextChapter({ chapter, start, now }: { chapter: number; start: number; now: number }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([chapterIcs(chapter, start, now)], { type: "text/calendar" }));
    const a = document.createElement("a");
    a.href = url; a.download = `ziran-chapter-${chapter}.ics`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <p className="small" style={{ margin: "-10px 0 0" }}>
      <span className="muted">{new Date(start * 1000).toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" })} your time · </span>
      <button className="linkb" onClick={save}>Add to calendar</button> · <a href={chapterGoogleUrl(chapter, start)} target="_blank" rel="noreferrer">Google Calendar</a>
    </p>
  );
}

/** The first character of a chapter (1..81), and its length. */
export function startOfChapter(chapter: number): number {
  return CHAPTER_LENGTHS.slice(0, chapter - 1).reduce((a, b) => a + b, 0);
}
export const lengthOf = (chapter: number): number => CHAPTER_LENGTHS[chapter - 1];
