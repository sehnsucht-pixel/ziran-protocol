// 46B/49A-49B (dev, 2026-10-16): a wallet's first 50 transactions in a window count. The
// daemons and the simulator use the same number as ziran-mining, and the genesis record
// carries it (tests/ziran-mining.ts checks the record on a chain).

import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { MAX_ATTEMPTS_PER_WINDOW } from "../daemons/src/chain";

describe("the attempt cap (49A)", () => {
  it("is ziran-mining's own number, 50, and in its genesis record", () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, "..", "programs", "ziran-mining", "src", f), "utf8");
    assert.include(src("constants.rs"), "pub const MAX_ATTEMPTS_PER_WINDOW: u32 = 50;");
    assert.equal(MAX_ATTEMPTS_PER_WINDOW, 50);
    assert.include(src("instructions/genesis_record.rs"), "g.max_attempts_per_window = MAX_ATTEMPTS_PER_WINDOW;");
    // The chain checks it before a fact is started or voted on.
    assert.include(src("instructions/submit_facts.rs"), "p.attempts >= MAX_ATTEMPTS_PER_WINDOW");
  });

  it("50 give a 96% chance of a hash win at 1 in 16 (why 50 - dev, 2026-10-15/16)", () => {
    const p = (n: number) => 1 - Math.pow(15 / 16, n);
    assert.closeTo(p(50), 0.96, 0.005);
    assert.closeTo(p(40), 0.924, 0.005);
    assert.closeTo(p(64), 0.984, 0.005);
  });
});
