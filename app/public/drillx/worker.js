// Solves ticket puzzles with drillx in the browser (83A, 89H). Built from ORE's
// open-source crate by tools/drillx-wasm (see its README to rebuild these two files).
importScripts("drillx_wasm.js");
const ready = wasm_bindgen({ module_or_path: "drillx_wasm_bg.wasm" });
let job = null;
const BATCH = 4;

onmessage = async (ev) => {
  await ready;
  const m = ev.data;
  if (m.type === "solve") {
    job = { id: m.id };
    const id = m.id;
    let nonce = BigInt(m.first);
    let tries = 0;
    let lastReport = performance.now();
    for (;;) {
      if (!job || job.id !== id) return;
      // A few tries at a time (drillx in a browser manages about 5-25 a second), so a
      // "stop" or a newer puzzle gets in within a fraction of a second (91C).
      const out = wasm_bindgen.solve(m.challenge, m.bits, nonce, BATCH);
      if (out.length) {
        postMessage({ type: "solved", id, nonce: Array.from(out.slice(0, 8)), digest: Array.from(out.slice(8)), tries: tries + BATCH });
        return;
      }
      nonce += BigInt(BATCH);
      tries += BATCH;
      const now = performance.now();
      if (now - lastReport > 1000) { postMessage({ type: "tries", id, tries }); lastReport = now; }
      // Let a "stop" message in.
      await new Promise((r) => setTimeout(r, 0));
    }
  } else if (m.type === "check") {
    // An answer from the native miner, checked here before it goes to the wallet (120M,
    // O-09): this browser's own best solution for that one nonce, if it reaches the bits.
    const out = wasm_bindgen.solve(m.challenge, m.bits, BigInt(m.nonce), 1);
    postMessage({ type: "checked", id: m.id, digest: out.length ? Array.from(out.slice(8)) : null });
  } else if (m.type === "stop") {
    job = null;
  }
};
