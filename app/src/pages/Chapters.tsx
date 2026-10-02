// Chapters: the 81 chapters, revealed one character each window. A fully revealed chapter
// opens its own page (app/public/chapters).

import { useData } from "../data";
import { currentChapter } from "../derive";
import { chineseNumber } from "../format";
import { BarRow, Icon, Loading } from "../ui";

export default function Chapters() {
  const { s, chapters } = useData();
  if (!s || !chapters) return <Loading />;
  const cur = currentChapter(chapters);
  const full = chapters.filter((c) => c.revealed >= c.length).length;
  const started = s.protocol.charactersRevealed > 0 || !!s.current;
  return (
    <div className="page">
      <div className="ph">
        <div><div className="eyebrow cjk">道德經</div><h1>Tao Te Ching</h1><p>81 chapters, revealed one character each window. Open a revealed chapter to read it.</p></div>
        <div style={{ minWidth: 280 }}><BarRow label={`${full} of 81 chapters revealed`} share={full / 81} right={`${s.protocol.charactersRevealed.toLocaleString()} / ${s.protocol.totalCharacters.toLocaleString()} characters`} /></div>
      </div>
      <div className="cgr">
        {chapters.map((c) => {
          const done = c.revealed >= c.length;
          const isCur = c === cur && started;
          const head = (
            <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <span className="num small muted">{String(c.chapter).padStart(2, "0")}</span>
              {done ? <span className="tag g">Revealed</span> : isCur ? <span className="tag c">{c.revealed} / {c.length}</span> : <span className="tag"><Icon name="lock" size={11} />Locked</span>}
            </span>
          );
          const body = <>
            {head}
            <span className="cjk cn">第{chineseNumber(c.chapter)}章</span>
            <span className="cjk pv">{c.revealed > 0 ? [...c.text].slice(0, 8).join("") : "·".repeat(8)}</span>
            {c.title && <span className="small muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title}</span>}
          </>;
          return done
            ? <a key={c.chapter} className="ct" href={`/chapters/tao_chapter_${c.chapter}.html`} target="_blank" rel="noreferrer" aria-label={`Chapter ${c.chapter}, revealed: open its page`}>{body}</a>
            : <div key={c.chapter} className={isCur ? "ct cur" : "ct lk"} aria-label={isCur ? `Chapter ${c.chapter}, being revealed: ${c.revealed} of ${c.length} characters` : `Chapter ${c.chapter}, locked`}>{body}</div>;
        })}
      </div>
    </div>
  );
}
