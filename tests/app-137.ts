// 137A-137C: the call counter names the accounts behind single reads and counts the NFT
// lookup; the Health card's full check reads what may have changed, not everything every minute.
import { assert } from "chai";
import { Connection, PublicKey } from "@solana/web3.js";
import { accountName, callCounts, callSummary, countBody, countingFetch, learnFrom, resetCalls, setAccountNames, type CallCounts } from "../app/src/callcount";
import { HEALTH_SCAN_MS, fullHealth, newHealthCache } from "../client/src/health";

const PROGRAM = "71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW";
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");
const DRAW = [249, 216, 8, 178, 230, 90, 230, 184];
const names = () => setAccountNames({
  fixed: new Map([["Almanac111", "the almanac"]]),
  kinds: new Map([[DRAW.map((x) => x.toString(16).padStart(2, "0")).join(""), "a draw record"]]),
  owners: new Map([["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "a token account"], ["11111111111111111111111111111111", "a wallet"]]),
  program: PROGRAM,
});

describe("single reads named by the account they read (137A)", () => {
  it("counts each getAccountInfo by its account; other calls by kind only", () => {
    const c: CallCounts = { since: 0, total: 0, byMethod: new Map(), byAccount: new Map() };
    countBody(JSON.stringify({ method: "getAccountInfo", params: ["A", { encoding: "base64" }] }), c);
    countBody(JSON.stringify([{ method: "getAccountInfo", params: ["A"] }, { method: "getAccountInfo", params: ["B"] }, { method: "getMultipleAccounts", params: [["A", "B"]] }]), c);
    assert.deepEqual([...c.byAccount], [["A", 2], ["B", 1]]);
    assert.equal(c.byMethod.get("getMultipleAccounts"), 1);
  });

  it("learns what an account is from the chain's answer: ours by its first 8 bytes, others by owner", () => {
    names();
    learnFrom("Draw1", { owner: PROGRAM, data: [b64([...DRAW, 1, 2, 3]), "base64"] });
    learnFrom("Tok1", { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: ["", "base64"] });
    learnFrom("Me1", { owner: "11111111111111111111111111111111", data: ["", "base64"] });
    learnFrom("Gone1", null);
    learnFrom("Odd1", { owner: "SomeOtherProgram", data: ["", "base64"] });
    assert.equal(accountName("Draw1"), "a draw record");
    assert.equal(accountName("Tok1"), "a token account");
    assert.equal(accountName("Me1"), "a wallet");
    assert.equal(accountName("Gone1"), "(no such account)");
    assert.equal(accountName("Odd1"), "another program's account");
    assert.equal(accountName("Almanac111"), "the almanac", "fixed names win");
    assert.equal(accountName("Never"), "other");
  });

  it("through a real web3.js connection: counted, then named from its answer", async () => {
    names();
    resetCalls(0);
    const addr = new PublicKey("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin").toBase58();
    const fake = (async (_u: any, init?: any) => {
      const req = JSON.parse(init.body);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { context: { slot: 1 }, value: { owner: PROGRAM, data: [b64([...DRAW, 0, 0]), "base64"], lamports: 1, executable: false, rentEpoch: 0, space: 10 } } }), { status: 200 });
    }) as typeof fetch;
    const conn = new Connection("http://127.0.0.1:1", { commitment: "confirmed", fetch: countingFetch(fake) });
    await conn.getAccountInfo(new PublicKey(addr));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(callCounts().byAccount.get(addr), 1);
    assert.equal(accountName(addr), "a draw record");
    const s = callSummary(callCounts(), 60_000);
    assert.deepEqual(s.readKinds.map((k) => k.name), ["a draw record"]);
    assert.equal(s.topAccounts[0].address, addr);
  });

  it("the NFT lookup's own request is counted like any other (137B)", () => {
    const c: CallCounts = { since: 0, total: 0, byMethod: new Map(), byAccount: new Map() };
    countBody(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAssetsByOwner", params: { ownerAddress: "x", page: 1, limit: 1000 } }), c);
    assert.equal(c.byMethod.get("getAssetsByOwner"), 1);
  });
});

describe("the full health check, cheaper (137C)", () => {
  // Before Genesis: nothing near now, no closed windows - only the burns scan to count.
  function zStub() {
    const z: any = {
      burnsScans: 0,
      timing: { start: 10_000, first: 0, windowSecs: 10_800, meditationSecs: 43_200 },
      async uncountedBurns() { z.burnsScans++; return [1, 2]; },
    };
    return z;
  }

  it("with a cache, the scans run every 5 minutes, not every minute", async () => {
    const z = zStub();
    const cache = newHealthCache();
    let h = await fullHealth(z, 0, 6, z, cache, 1_000_000);
    assert.equal(h.burnsUncounted, 2);
    for (let m = 1; m < 5; m++) h = await fullHealth(z, 0, 6, z, cache, 1_000_000 + m * 60_000);
    assert.equal(z.burnsScans, 1, "four more minutes: the kept answer");
    assert.equal(h.burnsUncounted, 2);
    await fullHealth(z, 0, 6, z, cache, 1_000_000 + HEALTH_SCAN_MS);
    assert.equal(z.burnsScans, 2, "five minutes on: scanned again");
  });

  it("without a cache, every time, as before", async () => {
    const z = zStub();
    await fullHealth(z, 0);
    await fullHealth(z, 0);
    assert.equal(z.burnsScans, 2);
  });
});
