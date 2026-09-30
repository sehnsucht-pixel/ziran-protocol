// The results view (step 6a): what the protocol is doing, live. Read-only - it only
// shows what the results server reads from the chain and the keepers' status files.

import { useEffect, useState } from "react";
import { get, type Alert, type History, type Operator, type State } from "./api";
import { BarChart, ChartCard, LineChart } from "./components/Charts";
import { ago, amount, clock, compact, dateTime, duration, price, sol, stamp, tao, units, words } from "./format";

function usePoll<T>(path: string, everyMs: number): { data: T | null; error: string | null; at: number } {
  const [s, set] = useState<{ data: T | null; error: string | null; at: number }>({ data: null, error: null, at: 0 });
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const data = await get<T>(path);
        if (live) set({ data, error: null, at: Date.now() });
      } catch (e: any) {
        if (live) set((p) => ({ ...p, error: String(e?.message ?? e) }));
      }
    };
    tick();
    const id = setInterval(tick, everyMs);
    return () => { live = false; clearInterval(id); };
  }, [path, everyMs]);
  return s;
}

/** Chain time now, estimated from the last reading (the countdown ticks between readings). */
function useChainNow(state: State | null): number {
  const [, setT] = useState(0);
  useEffect(() => { const id = setInterval(() => setT((t) => t + 1), 1000); return () => clearInterval(id); }, []);
  if (!state) return Math.floor(Date.now() / 1000);
  return state.now + (Math.floor(Date.now() / 1000) - state.servedAt);
}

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

export default function App() {
  const st = usePoll<State>("/api/state", 3000);
  const hist = usePoll<History>("/api/history", 10000);
  const alerts = usePoll<Alert[]>("/api/alerts", 10000);
  const now = useChainNow(st.data);
  const s = st.data;
  const stale = st.at > 0 && Date.now() - st.at > 15000;

  return (
    <div className="page">
      <header className="top">
        <img src="/brand/dao_logo_transparent_128x128.png" alt="" className="logo" />
        <div className="title">
          <h1>TAO Protocol</h1>
          <p className="muted">Results · live from the chain</p>
        </div>
        <div className="top-right">
          {s && <span className="badge">{s.build.speed === "sim-10x" ? "10× sim speed · 18-minute windows"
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
              <Tile label="TAO minted" value={compact(units(s.supply.minted, 9))}
                sub={`${((units(s.supply.minted, 9) / 1e8) * 100).toFixed(4)}% of 100M`} />
              <Tile label="Characters revealed" value={`${s.protocol.charactersRevealed.toLocaleString()}`}
                sub={`of ${s.protocol.totalCharacters.toLocaleString()} · ${s.protocol.windowsSettled.toLocaleString()} windows settled`} />
              <Tile label="Blessed wallets" value={s.protocol.blessedWallets.toLocaleString()}
                sub={`${sol(s.protocol.blessingSol)} SOL in blessing gifts`} />
              <Tile label="TAO price" value={price(s.pools.find((p) => p.name === "TAO/SOL")?.price ?? null, "SOL")}
                sub={s.pools.find((p) => p.name === "TAO/USDC")?.open ? price(s.pools.find((p) => p.name === "TAO/USDC")!.price, "USDC") : "TAO/USDC pool not open yet"} />
            </div>
          </div>

          <Charts hist={hist.data} />

          <div className="two-col">
            <Operators title="Keepers" ops={s.keepers} now={now} />
            <div className="stack">
              <Operators title="Indexers" ops={s.indexers} now={now} />
              <Money s={s} />
            </div>
          </div>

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
        <div><h2>Genesis</h2><p className="muted">{until > 0 ? `begins in ${duration(until)}` : "the first window opens soon"}</p></div>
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
          <div><dt>Facts confirmed</dt><dd>{w.factsConfirmed}</dd></div>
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
  const pricePts = snaps.filter((x) => x.sol_price !== null).map((x) => ({ x: x.at, y: x.sol_price as number }));
  const recentWins = wins.slice(-60);
  const time = (v: number) => clock(v);
  const numbersTable = (rows: [string, string][], head: [string, string]) => (
    <table><thead><tr><th>{head[0]}</th><th className="num">{head[1]}</th></tr></thead>
      <tbody>{rows.map(([a, b], i) => <tr key={i}><td>{a}</td><td className="num">{b}</td></tr>)}</tbody></table>
  );
  return (
    <div className="charts">
      <ChartCard title="TAO supply" subtitle="all TAO in existence"
        empty={supplyPts.length < 2 ? "Builds up as the run goes on." : undefined}
        table={numbersTable(supplyPts.slice(-30).reverse().map((p) => [stamp(p.x), amount(p.y)]), ["Time", "TAO"])}>
        <LineChart points={supplyPts} formatY={(v) => compact(v)} formatX={time} label="TAO supply over time" />
      </ChartCard>
      <ChartCard title="TAO price" subtitle="in SOL, from the TAO/SOL pool"
        empty={pricePts.length < 2 ? "Appears once the TAO/SOL pool opens and has some history." : undefined}
        table={numbersTable(pricePts.slice(-30).reverse().map((p) => [stamp(p.x), price(p.y, "SOL")]), ["Time", "Price"])}>
        <LineChart points={pricePts} formatY={(v) => v.toPrecision(3)} formatX={time} label="TAO price in SOL over time" />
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
            <dd>{p.open ? `${tao(p.taoReserve)} TAO + ${amount(units(p.quoteReserve, p.quoteDecimals))} ${p.name.split("/")[1]}` : <span className="muted">not open yet</span>}</dd>
          </div>
        ))}
        {t && <>
          <div><dt>Pending SOL (to be paired)</dt><dd>{sol(t.pendingSol)} SOL</dd></div>
          <div><dt>TAO waiting room</dt><dd>{tao(t.waitingRoomTao)} TAO</dd></div>
          <div><dt>Reserves</dt><dd>{sol(t.solReserve)} SOL · {amount(units(t.usdcReserve, 6))} USDC</dd></div>
          <div><dt>Settlements paired</dt><dd>{t.settlementsPaired} of {t.settlementsRecorded}</dd></div>
          <div><dt>USDC conversions</dt><dd>{t.conversionsDone}</dd></div>
          <div><dt>Keeper stake required</dt><dd>{sol(t.keeperRequiredStake)} SOL</dd></div>
        </>}
        <div><dt>TAO burned</dt><dd>{tao(burned.toString())} TAO</dd></div>
      </dl>
    </section>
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
              <th className="num">Hash winners</th><th className="num">Facts</th><th className="num">Blessings</th><th className="num">TAO minted</th><th>Closed</th>
            </tr></thead>
            <tbody>
              {rows.map((w) => {
                const ok = w.minted === w.expected;
                return (
                  <tr key={w.idx}>
                    <td className="num">{w.idx}</td><td className="num">{w.chapter}</td>
                    <td className="char-cell">{w.character}{w.ceremonial ? <span className="pill">ceremonial</span> : null}</td>
                    <td className="num">{w.participants}</td><td className="num">{w.hash_winners}</td><td className="num">{w.facts}</td>
                    <td className="num">{w.blessings}/{w.blessing_slots}</td>
                    <td className="num">{ok ? tao(w.minted) : <Status tone="critical">{tao(w.minted)} (expected {tao(w.expected)})</Status>}</td>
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
