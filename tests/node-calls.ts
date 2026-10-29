// Fewer node calls as the protocol grows (58A-58C, dev 2026-10-25). No chain.
//   58A - a keeper reads a fact's transaction once: not before it's final, not again after
//         it found it true (the keeper's own loop: its source, and the end-to-end checks);
//   58B - what checking a fact reads is counted with the facts, so the site projects it as
//         facts grow;
//   58C - an idle wallet is looked at every 3rd pass, a busy one every pass, and every one
//         once after each window closes.

import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { Meter, FOR_FACTS, creditsOf, forFacts, methodOf } from "../daemons/src/meter";
import { bucketOf, measure } from "../daemons/src/costs";
import { IDLE_EVERY, QUIET_LOOKS, idleSkips } from "../daemons/src/indexer";
import { ListedSignature, ScanChain, scanWallet } from "../daemons/src/scan";

const src = (f: string) => fs.readFileSync(path.join(__dirname, "..", "daemons", "src", f), "utf8");

describe("58A: a keeper reads a fact's transaction once", () => {
  const keeper = src("keeper.ts");
  it("a claim found true is remembered, and isn't checked against the chain again before its vote lands", () => {
    assert.match(keeper, /const known = this\.checkedTrue\.has\(claim\);/);
    assert.match(keeper, /const why = \(known \? null : await forFacts\(\(\) => this\.verify\(c, w, pre\.blessings\)\)\) \?\?/);
    assert.match(keeper, /this\.checkedTrue\.set\(claim, i\);/);
    // The record it votes on is still compared with what it saw, every time.
    assert.match(keeper, /\(fact && \(fact\.wallet\.toBase58\(\) !== c\.wallet \|\| fact\.landingSlot\.toNumber\(\) !== c\.slot\)/);
  });
  it("where only finalized transactions count, a claim newer than the newest finalized block waits unread - unless it's far past it", () => {
    assert.match(keeper, /if \(!known && this\.timing\.vouchAt === "finalized"\) \{\s*const f = await finalizedSlot\(\);\s*if \(c\.slot > f && c\.slot <= f \+ 1_000\) continue;/);
    assert.match(keeper, /finalized \?\?= await this\.conn\.getSlot\("finalized"\)/, "asked once a round at most");
  });
});

describe("58B: what checking a fact reads is counted with the facts", () => {
  /** A stand-in node behind a meter that writes nowhere. */
  function metered() {
    const m = new Meter("k", "keeper", () => 1_800_000_000, null);
    const conn: any = { _rpcRequest: async () => ({ result: { value: null } }) };
    m.watch(conn);
    return { m, ask: (method: string) => conn._rpcRequest(method, []) };
  }
  it("inside forFacts a read is counted as the same kind, for facts; outside, as before", async () => {
    const { m, ask } = metered();
    await ask("getAccountInfo");
    await forFacts(async () => { await ask("getAccountInfo"); await ask("getAccountInfo"); await ask("getTransaction"); });
    await ask("getTransaction");
    assert.deepEqual(m.lookups, { getAccountInfo: 1, [`getAccountInfo${FOR_FACTS}`]: 2, getTransaction: 2 });
  });
  it("it carries through what the read waits on (a batch filled for it, say)", async () => {
    const { m, ask } = metered();
    await forFacts(() => Promise.resolve().then(() => new Promise((r) => setTimeout(r, 5))).then(() => ask("getMultipleAccounts")));
    assert.equal(m.lookups[`getMultipleAccounts${FOR_FACTS}`], 1);
  });
  it("the site puts them with the facts, and charges them as their kind", () => {
    assert.equal(bucketOf("keeper", `getAccountInfo${FOR_FACTS}`), "facts");
    assert.equal(bucketOf("keeper", "getAccountInfo"), "steady");
    assert.equal(bucketOf("indexer", `getProgramAccounts${FOR_FACTS}`), "facts");
    assert.equal(creditsOf(`getProgramAccounts${FOR_FACTS}`), 10);
    assert.equal(methodOf(`getBalance${FOR_FACTS}`), "getBalance");
    const at = (lookups: Record<string, number>) => ({ name: "k", role: "keeper" as const, since: 0, at: 0, lookups, sent: 0, refused: 0, landed: 0 });
    const m = measure("keeper", [at({ getAccountInfo: 10 })], [at({ getAccountInfo: 30, [`getAccountInfo${FOR_FACTS}`]: 7, getTransaction: 5 })])!;
    assert.deepEqual(m.lookups, { wallets: 0, facts: 12, sending: 0, steady: 20 });
  });
  it("the keeper counts its fact checks so: the fact's record and the check against the chain", () => {
    const keeper = src("keeper.ts");
    assert.match(keeper, /await forFacts\(\(\) => this\.p\.mining\.account\.miningFact\.fetchNullable\(factPda\)\)/);
  });
});

describe("58C: idle wallets are looked at less often", () => {
  it("a wallet is idle after 3 looks with nothing new; then it's looked at every 3rd pass, spread by its address", () => {
    assert.equal(QUIET_LOOKS, 3);
    assert.equal(IDLE_EVERY, 3);
    for (let q = 0; q < QUIET_LOOKS; q++) for (let p = 0; p < 6; p++) assert.isFalse(idleSkips(q, p, 7), "not idle yet: every pass");
    const looked = (spread: number) => [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((p) => !idleSkips(5, p, spread));
    assert.deepEqual(looked(0), [0, 3, 6]);
    assert.deepEqual(looked(1), [2, 5, 8]);
    assert.deepEqual(looked(2), [1, 4, 7]);
  });

  /** A stand-in chain for one wallet. */
  function chain(txs: ListedSignature[]): ScanChain {
    return {
      signatures: async (_w, until) => {
        const all = [...txs].sort((a, b) => b.slot - a.slot);
        const cut = until ? all.findIndex((t) => t.signature === until) : -1;
        return cut >= 0 ? all.slice(0, cut) : all;
      },
      transaction: async () => ({ succeeded: true, feePayer: "w" }),
    };
  }
  const view = (known: Set<string>, spansSlot = 1000) => ({ blessedAtSlot: 1, spansSlot, finalizedSlot: 1000, windowFor: () => 0, known: (s: string) => known.has(s) });

  it("a look says how much was new: nothing for a wallet that did nothing, and what it did - even what's too new to place yet", async () => {
    const txs = [{ signature: "a", slot: 10, err: null }, { signature: "b", slot: 20, err: null }];
    const handled = new Set<string>();
    const first = await scanWallet(chain(txs), "w", undefined, view(handled));
    assert.equal(first.unseen, 2);
    first.candidates.forEach((c) => handled.add(c.signature));
    const again = await scanWallet(chain(txs), "w", first.bookmark, view(handled));
    assert.equal(again.unseen, 0, "nothing new");
    txs.push({ signature: "c", slot: 2000, err: null }); // newer than the indexer's view of the windows
    const later = await scanWallet(chain(txs), "w", first.bookmark, view(handled));
    assert.equal(later.candidates.length, 0, "not placed yet");
    assert.equal(later.unseen, 1, "but it's activity: the wallet isn't idle");
  });

  it("the indexer: an idle wallet keeps its turn in the pass (the pass takes as long as before), and every wallet is looked at once after a window closes", () => {
    const ix = src("indexer.ts");
    assert.match(ix, /if \(!this\.dueOnce\.has\(key\) && idleSkips\(this\.quietLooks\.get\(key\) \?\? 0, this\.pass, w\.wallet\.toBytes\(\)\[0\]\)\) continue;/);
    assert.match(ix, /this\.quietLooks\.set\(key, unseen > 0 \? 0 : \(this\.quietLooks\.get\(key\) \?\? 0\) \+ 1\);/);
    assert.match(ix, /if \(this\.newestClosed >= 0\) this\.dueOnce = new Set\(this\.wallets\.map\(\(w\) => w\.wallet\.toBase58\(\)\)\);/);
    // The batch is still sized on every wallet, so busy wallets are looked at once a pass
    // (64A: at the round's pace - timing.ts indexerPace, tests/node-use.ts).
    assert.match(ix, /const batch = this\.pace\(\)\.perRound;/);
    assert.match(ix, /return indexerPace\(this\.timing, this\.wallets\.length, closesIn\);/);
  });
});

describe("65A-65E: a keeper's work, cheaper per fact", () => {
  const keeper = src("keeper.ts");
  it("65A: a vote round's fact records, blessings and payout records are read together, a hundred to a request", () => {
    assert.match(keeper, /const pre = await forFacts\(\(\) => this\.preRead\(i, ordered\)\);/);
    assert.match(keeper, /readMany\(this\.p\.mining\.account\.miningFact, factKeys\)/);
    assert.match(keeper, /for \(let n = 0; n < keys\.length; n \+= 100\)/);
    // The fact record comes from that read, not one request a claim.
    assert.match(keeper, /pre\.facts\.has\(key\) \? pre\.facts\.get\(key\)/);
  });
  it("65D: a wallet's counted attempts on the chain are taken into the cap before any vote is built", () => {
    assert.match(keeper, /knownTrue\(c\.wallet\) >= MAX_ATTEMPTS_PER_WINDOW \|\| \(pre\.attempts\.get\(c\.wallet\) \?\? 0\) >= MAX_ATTEMPTS_PER_WINDOW/);
    // Never added to the keeper's own tally: a fact counted by both would be counted twice,
    // and the wallet's last counted transactions left without this keeper's vote (found by e2e-cap).
    assert.notMatch(keeper, /trueSoFar\.set\(wallet, attempts\)/);
    assert.match(keeper, /"AttemptCapReached",/, "a batch whose wallets are all at the cap isn't retried one by one");
  });
  it("65E: outcomes, closings and payments are read again just before sending; back-ups work from the end", () => {
    assert.match(keeper, /const group = await this\.stillDue\(this\.p\.mining\.account\.miningFact, planned, \(f\) => f\.consensusFinalized && !f\.outcomeResolved\);/);
    assert.match(keeper, /const group = await this\.stillDue\(this\.p\.mining\.account\.miningFact, planned, \(\) => true\);/);
    assert.match(keeper, /const group = await this\.stillDue\(this\.p\.mining\.account\.participation, planned, \(\) => true\);/);
    assert.match(keeper, /return n > 0 && pos === index % n \? items : \[\.\.\.items\]\.reverse\(\);/);
  });
  it("65C: payments go several to a transaction", () => {
    assert.match(keeper, /await this\.pay\(i, `distribute:\$\{i\}`/);
    assert.match(keeper, /await this\.pay\(i, `uncounted:\$\{i\}`/);
    assert.match(keeper, /fitBatches\(records, MOST\.payments/);
  });
});

