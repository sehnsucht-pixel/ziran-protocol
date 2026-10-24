// 46G/46I: an operator's pay against its bills (daemons/src/pnl.ts), away from the chain:
// reading the payouts' log lines, the Helius plan a month of credits needs, and the sum.

import { assert } from "chai";
import { Keypair, PublicKey } from "@solana/web3.js";
import { HELIUS_PLANS, parsePayouts, payoutDayAddress, payoutUsd, planFor, pnl, solUsdFrom } from "../daemons/src/pnl";
import { timingFor } from "../daemons/src/timing";

const OP = Keypair.generate().publicKey.toBase58();
const line = (day: number, op: string, s: number, u: number, z: number, refund: number, paid = true) =>
  `Program log: Payout day ${day}: ${op} ${paid ? "paid" : "inactive, share kept in pool:"} [SOL, USDC, ZIRAN units] [${s}, ${u}, ${z}] + fee refund ${refund} lamports to its signing key`;

describe("operator pay against costs (46G)", () => {
  it("reads each payout from ziran-treasury's log line, and skips an inactive operator's", () => {
    const logs = [
      "Program 4FUX... invoke [1]",
      line(1234, OP, 2_000_000, 1_500_000, 3_000_000_000, 45_000),
      line(1234, OP, 9, 9, 9, 0, false),
      "Program 4FUX... success",
    ];
    assert.deepEqual(parsePayouts(logs), [{ day: 1234, operator: OP, sol: BigInt(2_000_000), usdc: BigInt(1_500_000), ziran: BigInt(3_000_000_000), refund: BigInt(45_000) }]);
    assert.deepEqual(parsePayouts(null), []);
    assert.deepEqual(parsePayouts(["Program log: Payout day 5 (role 0): set aside [1, 2, 3] [SOL, USDC, ZIRAN units]"]), [], "opening a day isn't a payout");
  });

  it("the log line is the one ziran-treasury writes (its format string, word for word)", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "programs", "ziran-treasury", "src", "lib.rs"), "utf8");
    assert.include(src, `msg!("Payout day {}: {} {} [SOL, USDC, ZIRAN units] {:?} + fee refund {} lamports to its signing key", day, authority, if active { "paid" } else { "inactive, share kept in pool:" }, shares, refund);`);
  });

  it("finds a payout day's record where ziran-treasury makes it", () => {
    const program = new PublicKey("6fSWMNx5js8J21BHLycRGEtTsazUAd7VvJn6YLXiVXWK");
    const d = Buffer.alloc(8);
    d.writeBigInt64LE(BigInt(20_000));
    const [expected] = PublicKey.findProgramAddressSync([Buffer.from("payout_day"), Buffer.from([1]), d], program);
    assert.equal(payoutDayAddress(program, 1, 20_000).toBase58(), expected.toBase58());
    assert.notEqual(payoutDayAddress(program, 0, 20_000).toBase58(), expected.toBase58());
  });

  it("the node bill is the smallest Helius plan that covers a month of credits (46I)", () => {
    assert.deepEqual(planFor(0), { name: "Free", usdPerMonth: 0, estimate: false });
    assert.deepEqual(planFor(1_000_000), { name: "Free", usdPerMonth: 0, estimate: false });
    assert.deepEqual(planFor(1_000_001), { name: "Developer", usdPerMonth: 49, estimate: false });
    assert.deepEqual(planFor(100_000_000), { name: "Business", usdPerMonth: 499, estimate: false });
    assert.deepEqual(planFor(150_000_000), { name: "Professional", usdPerMonth: 999, estimate: false });
    const big = planFor(400_000_000);
    assert.isTrue(big.estimate);
    assert.closeTo(big.usdPerMonth, 1998, 1e-9, "beyond the biggest plan: its price per credit");
    assert.equal(HELIUS_PLANS.length, 4);
  });

  it("pay in dollars: SOL (with a keeper's refund) at SOL's price, USDC at $1, ZIRAN at its price - or unknown without a price it needs", () => {
    const p = { sol: BigInt(1_000_000_000), usdc: BigInt(2_500_000), ziran: BigInt(10_000_000_000), refund: BigInt(500_000_000) };
    assert.closeTo(payoutUsd(p, { solUsd: 150, ziranUsd: 0.02 })!, 1.5 * 150 + 2.5 + 10 * 0.02, 1e-9);
    assert.isNull(payoutUsd(p, { solUsd: null, ziranUsd: 0.02 }));
    assert.isNull(payoutUsd(p, { solUsd: 150, ziranUsd: null }));
    assert.equal(payoutUsd({ sol: BigInt(0), usdc: BigInt(3_000_000), ziran: BigInt(0), refund: BigInt(0) }, { solUsd: null, ziranUsd: null }), 3, "only USDC: no price needed");
  });

  it("left over a day: pay less the plan's daily share and the fees", () => {
    // 5M credits a day = 150M a month -> Professional, $999 a month = $33.30 a day; 0.01 SOL of fees at $150 = $1.50.
    const x = pnl(40, 5_000_000, 0.01, 150);
    assert.equal(x.plan.name, "Professional");
    assert.equal(x.creditsPerMonth, 150_000_000);
    assert.closeTo(x.nodeUsd, 33.3, 1e-9);
    assert.closeTo(x.feesUsd!, 1.5, 1e-9);
    assert.closeTo(x.netUsd!, 40 - 33.3 - 1.5, 1e-9);
    // On the free plan only the fees count; unknown pay or price leaves the answer unknown.
    assert.closeTo(pnl(1, 20_000, 0.002, 100).netUsd!, 0.8, 1e-9);
    assert.isNull(pnl(null, 20_000, 0.002, 100).netUsd);
    assert.isNull(pnl(1, 20_000, 0.002, null).netUsd);
  });

  it("reads SOL's price from a Pyth price account as the dashboard always has", () => {
    const d = Buffer.alloc(134);
    d[40] = 1;
    d.writeBigInt64LE(BigInt(15_012_345_678), 73);
    d.writeInt32LE(-8, 89);
    assert.closeTo(solUsdFrom(d)!, 150.12345678, 1e-9);
    d[40] = 0;
    assert.isNull(solUsdFrom(d), "not a verified price");
    assert.isNull(solUsdFrom(null));
  });

  it("the keepers pay operators when the program's roll call ends, on every build (found building 46G: the 10x build waited a production day)", () => {
    assert.equal(timingFor(60).rollCallSecs, 12, "test build: ROLL_CALL_SECS 12");
    assert.equal(timingFor(3 * 3600 / 10).rollCallSecs, 8_640, "10x build: a day / 10");
    assert.equal(timingFor(3 * 3600).rollCallSecs, 86_400, "production: a day");
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "programs", "ziran-treasury", "src", "payouts.rs"), "utf8");
    assert.include(src, "pub const ROLL_CALL_SECS: i64 = 24 * 60 * 60;");
    assert.include(src, "pub const ROLL_CALL_SECS: i64 = 12;");
    assert.include(src, "pub const ROLL_CALL_SECS: i64 = 24 * 60 * 60 / 10;");
  });
});
