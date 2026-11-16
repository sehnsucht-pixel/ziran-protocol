// 148A-148C: a roll's fixed slot counted at the pace its window measured, in the client as in
// the program; how long a roll can wait; the Health card's pace.
import { assert } from "chai";
import { rollPace, rollReady, rollTarget, ROLL_READY_SLOTS } from "../client/src/chores";
import { msPerBlock, rollDueSecs, rollLifeSecs } from "../client/src/health";
import { decodeEntry, ENTRY_SIZE } from "../client/src/accounts";
import { LEGACY_PACE } from "../client/src/constants";

describe("148: rolls at the chain's pace", () => {
  it("a window opened before 148 rolls at the old rule (400 ms a slot)", () => {
    assert.equal(rollPace(0), LEGACY_PACE);
    for (const secs of [60, 600, 1_800, 10_800]) {
      assert.equal(rollTarget(1_000, 1_001, secs, 0), 1_000 + Math.floor((secs * 2625) / 1000));
    }
  });

  it("at 200 ms a slot, a window's fixed slot lands after its end, not halfway through", () => {
    const opened = 1_000_000;
    // Its close, on time: 3 hours of 200-ms slots later.
    const closed = opened + 54_000;
    assert.equal(rollTarget(opened, closed, 10_800, 5_000), opened + 56_700, "5% after the end");
    // The old rule put it at 28,350 slots - before the close - so the close chose the roll.
    assert.equal(rollTarget(opened, closed, 10_800, 0), closed + 1);
    // A draw: 30 minutes, 9,000 slots; fixed at 9,450.
    assert.equal(rollTarget(opened, opened + 9_000, 1_800, 5_000), opened + 9_450);
  });

  it("is ready 34 slots on from its first slot", () => {
    const t = rollTarget(1_000, 1_100, 60, 2_500);
    assert.isFalse(rollReady(t + ROLL_READY_SLOTS - 2, 1_000, 1_100, 60, 2_500));
    assert.isTrue(rollReady(t + ROLL_READY_SLOTS - 1, 1_000, 1_100, 60, 2_500));
    assert.isFalse(rollReady(t + 100, 1_000, 0, 60, 2_500), "not closed");
  });

  it("reads the pace from the window's entry: its last four bytes", () => {
    const d = Buffer.alloc(ENTRY_SIZE);
    d.writeUInt32LE(5_000, 84);
    assert.equal(decodeEntry(d).pace, 5_000);
    assert.equal(decodeEntry(Buffer.alloc(ENTRY_SIZE)).pace, 0);
  });

  it("knows how long a roll can wait, and the Health card's numbers (148B, 148C)", () => {
    assert.closeTo(rollLifeSecs(5_000), 102.4, 0.01, "512 blocks at 200 ms");
    assert.closeTo(rollLifeSecs(0), 204.8, 0.01, "at the old 400 ms");
    assert.equal(msPerBlock(5_000), 200);
    // A window opened at its start at 200 ms: its roll due 5% of 3 hours, plus 34 blocks, after its end.
    const due = rollDueSecs(1_000_000, 1_800_000_000, 1_800_010_800, 10_800, 5_000)!;
    assert.closeTo(due, 540 + 34 * 0.2, 0.01);
    assert.isNull(rollDueSecs(0, 0, 1, 10_800, 5_000));
  });
});
