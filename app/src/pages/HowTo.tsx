// How Ziran Protocol works: the guide. Figures come from the chain's genesis record where
// it holds them, so the page can't drift from what the programs do.

import type { ReactNode } from "react";
import { useData } from "../data";
import { amount, pct, sol, span, units, windowName } from "../format";

function Sec({ id, title, intro, items }: { id: string; title: string; intro?: ReactNode; items?: [string, ReactNode][] }) {
  return (
    <section className="col" id={id}>
      <h2 style={{ fontSize: 24, fontWeight: 500, letterSpacing: "-.01em" }}>{title}</h2>
      {intro && <p className="ink2" style={{ maxWidth: 820 }}>{intro}</p>}
      {items && <div className="g2">{items.map(([a, b]) => (
        <div className="card" style={{ padding: 20 }} key={a}><h3 style={{ fontSize: 15, fontWeight: 500 }}>{a}</h3><p className="small ink2" style={{ marginTop: 6 }}>{b}</p></div>
      ))}</div>}
    </section>
  );
}

export default function HowTo() {
  const { s, app } = useData();
  const c = app?.constants;
  const reward = c ? amount(units(c.rewardPerCharacter, 9)) : "18,910.74";
  const sp = c?.splitBps ?? { treasury: 1000, hash: 5400, participation: 3150, lottery: 450 };
  const share = (bps: number) => pct(bps / 10_000, bps % 100 === 0 ? 0 : 1);
  const odds = c?.oddsDenominator ?? 16;
  const cap = c?.maxAttemptsPerWindow ?? 50;
  const win = c ? windowName(c.windowSecs) : "3-hour";
  const m = c?.maturation;
  const gift = c ? sol(c.blessingLamports) : "0.1";
  const fee = s ? `${(s.feeBps / 100).toFixed(2)}%` : "0.30%";
  const rotation = s?.protocol.rotationSize ?? 7;
  const needed = Math.ceil((rotation * 2) / 3);
  const g = c?.governance;
  const jump = (id: string) => (e: React.MouseEvent) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  const toc: [string, string][] = [["what", "What it is"], ["mining", "Mining"], ["reward", "Rewards"], ["economics", "Token economics"], ["operators", "Operators"], ["trading", "Trading"], ["governance", "Governance"]];
  return (
    <div className="page" style={{ maxWidth: 980, margin: "0 auto" }}>
      <div className="ph"><div><div className="eyebrow">Guide</div><h1>How Ziran Protocol works</h1></div></div>
      <nav className="htoc" aria-label="Sections">{toc.map(([id, label]) => <a className="tag" key={id} href={`#/how`} onClick={jump(id)}>{label}</a>)}</nav>
      <Sec id="what" title="What is Ziran Protocol?" intro={`An experiment in revealing a text together. The Tao Te Ching's ${(c?.totalCharacters ?? 5288).toLocaleString()} characters are revealed one per ${win} window, over about two years in production, by the ordinary transactions of blessed wallets. Every ZIRAN in existence is mined this way.`} />
      <Sec id="mining" title="How mining works" items={[
        ["1. Receive your blessing", `Give a one-time ${gift} SOL blessing gift while a window is open. Each window offers a limited number of blessing slots, fewer in each chapter, and unused slots are gone for good.`],
        ["2. Mine passively", "Every successful transaction your wallet pays the fee for while a window is open is an attempt. Indexers find it; when the window closes, keepers check your wallet's list and confirm its attempts together, in one vote. There is nothing to run and no button to press."],
        ["3. The outcome", `After the window's reporting deadline, a roll from later blocks is combined with each attempt's signature. If the result's last hex digit matches the character's target, that attempt wins: a 1 in ${odds} chance. Keepers prove each winning attempt on the chain against the list they confirmed. A wallet's first ${cap} transactions in a window count; more than that add nothing (${cap} already give about a ${Math.round((1 - Math.pow((odds - 1) / odds, cap)) * 100)}% chance of a win).`],
        ["4. Maturation", m ? `A wallet starts at ${pct(Number(m.start) / Number(m.one), 0)} and reaches 100% after ${span(m.periodSecs)}. Each payout is scaled by it. Up to ${m.max} accelerations add ${pct(Number(m.bonus) / Number(m.one), 0)} each.` : "A wallet starts at 50% and reaches 100% at day 70. Each payout is scaled by it. Up to 7 accelerations add 5% each."],
      ]} />
      <Sec id="reward" title="Where each character's reward goes" intro={`Each character mints ${reward} ZIRAN, paid automatically. Nobody has to claim.`} items={[
        [`Hash winners · ${share(sp.hash)}`, "Split equally among every wallet with a winning attempt. With no winners, it goes to participation."],
        [`Participation · ${share(sp.participation)}`, "Shared by the other participants, weighted by attempts to the power 0.7, so spamming pays less and less."],
        [`Lottery · ${share(sp.lottery)}`, "One participant, drawn at random, takes it all."],
        [`Treasury · ${share(sp.treasury)}`, "Becomes protocol-owned liquidity."],
      ]} />
      <Sec id="economics" title="Token economics" items={[
        ["Fixed supply", "100,000,000 ZIRAN, capped in code. Minting ends for good after the last character."],
        ["Fair distribution", `No pre-mine, no team allocation, no presale. At most ${(c?.maxBlessedWallets ?? 215859).toLocaleString()} wallets can ever be blessed.`],
        ["The Eternal Journey", `After Genesis, mining becomes ceremonial. Of the ZIRAN fees the protocol's own liquidity earns, 40% goes to a burn vault, burned at each chapter's end, never below a floor of ${c ? amount(units(c.burnFloor, 9)) : "10,000,000"} ZIRAN; the rest stays in the pools.`],
        ["Blessing gifts build liquidity", "Blessing and acceleration SOL goes to the protocol's pools (part of it may first top up the deposit float, which pays keepers' record deposits), never to a person."],
      ]} />
      <Sec id="operators" title="The keeper and indexer network" intro={`Indexers watch blessed wallets and sign each one's list of attempts. When a window closes, keepers check each wallet's list against the chain and vote on it once; ${needed} of the ${rotation} on duty must agree. A false list can be challenged, and whoever signed or vouched for it loses their stake. Both stake SOL, send heartbeats, and are paid daily from the protocol's own trading fees. (Windows from before the switch to one vote per wallet were confirmed one transaction at a time.)`} />
      <Sec id="trading" title="Trading and liquidity" items={[
        ["Swap ZIRAN", `Trade against SOL or USDC in two pools. The fee is ${fee}, and prices follow each pool's reserves.`],
        ["Provide liquidity", "Add both tokens at the pool's ratio and keep all the fees your share earns. Withdraw any time."],
      ]} />
      <Sec id="governance" title="Governance" intro={`The protocol runs itself after launch. Blessed wallets can adjust a few technical settings within limits written in code: a ${g ? span(g.votingSecs) : "7-day"} vote, a ${g ? g.quorumBps / 100 : 5}% quorum, a ${g ? span(g.timelockSecs) : "2-day"} wait before changes apply, and a ${g ? sol(g.bondLamports) : "2"} SOL bond per proposal.`} />
    </div>
  );
}
