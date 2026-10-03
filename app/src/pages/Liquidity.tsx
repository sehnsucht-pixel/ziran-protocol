// Liquidity: the two pools, what adding or withdrawing would give at the pool's ratio right
// now, and the watched wallet's positions. Read-only for now.

import { useState } from "react";
import { useData } from "../data";
import { pool, poolValueUsd, taoUsd } from "../derive";
import { amount, compact, pct, units, usd } from "../format";
import { depositFor, toUnits } from "../math";
import { Icon, Loading, NeedsWallet, Row, Stat, Tabs, TokenDot } from "../ui";
import type { Pool } from "../api";

export default function Liquidity() {
  const { s, wallet, watched, isOwn } = useData();
  const [which, setWhich] = useState<"TAO/SOL" | "TAO/USDC">("TAO/SOL");
  const [mode, setMode] = useState<"add" | "rem">("add");
  const [text, setText] = useState("1000");
  const [share, setShare] = useState(50);
  if (!s) return <Loading />;
  const p = pool(s, which);
  const quote = which === "TAO/SOL" ? "SOL" : "USDC";
  const qd = which === "TAO/SOL" ? 9 : 6;
  const price = taoUsd(s);
  const dep = p?.open ? depositFor(toUnits(text, 9) ?? BigInt(0), BigInt(p.taoReserve), BigInt(p.quoteReserve), BigInt(p.lpSupply)) : null;
  const pos = wallet?.lp.find((x) => x.pool === which);
  const card = (name: "TAO/SOL" | "TAO/USDC", pl: Pool | undefined) => {
    const qn = name === "TAO/SOL" ? "SOL" : "USDC";
    return (
      <button className={name === which ? "pool on" : "pool"} onClick={() => setWhich(name)} aria-pressed={name === which}>
        <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="pair"><TokenDot t="tao" /><TokenDot t={qn === "SOL" ? "sol" : "usdc"} />TAO / {qn}</span>
          {pl?.open ? <span className="tag g"><Icon name="check" size={12} />Open</span> : <span className="tag"><Icon name="clock" size={12} />Not open yet</span>}
        </span>
        <span className="g3" style={{ gap: 12, gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          <Stat card={false} big={false} label="TAO" value={pl ? compact(units(pl.taoReserve, 9)) : "—"} />
          <Stat card={false} big={false} label={qn} value={pl ? compact(units(pl.quoteReserve, pl.quoteDecimals)) : "—"} />
          <Stat card={false} big={false} label="Value" value={usd(poolValueUsd(pl, s.solUsd))} />
        </span>
        <span className="small muted">Fee {(s.feeBps / 100).toFixed(2)}%{pl ? ` · fees so far ${amount(units(pl.feesQuote, pl.quoteDecimals))} ${qn} + ${amount(units(pl.feesTao, 9))} TAO` : ""}</span>
      </button>
    );
  };
  const back = pos ? { tao: (units(pos.tao, 9) * share) / 100, quote: (units(pos.quote, pos.quoteDecimals) * share) / 100 } : null;
  const valueOf = (x: { pool: string; tao: string; quote: string; quoteDecimals: number }) => {
    const q = units(x.quote, x.quoteDecimals);
    return x.pool === "TAO/USDC" ? 2 * q : s.solUsd === null ? null : 2 * q * s.solUsd;
  };
  const total = wallet?.lp.reduce((a, x) => a + (valueOf(x) ?? 0), 0) ?? 0;

  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Earn</div><h1>Liquidity</h1><p>Add to a pool at its current ratio and keep every fee your share earns.</p></div></div>
      <div className="g2">{card("TAO/SOL", pool(s, "TAO/SOL"))}{card("TAO/USDC", pool(s, "TAO/USDC"))}</div>
      <div className="split">
        <section className="card hi col" style={{ gap: 14 }}>
          <div className="ch" style={{ marginBottom: 4 }}>
            <Tabs value={mode} onChange={setMode} items={[["add", "Add liquidity"], ["rem", "Remove liquidity"]]} />
            <span className="small muted">TAO / {quote}</span>
          </div>
          {mode === "add" ? (
            <>
              <div className="field">
                <label htmlFor="a1">TAO</label>
                <div className="fin"><input id="a1" value={text} inputMode="decimal" onChange={(e) => setText(e.target.value)} /><span className="tok"><TokenDot t="tao" />TAO</span></div>
                <span className="small muted">{wallet ? `Balance ${amount(units(wallet.tao, 9))} TAO` : "Watch a wallet to see its balance"}</span>
              </div>
              <div className="field">
                <label htmlFor="a2">{quote}</label>
                <div className="fin"><input id="a2" value={dep ? amount(Number(dep.quote) / 10 ** qd) : ""} placeholder="—" readOnly /><span className="tok"><TokenDot t={quote === "SOL" ? "sol" : "usdc"} />{quote}</span></div>
                <span className="small muted">{p?.open ? "Matched to the pool's ratio automatically" : "This pool isn't open yet"}</span>
              </div>
              <div className="rows">
                <Row k="You receive">{dep ? `${amount(Number(dep.lp) / 1e9)} LP units` : "—"}</Row>
                <Row k="Your share of the pool">{dep && p ? pct(Number(dep.lp) / Number(BigInt(p.lpSupply) + dep.lp), 2) : "—"}</Row>
                <Row k="Worth">{dep && price !== null ? usd(2 * (Number(dep.tao) / 1e9) * price) : "—"}</Row>
              </div>
              <NeedsWallet>Connect a wallet to add</NeedsWallet>
            </>
          ) : (
            <>
              <div className="field">
                <label>Amount to withdraw</label>
                <div className="fin"><input value={`${share}%`} readOnly aria-label="Share of the position to withdraw" /></div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[25, 50, 75, 100].map((v) => <button key={v} className={v === share ? "tok on" : "tok"} onClick={() => setShare(v)} aria-pressed={v === share}>{v === 100 ? "Max" : `${v}%`}</button>)}
                </div>
              </div>
              <div className="rows">
                <Row k="You get back">{back ? `≈ ${amount(back.tao)} TAO + ${amount(back.quote)} ${quote}` : watched ? "This wallet has no position in this pool" : "Watch a wallet to see its position"}</Row>
                <Row k="Fees">Already inside your share</Row>
              </div>
              <NeedsWallet>Connect a wallet to withdraw</NeedsWallet>
            </>
          )}
        </section>
        <section className="card">
          <div className="ch"><h2>How pool liquidity works</h2></div>
          <div className="rows">
            <Row k="Adding">Both tokens, at the pool's current ratio</Row>
            <Row k="Your fees">100% of what your share earns</Row>
            <Row k="Withdrawing">Any time, even when paused</Row>
            <Row k="Swap fee">{(s.feeBps / 100).toFixed(2)}% (governance: 0.10–0.50%)</Row>
          </div>
        </section>
      </div>
      <section className="card">
        <div className="ch"><h2>{watched && !isOwn ? "This wallet's liquidity positions" : "Your liquidity positions"}</h2>
          {wallet && wallet.lp.length > 0 && <span className="small muted">{wallet.lp.length} position{wallet.lp.length === 1 ? "" : "s"} · {usd(total)}</span>}</div>
        {!watched ? <p className="empty">Watch a wallet (top right) to see its positions.</p>
          : !wallet ? <p className="empty">Reading the wallet…</p>
          : wallet.lp.length === 0 ? <p className="empty">This wallet has no liquidity in either pool.</p>
          : wallet.lp.map((x) => (
            <div className="pos" key={x.pool}>
              <span className="pair" style={{ fontSize: 15 }}><TokenDot t="tao" /><TokenDot t={x.pool === "TAO/SOL" ? "sol" : "usdc"} />{x.pool.replace("/", " / ")}</span>
              <Stat card={false} big={false} label="Value" value={usd(valueOf(x))} />
              <Stat card={false} big={false} label="Share" value={pct(Number(BigInt(x.lp)) / Number(BigInt(x.lpSupply)), 2)} />
              <Stat card={false} big={false} label="Holds" value={`${amount(units(x.tao, 9))} TAO + ${amount(units(x.quote, x.quoteDecimals))} ${x.pool.split("/")[1]}`} />
            </div>
          ))}
      </section>
    </div>
  );
}
