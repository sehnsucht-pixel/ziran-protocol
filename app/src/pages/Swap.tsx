// Swap: ZIRAN against SOL or USDC in the protocol's own pools. The quote is worked out with
// the program's own arithmetic from the pool's reserves right now. On a practice chain the
// practice wallet swaps from here (step 6b-ii-b): against SOL the swap wraps what it spends
// and unwraps what it gets, so the wallet only ever sees SOL (VVVVVVVVV).

import { useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, Gate, signAndSend } from "../act";
import { SIGNATURE_FEE, TOKEN_ACCOUNT_DEPOSIT, minimumOut, swapTransaction } from "../tx";
import { BarChart, ChartCard, MultiLineChart } from "../components/Charts";
import { useData } from "../data";
import { dayChange, pool, poolValueUsd, ziranUsd, volumeUsd } from "../derive";
import { amount, clock, compact, pct, stamp, units, usd } from "../format";
import { swapOut, toUnits } from "../math";
import { Icon, Loading, Row, Stat, Tabs, TokenDot } from "../ui";

type Frame = "1H" | "4H" | "1D" | "1W" | "All";
const FRAME_SECS: Record<Frame, number | null> = { "1H": 3600, "4H": 4 * 3600, "1D": 86400, "1W": 7 * 86400, All: null };

