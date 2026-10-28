// Batched reads (44B): what is answered from a batch, what still goes to the node, and that
// nothing is answered from a picture that may be out of date. A stand-in node, no chain.

import { assert } from "chai";
import { BatchedReads, MAX_PER_REQUEST, answerFrom, batchable } from "../daemons/src/batchreads";

/** A stand-in node: accounts by address, and every request it was sent. */
function node(accounts: Record<string, { lamports: number; data: string } | null>) {
  const sent: { method: string; args: any[] }[] = [];
  const conn: any = {
    _rpcRequest: async (method: string, args: any[]) => {
      sent.push({ method, args });
      const ctx = { slot: 100 + sent.length };
      if (method === "getAccountInfo") return { jsonrpc: "2.0", id: 1, result: { context: ctx, value: accounts[args[0]] ?? null } };
      if (method === "getBalance") return { jsonrpc: "2.0", id: 1, result: { context: ctx, value: accounts[args[0]]?.lamports ?? 0 } };
      if (method === "getMultipleAccounts") return { jsonrpc: "2.0", id: 1, result: { context: ctx, value: args[0].map((a: string) => accounts[a] ?? null) } };
      return { jsonrpc: "2.0", id: 1, result: "sig" };
    },
  };
  const read = (a: string) => conn._rpcRequest("getAccountInfo", [a, { encoding: "base64", commitment: "confirmed" }]);
  const balance = (a: string) => conn._rpcRequest("getBalance", [a, { commitment: "confirmed" }]);
  const send = () => conn._rpcRequest("sendTransaction", ["tx", { encoding: "base64" }]);
  return { conn, sent, read, balance, send, accounts, count: (m: string) => sent.filter((x) => x.method === m).length };
}

const ACCTS = { a: { lamports: 5, data: "A" }, b: { lamports: 7, data: "B" }, c: { lamports: 9, data: "C" }, none: null };

