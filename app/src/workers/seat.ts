// Finds seat proofs (84A) in a Web Worker: SHA-256 of "ziran-seat" + seed + NFT address +
// counter (8 bytes, little-endian) - 82 bytes, two blocks. The first block is fixed for
// one NFT and window, so it is hashed once and each counter costs one compression. The
// same code the benchmark page checked against SHA-256 (86D).
const K = new Int32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
const IV = new Int32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
const w = new Int32Array(64), out = new Int32Array(8), mid = new Int32Array(8);

function compress(H: Int32Array, o: Int32Array) {
  for (let i = 16; i < 64; i++) {
    const a = w[i - 15], b = w[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }
  let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  o[0] = (H[0] + a) | 0; o[1] = (H[1] + b) | 0; o[2] = (H[2] + c) | 0; o[3] = (H[3] + d) | 0;
  o[4] = (H[4] + e) | 0; o[5] = (H[5] + f) | 0; o[6] = (H[6] + g) | 0; o[7] = (H[7] + h) | 0;
}

let tail0 = 0, tail1 = 0, tail2 = 0;
function block2(lo: number, hi: number) {
  w[0] = tail0; w[1] = tail1;
  w[2] = tail2 | ((lo & 0xff) << 8) | ((lo >>> 8) & 0xff);
  w[3] = (((lo >>> 16) & 0xff) << 24) | (((lo >>> 24) & 0xff) << 16) | ((hi & 0xff) << 8) | ((hi >>> 8) & 0xff);
  w[4] = (((hi >>> 16) & 0xff) << 24) | (((hi >>> 24) & 0xff) << 16) | 0x8000;
  for (let i = 5; i < 15; i++) w[i] = 0;
  w[15] = 656;
}

let job = 0;
onmessage = (ev: MessageEvent) => {
  const m = ev.data;
  if (m.type === "stop") { job = 0; return; }
  if (m.type !== "mine") return;
  const id = (job = m.id);
  const seed: Uint8Array = m.seed, asset: Uint8Array = m.asset, target: Uint8Array = m.target;
  const msg = new Uint8Array(64);
  msg.set(new TextEncoder().encode("ziran-seat"), 0);
  msg.set(seed, 10);
  msg.set(asset.subarray(0, 22), 42);
  for (let i = 0; i < 16; i++) w[i] = (msg[4 * i] << 24) | (msg[4 * i + 1] << 16) | (msg[4 * i + 2] << 8) | msg[4 * i + 3];
  compress(IV, mid);
  const t = asset.subarray(22);
  tail0 = (t[0] << 24) | (t[1] << 16) | (t[2] << 8) | t[3];
  tail1 = (t[4] << 24) | (t[5] << 16) | (t[6] << 8) | t[7];
  tail2 = (t[8] << 24) | (t[9] << 16);
  const t0 = (target[0] << 24) | (target[1] << 16) | (target[2] << 8) | target[3];
  const bits: number = m.bits;
  const shift = 32 - bits; // bits <= 32
  let counter: number = m.from;
  let want: number = m.want;
  let hashes = 0;
  let last = performance.now();
  let lastSample = 0;
  // How many of a hash's first bits match the target's (for the live view, 92G).
  const matching = (h0: number) => Math.min(bits, Math.clz32(h0 ^ t0));
  const run = () => {
    if (job !== id) return;
    for (let i = 0; i < 50_000; i++) {
      const lo = counter % 4294967296, hi = Math.floor(counter / 4294967296);
      block2(lo | 0, hi | 0);
      compress(mid, out);
      if (((out[0] ^ t0) >>> shift) === 0) {
        postMessage({ type: "found", id, counter, h0: out[0] >>> 0 });
        if (--want <= 0) { postMessage({ type: "rate", id, hashes: hashes + i + 1, ms: performance.now() - last }); return; }
      }
      counter++;
    }
    hashes += 50_000;
    const now = performance.now();
    // A few of the hashes just tried, for watching (92G): one every ~150 ms is plenty.
    if (now - lastSample > 150) { postMessage({ type: "sample", id, h0: out[0] >>> 0, match: matching(out[0]) }); lastSample = now; }
    if (now - last > 1000) { postMessage({ type: "rate", id, hashes, ms: now - last }); hashes = 0; last = now; }
    setTimeout(run, 0);
  };
  run();
};
