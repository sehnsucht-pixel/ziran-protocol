// The devnet shakedown's outside market (60C, 60D, 60F; 61A-61H): see daemons/src/market.ts.
//
//   daemons/scripts/market.ts setup        [--home <folder>]   the test tokens, their pools, the activity wallets
//   daemons/scripts/market.ts run          [--home <folder>]   the activity bot (the ziran-market service)
//   daemons/scripts/market.ts ziran-pool   [--home <folder>]   the outside ZIRAN/SOL pool, at the protocol pool's price
//   daemons/scripts/market.ts status       [--home <folder>]
//   daemons/scripts/market.ts address      [--home <folder>]   the market wallet's address (to fund it)
//   daemons/scripts/market.ts arb-fund     [--home <folder>]   the arbitrage wallet brought up to 5 SOL (62D)
//   daemons/scripts/market.ts arb          [--home <folder>]   the arbitrage daemon (the ziran-arb service, 62A-62H)
//
// --home is where its keys and records live (ZIRAN_HOME/market); on the tower
// /var/lib/ziran/devnet-market. The node is ZIRAN_RPC (on the tower, the devnet site's).

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const home = arg("home");
if (home) process.env.ZIRAN_HOME = home;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Market, NeedsFunding } = require("../src/market") as typeof import("../src/market");

const PASS_MS = Number(process.env.ZIRAN_MARKET_PASS_MS ?? 30_000);

async function main() {
  const cmd = process.argv[2];
  const m = new Market();
  switch (cmd) {
    case "address":
      console.log(m.market.publicKey.toBase58());
      return;
    case "setup":
      for (const line of await m.setup()) console.log(line);
      return;
    case "ziran-pool":
      console.log(await m.ziranPool());
      return;
    case "arb-fund":
      console.log(await m.fundArb());
      return;
    case "arb": {
      const net = await m.checkNetwork();
      const arb = m.arbitrage();
      const { ARB_PASS_MS } = require("../src/arb") as typeof import("../src/arb");
      const every = Number(process.env.ZIRAN_ARB_PASS_MS ?? ARB_PASS_MS);
      console.log(`${new Date().toISOString()} arbitrage running on ${net.network}: wallet ${arb.wallet.publicKey.toBase58()}, a look every ${every / 1000} seconds`);
      let stopping = false;
      process.on("SIGTERM", () => { stopping = true; });
      process.on("SIGINT", () => { stopping = true; });
      while (!stopping) {
        await arb.pass().catch((e) => console.log(`${new Date().toISOString()} [arb] pass failed: ${e?.message ?? e}`));
        for (let t = 0; t < every && !stopping; t += 1000) await new Promise((r) => setTimeout(r, 1000));
      }
      console.log(`${new Date().toISOString()} [arb] stopped`);
      return;
    }
    case "status":
      for (const line of await m.status()) console.log(line);
      return;
    case "run": {
      const net = await m.checkNetwork();
      if (!m.state.raydium.tier) throw new Error("run setup first");
      console.log(`${new Date().toISOString()} the outside market's activity bot is running on ${net.network}: ${m.wallets.length} wallets, a swap each about every 20 minutes`);
      let stopping = false;
      process.on("SIGTERM", () => { stopping = true; });
      process.on("SIGINT", () => { stopping = true; });
      while (!stopping) {
        await m.pass().catch((e) => console.log(`${new Date().toISOString()} pass failed: ${e?.message ?? e}`));
        for (let t = 0; t < PASS_MS && !stopping; t += 1000) await new Promise((r) => setTimeout(r, 1000));
      }
      console.log(`${new Date().toISOString()} stopped`);
      return;
    }
    default:
      console.log("usage: daemons/scripts/market.ts setup | run | ziran-pool | status | address | arb-fund | arb [--home <folder>]");
      process.exitCode = 1;
  }
}

main().catch((e) => {
  if (e instanceof NeedsFunding) {
    console.log(e.message);
    process.exitCode = 3;
    return;
  }
  console.error(`STOPPED: ${e?.message ?? e}`);
  process.exitCode = 1;
});
