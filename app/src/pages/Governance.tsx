// Governance: what blessed wallets can change, and the proposals on the chain.

import { useState } from "react";
import { useData } from "../data";
import { GOV_PARAMS } from "../derive";
import { sol, span, words } from "../format";
import { Icon, Loading, NeedsWallet, Note, Row, Tabs } from "../ui";

type Filter = "all" | "voting" | "passed" | "rejected";

export default function Governance() {
  const { s, app, wallet, now } = useData();
  const [tab, setTab] = useState<"o" | "p">("o");
  const [filter, setFilter] = useState<Filter>("all");
  if (!s) return <Loading />;
  const g = app?.constants.governance;
  const open = s.proposals.filter((p) => p.status === "voting").length;
  const t = s.treasury;
  const cur: Record<string, string | undefined> = {
    ammFeeBps: `${(s.feeBps / 100).toFixed(2)}%`,
    keeperStakeRateBps: t ? `${(t.keeperStakeRateBps / 100).toFixed(2)}%` : undefined, indexerStakeRateBps: t ? `${(t.indexerStakeRateBps / 100).toFixed(2)}%` : undefined,
    keeperUptimeBps: t ? `${(t.keeperUptimeBps / 100).toFixed(0)}%` : undefined, indexerUptimeBps: t ? `${(t.indexerUptimeBps / 100).toFixed(0)}%` : undefined,
    rotationSize: String(s.protocol.rotationSize),
  };
  const bounds: [string, string, string][] = [["Swap fee", "0.10–0.50%", "ammFeeBps"], ["Keeper stake rate", "0–0.10%", "keeperStakeRateBps"], ["Indexer stake rate", "0–0.20%", "indexerStakeRateBps"],
    ["Keeper uptime", "85–99%", "keeperUptimeBps"], ["Indexer uptime", "90–99%", "indexerUptimeBps"], ["Keepers on duty", "3–11", "rotationSize"]];
  const shown = s.proposals.filter((p) => filter === "all" || (filter === "passed" ? p.status === "passed" || p.status === "executed" : p.status === filter));
  const voting = g ? span(g.votingSecs) : "7 days", wait = g ? span(g.timelockSecs) : "2 days";
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Autonomous by design</div><h1>Governance</h1><p>Blessed wallets adjust a few technical settings, within limits set in code.</p></div>
        <Tabs value={tab} onChange={setTab} items={[["o", "Overview"], ["p", `Proposals${s.proposals.length ? ` · ${s.proposals.length}` : ""}`]]} /></div>
      <div className="g2">
        <Note icon="vote"><b>{open === 0 ? "No open proposals." : `${open} open proposal${open === 1 ? "" : "s"}.`}</b> Proposals need a {g ? sol(g.bondLamports) : "2"} SOL bond, returned if quorum is reached and at least 25% vote for.</Note>
        <Note icon="users">{wallet?.blessing ? <><b>This wallet's vote weight: {wallet.blessing.voteWeight}.</b> </> : <><b>Vote weight: 1 to 5.</b> </>}1–4 by time since blessing, plus 1 if it mined in the last 30 days (5 at most).</Note>
      </div>
      {tab === "o" ? (
        <>
          <section className="card hi"><div className="ch"><h2>How governance works</h2></div>
            <div className="g3">
              <div className="feat"><span className="chipc num">1</span><div><h3>Create a proposal</h3><p className="small">Any blessed wallet can propose one change to one setting, inside its bounds. One open proposal per wallet and per setting.</p></div></div>
              <div className="feat"><span className="chipc num">2</span><div><h3>Vote</h3><p className="small">{voting} of voting. Passes with a majority of weighted votes and a quorum of {g ? g.quorumBps / 100 : 5}% of blessed wallets.</p></div></div>
              <div className="feat"><span className="chipc num">3</span><div><h3>Execute</h3><p className="small">After a {wait} waiting period, anyone can apply the change. No person holds the key.</p></div></div>
            </div>
          </section>
          <div className="g2">
            <section className="card"><div className="ch"><h3>What can change</h3><span className="small muted">now · allowed range</span></div>
              <div className="rows">{bounds.map(([name, range, key]) => <Row key={key} k={name}>{cur[key] ?? "—"} <span className="muted">· {range}</span></Row>)}</div>
              <p className="small muted" style={{ marginTop: 14 }}>The core mechanics can't be changed by a vote. The treasury pays for operations only.</p>
            </section>
            <div className="col" style={{ gap: 20 }}>
              <section className="card"><div className="ch"><h3>Wind-down vote</h3><span className="tag w">Last resort</span></div>
                <p className="small ink2">Ends the protocol and makes its assets claimable. Needs 60% of all blessed wallets voting for, one wallet one vote. Then a 7-day withdrawal period.</p>
                <div style={{ marginTop: 16 }}><NeedsWallet lg={false}>Connect a wallet to create a wind-down proposal</NeedsWallet></div></section>
              <section className="card"><div className="ch"><h3>Emergency signal</h3><span className="tag r">Keepers only</span></div>
                <p className="small ink2">For a critical flaw: when 2/3 of active keepers signal a pause, mining stops; during a pause, 2/3 can start the wind-down.</p>
                <div className="rows" style={{ marginTop: 10 }}>
                  <Row k="Protocol">{s.protocol.woundDown ? "wound down" : s.protocol.paused ? "paused" : "running"}</Row>
                  <Row k="Pause signals now">{s.protocol.pauseSignals}</Row>
                </div></section>
            </div>
          </div>
        </>
      ) : (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <Tabs value={filter} onChange={setFilter} items={[["all", "All"], ["voting", "Active"], ["passed", "Passed"], ["rejected", "Rejected"]]} />
            <button className="btn btn-d" disabled title="Needs a connected wallet"><Icon name="plus" size={16} />Create proposal</button>
          </div>
          {shown.length === 0 && <p className="empty">{s.proposals.length === 0 ? "No proposals have been made." : "None in this group."}</p>}
          {shown.map((p) => {
            const meta = GOV_PARAMS[p.param] ?? { name: words(p.param), fmt: (v: string) => v };
            const f = Number(p.votesFor), a = Number(p.votesAgainst);
            const share = f + a > 0 ? f / (f + a) : 0;
            const quorum = Math.max(1, Math.ceil((p.eligible * (g?.quorumBps ?? 500)) / 10_000));
            const status = p.status === "voting" ? (p.votingEndsAt > now ? `Active · ${span(p.votingEndsAt - now)} left` : "Voting ended · awaiting the count")
              : p.status === "passed" ? (p.executableAt > now ? `Passed · applies in ${span(p.executableAt - now)}` : "Passed · ready to apply")
              : p.status === "executed" ? "Passed · applied" : "Rejected";
            const cls = p.status === "voting" ? "c" : p.status === "rejected" ? "r" : "g";
            return (
              <section className="card col" style={{ gap: 14 }} key={p.id}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                  <div><h3 style={{ fontSize: 17, fontWeight: 500 }}>#{p.id} · {meta.name} → {meta.fmt(p.value)}</h3>
                    <p className="small ink2" style={{ marginTop: 4 }}>{meta.key && cur[meta.key] && p.status === "voting" ? `Now ${cur[meta.key]}. ` : ""}Proposed by <span className="num">{p.proposer}</span>.</p></div>
                  <span className={`tag ${cls}`}>{status}</span>
                </div>
                <div>
                  <div className="barl"><span>For <span className="num">{f + a > 0 ? `${(share * 100).toFixed(0)}%` : "—"}</span></span><span>Against <span className="num">{f + a > 0 ? `${((1 - share) * 100).toFixed(0)}%` : "—"}</span></span></div>
                  <div className="bar" style={{ background: f + a > 0 ? "#3A2A2A" : "#161E26" }}><div style={{ width: `${share * 100}%` }} /></div>
                </div>
                <div className="small muted">{(f + a).toLocaleString()} weighted vote{f + a === 1 ? "" : "s"} from {p.voters.toLocaleString()} wallet{p.voters === 1 ? "" : "s"} · quorum {p.voters >= quorum ? "met" : `${p.voters} / ${quorum} wallets`}</div>
                {p.status === "voting" && p.votingEndsAt > now && <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <button className="btn btn-d" disabled title="Needs a connected wallet">Vote for</button><button className="btn btn-d" disabled title="Needs a connected wallet">Vote against</button>
                  <span className="small muted" style={{ alignSelf: "center" }}>Voting needs a connected wallet.</span></div>}
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
