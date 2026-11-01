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
  LOW_BALANCE_WARN_LAMPORTS, REGISTER_MARGIN_LAMPORTS, RUNNING_FLOOR_LAMPORTS, WORKING_CAP_LAMPORTS, WORKING_FLOOR_LAMPORTS, allRecords, keyFromText, keyToText, makeOperator, measuredFrom,
  cleanHost, recordsVerdict, windowsSteps, nameProblem, namesTaken, nextName, nextPort, ownerProblem, portsInUse, readRecord, removeRecord, runningMoney, sol, span, workingMoney,
} from "../daemons/src/operator";
import { endpointIsValid, errorCode, indexerUrl, isLocalUrl, nodeAddressFor, nodeAnswers } from "../daemons/src/chain";

describe("the operator kit: names, money, keys and what the machine keeps", () => {
  it("an operator's records belong to one chain: another chain's are set aside, never mixed in", () => {
    const practiceA = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", practiceB = "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY";
    const mainnet = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", devnet = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
    // Nothing kept yet, or the same chain as last time: carry on.
    assert.equal(recordsVerdict(null, practiceA, false), "keep");
    assert.equal(recordsVerdict(practiceA, practiceB, false), "keep", "nothing to set aside");
    assert.equal(recordsVerdict(practiceA, practiceA, true), "keep");
    assert.equal(recordsVerdict(mainnet, mainnet, true), "keep");
    // Noted as another chain's: set aside - a replaced practice chain, or a move to devnet.
    assert.equal(recordsVerdict(practiceA, practiceB, true), "set-aside");
    assert.equal(recordsVerdict(practiceA, devnet, true), "set-aside");
    assert.equal(recordsVerdict(devnet, mainnet, true), "set-aside");
    // Records from before chains were noted: a practice chain's may be an earlier one's
    // (set aside); on a public network they can only be that network's (kept).
    assert.equal(recordsVerdict(null, practiceA, true), "set-aside");
    assert.equal(recordsVerdict(null, mainnet, true), "keep");
    assert.equal(recordsVerdict(null, devnet, true), "keep");
  });

  it("the node's address, as the machine asking reaches it (14F)", async () => {
    const local = "http://127.0.0.1:8899";
    // The site and its node on one machine; a laptop asks the site at the tower's address.
    assert.equal(nodeAddressFor(local, "192.168.0.60:8780"), "http://192.168.0.60:8899");
    assert.equal(nodeAddressFor("http://localhost:8899", "tower.lan:8780"), "http://tower.lan:8899");
    // Asked on the machine itself: its own local address is right.
    assert.equal(nodeAddressFor(local, "127.0.0.1:8780"), local);
    assert.equal(nodeAddressFor(local, "localhost:8780"), local);
    assert.equal(nodeAddressFor(local, undefined), local);
    // A node that already has an address others reach (a provider's) is given as it is.
    assert.equal(nodeAddressFor("https://node.example.org/key123", "192.168.0.60:8780"), "https://node.example.org/key123");
    // A setting that names the node's address wins.
    assert.equal(nodeAddressFor(local, "192.168.0.60:8780", "http://10.0.0.5:8899"), "http://10.0.0.5:8899");
    // Nonsense where the asker's address should be changes nothing.
    assert.equal(nodeAddressFor(local, "not a host/../x"), local);
    // Nothing listening: said so, quickly, not waited on.
    const t = Date.now();
    assert.isFalse(await nodeAnswers("http://127.0.0.1:9", 2000));
    assert.isBelow(Date.now() - t, 3000);
  });

  it("an indexer inside WSL: the Windows commands that let keepers reach it (19E)", () => {
    // The usual case: this Linux has a private address of its own behind Windows.
    const nat = windowsSteps(8765, "172.28.112.5", "192.168.0.42").join("\n");
    assert.include(nat, "netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=8765 connectaddress=172.28.112.5 connectport=8765");
    assert.include(nat, 'New-NetFirewallRule -DisplayName "Ziran Protocol indexer 8765" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8765 -RemoteAddress LocalSubnet');
    assert.include(nat, "The address to give keepers is the Windows machine's: 192.168.0.42");
    assert.include(nat, "AS ADMINISTRATOR");
    assert.include(nat, "sudo ziran-operator windows", "what to do after a restart changes this Linux's address");
    assert.include(nat, "curl http://192.168.0.42:8765/health");
    assert.notInclude(nat, "HyperV");
    // Let in from the home network only - never from anywhere.
    assert.notInclude(nat, "RemoteAddress Any");
    // WSL sharing Windows' own address: nothing to pass on, only to let in.
    const mirrored = windowsSteps(8766, "192.168.0.42", "192.168.0.42").join("\n");
    assert.notInclude(mirrored, "portproxy");
    assert.include(mirrored, "-LocalPort 8766 -RemoteAddress LocalSubnet");
    assert.include(mirrored, "New-NetFirewallHyperVRule");
    assert.include(mirrored, "-LocalPorts 8766");
    // Windows' address couldn't be asked from here: the commands still come, and it says
    // which address to find and give.
    const unknown = windowsSteps(8765, "172.28.112.5", null).join("\n");
    assert.include(unknown, "connectaddress=172.28.112.5");
    assert.include(unknown, "ipconfig");
    assert.include(unknown, "not this Linux's");
  });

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

  it("an indexer's address for keepers: this machine's address with its port (13A, 14C)", () => {
    const keep = { url: process.env.ZIRAN_INDEXER_URL, host: process.env.ZIRAN_PUBLIC_HOST };
    try {
      delete process.env.ZIRAN_INDEXER_URL; delete process.env.ZIRAN_PUBLIC_HOST;
      // Nothing given: the machine's own local address - right only when the keepers share the machine.
      assert.equal(indexerUrl(8765), "http://127.0.0.1:8765");
      assert.isTrue(isLocalUrl(indexerUrl(8765)));
      process.env.ZIRAN_PUBLIC_HOST = "192.168.0.60";
      assert.equal(indexerUrl(8766), "http://192.168.0.60:8766");
      assert.isFalse(isLocalUrl(indexerUrl(8766)));
      process.env.ZIRAN_PUBLIC_HOST = "indexer.example.org";
      assert.equal(indexerUrl(8765), "http://indexer.example.org:8765");
      process.env.ZIRAN_PUBLIC_HOST = "2001:db8::7";
      assert.equal(indexerUrl(8765), "http://[2001:db8::7]:8765", "a bare IPv6 address is bracketed");
      // A whole address, for a machine behind a proxy: used as given.
      process.env.ZIRAN_INDEXER_URL = "https://ziran.example.org/indexer/";
      assert.equal(indexerUrl(8765), "https://ziran.example.org/indexer");
      for (const local of ["http://127.0.0.1:8765", "http://localhost:8765", "http://[::1]:8765", "http://127.9.9.9:1"]) assert.isTrue(isLocalUrl(local), local);
      for (const not of ["http://192.168.0.60:8765", "https://indexer.example.org", "http://127.example.org:1", "nonsense"]) assert.isFalse(isLocalUrl(not), not);
    } finally {
      for (const [k, v] of [["ZIRAN_INDEXER_URL", keep.url], ["ZIRAN_PUBLIC_HOST", keep.host]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    // The program's own rule, checked before a fee is spent on a refusal.
    for (const ok of ["", "http://192.168.0.60:8766", "https://indexer.example.org", `https://${"a".repeat(120)}`]) assert.isTrue(endpointIsValid(ok), ok);
    for (const bad of [`https://${"a".repeat(121)}`, "ftp://x", "http://", "https:///x", "http://a b", "http://a\nb", "indexer.example.org", "http://\u00e9"]) assert.isFalse(endpointIsValid(bad), bad);
  });

  it("the machine's address as typed: a name or an IP address, tidied (14C)", () => {
    assert.equal(cleanHost("192.168.0.60"), "192.168.0.60");
    assert.equal(cleanHost("  indexer.example.org "), "indexer.example.org");
    // What people paste: with http://, a port, a path - all dropped.
    assert.equal(cleanHost("http://192.168.0.60:8780/"), "192.168.0.60");
    assert.equal(cleanHost("https://indexer.example.org/facts"), "indexer.example.org");
    assert.equal(cleanHost("indexer.example.org:8765"), "indexer.example.org");
    assert.equal(cleanHost("2001:db8::7"), "[2001:db8::7]");
    assert.equal(cleanHost("[2001:db8::7]:8765"), "[2001:db8::7]");
    assert.equal(cleanHost("a/../b"), "a", "a path is dropped, whatever it holds");
    // Nothing a settings file or a command line could trip on.
    for (const bad of ["", "   ", "my machine", "a;rm -rf /", "$(reboot)", "a`b`", "-x", "x-", "é.example", "[nonsense]", "x".repeat(120)]) assert.isNull(cleanHost(bad), bad);
  });

  it("a failure's reason is shown, not \"[object Object]\" (13D)", () => {
    assert.equal(errorCode({ InstructionError: [0, { Custom: 6001 }] }), '{"InstructionError":[0,{"Custom":6001}]}');
    assert.equal(errorCode(new Error("Transaction was not confirmed in 30.00 seconds.")), "Transaction was not confirmed in 30.00 seconds.");
    assert.equal(errorCode({ error: { errorCode: { code: "TooFewKeepers" } } }), "TooFewKeepers");
    assert.equal(errorCode({ logs: ["Program log: AnchorError occurred. Error Code: NotOnDuty. Error Number: 6010."] }), "NotOnDuty");
    assert.notInclude(errorCode({}), "[object Object]");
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

  it("the low-balance warning sits well under the running money the site sends (22F)", () => {
    // An indexer funded as the site says keeps the floor after registering; a year of its
    // heartbeats (about 0.015 SOL) must not bring it to the warning.
    assert.isAtMost(LOW_BALANCE_WARN_LAMPORTS, RUNNING_FLOOR_LAMPORTS / 2);
    assert.isBelow(LOW_BALANCE_WARN_LAMPORTS, RUNNING_FLOOR_LAMPORTS - 0.00004 * 365 * 1e9);
    assert.isAbove(LOW_BALANCE_WARN_LAMPORTS, 0.005 * 1e9, "still well ahead of running dry");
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
    const costs = { ready: true, stretch: { pace: 10, facts: 450, chainSecs: 3240, windowSecs: 1080, wallets: 40 }, atThisSize: { keeper: { feesSol: 0.003 }, indexer: { feesSol: 0.00004 } } };
    // 450 attempts over 3 windows: 150 a window; 40 blessed wallets (74C).
    assert.deepEqual(measuredFrom(costs, "keeper"), { feesSolPerDay: 0.003, pace: 10, attemptsPerWindow: 150, wallets: 40 });
    assert.deepEqual(measuredFrom(costs, "indexer"), { feesSolPerDay: 0.00004, pace: 10, attemptsPerWindow: 150, wallets: 40 });
    assert.deepEqual(measuredFrom({ ready: true, stretch: { pace: 1, facts: 0, chainSecs: 0, windowSecs: 60, wallets: 0 }, atThisSize: null }, "keeper"), { feesSolPerDay: null, pace: 1, attemptsPerWindow: null, wallets: null });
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-operator-"));
    const old = process.env.ZIRAN_HOME;
    process.env.ZIRAN_HOME = home;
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
      if (old === undefined) delete process.env.ZIRAN_HOME; else process.env.ZIRAN_HOME = old;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
