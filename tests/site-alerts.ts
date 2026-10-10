// 27D: the site's alert history merges an alert about the protocol itself that several
// operators report, and keeps every operator's own alerts apart (daemons/src/sitealerts.ts).

import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { AlertRecord } from "../daemons/src/alerts";
import { SHARED_ALERT_SECS, alertTables, readAlerts, takeOperatorAlerts } from "../daemons/src/sitealerts";
import { Store } from "../daemons/src/store";

describe("site: one line for an alert several operators report (27D)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-alerts-"));
  const file = path.join(dir, "alerts.jsonl");
  const store = new Store(path.join(dir, "site.db"));
  alertTables(store);
  const T = 1_800_000_000;
  const al = (at: number, key: string, message = "m"): AlertRecord => ({ at, key, title: key, priority: "high", message });
  const lines = () => fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).length;

  it("five keepers reporting the short float within the hour: one line, naming all five", () => {
    for (const [i, k] of ["k1", "k2", "k3", "k4", "k5"].entries()) takeOperatorAlerts(store, file, `addr-${k}`, k, [al(T + i * 60, "float-short", `${i * 4} records`)]);
    assert.equal(lines(), 1);
    const [a] = readAlerts(store, file);
    assert.equal(a.from, "k1, k2, k3, k4, k5");
    assert.equal(a.reporters, 5);
    assert.equal(a.message, "0 records", "the first report's wording");
  });

  it("the same alert sent again with the next reading isn't counted twice", () => {
    takeOperatorAlerts(store, file, "addr-k2", "k2", [al(T + 60, "float-short")]);
    assert.equal(lines(), 1);
    assert.equal(readAlerts(store, file)[0].reporters, 5);
  });

  it("more than an hour after the first report, it is news again", () => {
    takeOperatorAlerts(store, file, "addr-k3", "k3", [al(T + SHARED_ALERT_SECS + 1, "float-short")]);
    assert.equal(lines(), 2);
    assert.equal(readAlerts(store, file)[0].from, "k3");
  });

  it("each stall, broken rule and pause is merged by its own key", () => {
    takeOperatorAlerts(store, file, "addr-k1", "k1", [al(T, "stall-close-7"), al(T, "stall-close-8"), al(T, "rule-3"), al(T, "pause-1")]);
    takeOperatorAlerts(store, file, "addr-k2", "k2", [al(T + 5, "stall-close-7"), al(T + 5, "rule-3"), al(T + 5, "pause-1")]);
    assert.equal(lines(), 6);
    const byKey = new Map(readAlerts(store, file).map((a) => [a.key, a]));
    assert.equal(byKey.get("stall-close-7").from, "k1, k2");
    assert.equal(byKey.get("stall-close-8").from, "k1");
    assert.equal(byKey.get("pause-1").reporters, 2);
  });

  it("an operator's own alerts - low balance, transactions not landing - stay one line each", () => {
    const before = lines();
    for (const k of ["k1", "k2", "k3"]) takeOperatorAlerts(store, file, `addr-${k}`, k, [al(T, "low-balance"), al(T, "not-landing")]);
    assert.equal(lines(), before + 6);
    assert.notProperty(readAlerts(store, file)[0], "reporters");
  });

  it("a mutant: merging every key would hide whose balance is low", () => {
    const own = ["low-balance", "not-landing", "landing-again", "node-limit", "no-indexers", "one-indexer", "strike", "slashed"];
    const { SHARED_ALERT } = require("../daemons/src/sitealerts");
    for (const k of own) assert.isFalse(SHARED_ALERT.test(k), k);
    for (const k of ["float-short", "too-few-keepers", "genesis-started", "stall-pairing", "rule-5", "pause-2"]) assert.isTrue(SHARED_ALERT.test(k), k);
  });
});
