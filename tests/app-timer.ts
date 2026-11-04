// The site's time limits (92C) and watchdog timing (92D): app/src/timer.ts. In Node there is
// no Worker, so these run its plain-timer fallback - the same logic the worker drives.
import { assert } from "chai";
import { NoAnswer, after, limit, sleep, stallSeconds } from "../app/src/timer";

describe("the site's waiting and time limits (92B-92D)", () => {
  it("passes a call's answer through when it comes in time", async () => {
    assert.equal(await limit(Promise.resolve(7), "seven", 200), 7);
  });

  it("passes a call's own error through", async () => {
    try { await limit(Promise.reject(new Error("DrawOver")), "a ticket", 200); assert.fail(); }
    catch (e) { assert.equal((e as Error).message, "DrawOver"); }
  });

  it("gives up on a call that never answers, saying which", async () => {
    const never = new Promise<number>(() => {});
    try { await limit(never, "sending the ticket", 50); assert.fail(); }
    catch (e) {
      assert.instanceOf(e, NoAnswer);
      assert.match((e as Error).message, /didn't answer.*sending the ticket/);
    }
  });

  it("ignores an answer that comes after the limit", async () => {
    let late: (v: number) => void = () => {};
    const p = limit(new Promise<number>((r) => { late = r; }), "late", 30).catch((e) => e);
    await sleep(60);
    late(1);
    assert.instanceOf(await p, NoAnswer);
  });

  it("can cancel a wake-up", async () => {
    let woke = false;
    const cancel = after(30, () => { woke = true; });
    cancel();
    await sleep(60);
    assert.isFalse(woke);
  });

  it("restarts after one draw, between 1½ and 5 minutes", () => {
    assert.equal(stallSeconds(60), 90);        // test build: 10-second draws
    assert.equal(stallSeconds(360), 90);       // play build: 1-minute draws
    assert.equal(stallSeconds(1_200), 200);
    assert.equal(stallSeconds(10_800), 300);   // production: 30-minute draws
  });
});
