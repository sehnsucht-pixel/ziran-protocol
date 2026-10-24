// Community statistics: everyone on the path - blessings, participation, and how ZIRAN is held.

import { useState } from "react";
import { useData } from "../data";
import { ziranPerParticipant, volumeUsd } from "../derive";
import { amount, pct, sol, span, ziran, units, usd } from "../format";
import { BarRow, Loading, Note, Row, Stat, Tabs } from "../ui";

type P = "window" | "day" | "week" | "month";

export default function Community() {
  const { s, app, hist, now } = useData();
  const [p, setP] = useState<P>("window");
  if (!s || !app) return <Loading />;
  const c = app.community;
  const pace = app.constants.pace;
  const per = c.periods[p];
  const names: Record<P, string> = { window: "This window", day: "Last 24 hours", week: "Last 7 days", month: "Last 30 days" };
  const settled = (hist?.windows ?? []).filter((x) => !x.ceremonial);
  const last = settled[settled.length - 1];
  const burned = (BigInt(s.supply.burns.chapters) + BigInt(s.supply.burns.protocol) + BigInt(s.supply.burns.claims)).toString();
  const h = c.holders;
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Everyone on the path</div><h1>Community statistics</h1>
        {pace !== 1 && <p>This build runs {pace}× faster than production, so a "day" here is {span(app.constants.daySecs)}.</p>}</div></div>
      <div className="g3">
        <Stat icon="users" label="Blessed wallets" value={c.blessed.toLocaleString()} sub={`of ${app.constants.maxBlessedWallets.toLocaleString()} possible`} />
        <Stat icon="bolt" label="Active this week" value={c.activeWeek.toLocaleString()} sub={c.blessed ? `${pct(c.activeWeek / c.blessed)} of blessed` : "nobody blessed yet"} />
        <Stat icon="swap" label="24 h volume" value={usd(volumeUsd(hist, now, app.constants.daySecs))} sub="Both pools" />
      </div>
      <section className="col">
        <div className="ph" style={{ alignItems: "center" }}><h2 className="sec">Blessing activity</h2>
          <Tabs value={p} onChange={setP} items={[["window", "This window"], ["day", "24 hours"], ["week", "7 days"], ["month", "30 days"]]} /></div>
        <div className="g2">
          <section className="card"><div className="ch"><h3>{names[p]}</h3>{per && p !== "window" && <span className="small muted">{per.windows} settled window{per.windows === 1 ? "" : "s"}</span>}</div>
            {!per ? <p className="empty">No window has opened yet.</p> : (
              <div className="rows">
                <Row k="Participating wallets">{per.participating.toLocaleString()}</Row>
                <Row k="Hash winners">{per.hashWinners === null ? "rolled after the window closes" : per.hashWinners.toLocaleString()}</Row>
                <Row k="Avg attempts per wallet">{per.avgAttempts === null ? "—" : per.avgAttempts.toFixed(1)}</Row>
                <Row k="New blessings">{per.newBlessings.toLocaleString()}</Row>
                <Row k="Blessing slots">{per.newBlessings.toLocaleString()} of {per.slots.toLocaleString()}</Row>
              </div>
            )}
          </section>
          <section className="card"><div className="ch"><h3>Miner demographics</h3></div>
            {c.demographics ? (
              <div className="col">
                <BarRow label="Casual (1–5 per window)" share={c.demographics.casual} />
                <BarRow label="Active (6–30 per window)" share={c.demographics.active} />
                <BarRow label="Intense (31+ per window)" share={c.demographics.intense} />
              </div>
            ) : <p className="empty">Appears once a window with participants settles.</p>}
          </section>
          <section className="card"><div className="ch"><h3>Protocol health</h3></div><div className="rows">
            <Row k="SOL given in blessings">{sol(s.protocol.blessingSol)} SOL</Row>
            <Row k="SOL given in accelerations">{sol(s.protocol.accelerationSol)} SOL · {c.accelerations.toLocaleString()} used</Row>
            <Row k="Avg time since blessing">{c.avgSecsSinceBlessing === null ? "—" : span(c.avgSecsSinceBlessing)}</Row>
            <Row k="ZIRAN per participant, last window">{ziranPerParticipant(last, app) === null ? "—" : amount(ziranPerParticipant(last, app)!)}</Row>
            <Row k="ZIRAN burned">{burned === "0" ? "0 · burns begin in the Eternal Journey" : `${ziran(burned)} ZIRAN`}</Row>
          </div></section>
          <section className="card"><div className="ch"><h3>Slot utilization</h3><span className="small muted">Settled windows</span></div><div className="rows">
            <Row k="Slots offered">{c.slots.offered.toLocaleString()}</Row>
            <Row k="Slots used">{c.slots.used.toLocaleString()}</Row>
            <Row k="Slots gone unused">{(c.slots.offered - c.slots.used).toLocaleString()}</Row>
            <Row k="Utilization">{c.slots.offered ? pct(c.slots.used / c.slots.offered) : "—"}</Row>
            <Row k="Slots left in Genesis">{c.slots.left.toLocaleString()}</Row>
          </div></section>
        </div>
        <Note>Each window, one participant chosen at random wins the lottery pool ({pct(app.constants.splitBps.lottery / 10_000)} of the character's reward). Every payout is scaled by the winner's maturation.</Note>
        {c.incompleteWindows > 0 && <Note icon="alert">{c.incompleteWindows} settled window{c.incompleteWindows === 1 ? "'s" : "s'"} wallet records didn't add up to the window's own totals, so figures built from them (attempts, demographics) may be slightly off. The windows themselves settled correctly on the chain.</Note>}
      </section>
      <section className="col"><h2 className="sec">ZIRAN distribution</h2>
        <div className="g2">
          <section className="card"><div className="ch"><h3>Holder tiers</h3><span className="small muted">blessed wallets</span></div><div className="rows">
            <Row k="Holding 1,000+ ZIRAN">{h.tiers.t1000.toLocaleString()}</Row>
            <Row k="Holding 100+ ZIRAN">{h.tiers.t100.toLocaleString()}</Row>
            <Row k="Holding 10+ ZIRAN">{h.tiers.t10.toLocaleString()}</Row>
            <Row k="Any balance">{h.tiers.any.toLocaleString()}</Row>
          </div></section>
          <section className="card"><div className="ch"><h3>Distribution metrics</h3></div>
            <div className="g2" style={{ gap: 18, gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
              <Stat card={false} big={false} label="Top miner" value={<span style={{ fontSize: 20 }}>{amount(h.top)}</span>} sub="ZIRAN held" />
              <Stat card={false} big={false} label="Average" value={<span style={{ fontSize: 20 }}>{amount(h.average)}</span>} sub="ZIRAN per miner" />
              <Stat card={false} big={false} label="Median" value={<span style={{ fontSize: 20 }}>{amount(h.median)}</span>} sub="ZIRAN per miner" />
              <Stat card={false} big={false} label="Gini coefficient" value={<span style={{ fontSize: 20 }}>{h.gini === null ? "—" : h.gini.toFixed(2)}</span>} sub="0 = even, 1 = one holder" />
            </div>
            <p className="small muted" style={{ marginTop: 14 }}>Blessed wallets hold {amount(units(h.total, 9))} ZIRAN of the {amount(units(s.supply.supply, 9))} in existence; the rest is in the pools and the treasury, or with wallets that only trade.</p>
          </section>
        </div>
      </section>
    </div>
  );
}
