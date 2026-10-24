// Decision TTTTT (dev, 2026-09-27): the daemons carry their own copies of the program
// interface files (daemons/idl/), so Athena can run them without a full program
// build. This test fails if a copy ever drifts from what `anchor build` produced -
// fix it with daemons/scripts/sync-idl.sh.

import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";

describe("daemons: program interface copies (TTTTT)", () => {
  it("daemons/idl matches target/idl for all eight programs (the six, the practice exchange and the outside DEX)", () => {
    const built = path.join(process.cwd(), "target", "idl");
    const copied = path.join(process.cwd(), "daemons", "idl");
    const names = ["ziran_amm", "ziran_governance", "ziran_indexer", "ziran_keeper", "ziran_mining", "ziran_outside_dex", "ziran_practice_exchange", "ziran_treasury"];
    for (const n of names) {
      const a = JSON.parse(fs.readFileSync(path.join(built, `${n}.json`), "utf8"));
      const b = JSON.parse(fs.readFileSync(path.join(copied, `${n}.json`), "utf8"));
      assert.deepEqual(b, a, `daemons/idl/${n}.json is out of date - run daemons/scripts/sync-idl.sh`);
    }
  });
});
