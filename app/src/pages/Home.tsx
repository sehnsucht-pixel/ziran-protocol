// Home: the unveiling. The text runs through the token ring; the character being mined
// waits inside it, hidden, and the ring's outer arc is the window's time. Between chapters
// the protocol meditates (rest.ts): the ring rests on 息 and breathes, the page says so, and
// the chapter just completed is shown whole, with its own page to open (10M, 10N).

import { useData } from "../data";
import { currentChapter, dayChange, ziranPerParticipant, ziranUsd, waitingForOperators, windowElapsed } from "../derive";
import { ago, amount, chineseNumber, compact, countdown, pct, units, usd, words } from "../format";
import { winChance } from "../math";
import { REST_GLYPH, restElapsed, restOf } from "../rest";
import { BarRow, Icon, Loading, Ring, Stat } from "../ui";

export default function Home() {
  const d = useData();
  const { s, chapters, app, hist, now } = d;
  if (!s || !chapters) return <Loading what={d.link === "down" ? `Can't reach the results server: ${d.error}` : undefined} />;
  const w = s.current;
  const open = w?.status === "open";
  const rest = restOf(w, chapters, s.protocol.windowOpen, s.protocol.nextWindowEarliestAt, now);
  const completed = rest ? chapters[rest.chapter - 1] : null;
  // During a meditation the card shows the chapter just completed, not the empty next one.
  // The chapters are read less often than the window (data.tsx reads them again as soon as
  // the count of revealed characters moves): for the moment in between, the card fills the
  // chapter's last character in from the window, and offers the chapter's own page once
  // the chapter's reading has caught up.
  const ch = completed ?? currentChapter(chapters);
  const resting = !!rest && ch === completed;
  const settledChapter = resting && ch!.revealed >= ch!.length;
  const revealed = s.protocol.charactersRevealed;
  const total = s.protocol.totalCharacters;
  const genesis = s.protocol.phase === "genesis";
  const eternal = s.protocol.phase === "eternalJourney";
  // The line of text: what's revealed flows in from the left; what's still to come waits on the right.
  const text = chapters.map((c) => c.text).join("");
  const before = [...text].slice(-14);
  const done = revealed >= total;
  const upcoming = Math.max(0, Math.min(12, total - revealed - (open ? 1 : 0)));
  const untilGenesis = s.protocol.genesisStartsAt - now;
  const left = open ? w!.closesAt - now : Math.max(0, s.protocol.nextWindowEarliestAt - now);
  const recent = (hist?.windows ?? []).filter((x) => !x.ceremonial).slice(-5).reverse();
  const price = ziranUsd(s);
  const change = dayChange(hist, app, now);
  const fullChapters = chapters.filter((c) => c.revealed >= c.length).length;

  return (
    <div className="page" style={{ paddingTop: 0 }}>
      <section className="stage" aria-label="The unveiling">
        <span className="eyeb">The unveiling · {words(s.protocol.phase)}</span>
        {rest && <span className="restline" role="status">Meditation · chapter {rest.chapter} is complete</span>}
        <div className="line">
          <div className="side l" aria-hidden="true">
            <span>{before.map((c, i) => <span key={i} style={{ opacity: 0.18 + (0.82 * (i + 1)) / before.length }}>{c}</span>)}</span>
          </div>
          {rest
            ? <Ring rest glyph={REST_GLYPH} waiting={false} elapsed={restElapsed(rest, now)} label="Rest: the meditation between chapters" />
            : <Ring glyph={!w ? "道" : open ? "?" : w.character || "道"} waiting={open} elapsed={s ? windowElapsed(s, now) : null}
              label={open ? "Hidden until the window closes" : "The latest character revealed"} />}
          <div className="side r" aria-hidden="true">
            {Array.from({ length: upcoming }, (_, i) => <span key={i} style={{ opacity: 0.5 - (0.4 * i) / 12 }}>·</span>)}
          </div>
        </div>
        {!w ? (
          <>
            <div className="where">Genesis hasn't begun</div>
            <div><div className="small muted">{waitingForOperators(s) ?? (untilGenesis > 0 ? "The first window opens in" : "The first window opens soon")}</div>
              {untilGenesis > 0 && <div className="cdown num">{countdown(untilGenesis)}</div>}</div>
          </>
        ) : rest ? (
          <>
            <div className="where">
              <span className="cjk">第{chineseNumber(rest.chapter)}章</span>{chapters[rest.chapter - 1]?.title ? ` ${chapters[rest.chapter - 1].title}` : ` Chapter ${rest.chapter}`} is complete
              <div className="small muted" style={{ marginTop: 6 }}>Last revealed: <span className="cjk" style={{ fontSize: 18, color: "#DDF7FF" }}>{w.character}</span> · mining rests during the meditation</div>
            </div>
            <div>
              <div className="small muted">{rest.next === null ? (eternal ? "The text begins again in" : "The Eternal Journey begins in") : `Chapter ${rest.next} begins in`}</div>
              <div className="cdown num">{countdown(rest.until - now)}</div>
            </div>
          </>
        ) : (
          <>
            <div className="where">
              {eternal || w.ceremonial ? <>The Eternal Journey · ceremonial window <span className="num">{w.index.toLocaleString()}</span></>
                : <>Character <span className="num">{Math.min(total, open ? revealed + 1 : revealed).toLocaleString()}</span> of <span className="num">{total.toLocaleString()}</span>
                  {" · "}<span className="cjk">第{chineseNumber(w.chapter)}章</span>{chapters[w.chapter - 1]?.title ? ` ${chapters[w.chapter - 1].title}` : ""}</>}
            </div>
            <div>
              <div className="small muted">{open ? "Revealed in" : done && genesis ? "Every character is revealed" : left > 0 ? "Next window in" : "The next window is opening"}</div>
              {(open || left > 0) && <div className="cdown num">{open && left <= 0 ? "closing…" : countdown(left)}</div>}
            </div>
          </>
        )}
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center" }}>
          {settledChapter
            ? <a className="btn btn-p lg" href={`/chapters/tao_chapter_${rest!.chapter}.html`} target="_blank" rel="noreferrer"><Icon name="book" size={16} />Open chapter {rest!.chapter}'s page</a>
            : <a className="btn btn-p lg" href="#/mining"><Icon name="mine" size={16} />{open ? "See this window" : "Open mining"}</a>}
          <a className="btn btn-g lg" href="#/chapters"><Icon name="book" size={16} />Read what's revealed</a>
        </div>
        <div style={{ width: "100%", maxWidth: 880, display: "flex", flexDirection: "column", gap: 8, marginTop: 18 }}>
          <div className="journey" aria-label={ch ? `Chapter ${ch.chapter} of 81` : "All 81 chapters revealed"}>
            {chapters.map((c) => <span key={c.chapter} className={c.revealed >= c.length ? "js done" : c === ch && (revealed > 0 || !!w) ? "js cur" : "js"} title={`Chapter ${c.chapter}`} />)}
          </div>
          <div className="barl"><span>Chapter 1</span><span className="num">{revealed.toLocaleString()} of {total.toLocaleString()} characters · {pct(revealed / total)}</span><span>Chapter 81</span></div>
        </div>
      </section>

      {ch && (
        <section className="card hi chap">
          <div>
            <div className="eyeb"><span className="cjk">第{chineseNumber(ch.chapter)}章</span> · Chapter {ch.chapter}{resting ? " · complete" : ""}</div>
            <h2 style={{ fontSize: 30, fontWeight: 500, marginTop: 8 }}>{ch.title || (ch.revealed === 0 ? "Not yet begun" : `Chapter ${ch.chapter}`)}</h2>
            <div className="cgrid" aria-label={`Chapter ${ch.chapter} characters`}>
              {Array.from({ length: ch.length }, (_, i) => {
                const mining = open && !w!.ceremonial && w!.chapter === ch.chapter && i === ch.revealed;
                const lastOfChapter = resting && i === ch.length - 1 && i >= ch.revealed && !!w?.character;
                return i < ch.revealed || lastOfChapter
                  ? <span key={i} className={i === ch.revealed - 1 && !resting ? "cc last" : "cc"} title={`Character ${i + 1} of chapter ${ch.chapter}`}>{lastOfChapter ? w!.character : [...ch.text][i]}</span>
                  : mining ? <span key={i} className="cc now" title="Being mined now">?</span> : <span key={i} className="cc off">·</span>;
              })}
            </div>
            <div style={{ marginTop: 22 }}><BarRow label={resting ? `${ch.length} of ${ch.length} characters` : `${ch.revealed} of ${ch.length} characters`} share={resting ? 1 : ch.revealed / ch.length} /></div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 14 }}>
            <span className="eyeb">{settledChapter ? "The meaning" : "The meaning, unfolding"}</span>
            <p className="eng">{ch.english || <span className="muted">The first words appear as the chapter's characters are revealed.</span>}
              {ch.englishHidden > 0 && <span className="h"> {"·".repeat(Math.min(Math.ceil(ch.englishHidden / 4), 40))}</span>}</p>
            {settledChapter && <a className="btn btn-g" style={{ alignSelf: "flex-start" }} href={`/chapters/tao_chapter_${ch.chapter}.html`} target="_blank" rel="noreferrer"><Icon name="book" size={16} />Read it on its own page</a>}
          </div>
        </section>
      )}

      <YourWindow />

      <section className="card">
        <div className="ch"><h2>Recent unveilings</h2><a className="small" href="#/chapters">All chapters →</a></div>
        {recent.length === 0 ? <p className="empty">The first character appears when the first window closes and settles.</p> : recent.map((r) => {
          const each = ziranPerParticipant(r, app);
          return (
            <div className="rl" key={r.idx}>
              <span className="rc">{r.character}</span>
              <span><span className="num">Window {r.idx.toLocaleString()}</span><span className="small muted"> · chapter {r.chapter}{r.closed_at ? ` · ${ago(now - r.closed_at)}` : ""}</span></span>
              <span className="small ink2"><span className="num">{r.participants}</span> took part</span>
              <span className="small ink2"><span className="num">{r.hash_winners}</span> hash winner{r.hash_winners === 1 ? "" : "s"}</span>
              <span className="small">{each === null ? <span className="muted">nobody took part</span> : <><span className="num">{amount(each)}</span> <span className="muted">ZIRAN each, on average</span></>}</span>
            </div>
          );
        })}
      </section>

      <div className="g4">
        <Stat icon="book" label="Chapters revealed" value={`${fullChapters} / 81`} sub={`${pct(revealed / total)} of the text`} />
        <Stat icon="mine" label="Total ZIRAN mined" value={compact(units(s.supply.minted, 9))} sub="of 100,000,000" />
        <Stat icon="users" label="Blessed wallets" value={s.protocol.blessedWallets.toLocaleString()} sub={`of ${(app?.constants.maxBlessedWallets ?? 215859).toLocaleString()} possible`} />
        <Stat icon="swap" label="ZIRAN price" value={usd(price)}
          sub={price === null ? "No pool is open yet" : change === null ? "Not a day of history yet" : <><span className={change >= 0 ? "up" : "down"}>{change >= 0 ? "+" : ""}{pct(change)}</span> last 24 h{app && app.constants.pace !== 1 ? " (at this build's pace)" : ""}</>} />
      </div>

      <section className="col">
        <h2 className="sec">Quick actions</h2>
        <div className="g3">
          <a className="qa" href="#/mining/blessing"><span className="chipc"><Icon name="mine" /></span><span><h3>Start mining</h3><p>Receive your blessing and begin mining ZIRAN</p></span></a>
          <a className="qa" href="#/swap"><span className="chipc"><Icon name="swap" /></span><span><h3>Swap tokens</h3><p>Trade ZIRAN for SOL or USDC</p></span></a>
          <a className="qa" href="#/liquidity"><span className="chipc"><Icon name="drop" /></span><span><h3>Add liquidity</h3><p>Provide liquidity and keep the fees it earns</p></span></a>
          <a className="qa" href="#/chapters"><span className="chipc"><Icon name="book" /></span><span><h3>View chapters</h3><p>Read the revealed chapters of the Tao Te Ching</p></span></a>
          <a className="qa" href="#/governance"><span className="chipc"><Icon name="vote" /></span><span><h3>Governance</h3><p>Vote on protocol proposals</p></span></a>
          <a className="qa" href="#/how"><span className="chipc"><Icon name="info" /></span><span><h3>How it works</h3><p>Learn the protocol's mechanics</p></span></a>
        </div>
      </section>
    </div>
  );
}

