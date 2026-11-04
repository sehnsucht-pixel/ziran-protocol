// Chapters: the 81 chapters, revealed one character each window. A fully revealed chapter
// opens its own page (app/public/chapters).
import { CHAPTER_LENGTHS, TEXT } from "../../../client/src";
import { useChain } from "../chain";
import { chineseNumber } from "../format";
import { BarRow, Icon } from "../ui";
import { startOfChapter } from "./Home";

export default function Chapters() {
  const { z, clock } = useChain();
  if (!z || !clock) return null;
  const revealed = clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next : clock.kind === "complete" ? 5288 : z.timing.first;
  const full = CHAPTER_LENGTHS.filter((len, i) => startOfChapter(i + 1) + len <= revealed).length;
  return (
    <div className="page">
      <div className="ph">
        <div><div className="eyebrow cjk">道德經</div><h1>Tao Te Ching</h1><p>81 chapters, revealed one character each window. Open a revealed chapter to read it.</p></div>
        <div style={{ minWidth: 280 }}><BarRow label={`${full} of 81 chapters revealed`} share={full / 81} right={`${revealed.toLocaleString()} / 5,288 characters`} /></div>
      </div>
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
          </>;
          return done
            ? <a key={c} className="ct" href={`/chapters/tao_chapter_${c}.html`} target="_blank" rel="noreferrer" aria-label={`Chapter ${c}, revealed: open its page`}>{body}</a>
            : <div key={c} className={cur ? "ct cur" : "ct lk"} aria-label={cur ? `Chapter ${c}, being revealed: ${shown} of ${len}` : `Chapter ${c}, locked`}>{body}</div>;
        })}
      </div>
    </div>
  );
}
