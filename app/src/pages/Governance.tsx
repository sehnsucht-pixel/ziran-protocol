// Governance: what blessed wallets can change, and the proposals on the chain.

import { useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, Gate, canAct, signAndSend } from "../act";
import type { State } from "../api";
import { useData } from "../data";
import { GOV_PARAMS } from "../derive";
import { amount, sol, span, words } from "../format";
import { PROPOSAL_DEPOSIT, PROPOSER_MARKER_DEPOSIT, SIGNATURE_FEE, VOTE_RECEIPT_DEPOSIT, castVoteInstruction, createProposalInstruction, transactionOf } from "../tx";
import { Icon, Loading, NeedsWallet, Note, Row, Tabs } from "../ui";

type Filter = "all" | "voting" | "passed" | "rejected";

/** Under a proposal still being voted on: how this wallet voted, why it can't, or the two buttons. */
function VoteRow({ p, onAsk }: { p: State["proposals"][number]; onAsk: (support: boolean, weight: number) => void }) {
  const { wallet, isOwn, practice } = useData();
  const mine = wallet?.votes?.[String(p.id)];
  const who = isOwn ? "You" : "This wallet";
  if (mine) return <div className="note plain"><Icon name="check" size={16} /><span><b>{who} voted {mine.support ? "for" : "against"}</b>, with a weight of {mine.weight}. A vote is final.</span></div>;
  if (!canAct(practice, "vote")) return <NeedsWallet lg={false}>Connect a wallet to vote</NeedsWallet>;
  const b = wallet?.blessing;
  if (isOwn && wallet && !b) return <p className="small muted">Only blessed wallets vote. Receive your blessing on the Mining page; it counts for proposals made after it.</p>;
  if (isOwn && b && p.createdSlot !== undefined && b.blessedAtSlot !== undefined && b.blessedAtSlot >= p.createdSlot) {
    return <p className="small muted">Your wallet was blessed after this proposal opened, so it can't vote on this one.</p>;
  }
  // A wind-down vote is one wallet, one vote; the rest are weighted by time on the path.
  const weight = p.param === "6" ? 1 : b?.voteWeight ?? 0;
  return (
    <Gate what="vote" needs={BigInt(VOTE_RECEIPT_DEPOSIT + SIGNATURE_FEE)}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <button className="btn btn-p" onClick={() => onAsk(true, weight)}>Vote for</button>
        <button className="btn btn-g" onClick={() => onAsk(false, weight)}>Vote against</button>
        <span className="small muted">Your vote weighs {weight}. One vote per proposal, and it's final.</span>
      </div>
    </Gate>
  );
}

/** The settings a proposal can change (GGGGGGGGGG), as people read them: the chain keeps
 *  percentages in hundredths of a percent. Setting 6 is the wind-down. */
const SETTINGS: { param: number; key: string; name: string; unit: string; scale: number; decimals: number }[] = [
  { param: 0, key: "ammFeeBps", name: "Swap fee", unit: "%", scale: 100, decimals: 2 },
  { param: 1, key: "keeperStakeRateBps", name: "Keeper stake rate", unit: "%", scale: 100, decimals: 2 },
  { param: 2, key: "indexerStakeRateBps", name: "Indexer stake rate", unit: "%", scale: 100, decimals: 2 },
  { param: 3, key: "keeperUptimeBps", name: "Keeper uptime", unit: "%", scale: 100, decimals: 0 },
  { param: 4, key: "indexerUptimeBps", name: "Indexer uptime", unit: "%", scale: 100, decimals: 0 },
  { param: 5, key: "rotationSize", name: "Keepers on duty", unit: "", scale: 1, decimals: 0 },
  { param: 10, key: "keeperRefundLamports", name: "Keeper fee refund (lamports a transaction)", unit: "", scale: 1, decimals: 0 },
];
const WIND_DOWN = 6;

/** 39U: no wind-down in the first 12 months after Genesis starts, nor before it; the chain
 *  refuses the proposal (ziran-governance wind_down_allowed; ziran-mining FIRST_YEAR_SECS).
 *  A year on production timing - devnet and the test-timing build too - and a tenth of
 *  that on the 10x sim build (sim-timing). */
