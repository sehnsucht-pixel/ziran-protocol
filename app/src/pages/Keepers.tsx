// Network security: the keepers and indexers, what the roles ask and pay, and who is
// running right now.

import { useData } from "../data";
import { ago, pct, sol, units, words } from "../format";
import { Icon, Loading, Note, Row } from "../ui";
import type { Operator } from "../api";
import { Become, Mine, stakeWait } from "./Operate";

export default function Keepers() {
  const { s, wallet, isOwn } = useData();
  if (!s) return <Loading />;
  const t = s.treasury;
  // The watched wallet's operators: those that name it as their owner (11Y).
  const owned = (ops: Operator[]) => (wallet ? ops.filter((o) => o.owner === wallet.address).length : 0);
  const wait = stakeWait(s.build.windowSecs);
  const card = (name: "Indexer" | "Keeper", role: string, desc: string, floor: string, cap: string, ops: Operator[], required: string | undefined, rate: number | undefined, uptime: number | undefined, share: string) => (
    <section className="card hi col" style={{ gap: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span className="chipc"><Icon name={name === "Keeper" ? "server" : "users"} /></span>
          <div><h2 style={{ fontSize: 20, fontWeight: 500 }}>{name} network</h2><div className="small muted">{ops.filter((o) => o.status === "active").length} active</div></div>
        </div>
        {wallet && <span className={owned(ops) ? "tag c" : "tag"}>{owned(ops) ? `Runs ${owned(ops)} ${name.toLowerCase()}${owned(ops) === 1 ? "" : "s"}` : `Not a${name === "Indexer" ? "n" : ""} ${name.toLowerCase()}`}</span>}
      </div>
      <div><div className="sec" style={{ fontSize: 12, marginBottom: 6 }}>Role: {role}</div><p className="small ink2">{desc}</p></div>
      <div><div className="sec" style={{ fontSize: 12, marginBottom: 4 }}>Requirements</div><div className="rows">
        <Row k="Stake required now">{required ? `${sol(required)} SOL` : "—"}</Row>
        <Row k="Range">{floor}–{cap} SOL</Row>
        <Row k="How the stake is set">{rate !== undefined ? `${(rate / 100).toFixed(2)}% of protocol assets, within the range` : "—"}</Row>
        <Row k="Uptime for rewards">{uptime !== undefined ? `${pct(uptime / 10_000, 0)} of the last 56 periods` : "—"}</Row>
        <Row k="Leaving">{wait} wait, then stake returned</Row>
      </div></div>
      <div><div className="sec" style={{ fontSize: 12, marginBottom: 4 }}>Reward pool</div><div className="rows">
        <Row k="Share of protocol operations fees">{share}</Row>
        <Row k="Paid">Daily, by periods present</Row>
      </div></div>
      <Note>If a rising requirement leaves your stake short, you have 14 days to top up; after that, pay stops until you do. Stake is never slashed for downtime.</Note>
      <Mine role={name === "Keeper" ? "keeper" : "indexer"} ops={ops} windowSecs={s.build.windowSecs} />
      <Become role={name === "Keeper" ? "keeper" : "indexer"} ops={ops} />
    </section>
  );
  const table = (title: string, ops: Operator[]) => (
    <section className="card">
      <div className="ch"><h3>{title}</h3><span className="small muted">{ops.filter((o) => o.status === "active").length} active</span></div>
      {ops.length === 0 ? <p className="empty">None registered.</p> : (
        <div className="tscroll"><table className="t">
          <thead><tr><th>Name</th><th>Status</th><th className="r">Stake</th><th className="r">Uptime</th><th>Last heartbeat</th>{ops[0].kind === "keeper" ? <th>Watcher</th> : <th>Read by keepers</th>}</tr></thead>
          <tbody>{ops.map((o) => (
            <tr key={o.address}>
              <td title={o.address}>{o.name}{wallet && o.owner === wallet.address && <> <span className="tag c">{isOwn ? "yours" : "this wallet's"}</span></>}{o.onDuty && <> <span className="tag c">on duty</span></>}</td>
              <td>{o.status === "active" ? <span className="tag g"><Icon name="check" size={12} />Active</span> : <span className="tag w">{words(o.status)}</span>}</td>
              <td className="num r">{sol(o.stake)} SOL</td>
              <td className="num r">{o.uptime.toFixed(1)}%</td>
              <td className="small ink2">{o.heartbeatAgo <= 0 ? "this period" : ago(o.heartbeatAgo)}</td>
              {o.kind === "keeper" && <td>{!o.watcher ? <span className="muted">—</span> : o.watcher.ok ? <span className="tag g"><Icon name="check" size={12} />Clear</span>
                : <span className="tag r" title={o.watcher.problems.join("\n")}><Icon name="alert" size={12} />{o.watcher.problems.length} problem{o.watcher.problems.length === 1 ? "" : "s"}</span>}</td>}
              {o.kind === "indexer" && <td>{o.status !== "active" || !o.readable ? <span className="muted">—</span> : o.readable.ok ? <span className="tag g" title={`It answers at ${o.endpoint} when this site asks`}><Icon name="check" size={12} />Answers</span>
                : <span className="tag r" title={o.readable.why}><Icon name="alert" size={12} />Not being read</span>}</td>}
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  );
  const needed = Math.ceil((s.protocol.rotationSize * 2) / 3);
  void units;
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Operators</div><h1>Network security</h1>
        <p>Choose to be an <span className="cy">indexer</span>, a <span className="cy">keeper</span>, or both. Operators are paid only from the protocol's own trading fees.</p></div></div>
      <div className="g2">
        {card("Indexer", "data collection", "Indexers watch every blessed wallet for transactions and report them to the keepers, who find each indexer by the address it records on the chain. They stake, send a heartbeat each period, and earn.",
          "1.0", "5.0", s.indexers, t?.indexerRequiredStake, t?.indexerStakeRateBps, t?.indexerUptimeBps, "40%")}
        {card("Keeper", "validation and consensus", `Keepers check indexer reports and vote on each one; ${needed} of the ${s.protocol.rotationSize} on duty must agree. They open and close windows and crank payouts.`,
          "0.5", "2.5", s.keepers, t?.keeperRequiredStake, t?.keeperStakeRateBps, t?.keeperUptimeBps, "10%")}
      </div>
      {table("Keepers running now", s.keepers)}
      {table("Indexers running now", s.indexers)}
      <section className="card"><div className="ch"><h3>Two-layer architecture</h3></div>
        <div className="flow">
          <div className="fbox"><b>Blessed wallets</b><span className="small ink2">transact as usual</span></div><span className="farr"><Icon name="arrowr" size={20} /></span>
          <div className="fbox"><b>Indexers</b><span className="small ink2">find and report each attempt</span></div><span className="farr"><Icon name="arrowr" size={20} /></span>
          <div className="fbox" style={{ borderColor: "rgba(127,227,255,.3)" }}><b>Keepers</b><span className="small ink2">{needed} of {s.protocol.rotationSize} confirm · rewards paid</span></div>
        </div>
        <p className="small ink2" style={{ marginTop: 18 }}>Separating data collection from validation means no single operator can invent or hide an attempt. Vouching for two versions of the same transaction costs the keeper its whole stake.</p>
      </section>
    </div>
  );
}
