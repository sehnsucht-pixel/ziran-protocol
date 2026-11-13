// 126N (133A-133C): an approval waiting is told by the tab's title, a chime and - if turned on -
// a browser notification, the last two only with the page out of sight.
import { assert } from "chai";
import { alertTitle, alertsFor, notifyOn, setNotify, setSound, soundOn } from "../app/src/approvalalert";
import type { Store } from "../app/src/proofstore";

function memStore(): Store {
  const d = new Map<string, string>();
  return { getItem: (k) => d.get(k) ?? null, setItem: (k, v) => { d.set(k, v); }, removeItem: (k) => { d.delete(k); } };
}

describe("an approval waiting, told (126N)", () => {
  it("the tab's title says so while it waits, and goes back after (133A)", () => {
    const on = alertTitle("Ziran Protocol · Mint", true, "Solflare");
    assert.equal(on, "(!) Approve in Solflare · Ziran Protocol · Mint");
    assert.equal(alertTitle(on, true, "Solflare"), on, "kept up each second without piling up");
    assert.equal(alertTitle(on, false, null), "Ziran Protocol · Mint");
    assert.equal(alertTitle("Ziran Protocol", false, null), "Ziran Protocol");
    assert.equal(alertTitle("Ziran Protocol", true, null), "(!) Approve in your wallet · Ziran Protocol");
  });

  it("chime and notification only with the page out of sight; the notification only if turned on and allowed", () => {
    assert.deepEqual(alertsFor(false, true, true, "granted"), { chime: false, notify: false });
    assert.deepEqual(alertsFor(true, true, false, "granted"), { chime: true, notify: false });
    assert.deepEqual(alertsFor(true, false, true, "granted"), { chime: false, notify: true });
    assert.deepEqual(alertsFor(true, true, true, "denied"), { chime: true, notify: false });
    assert.deepEqual(alertsFor(true, true, true, null), { chime: true, notify: false });
  });

  it("sound is on unless turned off; notifications off unless turned on; both remembered", () => {
    const s = memStore();
    assert.isTrue(soundOn(s));
    assert.isFalse(notifyOn(s));
    setSound(s, false); setNotify(s, true);
    assert.isFalse(soundOn(s));
    assert.isTrue(notifyOn(s));
    setSound(s, true); setNotify(s, false);
    assert.isTrue(soundOn(s));
    assert.isFalse(notifyOn(s));
    assert.isTrue(soundOn(null), "storage off: sound on, as by default");
    assert.isFalse(notifyOn(null));
  });
});