export default function Swap() {
  const d = useData();
  const { s, hist, app, now, wallet, own, isOwn } = d;
  const [slip, setSlip] = useState(50); // slippage in hundredths of a percent (WWWWWWWWW)
  const [asking, ask] = useState(false);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [quote, setQuote] = useState<"SOL" | "USDC">("SOL");
  const [text, setText] = useState("1");
  const [frame, setFrame] = useState<Frame>("1D");
  if (!s) return <Loading />;
  const p = pool(s, quote === "SOL" ? "ZIRAN/SOL" : "ZIRAN/USDC");
  const qd = quote === "SOL" ? 9 : 6;
  const buy = side === "buy";
  const inDecimals = buy ? qd : 9, outDecimals = buy ? 9 : qd;
  const amountIn = toUnits(text, inDecimals);
  const rIn = p ? BigInt(buy ? p.quoteReserve : p.ziranReserve) : BigInt(0);
  const rOut = p ? BigInt(buy ? p.ziranReserve : p.quoteReserve) : BigInt(0);
  const q = p?.open && amountIn ? swapOut(amountIn, rIn, rOut, s.feeBps) : null;
  const out = q ? Number(q.out) / 10 ** outDecimals : null;
  const inNum = amountIn ? Number(amountIn) / 10 ** inDecimals : null;
  // Price impact: how much worse than the pool's price before the swap (the fee aside).
  const spot = Number(rOut) / 10 ** outDecimals / (Number(rIn) / 10 ** inDecimals || 1);
  const impact = q && inNum && out !== null && spot > 0 ? Math.max(0, 1 - out / (inNum * (1 - s.feeBps / 10_000) * spot)) : null;
  const price = ziranUsd(s);
  const change = dayChange(hist, app, now);
  const pace = app?.constants.pace ?? 1;
  const secs = FRAME_SECS[frame];
  const since = secs === null ? 0 : now - secs / pace;
  const snaps = (hist?.snapshots ?? []).filter((x) => x.at >= since);
  const solPts = snaps.filter((x) => x.sol_price !== null && x.sol_usd != null).map((x) => ({ x: x.at, y: (x.sol_price as number) * (x.sol_usd as number) }));
  const usdcPts = snaps.filter((x) => x.usdc_price !== null).map((x) => ({ x: x.at, y: x.usdc_price as number }));
  const wins = (hist?.trading.windows ?? []).slice(-40);
  const fmt = (v: number) => usd(v);
  const balance = wallet ? (buy ? (quote === "SOL" ? units(wallet.sol, 9) : units(wallet.usdc, 6)) : units(wallet.ziran, 9)) : null;
  const inToken = buy ? quote : "ZIRAN", outToken = buy ? "ZIRAN" : quote;
  const dot = (t: string) => <TokenDot t={t === "ZIRAN" ? "ziran" : t === "SOL" ? "sol" : "usdc"} />;
  // What the practice wallet needs for this swap. In SOL: the amount (when buying with SOL),
  // the network fee, the deposit for the wrapped-SOL account the swap opens and closes again,
  // and the deposit for an account the wallet doesn't have yet for the token it receives.
  const held = wallet ? BigInt(buy ? (quote === "SOL" ? wallet.sol : wallet.usdc) : wallet.ziran) : null;
  const opens = wallet ? (buy ? wallet.hasZiranAccount === false : quote === "USDC" && wallet.hasUsdcAccount === false) : false;
  const solNeeded = (buy && quote === "SOL" ? amountIn ?? BigInt(0) : BigInt(0)) + BigInt(SIGNATURE_FEE)
    + BigInt(quote === "SOL" ? TOKEN_ACCOUNT_DEPOSIT : 0) + BigInt(opens ? TOKEN_ACCOUNT_DEPOSIT : 0);
  const short = !(buy && quote === "SOL") && held !== null && amountIn !== null && held < amountIn;
  const minOut = q ? minimumOut(q.out, slip) : null;
  const outUsd = out === null ? null : buy ? (price === null ? null : out * price) : quote === "USDC" ? out : s.solUsd === null ? null : out * s.solUsd;

  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Trade</div><h1>Swap</h1><p>Swap ZIRAN against SOL or USDC in the protocol's own pools.{s.build.speed === "devnet" ? " On devnet the USDC pool uses a stand-in USDC; trade against SOL to test." : ""}</p></div></div>
      <div className="split">
        <div className="col">
          <div className="viz">
            <ChartCard title={`ZIRAN price · ${usd(price)}${change !== null ? ` · ${change >= 0 ? "+" : ""}${pct(change)} last 24 h` : ""}`}
              subtitle={`in dollars, in each pool${pace !== 1 ? ` · time frames run ${pace}× faster in this build` : ""}`}
              empty={solPts.length < 2 && usdcPts.length < 2 ? "Appears once a pool opens and has some history in this time frame." : undefined}
              table={
                <table><thead><tr><th>Time</th><th className="num">ZIRAN/SOL pool</th><th className="num">ZIRAN/USDC pool</th></tr></thead>
                  <tbody>{snaps.slice(-30).reverse().map((x) => (
                    <tr key={x.at}><td>{stamp(x.at)}</td>
                      <td className="num">{x.sol_price !== null && x.sol_usd != null ? usd(x.sol_price * x.sol_usd) : "—"}</td>
                      <td className="num">{x.usdc_price !== null ? usd(x.usdc_price) : "—"}</td></tr>
                  ))}</tbody></table>
              }>
              <MultiLineChart series={[{ name: "ZIRAN/SOL", className: "", points: solPts }, { name: "ZIRAN/USDC", className: "s2", points: usdcPts }]}
                formatY={fmt} formatX={clock} label="ZIRAN's dollar price in the ZIRAN/SOL and ZIRAN/USDC pools over time" />
            </ChartCard>
          </div>
          <div className="tf" role="group" aria-label="Time frame" style={{ alignSelf: "flex-end", marginTop: -8 }}>
            {(Object.keys(FRAME_SECS) as Frame[]).map((f) => <button key={f} className={f === frame ? "on" : ""} onClick={() => setFrame(f)} aria-pressed={f === frame}>{f}</button>)}
          </div>
          <div className="viz">
            <ChartCard title="Volume per window" subtitle="in dollars, from the pools' own fee totals"
              empty={wins.every((w) => !w.usd) ? "Appears once a window with trading settles." : undefined}
              table={<table><thead><tr><th className="num">Window</th><th className="num">Dollars</th></tr></thead>
                <tbody>{wins.slice().reverse().map((w) => <tr key={w.idx}><td className="num">{w.idx}</td><td className="num">{usd(w.usd)}</td></tr>)}</tbody></table>}>
              <BarChart bars={wins.map((w) => ({ key: w.idx, label: String(w.idx), value: w.usd ?? 0, note: `window ${w.idx}` }))}
                formatY={(v) => `$${compact(v)}`} label="Trading volume in dollars per settled window" />
            </ChartCard>
          </div>
          <div className="g3">
            <Stat label="24 h volume" value={usd(volumeUsd(hist, now, app?.constants.daySecs ?? 86400))} big={false} />
            <Stat label="ZIRAN / SOL pool" value={usd(poolValueUsd(pool(s, "ZIRAN/SOL"), s.solUsd))} big={false} />
            <Stat label="ZIRAN / USDC pool" value={usd(poolValueUsd(pool(s, "ZIRAN/USDC"), s.solUsd))} big={false} />
          </div>
        </div>

        <section className="card hi swapc">
          <div className="ch">
            <Tabs value={side} onChange={setSide} items={[["buy", "Buy ZIRAN"], ["sell", "Sell ZIRAN"]]} />
            <span className="small muted">Fee {(s.feeBps / 100).toFixed(2)}%</span>
          </div>
          <div className="field">
            <label htmlFor="pay">You pay</label>
            <div className="fin">
              <input id="pay" value={text} inputMode="decimal" onChange={(e) => setText(e.target.value)} />
              <span className="tok">{dot(inToken)}{inToken}</span>
            </div>
            <span className="small muted">{balance === null ? "Watch a wallet to see its balance" : <>Balance {amount(balance)} {inToken}</>}</span>
          </div>
          <button className="flip" aria-label="Switch direction" onClick={() => setSide(buy ? "sell" : "buy")}><Icon name="arrow" size={18} /></button>
          <div className="field">
            <label htmlFor="get">You receive</label>
            <div className="fin">
              <input id="get" value={out === null ? "" : amount(out)} placeholder="—" readOnly />
              <span className="tok">{dot(outToken)}{outToken}</span>
            </div>
            <span className="small muted">{out === null ? (p?.open ? (amountIn === null ? "Enter an amount" : "Too small to swap") : `The ZIRAN / ${quote} pool isn't open yet`) : `≈ ${usd(outUsd)}`}</span>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "6px 0 0" }}>
            <span className="small muted">Against</span>
            {(["SOL", "USDC"] as const).map((t) => <button key={t} className={t === quote ? "tok on" : "tok"} onClick={() => setQuote(t)} aria-pressed={t === quote}>{dot(t)}{t}</button>)}
          </div>
          <div className="rows" style={{ margin: "10px 0 6px" }}>
            <Row k="Rate">{out !== null && inNum ? `1 ${inToken} = ${amount(out / inNum)} ${outToken}` : "—"}</Row>
            <Row k="Price impact">{impact === null ? "—" : <span className={impact < 0.01 ? "up" : impact < 0.05 ? "" : "down"}>{pct(impact, 2)}</span>}</Row>
            <Row k={`Minimum received (${slip / 100}% slippage)`}>{minOut === null ? "—" : `${amount(Number(minOut) / 10 ** outDecimals)} ${outToken}`}</Row>
            <Row k="Fee">{q && inNum !== null ? `${amount(Number(q.fee) / 10 ** inDecimals)} ${inToken}` : "—"}</Row>
            <Row k="Pool">ZIRAN / {quote}</Row>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "0 0 12px", flexWrap: "wrap" }}>
            <span className="small muted">Slippage</span>
            {[50, 100, 300].map((b) => <button key={b} className={b === slip ? "tok on" : "tok"} onClick={() => setSlip(b)} aria-pressed={b === slip}>{b / 100}%</button>)}
            <span className="small muted">the swap is refused if the price moves further</span>
          </div>
          <Gate what="swap" needs={q ? solNeeded : undefined}>
            {!q || minOut === null
              ? <button className="btn btn-d block lg" disabled>{p?.open ? (amountIn === null ? "Enter an amount" : "Too small to swap") : `The ZIRAN / ${quote} pool isn't open yet`}</button>
              : short ? <button className="btn btn-d block lg" disabled>Not enough {inToken}</button>
              : <button className="btn btn-p block lg" onClick={() => ask(true)}><Icon name="swap" size={16} />{buy ? "Buy ZIRAN" : "Sell ZIRAN"}</button>}
          </Gate>
          <p className="small muted" style={{ marginTop: 8 }}>The quote is live, from the pool's reserves.{isOwn && wallet?.blessing ? " Your wallet is blessed, so each swap is also a mining attempt." : ""}</p>
          {asking && own && q && minOut !== null && amountIn !== null && inNum !== null && out !== null && (
            <Confirm title={buy ? "Buy ZIRAN" : "Sell ZIRAN"} close={() => ask(false)}
              leaves={[
                [`${inToken} you pay (the ${(s.feeBps / 100).toFixed(2)}% swap fee is inside it)`, `${amount(inNum)} ${inToken}`],
                ...(opens ? [[`Solana's deposit for your new ${outToken} account (refundable)`, `${amount(TOKEN_ACCOUNT_DEPOSIT / 1e9)} SOL`] as [string, string]] : []),
                ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
              ]}
              arrives={[
                [`${outToken}, at the price right now`, `≈ ${amount(out)} ${outToken}`],
                [`At the very least (${slip / 100}% slippage)`, `${amount(Number(minOut) / 10 ** outDecimals)} ${outToken}`],
                ["Price impact", impact === null ? "—" : pct(impact, 2)],
              ]}
              warn={impact !== null && impact >= 0.05 ? `This swap moves the price by ${pct(impact, 1)}: you get that much less than the price shown before it.` : undefined}
              note={<>The amount you receive is set when the swap lands, from the pool at that moment. If it would be less than the minimum, nothing is swapped.{quote === "SOL" ? " SOL is wrapped and unwrapped inside the swap; your wallet only ever holds SOL." : ""}</>}
              done={buy ? "Bought." : "Sold."}
              run={() => signAndSend((info) => swapTransaction(info.programs, new PublicKey(own), quote === "USDC" ? new PublicKey(info.usdcMint!) : null, amountIn, minOut, !buy, info.blockhash))} />
          )}
        </section>
      </div>
    </div>
  );
}
