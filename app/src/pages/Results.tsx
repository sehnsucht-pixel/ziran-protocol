// The results view (step 6a): what the protocol is doing, live. Read-only - it only
// shows what the results server reads from the chain and the keepers' status files.
// Since step 6b-i it is one page of the app (the app's menu and header are above it), and
// reads through the app's shared data (data.tsx) instead of fetching for itself.

import { type Alert, type CostPerDay, type Costs, type History, type Operator, type OutsideMarketView, type State } from "../api";
import { BarChart, ChartCard, LineChart, MultiLineChart } from "../components/Charts";
import { OperatorPnlTable } from "../components/OperatorPnl";
import { useData, usePoll } from "../data";
import { ago, amount, clock, compact, dateTime, duration, price, sol, stamp, ziran, units, words } from "../format";
import { waitingForOperators } from "../derive";

type Tone = "good" | "warning" | "critical" | "neutral";
const ICON: Record<Tone, string> = { good: "✓", warning: "!", critical: "✕", neutral: "•" };
function Status({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span className={`status ${tone}`}>
      <span className="status-icon" aria-hidden>{ICON[tone]}</span>
      {children}
    </span>
  );
}

export default function Results() {
  const d = useData();
  const st = { error: d.error, at: d.lastAt };
  const hist = { data: d.hist };
  const alerts = { data: d.alerts };
  const now = d.now;
  const s = d.s;
  const stale = d.link === "stale";

  return (
    <div className="page">
      <header className="top">
        <div className="title">
          <h1>Results</h1>
          <p className="muted">live from the chain</p>
        </div>
        <div className="top-right">
          {s && <span className="badge">{s.build.speed === "devnet" ? "devnet · 3-hour windows" : s.build.speed === "sim-10x" ? "10× sim speed · 18-minute windows"
            : s.build.testTiming ? `test timing · ${s.build.windowSecs}s windows` : "production timing"}</span>}
          {st.error && !s ? (
            <Status tone="critical">can't reach the results server</Status>
          ) : stale || st.error ? (
            <Status tone="warning">last update {ago(Math.round((Date.now() - st.at) / 1000))}</Status>
          ) : s ? (
            <Status tone="good">live · slot {compact(s.slot)}</Status>
          ) : (
            <span className="muted">connecting…</span>
          )}
        </div>
      </header>

      {!s ? (
        <p className="empty big">{st.error ? `The results server says: ${st.error}` : "Reading the chain…"}</p>
      ) : (
        <main>
          <ProtocolStrip s={s} alerts={alerts.data ?? []} now={now} />
          <div className="hero-row">
            <CurrentWindow s={s} now={now} />
            <div className="tiles">
              <Tile label="ZIRAN minted" value={compact(units(s.supply.minted, 9))}
                sub={`${((units(s.supply.minted, 9) / 1e8) * 100).toFixed(4)}% of 100M`} />
              <Tile label="Characters revealed" value={`${s.protocol.charactersRevealed.toLocaleString()}`}
                sub={`of ${s.protocol.totalCharacters.toLocaleString()} · ${s.protocol.windowsSettled.toLocaleString()} windows settled`} />
              <Tile label="Blessed wallets" value={s.protocol.blessedWallets.toLocaleString()}
                sub={`${sol(s.protocol.blessingSol)} SOL in blessing gifts`} />
              <Tile label="ZIRAN price" value={price(s.pools.find((p) => p.name === "ZIRAN/SOL")?.price ?? null, "SOL")}
                sub={s.pools.find((p) => p.name === "ZIRAN/USDC")?.open ? price(s.pools.find((p) => p.name === "ZIRAN/USDC")!.price, "USDC") : "ZIRAN/USDC pool not open yet"} />
            </div>
          </div>

          <Charts hist={hist.data} />

          <Trading s={s} hist={hist.data} />

          <OutsideMarket />

          <div className="two-col">
            <Operators title="Keepers" ops={s.keepers} now={now} />
            <div className="stack">
              <Operators title="Indexers" ops={s.indexers} now={now} />
              <Money s={s} />
            </div>
          </div>

          <OperatorCosts />

          <WindowsTable hist={hist.data} />

          <div className="two-col">
            <Proposals s={s} now={now} />
            <Alerts alerts={alerts.data ?? []} />
          </div>
          <footer className="muted small">
            Read-only view. Chain time {clock(s.now)} · updates every 3 seconds.
          </footer>
        </main>
      )}
    </div>
  );
}

