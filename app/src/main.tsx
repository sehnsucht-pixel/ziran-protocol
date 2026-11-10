// First: Anchor and web3.js expect Node's Buffer when they load.
import "./polyfill";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/geist-sans/300.css";
import "@fontsource/geist-sans/400.css";
import "@fontsource/geist-sans/500.css";
import "@fontsource/geist-sans/600.css";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@fontsource/noto-serif-tc/500.css";
import App from "./App";
import "./look.css";
import { setClockWorker } from "./timer";
import { runRefusal } from "./build";
import { PLAY_BUILD } from "./buildenv";

// Check it yourself was removed (113A): the rolls its witness kept in this browser go too (113C).
try {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k?.startsWith("ziran.witness.")) localStorage.removeItem(k);
  }
} catch { /* nothing stored, or storage off */ }

// The worker that keeps time while the tab is hidden (92B).
setClockWorker(() => new Worker(new URL("./workers/clock.ts", import.meta.url), { type: "module" }));

// A play build at a public address doesn't start at all (120F): no practice key is made.
const refused = runRefusal(PLAY_BUILD, window.location.hostname);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {refused ? <main className="wrap"><p>{refused}</p></main> : <App />}
  </StrictMode>
);
