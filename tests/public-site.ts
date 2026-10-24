// The results server on the internet (site and wallets, piece 2: 52A, 52D, 52E, 52I).
// The rules (daemons/src/publicsite.ts) on their own, then the real server answering real
// HTTP requests - one through "the tunnel" (Cloudflare's header) and one from home - with
// no chain behind it: every check here is decided before the chain is asked. The page's
// side (app/src/site.ts) is the code the browser runs.

import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { appModule } from "../daemons/src/appcode";
import {
  PUBLIC_HEADER, VISITOR_READS_PER_MIN, corsHeaders, homeOnly, originAllowed, preflight, publicRpc, redact, siteOrigins, visitorOf,
} from "../daemons/src/publicsite";

const SITE = "https://devnet.example.org";
const SECRET = "0123456789abcdef-secret";
const NODE = `http://127.0.0.1:9/?api-key=${SECRET}`; // nothing answers there

describe("site, piece 2: the rules for the internet (52A, 52D, 52E)", () => {
  it("a request through the tunnel is public and counted by the visitor's address; one without it is home", () => {
    assert.deepEqual(visitorOf({ [PUBLIC_HEADER]: "203.0.113.7" }, "127.0.0.1"), { public: true, address: "203.0.113.7" });
    assert.deepEqual(visitorOf({}, "192.168.0.20"), { public: false, address: "192.168.0.20" });
    assert.deepEqual(visitorOf({ [PUBLIC_HEADER]: "  " }, "127.0.0.1"), { public: false, address: "127.0.0.1" });
  });

  it("the owner's own views are home-only; the page's views and the operators' report route are not", () => {
    for (const p of ["/api/alerts", "/api/costs", "/api/report", "/api/site", "/api/download", "/api/practice-sol", "/download/ziran-operator.tar.gz", "/download/install.sh"]) assert.isTrue(homeOnly(p), p);
    for (const p of ["/api/state", "/api/history", "/api/app", "/api/chapters", "/api/wallet", "/api/wallets", "/api/practice", "/api/send", "/api/network", "/api/operator-plan", "/api/cost-reading", "/"]) assert.isFalse(homeOnly(p), p);
  });

  it("only secure page addresses can be listed (or this machine's, for testing)", () => {
    assert.deepEqual(siteOrigins(`${SITE}/, http://evil.example.org, nonsense, http://localhost:5173`), [SITE, "http://localhost:5173"]);
    assert.deepEqual(siteOrigins(undefined), []);
  });

  it("a listed page may read and send; any other page may not; software with no page may", () => {
    assert.isTrue(originAllowed(SITE, "tower:8781", [SITE]));
    assert.isTrue(originAllowed("http://tower:8781", "tower:8781", [SITE]), "the server's own page");
    assert.isFalse(originAllowed("https://evil.example.org", "tower:8781", [SITE]));
    assert.isTrue(originAllowed(undefined, "tower:8781", [SITE]), "an operator's report has no page");
    assert.deepEqual(corsHeaders(SITE, [SITE]), { "Access-Control-Allow-Origin": SITE, Vary: "Origin" });
    assert.deepEqual(corsHeaders("https://evil.example.org", [SITE]), {});
    assert.equal(preflight(SITE, [SITE]).code, 204);
    assert.equal(preflight("https://evil.example.org", [SITE]).code, 403);
  });

  it("text going out loses the node's address and any provider key", () => {
    const out = redact(`can't read the chain: request to ${NODE} failed; also https://x.helius-rpc.com/?api-key=abc123&x=1`, [NODE]);
    assert.notInclude(out, SECRET);
    assert.notInclude(out, "abc123");
    assert.include(out, "<node>");
    assert.include(out, "api-key=<hidden>&x=1");
  });

  it("a public asker is given only a node the owner chose to publish", () => {
    assert.isNull(publicRpc(undefined));
    assert.isNull(publicRpc(" "));
    assert.equal(publicRpc("https://api.devnet.solana.com"), "https://api.devnet.solana.com");
  });
});