/** The watched wallet's place in the current window. */
function YourWindow() {
  const { s, wallet, watched, isOwn, app, walletError } = useData();
  const odds = app?.constants.oddsDenominator ?? 16;
  const head = <div className="ch"><h2>{watched && !isOwn ? "This wallet's window" : "Your window"}</h2><a className="small" href="#/mining">Open mining →</a></div>;
  if (!watched) {
    return <section className="card">{head}<p className="empty">Choose a wallet (top right) to see its attempts, odds and maturation here.</p></section>;
  }
  if (!wallet) return <section className="card">{head}<p className="empty">{walletError ? `Can't read that wallet: ${walletError}` : "Reading the wallet…"}</p></section>;
  const b = wallet.blessing;
  if (!b) return <section className="card">{head}<p className="empty">This wallet isn't blessed, so its transactions aren't mining attempts. <a href="#/mining/blessing">About the blessing →</a></p></section>;
  const cur = wallet.current;
  const open = s?.current?.status === "open";
  const n = cur?.attempts ?? 0;
  const given = units(b.solGiven, 9);
  const mined = units(wallet.totals.matured, 9);
  return (
    <section className="card">
      {head}
      <div className="g4">
        <Stat card={false} label="Transactions counted" value={n.toLocaleString()}
          sub={open ? "Outcomes are rolled after the window closes" : cur?.won === true ? "A hash win this window" : cur?.won === false && cur.status !== "closed" ? "No hash win this window" : "Awaiting the roll"} />
        <Stat card={false} label="Chance of a hash win" value={n > 0 ? pct(winChance(n, odds), 0) : "—"} sub={n > 0 ? `at least one of ${n} attempt${n === 1 ? "" : "s"}, 1 in ${odds} each` : "no attempts counted yet"} />
        <Stat card={false} label="Maturation" value={pct(b.maturation)} sub={b.maturation >= 1 ? "Fully matured" : "Each reward is scaled by it"} />
        <Stat card={false} label="ZIRAN per SOL given" value={given > 0 && mined > 0 ? amount(mined / given) : "—"} sub={`${amount(mined)} ZIRAN for ${amount(given)} SOL (gift and boosts; fees not counted)`} />
      </div>
    </section>
  );
}