const YEAR_SECS = 365 * 86_400;
export const firstYearSecs = (build: State["build"]) => (build.speed === "sim-10x" ? YEAR_SECS / 10 : YEAR_SECS);

/** Why a wind-down can't be proposed yet (59H), or null when it can. */
export function windDownBlocked(s: State, now: number): string | null {
  const start = s.protocol.genesisStartsAt;
  if (!start) return "Not possible in the first 12 months after Genesis starts";
  const opens = start + firstYearSecs(s.build);
  return now < opens ? `Not possible in the first 12 months after Genesis starts (allowed in ${span(opens - now)})` : null;
}

interface Proposing { param: number; value: number; what: string; windDown: boolean }

/** The form for a new proposal: pick a setting, enter a value inside its range (HHHHHHHHHH:
 *  nothing outside the range can be sent), or propose a wind-down. */
function ProposeForm({ start, now, close, onContinue }: { start: number; now: Record<string, number | undefined>; close: () => void; onContinue: (p: Proposing) => void }) {
  const { s, app, signing, now: clock } = useData();
  const blocked = s ? windDownBlocked(s, clock) : null;
  const [param, setParam] = useState(start);
  const [text, setText] = useState("");
  const taken = s?.governance?.openByParam ?? [];
  const bounds = app?.constants.governance.bounds ?? {};
  const set = SETTINGS.find((x) => x.param === param);
  const show = (raw: number, x: (typeof SETTINGS)[number]) => `${(raw / x.scale).toFixed(x.decimals)}${x.unit}`;
  const range = set ? bounds[set.key] : undefined;
  const current = set ? now[set.key] : undefined;
  // The typed value in the chain's own units; null unless it is a number on the setting's own step.
  const typed = set && /^\d+(\.\d+)?$/.test(text.trim()) ? Math.round(Number(text) * set.scale) : null;
  const exact = typed !== null && set ? Math.abs(Number(text) * set.scale - typed) < 1e-6 : false;
  const problem = param === WIND_DOWN ? blocked
    : !set || !range ? "Reading the allowed range…"
    : text.trim() === "" ? "Enter the new value"
    : typed === null || !exact ? `Enter a number${set.decimals ? ` with at most ${set.decimals} decimals` : ", no decimals"}`
    : typed < range[0] || typed > range[1] ? `Outside the allowed range: ${show(range[0], set)} to ${show(range[1], set)}`
    : typed === current ? "That is the value now" : null;
  const busy = taken[param] ? `This already has an open proposal (#${taken[param]}); a setting has one at a time.` : null;
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet" role="dialog" aria-label="Create a proposal">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ fontSize: 20, fontWeight: 500 }}>Create a proposal</h2><span className="ptag">{signing === "wallet" ? "Devnet" : "Practice"}</span>
        </div>
        <label className="small ink2" htmlFor="pset">What to change</label>
        <select id="pset" className="txt" value={param} onChange={(e) => { setParam(Number(e.target.value)); setText(""); }}>
          {SETTINGS.map((x) => <option key={x.param} value={x.param}>{x.name}{taken[x.param] ? ` (open proposal #${taken[x.param]})` : ""}</option>)}
          <option value={WIND_DOWN} disabled={!!blocked && param !== WIND_DOWN}>Wind-down: end the protocol{blocked ? " (not in the first 12 months)" : ""}{taken[WIND_DOWN] ? ` (open proposal #${taken[WIND_DOWN]})` : ""}</option>
        </select>
        {set ? (
          <>
            <div className="rows">
              <Row k="Now">{current === undefined ? "—" : show(current, set)}</Row>
              <Row k="Allowed range">{range ? `${show(range[0], set)} to ${show(range[1], set)}` : "—"}</Row>
            </div>
            <label className="small ink2" htmlFor="pval">New value{set.unit ? ` (${set.unit})` : ""}</label>
            <input id="pval" className="txt num" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} placeholder={range ? `${(range[0] / set.scale).toFixed(set.decimals)} to ${(range[1] / set.scale).toFixed(set.decimals)}` : ""} autoFocus />
          </>
        ) : (
          <div className="note bad" role="alert"><Icon name="alert" size={16} /><span>A wind-down ends the protocol: mining stops for good and the assets become claimable. It needs 60% of <b>all</b> blessed wallets to vote for it, one wallet one vote.{blocked ? " Not possible in the first 12 months after Genesis starts." : ""}</span></div>
        )}
        {(busy || problem) && <p className="small muted" role="status">{busy ?? problem}</p>}
        <div style={{ display: "flex", gap: 10 }}>
          <button className="btn btn-g" style={{ flex: 1 }} onClick={close}>Cancel</button>
          <button className="btn btn-p" style={{ flex: 2 }} disabled={!!busy || !!problem}
            onClick={() => onContinue(set
              ? { param, value: typed!, what: `${set.name}: ${current === undefined ? "" : `${show(current, set)} → `}${show(typed!, set)}`, windDown: false }
              : { param: WIND_DOWN, value: 1, what: "Wind-down: end the protocol", windDown: true })}>Continue</button>
        </div>
      </div>
    </div>
  );
}