describe("site, piece 2: the real server, public and home (52A, 52D, 52E)", function () {
  this.timeout(60_000);
  const saved = { ...process.env };
  let d: any;
  let base = "";
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-public-"));

  before(async () => {
    process.env.ZIRAN_HOME = home;
    process.env.ZIRAN_RPC = NODE;
    process.env.ZIRAN_SITE_ORIGINS = SITE;
    delete process.env.ZIRAN_PUBLIC_RPC;
    const { Dashboard } = await import("../daemons/src/dashboard");
    d = new Dashboard(0, "127.0.0.1");
    (d as any).serve();
    await new Promise((r) => (d as any).server.once("listening", r));
    base = `http://127.0.0.1:${(d as any).server.address().port}`;
  });
  after(() => {
    d?.stop();
    process.env = saved;
    fs.rmSync(home, { recursive: true, force: true });
  });

  const pub = (ip: string, extra: Record<string, string> = {}) => ({ [PUBLIC_HEADER]: ip, ...extra });

  it("the owner's views answer home and refuse the internet", async () => {
    for (const p of ["/api/alerts", "/api/report", "/api/download", "/download/install.sh"]) {
      const r = await fetch(base + p, { headers: pub("198.51.100.1") });
      assert.equal(r.status, 403, p);
      assert.include((await r.json()).error, "home network");
    }
    const homeAlerts = await fetch(`${base}/api/alerts`);
    assert.equal(homeAlerts.status, 200);
    const homeReport = await fetch(`${base}/api/report`);
    assert.equal(homeReport.status, 404, "no readout made yet - but not refused");
  });

  it("the listed page gets the headers to read; another page gets none", async () => {
    const ok = await fetch(`${base}/api/nothing`, { headers: pub("198.51.100.2", { Origin: SITE }) });
    assert.equal(ok.headers.get("access-control-allow-origin"), SITE);
    const no = await fetch(`${base}/api/nothing`, { headers: pub("198.51.100.2", { Origin: "https://evil.example.org" }) });
    assert.isNull(no.headers.get("access-control-allow-origin"));
    const pre = await fetch(`${base}/api/send`, { method: "OPTIONS", headers: { Origin: SITE, "Access-Control-Request-Method": "POST" } });
    assert.equal(pre.status, 204);
    assert.include(pre.headers.get("access-control-allow-headers") ?? "", "Content-Type");
    const preNo = await fetch(`${base}/api/send`, { method: "OPTIONS", headers: { Origin: "https://evil.example.org" } });
    assert.equal(preNo.status, 403);
  });

  it("a send from the listed page gets past the page check; one from another page doesn't", async () => {
    const body = JSON.stringify({ tx: "AAAA" });
    const other = await fetch(`${base}/api/send`, { method: "POST", body, headers: pub("198.51.100.3", { Origin: "https://evil.example.org", "Content-Type": "application/json" }) });
    assert.equal(other.status, 403);
    assert.include((await other.json()).error, "not from this page");
    const listed = await fetch(`${base}/api/send`, { method: "POST", body, headers: pub("198.51.100.3", { Origin: SITE, "Content-Type": "application/json" }) });
    // Past the page check; with no chain behind it, the route then refuses for its own reason.
    assert.notInclude((await listed.json()).error ?? "", "not from this page");
    assert.equal(listed.headers.get("access-control-allow-origin"), SITE);
  });

  it("one visitor is held to about two reads a second; another visitor, and home, are not", async () => {
    let refused = 0;
    for (let k = 0; k < VISITOR_READS_PER_MIN + 5; k++) {
      const r = await fetch(`${base}/api/nothing`, { headers: pub("198.51.100.4") });
      if (r.status === 429) refused++;
    }
    assert.equal(refused, 5);
    assert.equal((await fetch(`${base}/api/nothing`, { headers: pub("198.51.100.5") })).status, 404, "another visitor");
    for (let k = 0; k < VISITOR_READS_PER_MIN + 5; k++) assert.notEqual((await fetch(`${base}/api/nothing`)).status, 429, "home is not limited");
  });

  it("sends count apart from reads: 20 a minute for one visitor", async () => {
    const body = JSON.stringify({ tx: "AAAA" });
    const codes: number[] = [];
    for (let k = 0; k < 22; k++) {
      const r = await fetch(`${base}/api/send`, { method: "POST", body, headers: pub("198.51.100.6", { Origin: SITE, "Content-Type": "application/json" }) });
      codes.push(r.status);
    }
    assert.equal(codes.filter((c) => c === 429).length, 2, codes.join(","));
    assert.notEqual((await fetch(`${base}/api/nothing`, { headers: pub("198.51.100.6") })).status, 429, "reads still open");
  });

  it("the node's address and key never go out to the internet", async () => {
    // With no chain behind it, reading the state fails; the failure is what would carry the node's address.
    const r = await fetch(`${base}/api/state`, { headers: pub("198.51.100.7") });
    assert.notInclude(await r.text(), SECRET);
    // Home is told the node (the owner's own machines set up operators from it) - so the
    // key is really there to leak; the internet is told none.
    const h = await (await fetch(`${base}/api/network`)).json();
    assert.include(h.rpc, SECRET);
    const n = await fetch(`${base}/api/network`, { headers: pub("198.51.100.7") });
    const text = await n.text();
    assert.notInclude(text, SECRET);
    assert.isNull(JSON.parse(text).rpc, "no node at all, not a hidden one");
  });
});

describe("site, piece 2: the page's side (52A, 52I)", () => {
  const { apiUrl, insecurePage, noAnswer, withTimeout } = appModule("site");

  it("asks the results server at its own address when the page is hosted elsewhere", () => {
    assert.equal(apiUrl("", "/api/state"), "/api/state");
    assert.equal(apiUrl("https://api.devnet.example.org/", "/api/state"), "https://api.devnet.example.org/api/state");
    assert.equal(apiUrl("https://api.devnet.example.org", "api/state"), "https://api.devnet.example.org/api/state");
  });

  it("knows a page wallets won't talk to", () => {
    assert.isTrue(insecurePage("http:", "192.168.0.60"));
    assert.isTrue(insecurePage("http:", "ziran.tailnet.ts.net"));
    assert.isFalse(insecurePage("https:", "192.168.0.60"));
    assert.isFalse(insecurePage("http:", "localhost"));
    assert.isFalse(insecurePage("http:", "127.0.0.1"));
  });

  it("says so when a wallet doesn't answer, and passes on its own answer or refusal", async () => {
    const never = new Promise(() => { /* Phantom on a plain http page */ });
    try {
      await withTimeout(never, 50, noAnswer("Phantom"));
      assert.fail("should have stopped waiting");
    } catch (e: any) {
      assert.include(e.message, "Phantom didn't answer");
      assert.include(e.message, "https://");
    }
    assert.equal(await withTimeout(Promise.resolve(7), 50, "x"), 7);
    try {
      await withTimeout(Promise.reject(new Error("User rejected the request.")), 50, "x");
      assert.fail();
    } catch (e: any) {
      assert.equal(e.message, "User rejected the request.");
    }
  });
});
