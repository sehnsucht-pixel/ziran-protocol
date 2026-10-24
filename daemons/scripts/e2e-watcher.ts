// End-to-end check of the auto-pause watcher's signal path (step 5d).
//
// The real programs can't be made to break the watcher's rules (that's the point),
// so this scenario uses a TEST-ONLY daemon setting, ZIRAN_TEST_INJECT_VIOLATION_AT,
// which makes a keeper report a fake violation from a given time. Nothing on-chain is
// faked: each keeper still has to see it on two checks in a row, signal a pause with
// its own key, and the program still pauses only at 2/3 of active keepers.
//
//   1. local setup; 7 keeper daemons start; windows run normally;
//   2. keepers 1-4 are told to "see" a violation from ~40 s in: 4 of 7 is less than
//      2/3, so the protocol must NOT pause;
//   3. keeper-5 is restarted and told the same: 5 of 7 reaches 2/3 - the protocol must
//      pause;
//   4. it must stay paused (no automatic resume) for 60 s while the keepers keep
//      running, and the two keepers that saw nothing must report all clear;
//   5. (5e) a stand-in phone-alert receiver must have got one urgent "PAUSE
//      signalled" alert from each of the 5 signalling keepers, and nothing from the
//      other 2.
//   Writes $ZIRAN_HOME/e2e-watcher-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-watcher.sh

import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { chainClock, connect, errorCode, homeDir, loadKeypair, pdas } from "../src/chain";
import { launchKeepers, stopAll } from "./launch-keepers";
import { keeperNames, setup } from "./localnet-setup";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-watcher] ${s}`);

async function main() {
  // A stand-in for the ntfy phone-alert service (5e): records every alert the keepers send.
  const alerts: { title: string; priority: string; body: string }[] = [];
  const receiver = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      alerts.push({ title: String(req.headers["title"]), priority: String(req.headers["priority"]), body });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  process.env.ZIRAN_ALERT_URL = `http://127.0.0.1:${(receiver.address() as any).port}/e2e`; // inherited by the keepers
  await setup((s) => log(`setup: ${s}`));
  // (No indexer daemon runs in this scenario, so none records an address: keepers read nothing.)
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const cfg = () => p.mining.account.protocolConfig.fetch(a.config) as Promise<any>;
  const names = keeperNames();
  const failures: string[] = [];
  const started = Date.now();

  const { now } = await chainClock(conn);
  const injectAt = String(now + 40);
  log(`keepers 1-4 will "see" a fake violation from chain time ${injectAt}; keepers 5-7 see nothing`);
  const children = [
    ...launchKeepers(names.slice(0, 4), true, { ZIRAN_TEST_INJECT_VIOLATION_AT: injectAt }),
    ...launchKeepers(names.slice(4), true),
  ];
  try {
    // Wait until well after the injection: 4 of 7 signalled, but that's not 2/3.
    while ((await chainClock(conn)).now < Number(injectAt) + 30) await sleep(2000);
    let c = await cfg();
    if (c.paused) failures.push("paused with only 4 of 7 keepers signalling (needs 2/3)");
    const signalsBefore = c.pauseSignals;
    log(`4 of 7 keepers saw it: pause signals this round = ${signalsBefore}, paused = ${c.paused}`);
    if (signalsBefore !== 4) failures.push(`expected 4 pause signals, got ${signalsBefore}`);

    // keeper-5 now sees it too: 5 of 7 reaches 2/3.
    log("restarting keeper-5 so it sees the violation too (5 of 7 = 2/3)");
    await stopAll([children[4]]);
    children[4] = launchKeepers([names[4]], true, { ZIRAN_TEST_INJECT_VIOLATION_AT: injectAt })[0];
    const t0 = Date.now();
    while (!(c = await cfg()).paused && Date.now() - t0 < 90_000) await sleep(2000);
    if (!c.paused) failures.push("never paused after 5 of 7 keepers signalled");
    else log(`paused ${(Date.now() - t0) / 1000} s after keeper-5 restarted`);

    // No automatic resume: still paused a minute later, with every daemon running.
    await sleep(60_000);
    c = await cfg();
    if (!c.paused) failures.push("resumed on its own - resuming must be a human decision");
    children.forEach((ch, k) => {
      if (ch.exitCode !== null) failures.push(`${names[k]} exited`);
    });
    const status = names.map((n) => JSON.parse(fs.readFileSync(path.join(homeDir(), "status", `${n}.json`), "utf8")));
    status.slice(0, 5).forEach((st, k) => {
      if (st.ok) failures.push(`${names[k]} should be reporting the injected violation`);
    });
    status.slice(5).forEach((st, k) => {
      if (!st.ok) failures.push(`${names[5 + k]} reported a problem it shouldn't have: ${st.problems.join("; ")}`);
    });
    // Phone alerts (5e): an urgent pause alert from each signalling keeper, none from the rest.
    const pauseAlertsFrom = (n: string) => alerts.filter((x) => x.title === "Ziran Protocol: PAUSE signalled" && x.priority === "urgent" && x.body.startsWith(`[${n}]`)).length;
    names.slice(0, 5).forEach((n) => {
      if (pauseAlertsFrom(n) !== 1) failures.push(`${n} sent ${pauseAlertsFrom(n)} pause alerts, expected 1`);
    });
    names.slice(5).forEach((n) => {
      if (alerts.some((x) => x.body.startsWith(`[${n}]`))) failures.push(`${n} sent an alert, but it saw nothing wrong`);
    });
    log(`phone alerts received: ${alerts.length} (${alerts.filter((x) => x.title === "Ziran Protocol: PAUSE signalled").length} pause alerts)`);
    const report = {
      result: failures.length === 0 ? "PASS" : "FAIL",
      failures,
      minutes: Math.round((Date.now() - started) / 6000) / 10,
      paused: c.paused,
      status: status.map((s) => ({ keeper: s.keeper, ok: s.ok, problems: s.problems })),
      alerts: alerts.map((x) => `${x.priority} ${x.title}: ${x.body}`),
    };
    fs.writeFileSync(path.join(homeDir(), "e2e-watcher-report.json"), JSON.stringify(report, null, 2));
    log(`${report.result}${failures.length ? ": " + failures.join("; ") : ""}`);
    return failures.length === 0;
  } catch (e) {
    log(`FAIL: ${errorCode(e)}`);
    return false;
  } finally {
    await stopAll(children);
    receiver.close();
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
