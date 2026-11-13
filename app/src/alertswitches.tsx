// The owner's choices for approval alerts (126N, 133B, 133C), beside "Keep screen awake":
// a chime (on unless turned off) and browser notifications (off unless turned on).
import { useState } from "react";
import { notifyOn, setNotify, setSound, soundOn } from "./approvalalert";
import { useChain } from "./chain";
import { browserStore } from "./proofstore";

export function AlertSwitches() {
  const { wallet } = useChain();
  const store = browserStore();
  const [sound, setSoundState] = useState(() => soundOn(store));
  const [notify, setNotifyState] = useState(() => notifyOn(store));
  const [perm, setPerm] = useState<string | null>(() => (typeof Notification === "undefined" ? null : Notification.permission));
  // Only a real wallet asks for approvals.
  if (!wallet || wallet.kind !== "wallet") return null;
  const turnNotify = async () => {
    if (notify) { setNotify(store, false); setNotifyState(false); return; }
    if (typeof Notification === "undefined") return;
    const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    setPerm(p);
    if (p === "granted") { setNotify(store, true); setNotifyState(true); }
  };
  return (
    <>
      <label className="awake" title="A soft chime when your wallet is waiting for an approval and this tab isn't in front">
        <input type="checkbox" checked={sound} onChange={(e) => { setSound(store, e.target.checked); setSoundState(e.target.checked); }} />
        Sound
      </label>
      {perm !== null && (
        perm === "denied"
          ? <span className="small muted" title="Allow notifications for this site in the browser's settings to turn this on">Notifications blocked in this browser</span>
          : <button className="btn btn-g" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => void turnNotify()} title="A browser notification when your wallet is waiting for an approval and this tab isn't in front">
              {notify ? "Notifications on" : "Notify me when an approval waits"}
            </button>
      )}
    </>
  );
}
