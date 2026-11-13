// 136E: the site counts its own calls to the node, by kind, as they go out.
import { assert } from "chai";
import { Connection, Keypair } from "@solana/web3.js";
import { callCounts, callSummary, countBody, countingFetch, resetCalls, type CallCounts } from "../app/src/callcount";

const fresh = (): CallCounts => ({ since: 0, total: 0, byMethod: new Map(), byAccount: new Map() });

describe("this page's calls, counted (136E)", () => {
  it("a call, a batch of calls, and something that isn't a call", () => {
    const c = fresh();
    assert.equal(countBody(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }), c), 1);
    assert.equal(countBody(JSON.stringify([{ method: "getAccountInfo" }, { method: "getAccountInfo" }, { method: "getSlot" }]), c), 3);
    assert.equal(countBody("not json", c), 0);
    assert.equal(countBody(undefined, c), 0);
    assert.equal(c.total, 4);
    assert.deepEqual([...c.byMethod], [["getSlot", 2], ["getAccountInfo", 2]]);
  });

  it("per minute and an hour at that rate, busiest kinds first", () => {
    const c: CallCounts = { since: 0, total: 30, byMethod: new Map([["getSlot", 10], ["sendTransaction", 20]]), byAccount: new Map() };
    const s = callSummary(c, 10 * 60_000);
    assert.equal(s.perMinute, 3);
    assert.equal(s.perHour, 180);
    assert.deepEqual(s.kinds.map((k) => k.method), ["sendTransaction", "getSlot"]);
    assert.equal(s.kinds[0].perMinute, 2);
  });

  it("counts what web3.js really sends, then passes it on unchanged", async () => {
    resetCalls(0);
    const seen: string[] = [];
    const fake = (async (_url: any, init?: any) => {
      seen.push(init?.body);
      const req = JSON.parse(init.body);
      const result = req.method === "getSlot" ? 123 : req.method === "getBalance" ? { context: { slot: 1 }, value: 5 } : null;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const conn = new Connection("http://127.0.0.1:1", { commitment: "confirmed", fetch: countingFetch(fake) });
    assert.equal(await conn.getSlot(), 123);
    assert.equal(await conn.getBalance(Keypair.generate().publicKey), 5);
    assert.lengthOf(seen, 2, "both went on to the node");
    const c = callCounts();
    assert.equal(c.total, 2);
    assert.equal(c.byMethod.get("getSlot"), 1);
    assert.equal(c.byMethod.get("getBalance"), 1);
  });

  it("Reset starts the count over", () => {
    countBody(JSON.stringify({ method: "getSlot" }));
    assert.isAbove(callCounts().total, 0);
    resetCalls(1_000);
    assert.equal(callCounts().total, 0);
    assert.equal(callCounts().since, 1_000);
  });
});
