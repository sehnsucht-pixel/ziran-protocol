// The operator kit's plain rules (daemons/src/operator.ts): names, ports, how much money to
// ask for, the withdrawal key as pasted, and the machine's lists. No chain: the end-to-end
// check (daemons/scripts/e2e-operator.ts) joins, works, leaves and withdraws on a real one.

import { Keypair } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  RUNNING_FLOOR_LAMPORTS, WORKING_CAP_LAMPORTS, WORKING_FLOOR_LAMPORTS, indexerUrl, keyFromPaste, keyToPaste, listIndexer, makeKeys, nameProblem, namesTaken,
  nextName, nextPort, noteNames, portsInUse, readRecord, runningMoney, sol, span, workingMoney,
} from "../daemons/src/operator";

describe("the operator kit: names, money, keys and lists", () => {
  it("names: the next free one of the usual kind, and what a name may be", () => {
    const seven = Array.from({ length: 7 }, (_, i) => `keeper-${i + 1}`);
    assert.equal(nextName("keeper", [...seven, "indexer-1"]), "keeper-8");
    assert.equal(nextName("indexer", [...seven, "indexer-1"]), "indexer-2");
    assert.equal(nextName("keeper", ["keeper-1", "keeper-3"]), "keeper-2", "a gap is filled");
    assert.isNull(nameProblem("keeper", "keeper-8", seven));
    assert.isNull(nameProblem("keeper", "keeper-north", seven));
    assert.match(nameProblem("keeper", "keeper-3", seven)!, /already in use/);
    assert.match(nameProblem("keeper", "indexer-2", seven)!, /starts with "keeper-"/);
    assert.match(nameProblem("indexer", "bob", [])!, /starts with "indexer-"/);
    // Nothing a service name or a file name could trip on.
    for (const bad of ["Keeper-8", "keeper 8", "keeper-8; rm -rf /", "../keeper-8", "keeper-8.json", "k", "", "8keeper", "keeper-" + "x".repeat(40)]) assert.isNotNull(nameProblem("keeper", bad, []), bad);
  });

  it("an indexer's port: the first free one from 8765", () => {
    assert.equal(nextPort([]), 8765);
    assert.equal(nextPort([8765]), 8766);
    assert.equal(nextPort([8765, 8766, 8768]), 8767);
  });

  it("running money: 30 days of measured fees at the chain's pace, never under 0.05 SOL", () => {
    assert.equal(runningMoney(null, 1), RUNNING_FLOOR_LAMPORTS, "nothing measured: the floor");
    assert.equal(runningMoney(0, 10), RUNNING_FLOOR_LAMPORTS);
    assert.equal(runningMoney(0.00004, 1), RUNNING_FLOOR_LAMPORTS, "an indexer's 8 heartbeats a day: the floor");
    // 0.003 SOL a production day, on production's clock: 0.09 SOL.
    assert.equal(runningMoney(0.003, 1), 90_000_000);
    // The same on the 10x chain, which spends ten production days' fees in a real day: 0.9 SOL.
    assert.equal(runningMoney(0.003, 10), 900_000_000);
    // Rounded up to a hundredth of a SOL: 0.0041 x 30 = 0.123 -> 0.13.
    assert.equal(runningMoney(0.0041, 1), 130_000_000);
  });

  it("a keeper's working money: two windows of record deposits, between 1 and 3 SOL", () => {
    const deposit = 2_366_400; // a mining record's deposit, about 0.0024 SOL
    assert.equal(workingMoney(null, deposit), WORKING_FLOOR_LAMPORTS, "nothing measured: the floor");
    assert.equal(workingMoney(20, deposit), WORKING_FLOOR_LAMPORTS, "a quiet chain: the floor");
    // 300 attempts a window: 2 x 300 x 0.0023664 = 1.41984 -> 1.42 SOL.
    assert.equal(workingMoney(300, deposit), 1_420_000_000);
    assert.equal(workingMoney(100_000, deposit), WORKING_CAP_LAMPORTS, "a very busy chain: the cap");
  });

  it("the withdrawal key as shown and pasted back: 64 numbers, and nothing else passes", () => {
    const k = Keypair.generate();
    const shown = keyToPaste(k);
    assert.equal(JSON.parse(shown).length, 64, "the form of a Solana key file");
    assert.equal(keyFromPaste(shown)!.publicKey.toBase58(), k.publicKey.toBase58());
    assert.equal(keyFromPaste(`  ${shown}\n`)!.publicKey.toBase58(), k.publicKey.toBase58(), "spaces around it don't matter");
    const mixed = [...Keypair.generate().secretKey.slice(0, 32), ...Keypair.generate().secretKey.slice(32)];
    for (const bad of ["", "hello", "[1,2,3]", k.publicKey.toBase58(), JSON.stringify(mixed), JSON.stringify(Array(64).fill(256)), JSON.stringify(Array(64).fill(1.5)), shown.slice(0, -5)]) assert.isNull(keyFromPaste(bad), bad.slice(0, 20));
  });

  it("amounts and lengths of time, in words", () => {
    assert.equal(sol(500_000_000), "0.5 SOL");
    assert.equal(sol(1_052_046_240), "1.05204624 SOL");
    assert.equal(sol(5000), "0.000005 SOL");
    assert.equal(sol(2_000_000_000), "2 SOL");
    assert.equal(span(5), "5 seconds");
    assert.equal(span(60 * 18), "18 minutes");
    assert.equal(span(60_480), "16 hours 48 minutes");
    assert.equal(span(7 * 86_400), "7 days");
    assert.equal(span(86_400 + 3 * 3600 + 120), "1 day 3 hours");
  });

  it("making the keys: the signing key is kept, the withdrawal key is not; the machine's lists", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "tao-operator-"));
    const old = process.env.TAO_HOME;
    process.env.TAO_HOME = home;
    try {
      fs.writeFileSync(path.join(home, "setup.json"), JSON.stringify({ keepers: [{ name: "keeper-1", signing: "a", cold: "b" }], indexer: { name: "indexer-1", signing: "c", cold: "d" } }));
      fs.writeFileSync(path.join(home, "indexers.json"), JSON.stringify([indexerUrl(8765)]));
      assert.sameMembers(namesTaken(home), ["keeper-1", "indexer-1"]);
      assert.deepEqual(portsInUse(home), [8765]);

      const { record, withdrawal } = makeKeys("indexer", "indexer-2", nextPort(portsInUse(home)));
      assert.deepEqual({ ...record, signing: "", withdraw: "" }, { role: "indexer", name: "indexer-2", signing: "", withdraw: "", state: "made", port: 8766 });
      assert.equal(record.withdraw, withdrawal.publicKey.toBase58());
      assert.deepEqual(readRecord("indexer-2"), record);
      // The signing key is on the machine, readable by its owner only; the withdrawal key
      // is in no file at all.
      const keyFile = path.join(home, "keys", "indexer-2.json");
      assert.equal(keyFromPaste(fs.readFileSync(keyFile, "utf8"))!.publicKey.toBase58(), record.signing);
      assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
      const everything = (dir: string): string => fs.readdirSync(dir, { withFileTypes: true }).map((f) => (f.isDirectory() ? everything(path.join(dir, f.name)) : fs.readFileSync(path.join(dir, f.name), "utf8"))).join("\n");
      assert.notInclude(everything(home), keyToPaste(withdrawal));
      assert.notInclude(everything(home), keyToPaste(withdrawal).slice(1, 40));
      // The same name can't be made twice (that would lose the first key's stake).
      assert.throws(() => makeKeys("indexer", "indexer-2"), /already made/);
      assert.sameMembers(namesTaken(home), ["keeper-1", "indexer-1", "indexer-2"]);

      // Its name joins the names the results page reads; its address the list keepers read.
      noteNames(home, record);
      noteNames(home, record); // twice changes nothing
      const setup = JSON.parse(fs.readFileSync(path.join(home, "setup.json"), "utf8"));
      assert.deepEqual(setup.indexers, [{ name: "indexer-2", signing: record.signing, cold: record.withdraw }]);
      assert.equal(setup.keepers.length, 1, "what was there stays");
      assert.equal(setup.indexer.name, "indexer-1");
      listIndexer(home, 8766, true);
      listIndexer(home, 8766, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "indexers.json"), "utf8")), [indexerUrl(8765), indexerUrl(8766)]);
      assert.equal(nextPort(portsInUse(home)), 8767);
      // Leaving takes it off the keepers' list again.
      listIndexer(home, 8766, false);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "indexers.json"), "utf8")), [indexerUrl(8765)]);
    } finally {
      if (old === undefined) delete process.env.TAO_HOME; else process.env.TAO_HOME = old;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
