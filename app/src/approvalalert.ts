// Telling the owner an approval is waiting when the page isn't in front (126N, 133A-133C):
// the tab's title, a soft chime, and - if they turn it on - a browser notification.
import type { Store } from "./proofstore";

const PREFIX = "(!) ";
const SOUND = "ziran.alert.sound";
const NOTIFY = "ziran.alert.notify";

/** The tab's title while an approval waits (133A), or `title` without the alert when none does. */
export function alertTitle(title: string, waiting: boolean, wallet: string | null): string {
  const base = title.startsWith(PREFIX) ? title.slice(title.indexOf(" · ", PREFIX.length) + 3) : title;
  return waiting ? `${PREFIX}Approve in ${wallet ?? "your wallet"} · ${base}` : base;
}

/** The chime (133B): on unless turned off in this browser. */
export function soundOn(store: Store | null): boolean {
  try { return store?.getItem(SOUND) !== "off"; } catch { return true; }
}
export function setSound(store: Store | null, on: boolean) {
  try { if (on) store?.removeItem(SOUND); else store?.setItem(SOUND, "off"); } catch { /* this visit only */ }
}

/** The notification (133C): off unless turned on in this browser. */
export function notifyOn(store: Store | null): boolean {
  try { return store?.getItem(NOTIFY) === "on"; } catch { return false; }
}
export function setNotify(store: Store | null, on: boolean) {
  try { if (on) store?.setItem(NOTIFY, "on"); else store?.removeItem(NOTIFY); } catch { /* this visit only */ }
}

/** What to do when an approval opens: chime and notify only with the page out of sight, and
 *  notify only when turned on and the browser allows it. */
export function alertsFor(hidden: boolean, sound: boolean, notify: boolean, permission: string | null): { chime: boolean; notify: boolean } {
  return { chime: hidden && sound, notify: hidden && notify && permission === "granted" };
}

/** A short, soft two-note chime, made in the page (no sound file). Quiet if the browser won't
 *  play sound yet (before the first click on the page). */
export function chime() {
  try {
    const Ctx = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx: AudioContext = new Ctx();
    const at = ctx.currentTime;
    for (const [i, hz] of [660, 880].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = hz;
      const t = at + i * 0.18;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.5);
    }
    setTimeout(() => { void ctx.close().catch(() => {}); }, 1200);
  } catch { /* no sound here */ }
}