/** The button that starts a proposal, or why this wallet can't make one. */
function ProposeButton({ label, lg, onOpen, blocked }: { label: string; lg?: boolean; onOpen: () => void; blocked?: string | null }) {
  const { s, wallet, isOwn, practice, app } = useData();
  if (!canAct(practice, "propose")) return <NeedsWallet lg={!!lg}>Connect a wallet to {label.toLowerCase()}</NeedsWallet>;
  const off = (why: string) => <button className={`btn btn-d${lg ? " block lg" : ""}`} disabled>{why}</button>;
  if (s?.protocol.woundDown) return off("The protocol has been wound down");
  if (blocked) return off(blocked);
  if (isOwn && wallet && !wallet.blessing) return off("Only blessed wallets make proposals");
  if (isOwn && wallet?.openProposal) return off(`You already have an open proposal (#${wallet.openProposal})`);
  const needs = BigInt(app?.constants.governance.bondLamports ?? "2000000000") + BigInt(PROPOSAL_DEPOSIT + PROPOSER_MARKER_DEPOSIT + SIGNATURE_FEE);
  return (
    <Gate what={label.toLowerCase()} needs={needs}>
      <button className={`btn btn-p${lg ? " block lg" : ""}`} onClick={onOpen}><Icon name="plus" size={16} />{label}</button>
    </Gate>
  );
}

