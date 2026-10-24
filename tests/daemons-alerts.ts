// Step 5e: phone alerts (daemons/src/alerts.ts) and where a daemon's signing key comes
// from (daemons/src/chain.ts signingKey). Uses a stand-in alert receiver on this
// machine - nothing leaves it.

import { Keypair } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { ALERT_REPEAT_SECS, Alerter } from "../daemons/src/alerts";
import { signingKey } from "../daemons/src/chain";

describe("daemons: phone alerts and signing keys (5e)", () => {
  const got: { title: string; priority: string; body: string }[] = [];
  let server: http.Server;
  let url = "";
  before(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push({ title: String(req.headers["title"]), priority: String(req.headers["priority"]), body });
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as any).port}/test-channel`;
  });
  after(() => server.close());

  it("sends title, priority and message; the same alert at most once per 10 minutes", async () => {
    let t = 1_000;
    const logs: string[] = [];
    const a = new Alerter("keeper-3", (m) => logs.push(m), url, () => t, null);
    assert.isTrue(await a.send("pause-1", "PAUSE signalled", "rule 4", "urgent"));
    assert.deepEqual(got[0], { title: "Ziran Protocol: PAUSE signalled", priority: "urgent", body: "[keeper-3] rule 4" });
    t += ALERT_REPEAT_SECS - 1;
    assert.isFalse(await a.send("pause-1", "PAUSE signalled", "rule 4", "urgent"), "repeat within 10 minutes is held back");
    assert.isTrue(await a.send("low-balance", "low balance", "0.01 SOL"), "a different alert still goes out");
    t += 1;
    assert.isTrue(await a.send("pause-1", "PAUSE signalled", "rule 4", "urgent"), "after 10 minutes it goes out again");
    assert.equal(got.length, 3);
    assert.deepEqual(logs, []);
  });

  it("is off without a channel, and a failed send is only logged, never thrown", async () => {
    const before = got.length;
    assert.isFalse(new Alerter("k", () => {}, undefined, undefined, null).enabled);
    assert.isFalse(await new Alerter("k", () => {}, undefined, undefined, null).send("x", "t", "m"));
    const logs: string[] = [];
    // Nothing listens on port 9 (discard) here: the send fails fast.
    assert.isFalse(await new Alerter("k", (m) => logs.push(m), "http://127.0.0.1:9/x", undefined, null).send("x", "t", "m"));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /alert not delivered/);
    assert.equal(got.length, before);
  });

  it("keeps a history of every alert that goes out (6a) - even with phone alerts off", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-alerts-"));
    const file = path.join(dir, "alerts.jsonl");
    let t = 5_000;
    const a = new Alerter("keeper-2", () => {}, undefined, () => t, file);
    await a.send("rule-4", "impossible state", "rule 4: window 7 minted too much", "high");
    await a.send("rule-4", "impossible state", "held back: same alert within 10 minutes", "high");
    t += ALERT_REPEAT_SECS;
    await a.send("low-balance", "low balance", "0.01 SOL");
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines, [
      { at: 5000, from: "keeper-2", key: "rule-4", title: "impossible state", priority: "high", message: "rule 4: window 7 minted too much" },
      { at: 5600, from: "keeper-2", key: "low-balance", title: "low balance", priority: "default", message: "0.01 SOL" },
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a daemon's signing key: the systemd credential when running as a service, else the key file", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-keys-"));
    const creds = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-creds-"));
    const fileKey = Keypair.generate();
    const credKey = Keypair.generate();
    fs.mkdirSync(path.join(home, "keys"));
    fs.writeFileSync(path.join(home, "keys", "keeper-9.json"), JSON.stringify(Array.from(fileKey.secretKey)));
    fs.writeFileSync(path.join(creds, "keeper-9"), JSON.stringify(Array.from(credKey.secretKey)));
    const saved = { home: process.env.ZIRAN_HOME, creds: process.env.CREDENTIALS_DIRECTORY };
    try {
      process.env.ZIRAN_HOME = home;
      delete process.env.CREDENTIALS_DIRECTORY;
      assert.isTrue(signingKey("keeper-9").publicKey.equals(fileKey.publicKey));
      process.env.CREDENTIALS_DIRECTORY = creds;
      assert.isTrue(signingKey("keeper-9").publicKey.equals(credKey.publicKey));
      // As a service, a missing credential is an error - never a silent fall back to a file.
      assert.throws(() => signingKey("keeper-8"), /no credential named "keeper-8"/);
    } finally {
      if (saved.home === undefined) delete process.env.ZIRAN_HOME; else process.env.ZIRAN_HOME = saved.home;
      if (saved.creds === undefined) delete process.env.CREDENTIALS_DIRECTORY; else process.env.CREDENTIALS_DIRECTORY = saved.creds;
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(creds, { recursive: true, force: true });
    }
  });
});
