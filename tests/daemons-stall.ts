// The stall alarm (daemons/src/stall.ts, decision JJJJJJJJ) and the stress run's stop on
// a stall (sim/src/plan.ts stalledFor, KKKKKKKK). Pure rules - no chain needed.

import { assert } from "chai";
import { stalls } from "../daemons/src/stall";
import { timingFor, SIM_WINDOW_SECS } from "../daemons/src/timing";
import { STALL_WINDOWS, stalledFor } from "../sim/src/plan";

const t = timingFor(SIM_WINDOW_SECS); // the 10x build: 18-minute windows
const base = {
  now: 100_000, windowSecs: SIM_WINDOW_SECS, windowOpen: true, newestIndex: 5, closesAt: 100_000,
  nextWindowEarliestAt: 0, unsettled: null, pairingWaitingSince: null,
};

describe("stall alarm (JJJJJJJJ) and the stress run's stall stop (KKKKKKKK)", () => {
  it("is quiet while the clock runs", () => {
    assert.deepEqual(stalls(base, t), []);
    // A window a little past its closing time (keepers closing it) is normal.
    assert.deepEqual(stalls({ ...base, now: base.closesAt + t.stallCloseSecs }, t), []);
  });

  it("alerts on a window overdue to close - the tower's window 5, nine hours 'closing'", () => {
    const s = stalls({ ...base, now: base.closesAt + 9 * 3600 }, t);
    assert.equal(s.length, 1);
    assert.equal(s[0].key, "stall-close-5");
    assert.include(s[0].detail, "window 5 is 540 minutes past its closing time");
  });

  it("alerts on a window overdue to open", () => {
    const s = stalls({ ...base, windowOpen: false, closesAt: 0, nextWindowEarliestAt: base.now - t.stallCloseSecs - 1 }, t);
    assert.deepEqual(s.map((x) => x.key), ["stall-open-6"]);
  });

  it("alerts on a closed window that doesn't settle (payouts and deposit refunds waiting)", () => {
    const quiet = stalls({ ...base, unsettled: { index: 4, closedAt: base.now - t.settleAfterSecs } }, t);
    assert.deepEqual(quiet, []);
    const s = stalls({ ...base, unsettled: { index: 4, closedAt: base.now - t.settleAfterSecs - 1 } }, t);
    assert.deepEqual(s.map((x) => x.key), ["stall-settle-4"]);
  });

  it("alerts when pairing waits more than a window (the locked price guard)", () => {
    assert.deepEqual(stalls({ ...base, pairingWaitingSince: base.now - SIM_WINDOW_SECS }, t), []);
    assert.deepEqual(stalls({ ...base, pairingWaitingSince: base.now - SIM_WINDOW_SECS - 1 }, t).map((x) => x.key), ["stall-pairing"]);
    assert.equal(t.pairingWaitSecs, SIM_WINDOW_SECS, "one window-length at 10x");
  });

  it("uses each build's thresholds: an hour (production), 6 minutes (10x)", () => {
    assert.equal(timingFor(3 * 3600).stallCloseSecs, 3600);
    assert.equal(t.stallCloseSecs, 360);
    assert.equal(timingFor(3 * 3600).settleAfterSecs, 30 * 60 + 3 * 3600);
    assert.equal(t.priceObsSecs, 30);
    // The test build (60-second windows): roomier settling and pairing limits.
    assert.equal(timingFor(60).settleAfterSecs, 240);
    assert.equal(timingFor(60).pairingWaitSecs, 240);
  });

  it("the stress run stops after 3 window-lengths with no window closing", () => {
    assert.equal(STALL_WINDOWS, 3);
    assert.isNull(stalledFor(null, 1_000_000, SIM_WINDOW_SECS));
    assert.isNull(stalledFor(1_000, 1_000 + 3 * SIM_WINDOW_SECS, SIM_WINDOW_SECS));
    assert.equal(stalledFor(1_000, 1_001 + 3 * SIM_WINDOW_SECS, SIM_WINDOW_SECS), 3 * SIM_WINDOW_SECS + 1);
  });
});