function ProtocolStrip({ s, alerts, now }: { s: State; alerts: Alert[]; now: number }) {
  const watchers = s.keepers.filter((k) => k.watcher);
  const clear = watchers.filter((k) => k.watcher!.ok).length;
  const recent = alerts.filter((a) => now - a.at < 24 * 3600);
  const state: [Tone, string] = s.protocol.woundDown
    ? ["critical", "wound down"]
    : s.protocol.paused
      ? ["critical", `PAUSED${s.protocol.pauseSignals ? ` · ${s.protocol.pauseSignals} pause signals` : ""}`]
      : s.protocol.pauseSignals > 0
        ? ["warning", `running · ${s.protocol.pauseSignals} pause signal(s)`]
        : ["good", "running"];
  return (
    <section className="strip">
      <div><span className="muted small">Phase</span><strong>{words(s.protocol.phase)}</strong></div>
      <div><span className="muted small">Protocol</span><Status tone={state[0]}>{state[1]}</Status></div>
      <div>
        <span className="muted small">Watchers</span>
        {watchers.length === 0 ? <span className="muted">no reports yet</span>
          : clear === watchers.length ? <Status tone="good">all clear ({clear}/{watchers.length})</Status>
          : <Status tone="critical">{watchers.length - clear} of {watchers.length} see a problem</Status>}
      </div>
      <div>
        <span className="muted small">Alerts, last 24 h</span>
        {recent.length === 0 ? <Status tone="good">none</Status>
          : <Status tone={recent.some((a) => a.priority !== "default") ? "critical" : "warning"}>{recent.length}</Status>}
      </div>
    </section>
  );
}

function CurrentWindow({ s, now }: { s: State; now: number }) {
  const w = s.current;
  if (!w) {
    const until = s.protocol.genesisStartsAt - now;
    return (
      <section className="card window-card">
        <div className="glyph dim">道</div>
        <div><h2>Genesis</h2><p className="muted">{waitingForOperators(s) ?? (until > 0 ? `begins in ${duration(until)}` : "the first window opens soon")}</p></div>
      </section>
    );
  }
  const open = w.status === "open";
  const left = open ? w.closesAt - now : Math.max(0, s.protocol.nextWindowEarliestAt - now);
  const slotsPct = w.blessingSlots ? (w.blessingsUsed / w.blessingSlots) * 100 : 0;
  return (
    <section className="card window-card">
      <div className={`glyph ${open ? "hidden-char" : ""}`} title={open ? "revealed when the window closes" : `character ${(w.characterIndex ?? 0) + 1}`}>
        {w.character}
      </div>
      <div className="window-info">
        <p className="muted small">Window {w.index.toLocaleString()} · chapter {w.chapter}{w.ceremonial ? " · ceremonial" : ""}</p>
        <h2>{open ? "Open" : w.status === "settled" ? "Meditation" : words(w.status)}</h2>
        <p className="countdown">
          {open ? (left > 0 ? <>closes in <strong>{duration(left)}</strong></> : "closing…") : left > 0 ? <>next window in <strong>{duration(left)}</strong></> : "next window opening…"}
        </p>
        <dl className="facts">
          <div><dt>Blessing slots</dt><dd>{w.blessingsUsed} / {w.blessingSlots}</dd></div>
          <div><dt>Participants</dt><dd>{w.participants}</dd></div>
          <div><dt>Attempts counted</dt><dd>{w.tallies && open ? "at close" : w.attemptsCounted ?? w.factsConfirmed}</dd></div>
          <div><dt>Counted</dt><dd>{w.tallies ? "each wallet" : "each transaction"}</dd></div>
          {!open && <div><dt>Hash winners</dt><dd>{w.hashWinners}</dd></div>}
        </dl>
        {w.blessingSlots > 0 && (
          <div className="meter" role="meter" aria-valuenow={w.blessingsUsed} aria-valuemax={w.blessingSlots} aria-label="blessing slots used">
            <div style={{ width: `${slotsPct}%` }} />
          </div>
        )}
      </div>
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <section className="card tile">
      <span className="muted small">{label}</span>
      <strong className="tile-value">{value}</strong>
      {sub && <span className="muted small">{sub}</span>}
    </section>
  );
}

