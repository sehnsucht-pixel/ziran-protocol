// Taking turns at the chores (107C): each helper's wait, from the chore and its own key.
import { Keypair } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha256";
import { assert } from "chai";
import { TURN_MS, turnDelayMs, turnDraw } from "../client/src/turns";

// The same keys every run (109H: random ones made the bounds below fail now and then).
const keys = (n: number) => Array.from({ length: n }, (_, i) => Keypair.fromSeed(sha256(new TextEncoder().encode(`turn-test-key ${i}`))).publicKey);

describe("taking turns at the chores (107C)", () => {
  it("is the same every time for the same chore and helper, and different across them", () => {
    const [a] = keys(1);
    assert.equal(turnDelayMs("close 1203", a), turnDelayMs("close 1203", a));
    const byHelper = new Set(keys(50).map((k) => turnDelayMs("close 1203", k)));
    assert.isAbove(byHelper.size, 40, "50 helpers mostly wait different times for one chore");
    const byChore = new Set(Array.from({ length: 50 }, (_, i) => turnDelayMs(`close ${i}`, a)));
    assert.isAbove(byChore.size, 40, "one helper waits different times for different chores");
  });

  it("waits 0 to 15 seconds, most of them near 15", () => {
    const ws = keys(2000).map((k, i) => turnDelayMs(`roll ${i}`, k));
    assert.isTrue(ws.every((w) => w >= 0 && w <= TURN_MS));
    ws.sort((x, y) => x - y);
    const median = ws[ws.length / 2];
    // 15 s + 2 s × ln(1/2) = 13.6 s
    assert.closeTo(median, 13_614, 300);
    // e^-5 = 0.67% of waits are under 5 s.
    assert.isBelow(ws.filter((w) => w < 5_000).length / ws.length, 0.015, "under 1.5% reach below 5 s");
  });

  it("an even draw in (0, 1]", () => {
    const ds = keys(2000).map((k) => turnDraw("open draw 9.1", k));
    assert.isTrue(ds.every((d) => d > 0 && d <= 1));
    const mean = ds.reduce((a, b) => a + b, 0) / ds.length;
    assert.closeTo(mean, 0.5, 0.03);
  });

  it("no wait when turns are off (the tests' runners)", () => {
    assert.equal(turnDelayMs("close 1", keys(1)[0], 0), 0);
    // A shorter ceiling keeps the same 2-second spread below it (the chain test's 8 s).
    const ws = keys(500).map((k, i) => turnDelayMs(`roll ${i}`, k, 8_000)).sort((x, y) => x - y);
    assert.closeTo(ws[250], 8_000 - 1_386, 300);
  });

  it("keeps wasted sends about flat as helpers grow, where an even spread doesn't", () => {
    // Sends that land within `L` of the first helper's are wasted (a refused fee each).
    const L = 1_000;
    const chores = Array.from({ length: 300 }, (_, i) => `close ${i}`);
    const waste = (n: number, wait: (c: string, k: ReturnType<typeof keys>[number]) => number) => {
      const hs = keys(n);
      let extra = 0;
      for (const c of chores) {
        const ws = hs.map((k) => wait(c, k)).sort((x, y) => x - y);
        extra += ws.slice(1).filter((w) => w - ws[0] < L).length;
      }
      return extra / chores.length;
    };
    const even = (c: string, k: ReturnType<typeof keys>[number]) => turnDraw(c, k) * TURN_MS;
    const ours = (c: string, k: ReturnType<typeof keys>[number]) => turnDelayMs(c, k);
    const at = (n: number) => ({ ours: waste(n, ours), even: waste(n, even) });
    const two = at(2), fifty = at(50);
    assert.isBelow(fifty.ours, 1.0, `50 helpers: ${fifty.ours.toFixed(2)} wasted sends a chore`);
    assert.isAbove(fifty.even, 2.0, `an even spread wastes ${fifty.even.toFixed(2)} a chore with 50 helpers`);
    assert.isBelow(fifty.ours - two.ours, 0.6, `flat: ${two.ours.toFixed(2)} with 2, ${fifty.ours.toFixed(2)} with 50`);
  });
});
