// Which way a keeper takes to turn the treasury's SOL into USDC (daemons/src/route.ts;
// decisions 13Q, 13R, 20F). Plain rules, no chain. The practice exchange itself is tested
// on a chain in tests/ziran-practice-exchange.ts, and a whole conversion through it in the
// end-to-end checks.

import { assert } from "chai";
import { chooseRoute } from "../daemons/src/route";

describe("a keeper's route for a treasury conversion", () => {
  const practice = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"; // some chain's first-block hash
  const mainnet = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", devnet = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
  const standIn = "StandInUsdc11111111111111111111111111111111", realUsdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  it("a practice chain, or devnet, with the exchange selling the treasury's USDC: through the exchange", () => {
    assert.deepEqual(chooseRoute({ genesisHash: practice, treasuryUsdc: standIn, exchangeUsdc: standIn }), { route: "practice-exchange" });
    assert.deepEqual(chooseRoute({ genesisHash: devnet, treasuryUsdc: standIn, exchangeUsdc: standIn }), { route: "practice-exchange" });
  });

  it("mainnet: never the practice exchange, whatever is deployed there - and it says Jupiter isn't built", () => {
    for (const exchangeUsdc of [null, standIn, realUsdc]) {
      const r: any = chooseRoute({ genesisHash: mainnet, treasuryUsdc: realUsdc, exchangeUsdc });
      assert.notProperty(r, "route");
      assert.match(r.none, /Jupiter/);
      assert.match(r.none, /isn't built yet/);
    }
  });

  it("no exchange on the chain, or one selling some other USDC: no route, and it says which", () => {
    const none: any = chooseRoute({ genesisHash: practice, treasuryUsdc: standIn, exchangeUsdc: null });
    assert.match(none.none, /no practice exchange/);
    const other: any = chooseRoute({ genesisHash: practice, treasuryUsdc: standIn, exchangeUsdc: realUsdc });
    assert.match(other.none, /different stand-in USDC/);
    assert.include(other.none, standIn);
  });
});
