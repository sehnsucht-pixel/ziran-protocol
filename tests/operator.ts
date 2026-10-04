// The operator kit's plain rules (daemons/src/operator.ts): names, ports, the owner's
// address, how much money to ask for, and what the machine keeps. No chain: the end-to-end
// check (daemons/scripts/e2e-operator.ts) runs a stranger's keeper and indexer from the
// download on a real one.

import { Keypair } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  REGISTER_MARGIN_LAMPORTS, RUNNING_FLOOR_LAMPORTS, WORKING_CAP_LAMPORTS, WORKING_FLOOR_LAMPORTS, allRecords, keyFromText, keyToText, makeOperator, measuredFrom,
  nameProblem, namesTaken, nextName, nextPort, ownerProblem, portsInUse, readRecord, removeRecord, runningMoney, sol, span, workingMoney,
} from "../daemons/src/operator";

describe("the operator kit: names, money, keys and what the machine keeps", () => {
  it("names: the next free one of the usual kind, and what a name may be", () => {
    assert.equal(nextName("keeper", []), "keeper-1", "a newcomer's machine starts at 1");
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

  it("the owner: a wallet address, and nothing else", () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    assert.isNull(ownerProblem(wallet));
    assert.match(ownerProblem(undefined)!, /--owner/);
    assert.match(ownerProblem("")!, /--owner/);
    // Not an address - and above all not a key: the 64 numbers of a key file are refused.
    for (const bad of ["nonsense", "0x1234", wallet.slice(0, 20), wallet + "1111111111111", `${wallet}; rm -rf /`, keyToText(Keypair.generate())]) assert.match(ownerProblem(bad)!, /isn't a wallet address/, bad.slice(0, 20));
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
    assert.isAbove(REGISTER_MARGIN_LAMPORTS, 5000, "room for the registration's own fee");
  });

  it("the site's measured costs, as the plan reads them", () => {
    assert.isNull(measuredFrom({ ready: false }, "keeper"));
    assert.isNull(measuredFrom(null, "keeper"));
    const costs = { ready: true, stretch: { pace: 10, facts: 450, chainSecs: 3240, windowSecs: 1080 }, atThisSize: { keeper: { feesSol: 0.003 }, indexer: { feesSol: 0.00004 } } };
    // 450 attempts over 3 windows: 150 a window.
    assert.deepEqual(measuredFrom(costs, "keeper"), { feesSolPerDay: 0.003, pace: 10, attemptsPerWindow: 150 });
    assert.deepEqual(measuredFrom(costs, "indexer"), { feesSolPerDay: 0.00004, pace: 10, attemptsPerWindow: 150 });
    assert.deepEqual(measuredFrom({ ready: true, stretch: { pace: 1, facts: 0, chainSecs: 0, windowSecs: 60 }, atThisSize: null }, "keeper"), { feesSolPerDay: null, pace: 1, attemptsPerWindow: null });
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

  it("making an operator: one key, the signing key; the owner is an address; nothing else is kept", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "tao-operator-"));
    const old = process.env.TAO_HOME;
    process.env.TAO_HOME = home;
    try {
      assert.deepEqual(namesTaken(), []);
      const owner = Keypair.generate();
      const keyOut = path.join(home, "elsewhere", "key.json");
      const record = makeOperator("indexer", "indexer-1", owner.publicKey.toBase58(), nextPort(portsInUse()), keyOut);
      assert.deepEqual({ ...record, signing: "" }, { role: "indexer", name: "indexer-1", signing: "", owner: owner.publicKey.toBase58(), port: 8765 });
      assert.deepEqual(readRecord("indexer-1"), record);
      // The signing key is written where it was told to (the command then locks it and
      // destroys this file), readable by its owner only - and it is the only key anywhere.
      assert.equal(keyFromText(fs.readFileSync(keyOut, "utf8"))!.publicKey.toBase58(), record.signing);
      assert.equal(fs.statSync(keyOut).mode & 0o777, 0o600);
      const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]));
      assert.sameMembers(files(home), [keyOut, path.join(home, "operators", "indexer-1.json")]);
      assert.notInclude(fs.readFileSync(path.join(home, "operators", "indexer-1.json"), "utf8"), "[", "no key in the record");
      // It never writes over a key that is there.
      assert.throws(() => makeOperator("indexer", "indexer-2", owner.publicKey.toBase58(), 8766, keyOut), /EEXIST/);
      assert.isNull(readRecord("indexer-2"));
      // The same name can't be made twice (that would orphan the first one's stake).
      assert.throws(() => makeOperator("indexer", "indexer-1", owner.publicKey.toBase58(), 8766, path.join(home, "k2.json")), /already in use/);
      // No owner, or something that isn't an address: nothing is made.
      assert.throws(() => makeOperator("keeper", "keeper-1", "nonsense", undefined, path.join(home, "k3.json")), /isn't a wallet address/);
      assert.isFalse(fs.existsSync(path.join(home, "k3.json")));
      assert.deepEqual(allRecords().map((r) => r.name), ["indexer-1"]);
      assert.deepEqual(portsInUse(), [8765]);
      assert.equal(nextPort(portsInUse()), 8766);
      assert.equal(nextName("indexer", namesTaken()), "indexer-2");
      // A key as a Solana key file holds it, and things that aren't one.
      const mixed = [...Keypair.generate().secretKey.slice(0, 32), ...Keypair.generate().secretKey.slice(32)];
      for (const bad of ["", "hello", "[1,2,3]", JSON.stringify(mixed), JSON.stringify(Array(64).fill(256)), JSON.stringify(Array(64).fill(1.5))]) assert.isNull(keyFromText(bad), bad.slice(0, 20));
      removeRecord("indexer-1");
      assert.deepEqual(allRecords(), []);
    } finally {
      if (old === undefined) delete process.env.TAO_HOME; else process.env.TAO_HOME = old;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
