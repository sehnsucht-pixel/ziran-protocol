// Solves ticket puzzles with drillx in the browser (83A, 89H). Built from ORE's
// open-source crate by tools/drillx-wasm (see its README to rebuild these two files).
importScripts("drillx_wasm.js");
const ready = wasm_bindgen("drillx_wasm_bg.wasm");
let job = null;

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
      const out = wasm_bindgen.solve(m.challenge, m.bits, nonce, 25);
      if (out.length) {
        postMessage({ type: "solved", id, nonce: Array.from(out.slice(0, 8)), digest: Array.from(out.slice(8)), tries: tries + 25 });
        return;
      }
      nonce += 25n;
      tries += 25;
      const now = performance.now();
      if (now - lastReport > 1000) { postMessage({ type: "tries", id, tries }); lastReport = now; }
      // Let a "stop" message in.
      await new Promise((r) => setTimeout(r, 0));
    }
  } else if (m.type === "stop") {
    job = null;
  }
};
