// Catching up (57B): a keeper far behind asks which windows exist, 100 to a request, instead
// of reading each - and the keeper's own loops use it only when far behind. No chain.

import { Keypair, PublicKey } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { CATCH_UP_GAP, windowsThere } from "../daemons/src/catchup";

const addr = Array.from({ length: 6000 }, () => Keypair.generate().publicKey);
const addressOf = (i: number) => addr[i];
/** A stand-in node holding windows `held`, counting its requests. */
function node(held: Set<number>) {
  const index = new Map(addr.map((a, i) => [a.toBase58(), i]));
  const asked: number[][] = [];
  const conn: any = {
    getMultipleAccountsInfo: async (keys: PublicKey[]) => {
      assert.isAtMost(keys.length, 100, "the node's limit");
      const idx = keys.map((k) => index.get(k.toBase58())!);
      asked.push(idx);
      return idx.map((i) => (held.has(i) ? { lamports: 1, data: Buffer.alloc(0) } : null));
    },
  };
  return { conn, asked };
}

describe("catching up on windows (57B)", () => {
  it("the test chain's jump: windows 1 to 5,285 never there - found in 53 requests, not 5,286 reads", async () => {
    const n = node(new Set([0, 5286]));
    const there = await windowsThere(n.conn, addressOf, 0, 5286);
    assert.sameMembers([...there], [0, 5286]);
    assert.equal(n.asked.length, Math.ceil(5287 / 100));
  });

  it("a keeper joining late: only the newest windows are left, the rest retired", async () => {
    const held = new Set<number>(); for (let i = 5900; i < 6000; i++) held.add(i);
    const n = node(held);
    const there = await windowsThere(n.conn, addressOf, 0, 5999);
    assert.equal(there.size, 100);
    assert.equal(Math.min(...there), 5900);
  });

  it("looking for the first one still there stops at the request that finds it", async () => {
    const n = node(new Set([250, 251, 4000]));
    const there = await windowsThere(n.conn, addressOf, 0, 5999, true);
    assert.equal(Math.min(...there), 250);
    assert.equal(n.asked.length, 3, "0-99, 100-199, 200-299");
    const none = node(new Set());
    assert.equal((await windowsThere(none.conn, addressOf, 10, 400, true)).size, 0);
    assert.equal(none.asked.length, 4);
  });

  it("the keeper uses it only when far behind, for settling and for retiring", () => {
    assert.equal(CATCH_UP_GAP, 100);
    const src = fs.readFileSync(path.join(__dirname, "..", "daemons", "src", "keeper.ts"), "utf8");
    assert.match(src, /lastClosed - lowest \+ 1 > CATCH_UP_GAP \? await windowsThere\(/, "settling");
    assert.match(src, /there && !there\.has\(i\) \? true : await this\.settle\(/, "a window that isn't there is skipped unread");
    assert.match(src, /lastReady - from \+ 1 > CATCH_UP_GAP\) \{\s*const there = await windowsThere\(.*, from, lastReady, true\)/, "retiring");
  });
});
