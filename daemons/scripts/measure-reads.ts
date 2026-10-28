// Measures where the daemons' node lookups go (64A-64G): runs 3 keepers and an indexer on a
// local chain that `start-localnet.sh` and `localnet-setup.ts` (ZIRAN_KEEPERS=3) prepared, and
// every few minutes prints each one's lookups since the last reading, by loop and kind (the
// meter's `byLoop`), with the chain's window number - so a build's pacing can be read off in
// lookups per window. A tool for the developer, not a check: it runs until stopped.
//
//   ZIRAN_DEPLOY_DIR=target/sim-deploy daemons/scripts/start-localnet.sh
//   ZIRAN_KEEPERS=3 npx ts-node daemons/scripts/localnet-setup.ts
//   ZIRAN_KEEPERS=3 npx ts-node daemons/scripts/measure-reads.ts [minutes between readings, default 10]
//
// The 10x build's Genesis countdown is 2.4 hours before the first window. The daemons can be
// stopped and this run again on the same chain (with other code, say) - nothing is wiped.

import * as fs from "fs";
import * as path from "path";
import { chainClock, connect, loadKeypair, pdas } from "../src/chain";
import { costsDir } from "../src/meter";
import { INDEXER_NAME, keeperNames } from "./localnet-setup";
import { launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import * as os from "os";

type Counts = Record<string, Record<string, number>>;
const every = Number(process.argv[2] ?? 10) * 60_000;

function read(name: string): Counts {
  try { return JSON.parse(fs.readFileSync(path.join(costsDir(), `${name}.json`), "utf8")).byLoop ?? {}; } catch { return {}; }
}
function minus(a: Counts, b: Counts): Counts {
  const out: Counts = {};
  for (const [loop, kinds] of Object.entries(a)) for (const [k, n] of Object.entries(kinds)) {
    const d = n - (b[loop]?.[k] ?? 0);
    if (d) (out[loop] ??= {})[k] = d;
  }
  return out;
}
const total = (c: Counts) => Object.values(c).reduce((t, k) => t + Object.values(k).reduce((x, y) => x + y, 0), 0);

async function main() {
  const { conn, programs } = connect(loadKeypair(path.join(os.homedir(), ".config", "solana", "id.json")));
  const a = pdas(programs);
  const names = [...keeperNames(), INDEXER_NAME];
  const children = [...launchKeepers(keeperNames(), true), launchIndexer(INDEXER_NAME, 8765, true)];
  const stop = () => { void stopAll(children).then(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let last = Object.fromEntries(names.map((n) => [n, read(n)]));
  let lastAt = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, every));
    const cfg: any = await programs.mining.account.protocolConfig.fetch(a.config);
    const { now } = await chainClock(conn);
    const mins = (Date.now() - lastAt) / 60_000;
    console.log(`\n=== ${new Date().toISOString()}  chain ${now}  phase ${Object.keys(cfg.phase)[0]}  next window ${cfg.nextWindowIndex}  open ${cfg.windowOpen}  (${mins.toFixed(1)} min)`);
    for (const n of names) {
      const cur = read(n);
      const d = minus(cur, last[n]);
      console.log(`  ${n}: ${total(d)} lookups (${(total(d) / mins).toFixed(1)}/min)`);
      for (const [loop, kinds] of Object.entries(d).sort((x, y) => total({ y: y[1] }) - total({ x: x[1] }))) {
        console.log(`    ${loop.padEnd(10)} ${String(total({ l: kinds })).padStart(6)}  ${Object.entries(kinds).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(", ")}`);
      }
      last[n] = cur;
    }
    lastAt = Date.now();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
