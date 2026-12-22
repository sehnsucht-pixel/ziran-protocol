// 136B, 136C, 136G: your own node - its address checked, kept in this browser, tested before
// it's saved; node problems said plainly; what a month of mining asks of a node plan.
import { assert } from "chai";
import { callsAMonth, forgetNode, nodeProblem, nodeUrlProblem, saveNode, savedNode, testNode } from "../app/src/ownnode";
import type { Store } from "../app/src/proofstore";

const mem = (): Store => { const d = new Map<string, string>(); return { getItem: (k) => d.get(k) ?? null, setItem: (k, v) => { d.set(k, v); }, removeItem: (k) => { d.delete(k); } }; };

describe("your own node's address (136B)", () => {
  it("https only, a whole address", () => {
    assert.isNull(nodeUrlProblem("https://devnet.helius-rpc.com/?api-key=abc"));
    assert.match(nodeUrlProblem("http://example.com")!, /https/);
    assert.match(nodeUrlProblem("devnet.helius-rpc.com")!, /web address/);
    assert.match(nodeUrlProblem("  ")!, /Paste/);
  });

  it("kept in this browser per chain; a bad one kept by hand is ignored; removable", () => {
    const s = mem();
    assert.isNull(savedNode(s, "solana:devnet"));
    saveNode(s, "solana:devnet", " https://a.example/rpc ");
    assert.equal(savedNode(s, "solana:devnet"), "https://a.example/rpc");
    assert.isNull(savedNode(s, "solana:mainnet"), "another chain's isn't this one's");
    s.setItem("ziran.node.solana:devnet", "http://plain");
    assert.isNull(savedNode(s, "solana:devnet"));
    saveNode(s, "solana:devnet", "https://a.example/rpc");
    forgetNode(s, "solana:devnet");
    assert.isNull(savedNode(s, "solana:devnet"));
    assert.isNull(savedNode(null, "solana:devnet"), "storage off");
  });
});

describe("testing a node before it's saved (136B)", () => {
  const node = (answer: (method: string) => { status?: number; body?: any } | Error) => (async (_u: any, init?: any) => {
    const { method } = JSON.parse(init.body);
    const a = answer(method);
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200 });
  }) as typeof fetch;

  it("answers, with the NFT lookup: it can do everything", async () => {
    const t = await testNode("https://n.example", node((m) => ({ body: m === "getSlot" ? { result: 42 } : { result: { items: [] } } })));
    assert.deepEqual(t, { ok: true, slot: 42, nftLookup: true });
  });

  it("answers, without the lookup: said, and still usable (170B)", async () => {
    const t = await testNode("https://n.example", node((m) => ({ body: m === "getSlot" ? { result: 42 } : { error: { code: -32601, message: "Method not found" } } })));
    assert.isTrue(t.ok);
    assert.isFalse(t.nftLookup);
  });

  it("over its limit, refused, out of reach, or not a Solana node - each said plainly", async () => {
    assert.match((await testNode("https://n.example", node(() => ({ status: 429 })))).problem!, /over its limit/);
    assert.match((await testNode("https://n.example", node(() => ({ status: 401 })))).problem!, /refused/);
    assert.match((await testNode("https://n.example", node(() => new TypeError("Failed to fetch")))).problem!, /can't be reached/);
    assert.match((await testNode("https://n.example", node(() => ({ body: { hello: 1 } })))).problem!, /Solana node/);
    assert.match((await testNode("http://n.example", node(() => ({ body: { result: 1 } })))).problem!, /https/);
  });
});

describe("node problems in plain words (136C)", () => {
  it("yours or the public node's: limit, refusal, out of reach; anything else isn't a node problem", () => {
    assert.match(nodeProblem(new Error("429 Too Many Requests"), true)!, /^Your node is over its limit/);
    assert.match(nodeProblem(new Error("429 Too Many Requests"), false)!, /^The public node is over its limit.*Add your own node/);
    assert.match(nodeProblem(new Error("403 Forbidden"), true)!, /refused/);
    assert.match(nodeProblem(new TypeError("Failed to fetch"), true)!, /can't be reached/);
    assert.isNull(nodeProblem(new Error("custom program error: 0x1770"), true));
  });
});

describe("a month, all day (136G)", () => {
  it("the hour's rate times a month of hours", () => {
    assert.equal(callsAMonth(1_899), 1_367_280);
    assert.equal(callsAMonth(0), 0);
  });
});
