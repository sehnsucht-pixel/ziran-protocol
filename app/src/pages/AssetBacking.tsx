// Asset backing: the protocol's SOL and USDC, over all ZIRAN in existence.

import { ChartCard, LineChart } from "../components/Charts";
import { useData } from "../data";
import { ziranUsd } from "../derive";
import { amount, clock, pct, stamp, units, usd } from "../format";
import { Icon, Loading, NeedsWallet, Row, TokenDot } from "../ui";

export default function AssetBacking() {
  const { s, hist } = useData();
  if (!s) return <Loading />;
  const b = s.backing;
  const price = ziranUsd(s);
  const pts = (hist?.snapshots ?? []).filter((x) => x.backing != null && (x.backing as number) > 0).map((x) => ({ x: x.at, y: x.backing as number }));
  const wound = s.protocol.woundDown;
  const card = (icon: string, title: string, text: string) => (
    <section className="card"><div style={{ display: "flex", gap: 14 }}><span className="chipc"><Icon name={icon} /></span>
      <div><h3 style={{ fontSize: 16, fontWeight: 500 }}>{title}</h3><p className="small ink2" style={{ marginTop: 6 }}>{text}</p></div></div></section>
  );
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">What stands behind each token</div><h1>Asset backing</h1><p>Protocol assets divided by ZIRAN in existence. Every token has the same claim.</p></div></div>
      <section className="card hi g3" style={{ gap: 24 }}>
        <div className="stat"><span className="l">Backing per ZIRAN</span>
          <span className="v num" style={{ fontSize: 40, fontWeight: 400, color: "#DDF7FF" }}>{usd(b?.perZiranUsd)}</span>
          <span className="s">Market price <span className="num" style={{ color: "#E6F3F9" }}>{usd(price)}</span>{b?.perZiranUsd && price ? ` · backing is ${pct(b.perZiranUsd / price, 0)} of price` : ""}</span></div>
        <div className="stat"><span className="l">Reserves</span><span className="v num">{usd(b?.reservesUsd)}</span>
          <span className="s">{b ? `${amount(units(b.reserveSol, 9))} SOL + ${amount(units(b.reserveUsdc, 6))} USDC` : "—"}</span></div>
        <div className="stat"><span className="l">Protocol liquidity (SOL and USDC side)</span><span className="v num">{usd(b?.liquidityUsd)}</span>
          <span className="s">{b ? `${amount(units(b.protocolLpSol, 9))} SOL + ${amount(units(b.protocolLpUsdc, 6))} USDC` : "—"}</span></div>
      </section>
      {b && <p className="small muted" style={{ marginTop: -12 }}>
        SOL is valued at {usd(b.solPriceUsd)}: {b.source === "pools" ? "the price the two pools imply, as the program's own backing figure uses" : b.source === "pyth" ? "the Pyth price the treasury uses, until the ZIRAN / USDC pool opens" : "no price is available yet"}.
      </p>}
      <div className="g2">
        {card("lock", "No one can rug you", `There is no team, no key that can move funds and no withdrawal function. The protocol's assets belong to ZIRAN holders, and the code enforces it.${s.build.speed === "devnet" ? " On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch." : ""}`)}
        {card("users", "Equal treatment, always", "100 ZIRAN or a million, every token has the same claim. No insiders, no vesting, no team allocation.")}
        {card("drop", "Assets grow with activity", "Every blessing gift becomes protocol liquidity (part may first top up the deposit float), and trading fees add to the reserve, so backing grows as the protocol is used.")}
        {card("flame", "Wind-down: the last resort", "After the first 12 months from Genesis, if 60% of all blessed wallets vote for it, or 2/3 of the seasoned keepers call an emergency, the protocol winds down. After a 7-day withdrawal period, you burn ZIRAN and receive your share of SOL and USDC.")}
      </div>
      <section className="card"><div className="ch"><h3>What counts as protocol assets?</h3></div><div className="rows">
        <Row k="Treasury SOL reserve">Counted</Row>
        <Row k="Treasury USDC reserve">Counted</Row>
        <Row k="SOL and USDC side of the protocol's pool positions">Counted</Row>
        <Row k="ZIRAN held anywhere, including the pools">Not counted</Row>
      </div></section>
      <div className="viz">
        <ChartCard title="Backing over time" subtitle="dollars per ZIRAN, since the results server began recording it"
          empty={pts.length < 2 ? "Builds up as the run goes on." : undefined}
          table={<table><thead><tr><th>Time</th><th className="num">Backing per ZIRAN</th></tr></thead>
            <tbody>{pts.slice(-30).reverse().map((p) => <tr key={p.x}><td>{stamp(p.x)}</td><td className="num">{usd(p.y)}</td></tr>)}</tbody></table>}>
          <LineChart points={pts} formatY={(v) => usd(v)} formatX={clock} label="Backing per ZIRAN in dollars over time" />
        </ChartCard>
      </div>
      <section className="card col" style={{ opacity: wound ? 1 : 0.9 }}>
        <div className="ch" style={{ margin: 0 }}><h3>Burn ZIRAN and claim</h3>
          <span className="tag"><Icon name="lock" size={11} />{wound ? "Opens when the withdrawal period ends" : "Opens only after a wind-down"}</span></div>
        <p className="small ink2">In the terminal state, burn any amount of ZIRAN and receive its share of the protocol's SOL and USDC at once.</p>
        <div className="field"><label htmlFor="bt">ZIRAN to burn</label><div className="fin"><input id="bt" value="0" disabled readOnly /><span className="tok"><TokenDot t="ziran" />ZIRAN</span></div></div>
        <NeedsWallet>{wound ? "Claiming from this page isn't built yet" : "Not available while the protocol runs"}</NeedsWallet>
      </section>
    </div>
  );
}