describe("batched reads (44B)", () => {
  it("only plain reads can be answered from a batch", () => {
    assert.equal(batchable("getAccountInfo", ["x", { encoding: "base64", commitment: "confirmed" }], "confirmed"), "x");
    assert.equal(batchable("getBalance", ["x", { commitment: "confirmed" }], "confirmed"), "x");
    assert.equal(batchable("getBalance", ["x"], "confirmed"), "x", "no options: the connection's commitment");
    assert.isNull(batchable("getAccountInfo", ["x", { encoding: "base64", commitment: "finalized" }], "confirmed"), "another commitment");
    assert.isNull(batchable("getAccountInfo", ["x", { encoding: "jsonParsed", commitment: "confirmed" }], "confirmed"), "another encoding");
    assert.isNull(batchable("getAccountInfo", ["x", { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 8 } }], "confirmed"), "part of a record");
    assert.isNull(batchable("getProgramAccounts", ["x", {}], "confirmed"));
    assert.deepEqual(answerFrom("getBalance", { context: 1, value: null }).result.value, 0, "a record that doesn't exist holds no SOL");
  });

  it("a round's first read learns; the next round reads all of it in one request, and answers the same", async () => {
    const n = node(ACCTS);
    const b = new BatchedReads(10_000).attach(n.conn);
    const round = () => b.round("main", async () => [await n.read("a"), await n.read("b"), await n.balance("c"), await n.read("none")]);
    const first = await round();
    // Nothing learned yet: one batch of the record asked for, then each new one on its own.
    const before = n.sent.length;
    const second = await round();
    assert.equal(n.sent.length - before, 1, "the second round: one request");
    assert.equal(n.sent.at(-1)!.method, "getMultipleAccounts");
    assert.sameMembers(n.sent.at(-1)!.args[0], ["a", "b", "c", "none"]);
    assert.deepEqual(second.map((x: any) => x.result.value), first.map((x: any) => x.result.value), "the same answers");
    assert.equal(second[2].result.value, 9, "a balance from the batched record");
    assert.isNull(second[3].result.value, "a record that doesn't exist, from the batch");
  });

  it("a round that needs nothing from the node costs nothing", async () => {
    const n = node(ACCTS);
    const b = new BatchedReads(10_000).attach(n.conn);
    await b.round("beats", async () => { await n.read("a"); });
    const before = n.sent.length;
    await b.round("beats", async () => { /* holds what it needs */ });
    await b.round("beats", async () => { /* again */ });
    assert.equal(n.sent.length, before, "no requests");
  });

  it("sending a transaction throws the batch away: the next read sees the change", async () => {
    const n = node({ ...ACCTS });
    const b = new BatchedReads(10_000).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); await n.read("b"); });
    const seen = await b.round("main", async () => {
      const x = (await n.read("a")).result.value.data;
      await n.send();
      n.accounts.a = { lamports: 5, data: "A2" }; // what the transaction changed
      const y = (await n.read("a")).result.value.data;
      return [x, y];
    });
    assert.deepEqual(seen, ["A", "A2"]);
  });

  it("a batch is never used once older than the poll interval", async () => {
    const n = node({ ...ACCTS });
    const b = new BatchedReads(50).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); });
    const seen = await b.round("main", async () => {
      const x = (await n.read("a")).result.value.data;
      n.accounts.a = { lamports: 5, data: "A3" }; // changed by someone else
      await new Promise((r) => setTimeout(r, 80));
      const y = (await n.read("a")).result.value.data;
      return [x, y];
    });
    assert.deepEqual(seen, ["A", "A3"]);
  });

  it("other loops, and reads outside any round, go to the node as before", async () => {
    const n = node(ACCTS);
    const b = new BatchedReads(10_000).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); });
    await b.round("main", async () => { await n.read("a"); });
    const before = n.count("getAccountInfo");
    await n.read("a"); // outside a round
    await b.round("votes", async () => { await n.read("a"); }); // another loop: learns for itself
    assert.equal(n.count("getAccountInfo") - before, 1, "outside a round: read directly");
    assert.equal(b.stats.answered >= 1, true);
  });

  it("reads made at once share one batch; more than 100 records take more requests", async () => {
    const many: Record<string, any> = {};
    for (let i = 0; i < 250; i++) many[`k${i}`] = { lamports: i, data: String(i) };
    const n = node(many);
    const b = new BatchedReads(10_000).attach(n.conn);
    const keys = Object.keys(many);
    await b.round("main", async () => { await Promise.all(keys.map((k) => n.read(k))); });
    const before = n.sent.length;
    const got = await b.round("main", async () => Promise.all(keys.map((k) => n.read(k))));
    const batches = n.sent.slice(before);
    assert.equal(batches.length, Math.ceil(250 / MAX_PER_REQUEST), "three requests for 250 records");
    assert.isTrue(batches.every((x) => x.method === "getMultipleAccounts" && x.args[0].length <= MAX_PER_REQUEST));
    assert.deepEqual(got.map((x: any) => x.result.value.lamports), keys.map((_, i) => i));
  });

  it("a record a loop stopped reading drops out of its batch", async () => {
    const n = node(ACCTS);
    const b = new BatchedReads(10_000, "confirmed", 2).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); await n.read("b"); });
    for (let i = 0; i < 4; i++) await b.round("main", async () => { await n.read("a"); });
    await b.round("main", async () => { await n.read("a"); });
    assert.deepEqual(n.sent.at(-1)!.args[0], ["a"], "b is no longer batched");
  });

  it("64A: a record the loop holds for a quiet interval stays in its batch while it was read within keepMs, however many rounds go by", async () => {
    const n = node(ACCTS);
    const b = new BatchedReads(10_000, "confirmed", 2).attach(n.conn);
    b.keepMs = 60_000;
    await b.round("votes", async () => { await n.read("a"); await n.read("b"); });
    for (let i = 0; i < 6; i++) await b.round("votes", async () => { await n.read("a"); });
    await b.round("votes", async () => { await n.read("a"); });
    assert.deepEqual(n.sent.at(-1)!.args[0], ["a", "b"], "b read 7 rounds ago but within keepMs: still batched");
  });

  it("reads marked outside the batch go to the node, even inside a round (the watcher)", async () => {
    const n = node({ ...ACCTS });
    const b = new BatchedReads(10_000).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); });
    const seen = await b.round("main", async () => {
      const x = (await n.read("a")).result.value.data; // from the batch
      n.accounts.a = { lamports: 5, data: "A4" };
      const y = await b.outside(async () => (await n.read("a")).result.value.data);
      return [x, y];
    });
    assert.deepEqual(seen, ["A", "A4"]);
  });

  it("new records read one after another cost one request each, not the whole batch again (57A)", async () => {
    // A keeper catching up on windows reads thousands of records it hasn't read before, one
    // after another, in one round. Before 57A each re-read everything held: 500 records cost
    // ~125,000 record reads. Now: the batch once, then one request per new record.
    const many: Record<string, any> = {};
    for (let i = 0; i < 500; i++) many[`w${i}`] = i % 3 ? null : { lamports: i, data: String(i) };
    const n = node({ ...ACCTS, ...many });
    const b = new BatchedReads(60_000).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); await n.read("b"); });
    const before = n.sent.length;
    const got = await b.round("main", async () => {
      await n.read("a");
      const out: any[] = [];
      for (let i = 0; i < 500; i++) out.push((await n.read(`w${i}`)).result.value);
      return out;
    });
    const sent = n.sent.slice(before);
    assert.isAtMost(sent.length, 501, "the batch, then one per new record");
    const recordsRead = sent.reduce((t, x) => t + (x.method === "getMultipleAccounts" ? x.args[0].length : 1), 0);
    assert.isAtMost(recordsRead, 502, "each record read once");
    assert.deepEqual(got.map((v: any) => v?.lamports ?? null), Object.keys(many).map((k) => many[k]?.lamports ?? null), "the right answers");
    // A record added this way is answered from the batch when read again in the round.
    const again = n.sent.length;
    await b.round("main", async () => { await n.read("a"); await n.read("zz"); await n.read("zz"); });
    const zz = n.sent.slice(again).filter((x) => JSON.stringify(x.args[0]).includes("zz"));
    assert.equal(zz.length, 1, "zz read once; its second read from the batch");
  });

  it("new records asked for at once share one request (57A)", async () => {
    const n = node(ACCTS);
    const b = new BatchedReads(60_000).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); });
    const before = n.sent.length;
    await b.round("main", async () => { await n.read("a"); await Promise.all([n.read("b"), n.read("c"), n.balance("none")]); });
    const sent = n.sent.slice(before);
    assert.equal(sent.length, 2, "the batch, then b, c and none together");
    assert.sameMembers(sent[1].args[0], ["b", "c", "none"]);
  });

  it("a record added while a transaction is sent isn't kept from before it (57A)", async () => {
    const n = node({ ...ACCTS });
    const b = new BatchedReads(60_000).attach(n.conn);
    await b.round("main", async () => { await n.read("a"); });
    const seen = await b.round("main", async () => {
      await n.read("a");
      const early = n.read("b"); // its read is under way...
      await n.send(); // ...when the round sends a transaction that changes b
      n.accounts.b = { lamports: 7, data: "B2" };
      await early;
      return (await n.read("b")).result.value.data;
    });
    assert.equal(seen, "B2");
  });

  it("if the batch can't be read, each read goes to the node one by one", async () => {
    const n = node(ACCTS);
    const inner = n.conn._rpcRequest;
    n.conn._rpcRequest = async (m: string, a: any[]) => (m === "getMultipleAccounts" ? { jsonrpc: "2.0", id: 1, error: { code: -32005, message: "busy" } } : inner(m, a));
    const b = new BatchedReads(10_000).attach(n.conn);
    const got = await b.round("main", async () => (await n.read("b")).result.value.data);
    assert.equal(got, "B");
  });
});
