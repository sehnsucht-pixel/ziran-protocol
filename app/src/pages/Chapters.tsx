// Chapters: the 81 chapters, revealed one character each window. A fully revealed chapter
// opens its own page (app/public/chapters).
import { CHAPTER_LENGTHS, TEXT, chapterOf } from "../../../client/src";
import { revealedBy, useChain } from "../chain";
import { englishSoFar, hiddenDots } from "../english";
import { chineseNumber } from "../format";
import { BarRow, Icon } from "../ui";
import { startOfChapter } from "./Home";
import { CharLinks, GoToCharacter } from "../charlinks";

export default function Chapters() {
  const { z, clock } = useChain();
  if (!z || !clock) return null;
  const revealed = revealedBy(clock, z.timing.first);
  const full = CHAPTER_LENGTHS.filter((len, i) => startOfChapter(i + 1) + len <= revealed).length;
  // The chapter under way (or, in meditation, the one just completed), with its English (92F).
  const cur = clock.kind === "window" ? chapterOf(clock.window)?.chapter : clock.kind === "meditation" ? chapterOf(clock.next - 1)?.chapter : undefined;
  const curShown = cur ? Math.max(0, Math.min(CHAPTER_LENGTHS[cur - 1], revealed - startOfChapter(cur))) : 0;
  const eng = cur ? englishSoFar(cur, curShown) : null;
  return (
    <div className="page">
      <div className="ph">
        <div><div className="eyebrow cjk">道德經</div><h1>Tao Te Ching</h1><p>81 chapters, revealed one character each window. Open a revealed chapter to read it.</p></div>
        <div style={{ minWidth: 280 }}><BarRow label={`${full} of 81 chapters revealed`} share={full / 81} right={`${revealed.toLocaleString()} / 5,288 characters`} /></div>
      </div>
      {cur && eng && (
        <section className="card hi" aria-labelledby="cur-h">
          <div className="ch">
            <h3 id="cur-h"><span className="cjk">第{chineseNumber(cur)}章</span> <span className="muted small">Chapter {cur}{eng.title ? ` · ${eng.title}` : ""}</span></h3>
            <span className="tag c num">{curShown} of {CHAPTER_LENGTHS[cur - 1]}</span>
          </div>
          {curShown > 0 && <p className="cjk" style={{ fontSize: 22, lineHeight: 1.7, letterSpacing: ".08em", overflowWrap: "anywhere", marginBottom: 12 }}><CharLinks from={startOfChapter(cur)} text={TEXT.slice(startOfChapter(cur), startOfChapter(cur) + curShown).join("")} /></p>}
          <span className="eyeb">{eng.hidden === 0 ? "The meaning" : "The meaning, unfolding"}</span>
          <p className="eng" style={{ marginTop: 6 }}>
            {eng.text || <span className="muted">The first words appear as the chapter's characters are revealed.</span>}
            {eng.hidden > 0 && <span className="h"> {hiddenDots(eng.hidden)}</span>}
          </p>
        </section>
      )}
      <section className="card" aria-label="Open a character's page">
        <p className="small muted" style={{ marginBottom: 10 }}>Every revealed character has its own page: its window, the NFTs born in it, and Check it yourself. Tap one above, or open it by number.</p>
        <GoToCharacter revealed={revealed - z.timing.first > 0 ? revealed : 0} />
      </section>
      <div className="cgr">
        {CHAPTER_LENGTHS.map((len, i) => {
          const c = i + 1, s = startOfChapter(c);
          const shown = Math.max(0, Math.min(len, revealed - s));
          const done = shown >= len, cur = shown > 0 && !done;
          const body = <>
            <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <span className="num small muted">{String(c).padStart(2, "0")}</span>
              {done ? <span className="tag g">Revealed</span> : cur ? <span className="tag c">{shown} / {len}</span> : <span className="tag"><Icon name="lock" size={11} />Locked</span>}
            </span>
            <span className="cjk cn">第{chineseNumber(c)}章</span>
            <span className="cjk pv">{shown > 0 ? TEXT.slice(s, s + Math.min(8, shown)).join("") : "·".repeat(8)}</span>
            {shown > 0 && <span className="small muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{englishSoFar(c, shown).title}</span>}
          </>;
          return done
            ? <a key={c} className="ct" href={`/chapters/tao_chapter_${c}.html`} target="_blank" rel="noreferrer" aria-label={`Chapter ${c}, revealed: open its page`}>{body}</a>
            : <div key={c} className={cur ? "ct cur" : "ct lk"} aria-label={cur ? `Chapter ${c}, being revealed: ${shown} of ${len}` : `Chapter ${c}, locked`}>{body}</div>;
        })}
      </div>
    </div>
  );
}