function Charts({ hist }: { hist: History | null }) {
  const snaps = hist?.snapshots ?? [];
  const wins = (hist?.windows ?? []).filter((w) => !w.ceremonial);
  const supplyPts = snaps.map((x) => ({ x: x.at, y: units(x.supply, 9) }));
  // ZIRAN's dollar price in each pool: ZIRAN/SOL through SOL's Pyth price, ZIRAN/USDC directly.
  const solPoolUsd = snaps.filter((x) => x.sol_price !== null && x.sol_usd !== null && x.sol_usd !== undefined)
    .map((x) => ({ x: x.at, y: (x.sol_price as number) * (x.sol_usd as number) }));
  const usdcPoolUsd = snaps.filter((x) => x.usdc_price !== null).map((x) => ({ x: x.at, y: x.usdc_price as number }));
  const usd = (v: number) => `$${v >= 1 ? v.toFixed(2) : v.toPrecision(3)}`;
  const recentWins = wins.slice(-60);
  const time = (v: number) => clock(v);
  const numbersTable = (rows: [string, string][], head: [string, string]) => (
    <table><thead><tr><th>{head[0]}</th><th className="num">{head[1]}</th></tr></thead>
      <tbody>{rows.map(([a, b], i) => <tr key={i}><td>{a}</td><td className="num">{b}</td></tr>)}</tbody></table>
  );
  return (
    <div className="charts">
      <ChartCard title="ZIRAN supply" subtitle="all ZIRAN in existence"
        empty={supplyPts.length < 2 ? "Builds up as the run goes on." : undefined}
        table={numbersTable(supplyPts.slice(-30).reverse().map((p) => [stamp(p.x), amount(p.y)]), ["Time", "ZIRAN"])}>
        <LineChart points={supplyPts} formatY={(v) => compact(v)} formatX={time} label="ZIRAN supply over time" />
      </ChartCard>
      <ChartCard title="ZIRAN price" subtitle="in dollars, in each pool (they should stay close)"
        empty={solPoolUsd.length < 2 && usdcPoolUsd.length < 2 ? "Appears once a pool opens and has some history." : undefined}
        table={
          <table><thead><tr><th>Time</th><th className="num">ZIRAN/SOL pool</th><th className="num">ZIRAN/USDC pool</th></tr></thead>
            <tbody>{snaps.slice(-30).reverse().map((x) => (
              <tr key={x.at}><td>{stamp(x.at)}</td>
                <td className="num">{x.sol_price !== null && x.sol_usd != null ? usd(x.sol_price * x.sol_usd) : "—"}</td>
                <td className="num">{x.usdc_price !== null ? usd(x.usdc_price) : "—"}</td></tr>
            ))}</tbody></table>
        }>
        <MultiLineChart series={[{ name: "ZIRAN/SOL", className: "", points: solPoolUsd }, { name: "ZIRAN/USDC", className: "s2", points: usdcPoolUsd }]}
          formatY={usd} formatX={time} label="ZIRAN's dollar price in the ZIRAN/SOL and ZIRAN/USDC pools over time" />
      </ChartCard>
      <ChartCard title="Participants per window" subtitle={`last ${recentWins.length} settled windows`}
        empty={recentWins.length === 0 ? "Appears once windows settle." : undefined}
        table={numbersTable(recentWins.slice().reverse().map((w) => [`Window ${w.idx}`, String(w.participants)]), ["Window", "Participants"])}>
        <BarChart bars={recentWins.map((w) => ({ key: w.idx, label: String(w.idx), value: w.participants, note: `window ${w.idx} · ${w.hash_winners} hash winner(s)` }))}
          formatY={(v) => String(v)} label="Participants per settled window" />
      </ChartCard>
    </div>
  );
}

/** Trading (FFFFFFFF-HHHHHHHH): volume and fees from the pools' own fee totals, the gap
 *  between the pools' prices, and - during a simulation - the simulated traders by type. */
