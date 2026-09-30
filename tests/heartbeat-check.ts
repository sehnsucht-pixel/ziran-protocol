// Hotfix after 5f-ii-a: the daemons' "is my heartbeat for this period already on-chain?"
// check must work on the full 64-bit presence record. The old check converted it to a
// plain number, which throws once 54 heartbeats in a row set bit 53 - after that the
// keeper or indexer logged "heartbeat check failed" every few seconds.

import * as anchor from "@coral-xyz/anchor";
import { assert } from "chai";
import { heartbeatDone } from "../daemons/src/timing";

const BN = anchor.BN;
const bits = (n: number) => new BN(((BigInt(1) << BigInt(n)) - BigInt(1)).toString()); // n heartbeats in a row

describe("heartbeat check (5f-ii-a hotfix)", () => {
  it("works with 54 and more heartbeats in a row, up to all 64 bits set", () => {
    // What the old check did: throws from 54 in a row.
    assert.doesNotThrow(() => bits(53).toNumber());
    assert.throws(() => bits(54).toNumber(), /53 bits/);
    for (const n of [1, 53, 54, 56, 63, 64]) {
      assert.isTrue(heartbeatDone({ lastHeartbeatPeriod: new BN(900), presenceBits: bits(n) }, 900), `${n} in a row`);
    }
  });

  it("only counts a heartbeat for this period", () => {
    // Latest period's bit clear (can't happen on-chain, but the check mustn't assume it).
    assert.isFalse(heartbeatDone({ lastHeartbeatPeriod: new BN(900), presenceBits: bits(64).sub(new BN(1)) }, 900));
    // The last heartbeat was an earlier period: this period's is still due.
    assert.isFalse(heartbeatDone({ lastHeartbeatPeriod: new BN(899), presenceBits: bits(64) }, 900));
    assert.isFalse(heartbeatDone({ lastHeartbeatPeriod: new BN(0), presenceBits: new BN(0) }, 900));
  });
});
