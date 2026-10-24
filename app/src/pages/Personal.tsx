// Personal statistics: the watched wallet's balances, mining record and recent windows.

import { useData } from "../data";
import { ziranUsd } from "../derive";
import { ago, amount, dateTime, day, pct, shortKey, span, units, usd } from "../format";
import { Icon, Loading, Row, Stat } from "../ui";

export default function Personal() {
  const { s, wallet, watched, walletError, app, now } = useData();
  if (!s) return <Loading />;
  if (!watched) {
    return (
      <div className="page">
        <div className="ph"><div><div className="eyebrow">Your wallet</div><h1>Personal statistics</h1><p>Watch a wallet (top right) to see its balances, mining record and rewards.</p></div></div>
      </div>
    );
  }
  if (!wallet) return <div className="page"><Loading what={walletError ? `Can't read that wallet: ${walletError}` : "Reading the wallet…"} /></div>;
  const b = wallet.blessing;
  const price = ziranUsd(s);
  const ziran = units(wallet.ziran, 9), sol = units(wallet.sol, 9) + units(wallet.wrappedSol, 9), usdc = units(wallet.usdc, 6);
  const lpUsd = wallet.lp.reduce((a, x) => {
    const q = units(x.quote, x.quoteDecimals);
    return a + (x.pool === "ZIRAN/USDC" ? 2 * q : s.solUsd === null ? 0 : 2 * q * s.solUsd);
  }, 0);
  const value = (price === null ? 0 : ziran * price) + (s.solUsd === null ? 0 : sol * s.solUsd) + usdc + lpUsd;
  const t = wallet.totals;
  const mined = units(t.matured, 9), gross = units(t.gross, 9);
  const given = b ? units(b.solGiven, 9) : 0;
  const perSol = given > 0 && mined > 0 ? mined / given : null;
  const netAvg = app?.community.ziranPerSolGiven ?? null;
  const perAttempt = t.attempts > 0 ? mined / t.attempts : null;
  const netPerAttempt = app && app.community.lifetime.attempts > 0 ? units(app.community.ziranReceived, 9) / app.community.lifetime.attempts : null;
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">{"The wallet you're watching"}</div><h1>Personal statistics</h1>
        <p className="num">{shortKey(wallet.address)}{b ? ` · blessed ${day(b.blessedAt)}` : " · not blessed"}</p></div></div>
      <div className="g4">
        <Stat icon="wallet" label="Total value" value={usd(value)} sub="ZIRAN, SOL, USDC and liquidity" />
        <Stat icon="mine" label="ZIRAN balance" value={amount(ziran)} sub={price === null ? "no ZIRAN price yet" : `≈ ${usd(ziran * price)}`} />
        <Stat icon="flame" label="ZIRAN mined" value={amount(mined)} sub={gross > mined ? `${amount(gross - mined)} more went to the treasury, unmatured` : "received as rewards"} />
        <Stat icon="users" label="Rank" value={t.rank ? `#${t.rank.toLocaleString()}` : "—"} sub={t.miners ? `of ${t.miners.toLocaleString()} miners, by ZIRAN mined` : "nobody has mined yet"} />
      </div>
      {!b ? (
        <div className="note"><Icon name="info" size={16} /><span>This wallet isn't blessed, so it has no mining record. <a href="#/mining/blessing">About the blessing →</a></span></div>
      ) : (
        <>
          <section className="card hi"><div className="ch"><h2>Mining performance</h2></div>
            <div className="g2">
              <div className="col" style={{ gap: 10 }}>
                <Stat card={false} label="ZIRAN per SOL given" value={perSol === null ? "—" : amount(perSol)}
                  sub={`${amount(mined)} ZIRAN for ${amount(given)} SOL (gift and boosts)${netAvg ? ` · network average ${amount(netAvg)}` : ""}`} />
                <div className="bar glow"><div style={{ width: `${perSol && netAvg ? Math.min(100, (perSol / (2 * netAvg)) * 100) : 0}%` }} /></div>
              </div>
              <div className="col" style={{ gap: 10 }}>
                <Stat card={false} label="Mining efficiency" value={perAttempt === null ? "—" : `${amount(perAttempt)} ZIRAN`}
                  sub={`per attempt: hash wins, participation and lottery${netPerAttempt ? ` · network average ${amount(netPerAttempt)}` : ""}`} />
                <div className="bar"><div style={{ width: `${perAttempt && netPerAttempt ? Math.min(100, (perAttempt / (2 * netPerAttempt)) * 100) : 0}%` }} /></div>
              </div>
            </div>
            <p className="small muted" style={{ marginTop: 14 }}>Each bar's midpoint is the network average. Transaction fees aren't counted in the SOL given.</p>
          </section>
          <div className="g2">
            <section className="card"><div className="ch"><h3>Activity</h3></div><div className="rows">
              <Row k="Time since blessing">{span(now - b.blessedAt)}</Row>
              <Row k="Windows taken part in">{t.windows.toLocaleString()}</Row>
              <Row k="Avg attempts a window">{t.windows ? (t.attempts / t.windows).toFixed(1) : "—"}</Row>
              <Row k="Last mining">{b.lastMinedAt > 0 ? ago(now - b.lastMinedAt) : "never"}</Row>
              <Row k="Maturation">{pct(b.maturation)}</Row>
            </div></section>
            <section className="card"><div className="ch"><h3>Record</h3></div><div className="rows">
              <Row k="Mining attempts counted">{t.attempts.toLocaleString()}</Row>
              <Row k="Windows with a hash win">{t.hashWinWindows.toLocaleString()}</Row>
              <Row k="Lottery wins">{t.lotteryWins.toLocaleString()}</Row>
              <Row k="SOL given">{amount(given)} (blessing{b.accelerations ? ` + ${b.accelerations} acceleration${b.accelerations === 1 ? "" : "s"}` : ""})</Row>
              <Row k="Vote weight">{b.voteWeight}</Row>
            </div></section>
          </div>
          <section className="card">
            <div className="ch"><h3>Recent windows</h3><span className="small muted">latest {wallet.recent.length}</span></div>
            {wallet.recent.length === 0 ? <p className="empty">No settled window with this wallet in it yet.</p> : (
              <div className="tscroll">
                <table className="t">
                  <thead><tr><th>Window</th><th>Character</th><th className="r">Attempts</th><th>Result</th><th className="r">Maturation</th><th className="r">ZIRAN received</th><th>Closed</th></tr></thead>
                  <tbody>{wallet.recent.map((r) => (
                    <tr key={r.window}>
                      <td className="num">{r.window}</td>
                      <td><span className="cjk" style={{ fontSize: 18 }}>{r.character}</span> <span className="muted small">ch. {r.chapter}</span></td>
                      <td className="num r">{r.attempts}</td>
                      <td>{r.won ? <span className="tag g"><Icon name="check" size={12} />Hash win</span> : <span className="tag">Participation</span>}{r.lottery && <> <span className="tag c">Lottery</span></>}</td>
                      <td className="num r">{pct(r.maturation)}</td>
                      <td className="num r">{r.matured === null ? "—" : amount(units(r.matured, 9))}{!r.complete && <span className="muted" title="This window's records didn't add up to its totals, so this figure may be off."> ?</span>}</td>
                      <td className="small ink2">{r.closedAt ? dateTime(r.closedAt) : "—"}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      <section className="card"><div className="ch"><h3>Balances</h3></div><div className="rows">
        <Row k="SOL">{amount(units(wallet.sol, 9))}{units(wallet.wrappedSol, 9) > 0 ? ` + ${amount(units(wallet.wrappedSol, 9))} wrapped` : ""}</Row>
        <Row k="ZIRAN">{amount(ziran)}</Row>
        <Row k="USDC">{amount(usdc)}</Row>
        <Row k="Liquidity">{wallet.lp.length === 0 ? "none" : wallet.lp.map((x) => `${x.pool}: ${amount(units(x.ziran, 9))} ZIRAN + ${amount(units(x.quote, x.quoteDecimals))} ${x.pool.split("/")[1]}`).join(" · ")}</Row>
      </div></section>
    </div>
  );
}
