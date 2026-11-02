// Is operating worth it? (46G/46I/46J; on the Keepers page too since 52H.) Pay from the
// chain against the bills an operator's own measured costs come to.

import type { OperatorPnl, RolePnl } from "../api";
import { ago, compact } from "../format";

/** 46G/46I/46J: is operating worth it? Pay (the last week's payout days, per operator)
 *  against the bills at this run's size: the node plan its credits need, and its fees. */
export function OperatorPnlTable({ p, publicView = false }: { p: OperatorPnl; publicView?: boolean }) {
  const usd = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${x < 0 ? "-" : ""}$${Math.abs(x).toFixed(Math.abs(x) < 10 ? 2 : 0)}`);
  const paidIn = (r: RolePnl) => [r.sol > 0 ? `${r.sol.toFixed(4)} SOL` : "", r.usdc > 0 ? `${r.usdc.toFixed(2)} USDC` : "", r.ziran > 0 ? `${compact(r.ziran)} ZIRAN` : ""].filter(Boolean).join(" + ") || "nothing";
  const rows = (["keeper", "indexer"] as const).map((k) => [k, p[k]] as const);
  return (
    <div style={{ marginTop: 12 }}>
      <h4 className="small">Is operating worth it? <span className="muted">· one operator, a day, at this run's size</span></h4>
      <div className="table-scroll">
        <table>
          <thead><tr><th>Role</th><th className="num">Paid a day</th><th className="num">in dollars</th><th>Node plan its credits need</th><th className="num">plan a day</th><th className="num">fees a day</th><th className="num">Left over a day</th><th className="num">a month</th></tr></thead>
          <tbody>
            {rows.map(([k, r]) => (
              <tr key={k}>
                <td>{k === "keeper" ? "A keeper" : "An indexer"}</td>
                <td className="num">{r.operatorDays ? paidIn(r) : "not paid yet"}</td>
                <td className="num">{usd(r.payUsd)}</td>
                <td>{r.plan ? `${r.plan.name} ($${Math.round(r.plan.usdPerMonth).toLocaleString()} a month${r.plan.estimate ? ", estimated" : ""}) for ${compact(r.creditsPerMonth ?? 0)} credits` : "—"}</td>
                <td className="num">{usd(r.nodeUsd)}</td>
                <td className="num">{usd(r.feesUsd)}</td>
                <td className="num"><strong>{usd(r.netUsd)}</strong></td>
                <td className="num">{usd(r.netUsd === null ? null : r.netUsd * 30)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.operators.length > 0 && (
        <p className="muted small" style={{ marginTop: 8 }}>
          Each operator's average pay a day: {p.operators.filter((o) => o.days > 0).map((o) => `${o.name ?? o.address.slice(0, 8)} (${o.role}) ${usd(o.payUsd)} over ${o.days} day${o.days === 1 ? "" : "s"}`).join(", ")}.
          {/* 75C: when each was last paid, and any whose pay has stopped or will (stake short). */}
          {" "}Last paid: {p.operators.map((o) => `${o.name ?? o.address.slice(0, 8)} ${o.lastPaidAgo === null || o.lastPaidAgo === undefined ? "never" : `for the day that ended ${ago(o.lastPaidAgo)}`}${o.payStopped ? " - PAY STOPPED: stake short" : o.stakeShort ? " - stake short: pay stops unless topped up" : ""}`).join(", ")}.
        </p>
      )}
      <p className="muted small" style={{ marginTop: 8 }}>
        Pay is what the chain paid each operator over its last {p.days} payout days that paid anyone (a keeper's includes its fee refund), in dollars at the prices when it was paid: SOL at Pyth's price, USDC at $1, ZIRAN at its ZIRAN/SOL price.
        {publicView
          ? "The bills are measured from the operators that report their costs to this site (their software sends its counters, signed, once a minute): the smallest Helius plan that covers a month of an operator's credits, and its transaction fees."
          : "The bills are the first row of the table above - this run's size at production's pace: the smallest Helius plan that covers a month of its credits, and its transaction fees."}
        Deposits for records it opens aren't counted: each comes back when its record closes. A payout day is a protocol day, so on a faster build the pay is per protocol day too.
      </p>
    </div>
  );
}
