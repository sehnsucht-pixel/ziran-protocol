// Treasury: the reserves and liquidity the protocol owns.

import { useData } from "../data";
import { pool, protocolShare, volumeUsd } from "../derive";
import { amount, pct, sol, ziran, units, usd } from "../format";
import { BarRow, Icon, Loading, Note, Row, Stat } from "../ui";
import type { Pool } from "../api";

export default function Treasury() {
  const { s, app, hist, now } = useData();
  if (!s) return <Loading />;
  const t = s.treasury;
  const b = s.backing;
  const day = app?.constants.daySecs ?? 86400;
  const poolCard = (name: "ZIRAN/SOL" | "ZIRAN/USDC") => {
    const p: Pool | undefined = pool(s, name);
    const q = name.split("/")[1];
    return (
      <section className="card">
        <div className="ch"><h3>{name.replace("/", " / ")} pool</h3>{p?.open ? <span className="tag g"><Icon name="check" size={12} />Open</span> : <span className="tag"><Icon name="clock" size={12} />Not open yet</span>}</div>
        <div className="rows">
          <Row k="ZIRAN in pool">{p ? ziran(p.ziranReserve) : "—"}</Row>
          <Row k={`${q} in pool`}>{p ? amount(units(p.quoteReserve, p.quoteDecimals)) : "—"}</Row>
          <Row k="Protocol's share">{pct(protocolShare(p))}</Row>
          <Row k="Fees so far">{p ? `${amount(units(p.feesQuote, p.quoteDecimals))} ${q} + ${ziran(p.feesZiran)} ZIRAN` : "—"}</Row>
          <Row k="Paid to operations">{p ? `${amount(units(p.opsQuote, p.quoteDecimals))} ${q}` : "—"}</Row>
        </div>
      </section>
    );
  };
  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Protocol-owned</div><h1>Treasury</h1><p>Reserves and liquidity the protocol owns. No person can withdraw from it.</p></div></div>
      <div className="split">
        <section className="card hi col" style={{ gap: 18 }}>
          <div className="stat"><span className="l">Total treasury reserves</span>
            <span className="v num" style={{ fontSize: 44, fontWeight: 400 }}>{usd(b?.reservesUsd)}</span>
            <span className="s">SOL and USDC reserves · the pools are counted below</span></div>
          <div className="g2">
            <Stat label="SOL reserve" value={t ? `${sol(t.solReserve)} SOL` : "—"} sub={t && b?.solPriceUsd ? usd(units(t.solReserve, 9) * b.solPriceUsd) : "—"} />
            <Stat label="USDC reserve" value={t ? amount(units(t.usdcReserve, 6)) : "—"} sub="USDC" />
          </div>
        </section>
        <section className="card">
          <div className="ch"><h3>Trading volume</h3></div>
          <div className="rows">
            <Row k="Last 24 hours">{usd(volumeUsd(hist, now, day))}</Row>
            <Row k="Last 7 days">{usd(volumeUsd(hist, now, 7 * day))}</Row>
            <Row k="Last 30 days">{usd(volumeUsd(hist, now, 30 * day))}</Row>
          </div>
          {t && <div className="col" style={{ marginTop: 16, gap: 10 }}>
            <Note icon="vault"><b>ZIRAN waiting room:</b> <span className="num">{ziran(t.waitingRoomZiran)} ZIRAN</span> of protocol ZIRAN waiting to be paired into the pools.</Note>
            <Note icon="gift"><b>Blessing SOL waiting:</b> <span className="num">{sol(t.pendingSol)} SOL</span> to be paired. Settlements paired: <span className="num">{t.settlementsPaired} of {t.settlementsRecorded}</span>.</Note>
          </div>}
        </section>
      </div>
      <section className="col"><h2 className="sec">AMM pools</h2><div className="g2">{poolCard("ZIRAN/SOL")}{poolCard("ZIRAN/USDC")}</div></section>
      <div className="g2">
        <section className="card"><div className="ch"><h3>Where the protocol's fees go</h3></div>
          <p className="small ink2" style={{ marginBottom: 18 }}>Of the fees the protocol's own liquidity earns, {100 - s.protocol.opsSharePct}% stays in the pool and {s.protocol.opsSharePct}% pays for operations:</p>
          <div className="col" style={{ gap: 14 }}>
            <BarRow label="Treasury reserve" share={s.protocol.opsSplit.treasuryPct / 100} right={`${s.protocol.opsSplit.treasuryPct}%`} />
            <BarRow label="Keepers" share={s.protocol.opsSplit.keeperPct / 100} right={`${s.protocol.opsSplit.keeperPct}%`} />
            <BarRow label="Indexers" share={s.protocol.opsSplit.indexerPct / 100} right={`${s.protocol.opsSplit.indexerPct}%`} />
          </div>
          <div style={{ marginTop: 18 }}><Note>Anyone else who adds liquidity keeps 100% of the fees their share earns. Operations are paid only from the protocol's own share.</Note></div>
        </section>
        <section className="card"><div className="ch"><h3>Protocol economics</h3></div><div className="rows">
          <Row k="Blessing gift">{app ? `${sol(app.constants.blessingLamports)} SOL · fixed forever` : "—"}</Row>
          <Row k="Where the gift goes">Into protocol liquidity (some may first top up the deposit float)</Row>
          <Row k="Swap fee">{(s.feeBps / 100).toFixed(2)}% · governance 0.10–0.50%</Row>
          <Row k="Reward per character">{app ? `${amount(units(app.constants.rewardPerCharacter, 9))} ZIRAN` : "—"}</Row>
          <Row k="Treasury share of each reward">{app ? pct(app.constants.splitBps.treasury / 10_000, 0) : "—"}</Row>
          <Row k="Supply cap">100,000,000 ZIRAN</Row>
          {t?.float && <Row k="Deposit float (keepers' record rent)">{sol(t.float.balance)} SOL{t.float.shortfalls ? ` · ${t.float.shortfalls} short` : ""}</Row>}
        </div></section>
      </div>
    </div>
  );
}
