// Trading volume in the results view (decisions FFFFFFFF/GGGGGGGG): worked out from the
// pools' fee totals, snapshot to snapshot, at the fee rate of the time. Pure arithmetic -
// no chain needed.

import { assert } from "chai";
import { tradingFrom } from "../daemons/src/dashboard";

const fee = (amount: bigint, bps: number) => (amount * BigInt(bps) + BigInt(9_999)) / BigInt(10_000); // the AMM rounds up
const SOL = BigInt(1_000_000_000);

/** A snapshot row as the results server stores it. */
function snap(at: number, feesQ: bigint, feesT: bigint, bps: number | null, extra: Partial<Record<string, any>> = {}) {
  return {
    at, sol_price: 0.0001, usdc_price: 0.015, sol_usd: 150,
    sol_fees_q: bps === null ? null : feesQ.toString(), sol_fees_t: bps === null ? null : feesT.toString(),
    usdc_fees_q: bps === null ? null : "0", usdc_fees_t: bps === null ? null : "0", fee_bps: bps, ...extra,
  };
}

describe("results view: trading volume from fee totals (FFFFFFFF/GGGGGGGG)", () => {
  it("recovers what traders put in, to within the fee's rounding, at a steady fee", () => {
    const buys = [SOL / BigInt(5), SOL / BigInt(3), SOL * BigInt(2)];
    const sells = [BigInt(123_456_789_012), BigInt(5_000_000_000)];
    let q = BigInt(0), t = BigInt(0);
    const rows = [snap(100, q, t, 30)];
    q += fee(buys[0], 30); rows.push(snap(110, q, t, 30));
    q += fee(buys[1], 30); t += fee(sells[0], 30); rows.push(snap(120, q, t, 30));
    q += fee(buys[2], 30); t += fee(sells[1], 30); rows.push(snap(130, q, t, 30));
    const tr = tradingFrom(rows, []);
    const wantQ = buys.reduce((x, y) => x + y, BigInt(0));
    const wantT = sells.reduce((x, y) => x + y, BigInt(0));
    const gotQ = BigInt(tr.totals.solPoolQuoteIn), gotT = BigInt(tr.totals.solPoolTaoIn);
    assert.isTrue(gotQ >= wantQ - BigInt(3) && gotQ - wantQ <= BigInt(334 * 3), `buys ${gotQ} vs ${wantQ}`);
    assert.isTrue(gotT >= wantT - BigInt(3) && gotT - wantT <= BigInt(334 * 2), `sells ${gotT} vs ${wantT}`);
    assert.equal(tr.totals.usdcPoolQuoteIn, "0");
  });

  it("uses each step's own fee rate when governance changes the fee", () => {
    // 1 SOL bought at 0.30%, then the fee goes to 0.35% and 1 SOL more is bought.
    let q = fee(SOL, 30);
    const rows = [snap(100, BigInt(0), BigInt(0), 30), snap(110, q, BigInt(0), 30)];
    q += fee(SOL, 35);
    rows.push(snap(120, q, BigInt(0), 35));
    const got = BigInt(tradingFrom(rows, []).totals.solPoolQuoteIn);
    assert.isTrue(got >= BigInt(2) * SOL - BigInt(2) && got <= BigInt(2) * SOL + BigInt(700), `${got}`);
    // Dividing everything by the newest rate instead would read about 1.857 SOL.
    const wrong = (q * BigInt(10_000)) / BigInt(35);
    assert.isTrue(BigInt(2) * SOL - wrong > SOL / BigInt(10));
  });

  it("splits volume by window at the snapshot taken as each window closed", () => {
    let q = BigInt(0);
    const rows = [snap(100, q, BigInt(0), 30)];
    q += fee(SOL, 30); rows.push(snap(150, q, BigInt(0), 30)); // window 0 closes at 150
    q += fee(SOL * BigInt(3), 30); rows.push(snap(200, q, BigInt(0), 30)); // window 1 closes at 200
    rows.push(snap(250, q, BigInt(0), 30)); // window 2: no trading
    const windows = [{ idx: 0, closed_at: 150 }, { idx: 1, closed_at: 200 }, { idx: 2, closed_at: 250 }];
    const w = tradingFrom(rows, windows).windows;
    assert.deepEqual(w.map((x) => x.idx), [0, 1, 2]);
    assert.closeTo(w[0].solIn, 1, 1e-6);
    assert.closeTo(w[1].solIn, 3, 1e-6);
    assert.equal(w[2].solIn, 0);
    assert.closeTo(w[1].usd!, 3 * 150, 1e-3); // SOL at $150
  });

  it("skips snapshots from before fee totals were recorded (older runs)", () => {
    const rows = [snap(90, BigInt(0), BigInt(0), null), snap(100, fee(SOL, 30), BigInt(0), 30), snap(110, fee(SOL, 30) * BigInt(2), BigInt(0), 30)];
    const tr = tradingFrom(rows, []);
    assert.equal(tr.since, 100);
    // The first recorded row counts everything charged before it, at its rate.
    const got = BigInt(tr.totals.solPoolQuoteIn);
    assert.isTrue(got >= BigInt(2) * SOL - BigInt(2) && got <= BigInt(2) * SOL + BigInt(700), `${got}`);
  });

  it("reports no dollar volume without a SOL price", () => {
    const rows = [snap(100, BigInt(0), BigInt(0), 30, { sol_usd: null }), snap(150, fee(SOL, 30), BigInt(0), 30, { sol_usd: null })];
    assert.isNull(tradingFrom(rows, [{ idx: 0, closed_at: 150 }]).windows[0].usd);
  });
});