export default function Governance() {
  const { s, app, wallet, now, own } = useData();
  const [asking, ask] = useState<null | { id: number; title: string; support: boolean; weight: number }>(null);
  const [form, openForm] = useState<null | number>(null); // the setting the form starts on
  const [proposing, propose] = useState<null | Proposing>(null);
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
    keeperRefundLamports: t ? `${t.keeperRefundLamports.toLocaleString("en-US")} lamports` : undefined,
  };
  const nowRaw: Record<string, number | undefined> = {
    ammFeeBps: s.feeBps, keeperStakeRateBps: t?.keeperStakeRateBps, indexerStakeRateBps: t?.indexerStakeRateBps,
    keeperUptimeBps: t?.keeperUptimeBps, indexerUptimeBps: t?.indexerUptimeBps, rotationSize: s.protocol.rotationSize,
    keeperRefundLamports: t?.keeperRefundLamports,
  };
  const bond = g ? Number(g.bondLamports) / 1e9 : 2;
  const bounds: [string, string, string][] = [["Swap fee", "0.10–0.50%", "ammFeeBps"], ["Keeper stake rate", "0–0.20%", "keeperStakeRateBps"], ["Indexer stake rate", "0–0.10%", "indexerStakeRateBps"],
    ["Keeper uptime", "85–99%", "keeperUptimeBps"], ["Indexer uptime", "90–99%", "indexerUptimeBps"], ["Keepers on duty", "3–11", "rotationSize"],
    ["Keeper fee refund", "1,000–50,000 lamports a transaction", "keeperRefundLamports"]];
  const shown = s.proposals.filter((p) => filter === "all" || (filter === "passed" ? p.status === "passed" || p.status === "executed" : p.status === filter));
  const voting = g ? span(g.votingSecs) : "7 days", wait = g ? span(g.timelockSecs) : "2 days";
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Autonomous by design</div><h1>Governance</h1><p>Blessed wallets adjust a few technical settings, within limits set in code.</p></div>
        <Tabs value={tab} onChange={setTab} items={[["o", "Overview"], ["p", `Proposals${s.proposals.length ? ` · ${s.proposals.length}` : ""}`]]} /></div>
      {form !== null && <ProposeForm start={form} now={nowRaw} close={() => openForm(null)} onContinue={(p) => { openForm(null); propose(p); }} />}
      {proposing && own && (
        <Confirm title="Create a proposal" close={() => propose(null)}
          leaves={[
            ["Bond", `${amount(bond)} SOL`],
            ["Solana's deposits for the proposal's records (returned when it closes)", `${amount((PROPOSAL_DEPOSIT + PROPOSER_MARKER_DEPOSIT) / 1e9)} SOL`],
            ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
          ]}
          arrives={[
            ["Your proposal", proposing.what],
            ["Voting stays open for", voting],
            ["If it passes", proposing.windDown ? "the wind-down begins, with no waiting period" : `the change applies after ${wait}`],
          ]}
          warn={proposing.windDown ? "This proposes ending the protocol. If 60% of all blessed wallets vote for it, mining stops for good and the protocol's assets become claimable." : undefined}
          twice={proposing.windDown ? "Press again to propose ending the protocol" : undefined}
          note={<>The bond comes back if the vote reaches quorum ({g ? g.quorumBps / 100 : 5}% of blessed wallets) and at least {g ? g.bondRefundMinForBps / 100 : 25}% of the weighted vote is for it; otherwise it goes to the protocol's liquidity. A proposal can't be withdrawn, and a wallet has one open at a time.</>}
          done="Proposal made."
          run={() => signAndSend((info) => transactionOf(createProposalInstruction(info.programs, new PublicKey(own), info.nextProposalId ?? 0, proposing.param, proposing.value), new PublicKey(own), info.blockhash))} />
      )}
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
              <p className="small muted" style={{ marginTop: 14 }}>The core mechanics can't be changed by a vote. The treasury's reserve pays no one: it backs ZIRAN, and operators are paid from their own share of the fees.</p>
            </section>
            <div className="col" style={{ gap: 20 }}>
              <section className="card"><div className="ch"><h3>Wind-down vote</h3><span className="tag w">Last resort</span></div>
                <p className="small ink2">Ends the protocol and makes its assets claimable. Not possible in the first 12 months after Genesis starts. Needs 60% of all blessed wallets voting for, one wallet one vote. Then a 7-day withdrawal period.</p>
                <div style={{ marginTop: 16 }}><ProposeButton label="Create a wind-down proposal" blocked={windDownBlocked(s, now)} onOpen={() => openForm(WIND_DOWN)} /></div></section>
              <section className="card"><div className="ch"><h3>Emergency signal</h3><span className="tag r">Keepers only</span></div>
                <p className="small ink2">For a critical flaw: when 2/3 of the seasoned keepers signal a pause, mining stops; during a pause, 2/3 can start the wind-down (not in the first 12 months after Genesis starts; after them, a pause still in force after 14 days lets anyone start it).</p>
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
            <ProposeButton label="Create a proposal" onOpen={() => openForm(0)} />
          </div>
          {asking && own && (
            <Confirm title={`Vote ${asking.support ? "for" : "against"}`} close={() => ask(null)}
              leaves={[
                ["Solana's deposit for your vote receipt (returned after voting ends)", `${amount(VOTE_RECEIPT_DEPOSIT / 1e9)} SOL`],
                ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
              ]}
              arrives={[
                ["Your vote on", asking.title],
                [asking.support ? "Counted for" : "Counted against", `weight ${asking.weight}`],
              ]}
              note={<>A vote is final: it can't be changed or withdrawn. Voting costs nothing but the fee; the deposit comes back when the keepers close the receipt after voting ends.</>}
              done={`Voted ${asking.support ? "for" : "against"}.`}
              run={() => signAndSend((info) => transactionOf(castVoteInstruction(info.programs, new PublicKey(own), asking.id, asking.support), new PublicKey(own), info.blockhash))} />
          )}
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
                {p.status === "voting" && p.votingEndsAt > now && <VoteRow p={p} onAsk={(support, weight) => ask({ id: p.id, title: `#${p.id} · ${meta.name} → ${meta.fmt(p.value)}`, support, weight })} />}
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
