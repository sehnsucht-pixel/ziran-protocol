// Liquidity: the two pools, what adding or withdrawing would give at the pool's ratio right
// now, and the wallet's positions. On a practice chain the practice wallet adds and withdraws
// from here (step 6b-ii-c): against SOL the transaction wraps what it puts in and unwraps
// what it gets, so the wallet only ever holds SOL (ZZZZZZZZZ).

import { useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, Gate, signAndSend } from "../act";
import { useData } from "../data";
import { SIGNATURE_FEE, TOKEN_ACCOUNT_DEPOSIT, addLiquidityTransaction, maximumIn, minimumOut, removeLiquidityTransaction } from "../tx";
import { pool, poolValueUsd, ziranUsd } from "../derive";
import { amount, compact, pct, units, usd } from "../format";
import { depositOf, lpFor, toUnits, withdrawalOf } from "../math";
import { Icon, Loading, Row, Stat, Tabs, TokenDot } from "../ui";
import type { Pool } from "../api";

export default function Liquidity() {
  const { s, wallet, watched, isOwn, own } = useData();
  // Which of the two amounts was typed (AAAAAAAAAA): the other is worked out from the pool's ratio.
  const [typed, setTyped] = useState<"ziran" | "quote">("ziran");
  const [slip, setSlip] = useState(50); // hundredths of a percent (BBBBBBBBBB)
  // What the open confirmation sheet is about, fixed when it opens: the page behind it changes
  // the moment the action lands (a full withdrawal removes the position it was worked out from).
  const [asking, ask] = useState<null
    | { kind: "add"; lp: bigint; ziran: bigint; quote: bigint; maxZiran: bigint; maxQuote: bigint; opensLp: boolean; part: number }
    | { kind: "rem"; burn: bigint; ziran: bigint; quote: bigint; deposits: number; share: number }>(null);
  const [which, setWhich] = useState<"ZIRAN/SOL" | "ZIRAN/USDC">("ZIRAN/SOL");
  const [mode, setMode] = useState<"add" | "rem">("add");
  const [text, setText] = useState("1000");
  const [share, setShare] = useState(50);
  if (!s) return <Loading />;
  const p = pool(s, which);
  const quote = which === "ZIRAN/SOL" ? "SOL" : "USDC";
  const qd = which === "ZIRAN/SOL" ? 9 : 6;
  const price = ziranUsd(s);
  const [ziranR, quoteR, supply] = p ? [BigInt(p.ziranReserve), BigInt(p.quoteReserve), BigInt(p.lpSupply)] : [BigInt(0), BigInt(0), BigInt(0)];
  // Adding: the LP units the typed amount buys, and what both sides must then come with.
  const amountTyped = toUnits(text, typed === "ziran" ? 9 : qd);
  const lp = p?.open && amountTyped ? lpFor(amountTyped, typed === "ziran" ? ziranR : quoteR, supply) : null;
  const sides = lp ? depositOf(lp, ziranR, quoteR, supply) : null;
  const dep = lp && sides ? { lp, ...sides } : null;
  const maxZiran = dep ? maximumIn(dep.ziran, slip) : null, maxQuote = dep ? maximumIn(dep.quote, slip) : null;
  const pos = wallet?.lp.find((x) => x.pool === which);
  const dQ = TOKEN_ACCOUNT_DEPOSIT, fee = BigInt(SIGNATURE_FEE);
  const opensLp = !!wallet?.lpAccounts && !wallet.lpAccounts[which];
  // The SOL an add takes: its SOL side at most (ZIRAN/SOL), the deposit for the wrapped-SOL
  // account it opens and closes again, a deposit for the wallet's first LP account, the fee.
  const addNeeds = (quote === "SOL" ? (maxQuote ?? BigInt(0)) + BigInt(dQ) : BigInt(0)) + BigInt(opensLp ? dQ : 0) + fee;
  const addShort = wallet && maxZiran !== null && maxQuote !== null
    ? BigInt(wallet.ziran) < maxZiran ? "ZIRAN" : quote === "USDC" && BigInt(wallet.usdc) < maxQuote ? "USDC" : null : null;
  // Withdrawing: a share of the position's LP units, and what they give back.
  const burn = pos ? (share === 100 ? BigInt(pos.lp) : (BigInt(pos.lp) * BigInt(share)) / BigInt(100)) : null;
  const gets = burn ? withdrawalOf(burn, ziranR, quoteR, supply) : null;
  const opensQuote = quote === "USDC" && wallet?.hasUsdcAccount === false, opensZiran = wallet?.hasZiranAccount === false;
  const remNeeds = fee + BigInt(quote === "SOL" ? dQ : 0) + BigInt(opensQuote ? dQ : 0) + BigInt(opensZiran ? dQ : 0);
  const shown = (side: "ziran" | "quote") => typed === side ? text : dep ? String(Number(side === "ziran" ? dep.ziran : dep.quote) / 10 ** (side === "ziran" ? 9 : qd)) : "";
  const slipRow = (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <span className="small muted">Slippage</span>
      {[50, 100, 300].map((b) => <button key={b} className={b === slip ? "tok on" : "tok"} onClick={() => setSlip(b)} aria-pressed={b === slip}>{b / 100}%</button>)}
      <span className="small muted">refused if the pool moves further</span>
    </div>
  );
  const q = (v: bigint) => `${amount(Number(v) / 10 ** qd)} ${quote}`, t = (v: bigint) => `${amount(Number(v) / 1e9)} ZIRAN`;
  const card = (name: "ZIRAN/SOL" | "ZIRAN/USDC", pl: Pool | undefined) => {
    const qn = name === "ZIRAN/SOL" ? "SOL" : "USDC";
    return (
      <button className={name === which ? "pool on" : "pool"} onClick={() => setWhich(name)} aria-pressed={name === which}>
        <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="pair"><TokenDot t="ziran" /><TokenDot t={qn === "SOL" ? "sol" : "usdc"} />ZIRAN / {qn}</span>
          {pl?.open ? <span className="tag g"><Icon name="check" size={12} />Open</span> : <span className="tag"><Icon name="clock" size={12} />Not open yet</span>}
        </span>
        <span className="g3" style={{ gap: 12, gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          <Stat card={false} big={false} label="ZIRAN" value={pl ? compact(units(pl.ziranReserve, 9)) : "—"} />
          <Stat card={false} big={false} label={qn} value={pl ? compact(units(pl.quoteReserve, pl.quoteDecimals)) : "—"} />
          <Stat card={false} big={false} label="Value" value={usd(poolValueUsd(pl, s.solUsd))} />
        </span>
        <span className="small muted">Fee {(s.feeBps / 100).toFixed(2)}%{pl ? ` · fees so far ${amount(units(pl.feesQuote, pl.quoteDecimals))} ${qn} + ${amount(units(pl.feesZiran, 9))} ZIRAN` : ""}</span>
      </button>
    );
  };
  const back = gets ? { ziran: Number(gets.ziran) / 1e9, quote: Number(gets.quote) / 10 ** qd } : null;
  const valueOf = (x: { pool: string; ziran: string; quote: string; quoteDecimals: number }) => {
    const q = units(x.quote, x.quoteDecimals);
    return x.pool === "ZIRAN/USDC" ? 2 * q : s.solUsd === null ? null : 2 * q * s.solUsd;
  };
  const total = wallet?.lp.reduce((a, x) => a + (valueOf(x) ?? 0), 0) ?? 0;

  return (
    <div className="page">
      <div className="ph"><div><div className="eyebrow">Earn</div><h1>Liquidity</h1><p>Add to a pool at its current ratio and keep every fee your share earns.{s.build.speed === "devnet" ? " On devnet the USDC pool uses a stand-in USDC; use the SOL pool to test." : ""}</p></div></div>
      <div className="g2">{card("ZIRAN/SOL", pool(s, "ZIRAN/SOL"))}{card("ZIRAN/USDC", pool(s, "ZIRAN/USDC"))}</div>
      <div className="split">
        <section className="card hi col" style={{ gap: 14 }}>
          <div className="ch" style={{ marginBottom: 4 }}>
            <Tabs value={mode} onChange={setMode} items={[["add", "Add liquidity"], ["rem", "Remove liquidity"]]} />
            <span className="small muted">ZIRAN / {quote}</span>
          </div>
          {mode === "add" ? (
            <>
              <div className="field">
                <label htmlFor="a1">ZIRAN</label>
                <div className="fin"><input id="a1" value={shown("ziran")} placeholder="—" inputMode="decimal" onChange={(e) => { setTyped("ziran"); setText(e.target.value); }} /><span className="tok"><TokenDot t="ziran" />ZIRAN</span></div>
                <span className="small muted">{wallet ? `Balance ${amount(units(wallet.ziran, 9))} ZIRAN` : "Watch a wallet to see its balance"}</span>
              </div>
              <div className="field">
                <label htmlFor="a2">{quote}</label>
                <div className="fin"><input id="a2" value={shown("quote")} placeholder="—" inputMode="decimal" onChange={(e) => { setTyped("quote"); setText(e.target.value); }} /><span className="tok"><TokenDot t={quote === "SOL" ? "sol" : "usdc"} />{quote}</span></div>
                <span className="small muted">{p?.open ? `Type either amount; the other follows the pool's ratio${wallet ? ` · balance ${amount(units(quote === "SOL" ? wallet.sol : wallet.usdc, qd))} ${quote}` : ""}` : "This pool isn't open yet"}</span>
              </div>
              <div className="rows">
                <Row k="You receive">{dep ? `${amount(Number(dep.lp) / 1e9)} LP units` : "—"}</Row>
                <Row k="Your share of the pool">{dep && p ? pct(Number(dep.lp) / Number(BigInt(p.lpSupply) + dep.lp), 2) : "—"}</Row>
                <Row k="Worth">{dep && price !== null ? usd(2 * (Number(dep.ziran) / 1e9) * price) : "—"}</Row>
              </div>
              {slipRow}
              <Gate what="add liquidity" needs={dep ? addNeeds : undefined}>
                {!dep ? <button className="btn btn-d block lg" disabled>{p?.open ? "Enter an amount" : `The ZIRAN / ${quote} pool isn't open yet`}</button>
                  : addShort ? <button className="btn btn-d block lg" disabled>Not enough {addShort}</button>
                  : <button className="btn btn-p block lg" onClick={() => ask({ kind: "add", lp: dep.lp, ziran: dep.ziran, quote: dep.quote, maxZiran: maxZiran!, maxQuote: maxQuote!, opensLp, part: Number(dep.lp + BigInt(pos?.lp ?? "0")) / Number(supply + dep.lp) })}><Icon name="plus" size={16} />Add liquidity</button>}
              </Gate>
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
                <Row k="You get back">{back ? `≈ ${amount(back.ziran)} ZIRAN + ${amount(back.quote)} ${quote}` : watched ? (isOwn ? "You have no position in this pool" : "This wallet has no position in this pool") : "Choose a wallet to see its position"}</Row>
                <Row k="Fees">Already inside your share</Row>
              </div>
              {slipRow}
              <Gate what="withdraw" needs={gets ? remNeeds : undefined}>
                {!gets || !burn ? <button className="btn btn-d block lg" disabled>No position in this pool</button>
                  : <button className="btn btn-p block lg" onClick={() => ask({ kind: "rem", burn, ziran: gets.ziran, quote: gets.quote, deposits: (opensQuote ? dQ : 0) + (opensZiran ? dQ : 0), share })}><Icon name="drop" size={16} />Withdraw {share === 100 ? "everything" : `${share}%`}</button>}
              </Gate>
            </>
          )}
        </section>
        {asking?.kind === "add" && own && (
          <Confirm title={`Add liquidity to ZIRAN / ${quote}`} close={() => ask(null)}
            leaves={[
              [`ZIRAN (at most, with ${slip / 100}% slippage: ${t(asking.maxZiran)})`, `≈ ${t(asking.ziran)}`],
              [`${quote} (at most ${q(asking.maxQuote)})`, `≈ ${q(asking.quote)}`],
              ...(asking.opensLp ? [["Solana's deposit for your new pool-share account (refundable)", `${amount(dQ / 1e9)} SOL`] as [string, string]] : []),
              ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
            ]}
            arrives={[
              ["Pool shares (LP units)", amount(Number(asking.lp) / 1e9)],
              ["Your part of the pool after this", pct(asking.part, 2)],
            ]}
            note={<>You receive exactly these pool shares. What they cost in ZIRAN and {quote} is set when it lands, from the pool at that moment; anything not needed stays in your wallet. If it would cost more than the "at most" amounts, nothing is added.</>}
            done="Liquidity added."
            run={() => signAndSend((info) => addLiquidityTransaction(info.programs, new PublicKey(own), quote === "USDC" ? new PublicKey(info.usdcMint!) : null, asking.lp, asking.maxZiran, asking.maxQuote, info.blockhash))} />
        )}
        {asking?.kind === "rem" && own && (
          <Confirm title={`Withdraw from ZIRAN / ${quote}`} close={() => ask(null)}
            leaves={[
              [`${asking.share === 100 ? "All" : `${asking.share}%`} of your pool shares`, `${amount(Number(asking.burn) / 1e9)} LP units`],
              ...(asking.deposits ? [["Solana's deposit for a new token account (refundable)", `${amount(asking.deposits / 1e9)} SOL`] as [string, string]] : []),
              ["Network fee", `${(SIGNATURE_FEE / 1e9).toFixed(6)} SOL`],
            ]}
            arrives={[
              [`ZIRAN (at the very least ${t(minimumOut(asking.ziran, slip))})`, `≈ ${t(asking.ziran)}`],
              [`${quote} (at the very least ${q(minimumOut(asking.quote, slip))})`, `≈ ${q(asking.quote)}`],
            ]}
            note={<>The fees your share earned are inside these amounts. They are set when the withdrawal lands; if either would be less than its minimum, nothing is withdrawn.</>}
            done="Withdrawn."
            run={() => signAndSend((info) => removeLiquidityTransaction(info.programs, new PublicKey(own), quote === "USDC" ? new PublicKey(info.usdcMint!) : null, asking.burn, minimumOut(asking.ziran, slip), minimumOut(asking.quote, slip), info.blockhash))} />
        )}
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
        {!watched ? <p className="empty">Choose a wallet (top right) to see its positions.</p>
          : !wallet ? <p className="empty">Reading the wallet…</p>
          : wallet.lp.length === 0 ? <p className="empty">{isOwn ? "You have" : "This wallet has"} no liquidity in either pool.</p>
          : wallet.lp.map((x) => (
            <div className="pos" key={x.pool}>
              <span className="pair" style={{ fontSize: 15 }}><TokenDot t="ziran" /><TokenDot t={x.pool === "ZIRAN/SOL" ? "sol" : "usdc"} />{x.pool.replace("/", " / ")}</span>
              <Stat card={false} big={false} label="Value" value={usd(valueOf(x))} />
              <Stat card={false} big={false} label="Share" value={pct(Number(BigInt(x.lp)) / Number(BigInt(x.lpSupply)), 2)} />
              <Stat card={false} big={false} label="Holds" value={`${amount(units(x.ziran, 9))} ZIRAN + ${amount(units(x.quote, x.quoteDecimals))} ${x.pool.split("/")[1]}`} />
            </div>
          ))}
      </section>
    </div>
  );
}