function Trading({ s, hist }: { s: State; hist: History | null }) {
  const tr = hist?.trading;
  const solPool = s.pools.find((p) => p.name === "ZIRAN/SOL");
  const usdcPool = s.pools.find((p) => p.name === "ZIRAN/USDC");
  const gap = solPool?.priceUsd && usdcPool?.priceUsd ? Math.max(solPool.priceUsd, usdcPool.priceUsd) / Math.min(solPool.priceUsd, usdcPool.priceUsd) : null;
  const usd = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `$${amount(v)}`);
  const wins = (tr?.windows ?? []).slice(-40);
  const totalUsd = (tr?.windows ?? []).reduce((a, w) => a + (w.usd ?? 0), 0);
  const rows = [
    { p: solPool, quote: "SOL", d: 9, buys: tr?.totals.solPoolQuoteIn, sells: tr?.totals.solPoolZiranIn },
    { p: usdcPool, quote: "USDC", d: 6, buys: tr?.totals.usdcPoolQuoteIn, sells: tr?.totals.usdcPoolZiranIn },
  ];
  const trades = s.sim?.trades ? Object.entries(s.sim.trades) : [];
  const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`);
  return (
    <section className="card trading">
      <header className="trading-head">
        <h3>Trading</h3>
        <span className="muted small">
          fee {(s.feeBps / 100).toFixed(2)}% · volume worked out from the pools' fee totals
          {tr?.since ? ` · since ${dateTime(tr.since)}` : ""}
        </span>
      </header>
      {gap !== null && (
        <p className="gap-note">
          {gap < 1.05 ? <Status tone="good">The two pools agree on ZIRAN's price</Status>
            : <Status tone={gap < 1.5 ? "warning" : "critical"}>The pools' prices are {gap < 2 ? `${((gap - 1) * 100).toFixed(0)}%` : `${gap.toFixed(1)}×`} apart</Status>}
          <span className="muted small"> · ZIRAN/SOL {usd(solPool!.priceUsd)} · ZIRAN/USDC {usd(usdcPool!.priceUsd)}{s.solUsd ? ` · SOL ${usd(s.solUsd)}` : ""}</span>
        </p>
      )}
      <div className="table-scroll">
        <table>
          <thead><tr>
            <th>Pool</th><th className="num">ZIRAN price</th><th className="num">Bought with</th><th className="num">ZIRAN sold</th>
            <th className="num">Fees paid</th><th className="num">Protocol's operations share</th>
          </tr></thead>
          <tbody>
            {rows.map(({ p, quote, d, buys, sells }) => (
              <tr key={quote}>
                <td>ZIRAN/{quote}</td>
                {!p?.open ? <td colSpan={5} className="muted">not open yet</td> : <>
                  <td className="num">{usd(p.priceUsd)}</td>
                  <td className="num">{buys ? `${amount(units(buys, d))} ${quote}` : "—"}</td>
                  <td className="num">{sells ? `${ziran(sells)} ZIRAN` : "—"}</td>
                  <td className="num">{amount(units(p.feesQuote, d))} {quote} + {ziran(p.feesZiran)} ZIRAN</td>
                  <td className="num">{amount(units(p.opsQuote, d))} {quote}</td>
                </>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ChartCard title="Volume per window" subtitle={`in dollars at each window's prices · ${usd(totalUsd)} over ${tr?.windows.length ?? 0} window(s)`}
        empty={wins.length === 0 || wins.every((w) => !w.solIn && !w.solPoolZiranIn && !w.usdcIn && !w.usdcPoolZiranIn) ? "Appears once a window with trading settles." : undefined}
        table={
          <table><thead><tr><th className="num">Window</th><th className="num">ZIRAN/SOL: SOL in</th><th className="num">ZIRAN in</th>
            <th className="num">ZIRAN/USDC: USDC in</th><th className="num">ZIRAN in</th><th className="num">Dollars</th></tr></thead>
            <tbody>{wins.slice().reverse().map((w) => (
              <tr key={w.idx}><td className="num">{w.idx}</td><td className="num">{amount(w.solIn)}</td><td className="num">{amount(w.solPoolZiranIn)}</td>
                <td className="num">{amount(w.usdcIn)}</td><td className="num">{amount(w.usdcPoolZiranIn)}</td><td className="num">{usd(w.usd)}</td></tr>
            ))}</tbody></table>
        }>
        <BarChart bars={wins.map((w) => ({ key: w.idx, label: String(w.idx), value: w.usd ?? 0,
          note: `window ${w.idx} · ${amount(w.solIn)} SOL and ${amount(w.usdcIn)} USDC in, ${amount(w.solPoolZiranIn + w.usdcPoolZiranIn)} ZIRAN sold` }))}
          formatY={(v) => `$${compact(v)}`} label="Trading volume in dollars per settled window" />
      </ChartCard>
      {s.sim && (
        <div>
          <h3 className="small">Simulated traders <span className="muted">· {s.sim.label}</span></h3>
          {trades.length === 0 ? <p className="empty">{s.sim.trades ? "No swaps yet." : "This run started before trades were recorded by type; the next run will show them."}</p> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>User type</th><th className="num">Swaps</th><th className="num">Buys</th><th className="num">Sells</th>
                  <th className="num">SOL spent</th><th className="num">USDC spent</th><th className="num">ZIRAN bought</th>
                  <th className="num">ZIRAN sold</th><th className="num">SOL received</th><th className="num">USDC received</th></tr></thead>
                <tbody>
                  {trades.map(([type, t]) => (
                    <tr key={type}><td>{words(type)}</td><td className="num">{t.swaps}</td><td className="num">{t.buys}</td><td className="num">{t.sells}</td>
                      <td className="num">{amount(t.solSpent)}</td><td className="num">{amount(t.usdcSpent ?? 0)}</td><td className="num">{amount(t.ziranBought)}</td>
                      <td className="num">{amount(t.ziranSold)}</td><td className="num">{amount(t.solReceived)}</td><td className="num">{amount(t.usdcReceived ?? 0)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.sim.bots && s.sim.bots.arrived > 0 && (
            <p className="muted small">
              Simulated bots (46A): {s.sim.bots.present} of {s.sim.bots.arrived} around
              {s.sim.bots.perDay ? `, each keeping ${s.sim.bots.perDay.least.toLocaleString()}-${s.sim.bots.perDay.most.toLocaleString()} transactions a day (median ${Math.round(s.sim.bots.perDay.median).toLocaleString()})` : ""}
              {" · "}{s.sim.bots.planned.toLocaleString()} transactions planned over the run, {pct(s.sim.bots.shareOfPlanned)} of all blessings and mining transactions planned
              {s.sim.bots.ceilingPerWindow !== null ? ` · ${s.sim.bots.windowsHeld} window(s) held to the ceiling of ${s.sim.bots.ceilingPerWindow.toLocaleString()} (they wanted ${s.sim.bots.wanted.toLocaleString()} in all)` : ""}
              {s.sim.bots.cap ? ` · ${(s.sim.bots.overCap ?? 0).toLocaleString()} transaction(s) past a wallet's ${s.sim.bots.cap} in a window: seen, not counted, not checked (49A)` : ""}
            </p>
          )}
          {s.sim.market && s.sim.market.gapSamples > 0 && (
            <p className="muted small">
              Simulated arbitrage: {s.sim.market.arbitrage.roundTrips} round trip(s), ${amount(s.sim.market.arbitrage.profitUsd)} taken from the pools
              {" · "}the pools' prices were typically {pct(s.sim.market.gapMedian)} apart over the run, {pct(s.sim.market.gapRecent)} lately
            </p>
          )}
          {s.sim.market?.arbitrage.feesUsd != null && s.sim.market.arbitrage.roundTrips > 0 && (
            <p className="muted small">
              Fees arbitrage paid the protocol's pools (47F): ${amount(s.sim.market.arbitrage.feesUsd)}
              {s.sim.market.arbitrage.allFeesUsd ? ` - ${pct(s.sim.market.arbitrage.feesUsd / s.sim.market.arbitrage.allFeesUsd)} of all their swap fees` : ""}
              {" · "}the protocol's own liquidity's share ${amount(s.sim.market.arbitrage.protocolOwnedUsd ?? 0)}, of which the operators' ${amount(s.sim.market.arbitrage.operatorsUsd ?? 0)}
              {" · "}{s.sim.market.arbitrage.withOutside ?? 0} round trip(s) through the outside pool
              <span> (at today's prices; the operators' part is Genesis's: 20% of what the protocol's liquidity earns in SOL or USDC)</span>
            </p>
          )}
          {s.sim.market?.outside && (
            <p className="muted small">
              Outside pool (practice only, 47A): {s.sim.market.outside.open ? `ZIRAN at ${price(s.sim.market.outside.priceUsd, "USD")}, ${pct(s.sim.market.outside.gapNow)} from the protocol's ZIRAN/SOL now, typically ${pct(s.sim.market.outside.gapMedian)}` : "not made yet"}
              {" · "}{s.sim.market.outside.providers} provider(s), {s.sim.market.outside.traders} outside trader(s): {s.sim.market.outside.traderSwaps} swaps ({s.sim.market.outside.traderBuys} buys)
              {s.sim.market.outside.reserves ? ` · holds ${amount(s.sim.market.outside.reserves.ziran)} ZIRAN and ${amount(s.sim.market.outside.reserves.sol)} SOL` : ""}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** 63A-63G: trading outside the protocol - the devnet shakedown's market. Shown only where
 *  the site has one (the tower's devnet site, once deploy/market.sh is set up). */
function OutsideMarket() {
  const m = usePoll<OutsideMarketView>("/api/outside-market", 30000).data;
  if (!m || !m.ready) return null;
  const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 2 : 1)}%`;
  const link = (addr: string, text?: string) => (
    <a className="cy num" href={`https://explorer.solana.com/address/${addr}${m.network === "devnet" ? "?cluster=devnet" : ""}`} target="_blank" rel="noreferrer">{text ?? `${addr.slice(0, 4)}…${addr.slice(-4)}`}</a>
  );
  const a = m.activity.attempts;
  return (
    <section className="card">
      <header className="card-head"><h3>Trading outside the protocol</h3>
        <span className="muted small">the dev's shakedown tools on {m.network}: test tokens, an activity bot and an arbitrager · last 24 hours</span></header>
      {m.outside ? (
        <p>
          ZIRAN on Raydium ({link(m.outside.id, "its pool")}): {price(m.outside.priceSol, "SOL")}{m.outside.priceUsd !== null ? ` (${price(m.outside.priceUsd, "USD")})` : ""}
          <span className="muted"> · holds {amount(m.outside.ziran)} ZIRAN and {amount(m.outside.sol)} SOL</span>
        </p>
      ) : <p className="muted">No outside ZIRAN pool yet - it's made once there's mined ZIRAN to seed it.</p>}
      {m.gaps.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Pools</th><th className="num">Apart now</th><th className="num">Arbitrage trades above</th></tr></thead>
            <tbody>
              {m.gaps.map((g) => (
                <tr key={`${g.a}|${g.b}`}><td>{g.a} and {g.b}</td><td className="num">{pct(g.gap)}</td><td className="num">{pct(g.tradesAbove)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small" style={{ marginTop: 10 }}>
        Arbitrage{m.wallets.arb ? <> ({link(m.wallets.arb)})</> : null}: {m.arbitrage.trades} trade{m.arbitrage.trades === 1 ? "" : "s"}, {m.arbitrage.throughProtocol} through the protocol's pools (fees for its liquidity and operators), ${m.arbitrage.gainedUsd.toFixed(2)} gained
        {m.arbitrage.lastAt ? <span className="muted"> · last {ago(Math.max(0, Math.floor(Date.now() / 1000) - m.arbitrage.lastAt))}</span> : null}
      </p>
      <p className="small">
        Activity bot ({m.wallets.activity.map((w, i) => <span key={w}>{i ? ", " : ""}{link(w)}</span>)}): {m.activity.swaps} swaps on Raydium ({m.activity.buys} buys, {m.activity.sells} sells)
        {a.windows > 0
          ? <> · in {a.windows} closed window{a.windows === 1 ? "" : "s"}, the chain counted {a.counted} of its {a.made} transactions as mining attempts{a.short.length ? <span className="warn-text"> - short in window {a.short.map((r) => r.window).join(", ")}</span> : " - every one"}</>
          : <span className="muted"> · no closed window with its transactions yet</span>}
      </p>
      {m.testPools.length > 0 && (
        <p className="muted small">Test tokens: {m.testPools.map((t, i) => <span key={t.id}>{i ? " · " : ""}{t.symbol} at {price(t.priceSol, "SOL")} ({link(t.id, "pool")})</span>)} - not the protocol's, and worth nothing.</p>
      )}
    </section>
  );
}

function Operators({ title, ops, now }: { title: string; ops: Operator[]; now: number }) {
  void now;
  return (
    <section className="card">
      <header className="card-head"><h3>{title}</h3><span className="muted small">{ops.filter((o) => o.status === "active").length} active</span></header>
      {ops.length === 0 ? <p className="empty">None registered.</p> : (
        <div className="table-scroll">
          <table>
            <thead><tr>
              <th>Name</th><th>Status</th><th className="num">Uptime</th><th>Last heartbeat</th><th className="num">Fee balance</th>
              {ops[0].kind === "keeper" && <th>Watcher</th>}
            </tr></thead>
            <tbody>
              {ops.map((o) => (
                <tr key={o.address}>
                  <td title={o.address}>{o.name}{o.onDuty && <span className="pill">on duty</span>}</td>
                  <td>{o.status === "active" ? <Status tone="good">active</Status> : <Status tone="warning">{words(o.status)}</Status>}</td>
                  <td className="num">
                    <span className={o.uptime < 90 ? "warn-text" : ""}>{o.uptime.toFixed(1)}%</span>
                  </td>
                  <td>{o.heartbeatAgo <= 0 ? "this period" : ago(o.heartbeatAgo)}</td>
                  <td className="num"><span className={units(o.balance, 9) < 0.05 ? "warn-text" : ""}>{sol(o.balance)} SOL</span></td>
                  {o.kind === "keeper" && (
                    <td>{!o.watcher ? <span className="muted">—</span> : o.watcher.ok ? <Status tone="good">clear</Status>
                      : <Status tone="critical"><span title={o.watcher.problems.join("\n")}>{o.watcher.problems.length} problem(s)</span></Status>}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}


/** What a keeper and an indexer cost to run (10S): measured from the daemons' own counters,
 *  and projected to more blessed wallets. The projection is a model; its assumptions are in
 *  daemons/src/costs.ts and summed up under the table. */
function OperatorCosts() {
  const c = usePoll<Costs>("/api/costs", 30000).data;
  const cell = (d: CostPerDay | null | undefined, what: "lookups" | "fees") =>
    !d ? "—" : what === "lookups"
      // 44D: credits are what a provider bills; the plain count of lookups beside them.
      ? <>{compact(d.credits ?? d.lookups)}<span className="muted small"> ({compact(d.lookups)})</span></>
      : `${d.feesSol < 0.001 ? d.feesSol.toFixed(5) : d.feesSol.toFixed(3)} SOL`;
  const rows = c?.ready ? [c.atThisSize, ...(c.projections ?? [])].filter((x): x is NonNullable<typeof x> => !!x) : [];
  const now = c?.atThisSize;
  // Shares of what is billed: credits where known (44D).
  const part = (d: CostPerDay | null | undefined, k: keyof CostPerDay["by"]) => {
    const by = d?.creditsBy ?? d?.by, all = d?.credits ?? d?.lookups;
    return !d || !by || !all ? "—" : `${Math.round((by[k] / all) * 100)}%`;
  };
  return (
    <section className="card">
      <header className="card-head"><h3>What an operator costs to run</h3>
        <span className="muted small">{c?.ready && c.stretch ? `measured over ${duration(c.stretch.realSecs)}${c.stretch.pace !== 1 ? ` (${duration(c.stretch.chainSecs * c.stretch.pace)} of protocol time)` : ""} · ${c.stretch.wallets} blessed wallets · ${c.stretch.facts.toLocaleString()} attempts` : "per operator, per production day"}</span></header>
      {!c ? <p className="empty">Reading…</p> : !c.ready ? <p className="empty">{c.why}</p> : (
        <>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Blessed wallets</th><th className="num">Attempts a day</th><th className="num">A keeper: credits a day (lookups)</th><th className="num">fees a day</th><th className="num">An indexer: credits a day (lookups)</th><th className="num">fees a day</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.wallets}-${i}`}>
                    <td className="num">{r.wallets.toLocaleString()}{i === 0 ? <span className="pill">this run</span> : ""}</td>
                    <td className="num">{r.attemptsPerDay.toLocaleString()}</td>
                    <td className="num">{cell(r.keeper, "lookups")}</td><td className="num">{cell(r.keeper, "fees")}</td>
                    <td className="num">{cell(r.indexer, "lookups")}</td><td className="num">{cell(r.indexer, "fees")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {now && (
            <p className="muted small" style={{ marginTop: 12 }}>
              At this run's size, a keeper's credits are {part(now.keeper, "steady")} steady watching, {part(now.keeper, "facts")} reading attempts and {part(now.keeper, "sending")} around its own transactions;
              an indexer's are {part(now.indexer, "wallets")} listing each wallet's transactions, {part(now.indexer, "facts")} reading attempts and {part(now.indexer, "steady")} steady watching.
              What operators are paid from: keepers share {c.split.keeperPct}% of the fees the protocol's own liquidity earns, indexers {c.split.indexerPct}%. A keeper's transaction fees for protocol work come back to it first, out of the keepers' daily SOL (up to all of it).
            </p>
          )}
          {c.pnl && <OperatorPnlTable p={c.pnl} />}
          {(["keeper", "indexer"] as const).map((role) => {
            // 45B: what a whole-program search (10 credits) was looking for, per operator, over the measured stretch.
            const found = Object.entries(c.measured?.[role]?.searches ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
            return found.length ? (
              <p key={role} className="muted small" style={{ marginTop: 8 }}>
                Searches of a whole program, per {role}, over the measured stretch: {found.map(([what, n]) => `${what} ${n.toLocaleString("en-US")}`).join(", ")}.
              </p>
            ) : null;
          })}
          <p className="muted small" style={{ marginTop: 8 }}>
            The first row is measured, scaled to production's pace; the others are a model. It assumes: steady watching doesn't grow; an indexer lists every blessed wallet 72 times a day whether it's busy or not (since 58C a quiet wallet is looked at only every 3rd pass, so this runs high; the model is updated after the tower readout);
            each wallet mines as often per window as in this run; at volume a mining attempt costs the keepers on duty about 1.2 transactions between them. "Lookups" are requests to a Solana node; providers bill them in credits - 1 each, except a search of a whole program, which costs 10 (Helius's rates). Helius's free plan is 1,000,000 credits a month, about 33,000 a day. A transaction costs its sender 0.000005 SOL.
          </p>
        </>
      )}
    </section>
  );
}

function Money({ s }: { s: State }) {
  const t = s.treasury;
  const b = s.supply.burns;
  const burned = BigInt(b.chapters) + BigInt(b.protocol) + BigInt(b.claims);
  return (
    <section className="card">
      <header className="card-head"><h3>Pools &amp; treasury</h3></header>
      <dl className="kv">
        {s.pools.map((p) => (
          <div key={p.name}>
            <dt>{p.name} pool</dt>
            <dd>{p.open ? `${ziran(p.ziranReserve)} ZIRAN + ${amount(units(p.quoteReserve, p.quoteDecimals))} ${p.name.split("/")[1]}` : <span className="muted">not open yet</span>}</dd>
          </div>
        ))}
        {t && <>
          <div><dt>Pending SOL (to be paired)</dt><dd>{sol(t.pendingSol)} SOL</dd></div>
          <div><dt>ZIRAN waiting room</dt><dd>{ziran(t.waitingRoomZiran)} ZIRAN</dd></div>
          <div><dt>Reserves</dt><dd>{sol(t.solReserve)} SOL · {amount(units(t.usdcReserve, 6))} USDC</dd></div>
          <div><dt>Settlements paired</dt><dd>{t.settlementsPaired} of {t.settlementsRecorded}</dd></div>
          <div><dt>USDC conversions</dt><dd>{t.conversionsDone}</dd></div>
          <div><dt>Keeper stake required</dt><dd>{sol(t.keeperRequiredStake)} SOL</dd></div>
          {t.float && <div><dt title="Pays the rent of the records keepers create; refunded when they close">Deposit float</dt>
            <dd>{sol(t.float.balance)} SOL · {sol(t.float.reimbursed)} paid for records{t.float.shortfalls ? <> · <span className="warn-text">{t.float.shortfalls} short</span></> : null}</dd></div>}
        </>}
        <div><dt>ZIRAN burned</dt><dd>{ziran(burned.toString())} ZIRAN</dd></div>
      </dl>
      {s.supply.where && <WhereZiranIs s={s} />}
    </section>
  );
}

/** Every ZIRAN in existence, by where it is: the lines add up to the supply. */
function WhereZiranIs({ s }: { s: State }) {
  const w = s.supply.where!;
  const total = BigInt(s.supply.supply);
  const share = (v: string) => (total > BigInt(0) ? `${((Number(BigInt(v)) / Number(total)) * 100).toFixed(1)}%` : "—");
  const rows: [string, string, string?][] = [
    ...w.pools.map((p): [string, string, string?] => [`In the ${p.name} pool`, p.ziran]),
    ["Waiting to be paired (the latest window's)", w.waitingRoom, "The protocol's ZIRAN from the window that just settled; it goes into the pools with the next pairing."],
    ["Queued for the ZIRAN/USDC pool", w.usdcQueue, "40% of the protocol's ZIRAN is meant for the ZIRAN/USDC pool. It waits here until SOL from a blessing or an acceleration has been converted to USDC to go in with it."],
    ...(BigInt(w.operatorPools) > BigInt(0) ? [["In the operator pools", w.operatorPools] as [string, string]] : []),
    ...(BigInt(w.burnVault) > BigInt(0) ? [["Waiting to be burned", w.burnVault] as [string, string]] : []),
    ["In wallets (mined, bought or withdrawn)", w.wallets],
  ];
  return (
    <>
      <header className="card-head" style={{ marginTop: 14 }}><h3>Where every ZIRAN is</h3><span className="small muted">adds up to the supply</span></header>
      <dl className="kv">
        {rows.map(([k, v, why]) => <div key={k}><dt title={why}>{k}</dt><dd>{ziran(v)} ZIRAN · {share(v)}</dd></div>)}
        <div><dt><b>All ZIRAN in existence</b></dt><dd><b>{ziran(s.supply.supply)} ZIRAN</b></dd></div>
      </dl>
    </>
  );
}

function WindowsTable({ hist }: { hist: History | null }) {
  const rows = (hist?.windows ?? []).slice(-25).reverse();
  return (
    <section className="card">
      <header className="card-head"><h3>Settled windows</h3><span className="muted small">latest {rows.length}</span></header>
      {rows.length === 0 ? <p className="empty">None settled yet.</p> : (
        <div className="table-scroll">
          <table>
            <thead><tr>
              <th className="num">Window</th><th className="num">Chapter</th><th>Character</th><th className="num">Participants</th>
              <th className="num">Hash winners</th><th className="num">Attempts</th><th>Counted</th><th className="num">Blessings</th><th className="num">ZIRAN minted</th><th>Closed</th>
            </tr></thead>
            <tbody>
              {rows.map((w) => {
                const ok = w.minted === w.expected;
                return (
                  <tr key={w.idx}>
                    <td className="num">{w.idx}</td><td className="num">{w.chapter}</td>
                    <td className="char-cell">{w.character}{w.ceremonial ? <span className="pill">ceremonial</span> : null}</td>
                    <td className="num">{w.participants}</td><td className="num">{w.hash_winners}</td><td className="num">{w.facts}</td><td>{w.tallies ? "each wallet" : "each transaction"}{w.missed ? <> <Status tone="critical">{w.missed} wallet{w.missed === 1 ? "" : "s"} left uncounted</Status></> : null}</td>
                    <td className="num">{w.blessings}/{w.blessing_slots}</td>
                    <td className="num">{ok ? ziran(w.minted) : <Status tone="critical">{ziran(w.minted)} (expected {ziran(w.expected)})</Status>}</td>
                    <td>{w.closed_at ? dateTime(w.closed_at) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Proposals({ s, now }: { s: State; now: number }) {
  return (
    <section className="card">
      <header className="card-head"><h3>Governance</h3><span className="muted small">{s.proposals.length} proposal(s)</span></header>
      {s.proposals.length === 0 ? <p className="empty">No proposals.</p> : (
        <ul className="list">
          {s.proposals.slice(0, 8).map((p) => (
            <li key={p.id}>
              <div><strong>#{p.id} {words(p.param)}</strong> → {p.value} <span className="muted small">by {p.proposer}</span></div>
              <div className="muted small">
                {words(p.status)} · {p.voters} voter(s) of {p.eligible} · for {p.votesFor} / against {p.votesAgainst}
                {p.status === "voting" && p.votingEndsAt > now ? ` · voting ends in ${duration(p.votingEndsAt - now)}` : ""}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Alerts({ alerts }: { alerts: Alert[] }) {
  const tone = (a: Alert): Tone => (a.priority === "default" ? "warning" : "critical");
  return (
    <section className="card">
      <header className="card-head"><h3>Alerts</h3><span className="muted small">latest {Math.min(alerts.length, 12)}</span></header>
      {alerts.length === 0 ? <p className="empty"><Status tone="good">No alerts so far.</Status></p> : (
        <ul className="list">
          {alerts.slice(0, 12).map((a, i) => (
            <li key={i}>
              <div><Status tone={tone(a)}>{a.title}</Status> <span className="muted small">{a.from} · {dateTime(a.at)}</span></div>
              <div className="small">{a.message}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
