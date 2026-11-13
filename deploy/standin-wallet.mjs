// A stand-in wallet that follows the Wallet Standard, as Phantom, Solflare and Backpack do (114B):
// a script put into the page before it loads. It signs with a test key, "approves" after a
// 2.5 s pause as a person would, and counts the approvals it's asked for and the transactions in
// each (window.__testWallet). Used by deploy/wallet-check.mjs and deploy/rpc-meter.mjs (135D).
const b64url = (b) => Buffer.from(b).toString("base64url");
/** The stand-in wallet's script for key `me`; `decline`: it declines its first request. */
export const walletScript = (me, decline = false) => `(() => {
  const seed = "${b64url(me.secretKey.slice(0, 32))}", pub = "${b64url(me.publicKey.toBytes())}";
  const address = "${me.publicKey.toBase58()}";
  const pubBytes = Uint8Array.from(atob(pub.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const decline = ${decline ? "1" : "0"};
  const stats = window.__testWallet = { asked: 0, txs: 0, declined: 0, sizes: [] };
  let key = null;
  const sign = async (msg) => {
    key = key || await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: seed, x: pub }, { name: "Ed25519" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, msg));
  };
  const shortvec = (b, o) => { let n = 0, s = 0, i = o; for (;;) { const x = b[i++]; n |= (x & 0x7f) << s; if (!(x & 0x80)) break; s += 7; } return [n, i]; };
  const signTx = async (bytes) => {
    const [nsig, at] = shortvec(bytes, 0);
    const msgStart = at + nsig * 64;
    const msg = bytes.slice(msgStart);
    // A legacy message: 3 header bytes, then the account keys; signers come first.
    const [nkeys, keysAt] = shortvec(msg, 3);
    let idx = -1;
    for (let i = 0; i < Math.min(nkeys, nsig); i++) {
      const k = msg.slice(keysAt + i * 32, keysAt + (i + 1) * 32);
      if (k.every((x, j) => x === pubBytes[j])) { idx = i; break; }
    }
    if (idx < 0) throw new Error("not this wallet's transaction");
    const out = bytes.slice();
    out.set(await sign(msg), at + idx * 64);
    return out;
  };
  const account = { address, publicKey: pubBytes, chains: ["solana:devnet", "solana:localnet"], features: ["solana:signTransaction"] };
  const wallet = {
    version: "1.0.0",
    name: "Test Wallet",
    icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#4a7"/></svg>'),
    chains: ["solana:devnet", "solana:localnet"],
    accounts: [account],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signTransaction: async (...inputs) => {
          stats.asked++;
          stats.sizes.push(inputs.length);
          // A person reading the request and pressing Approve.
          await new Promise((r) => setTimeout(r, 2500));
          if (decline && stats.declined === 0) { stats.declined++; const e = new Error("User rejected the request."); e.code = 4001; throw e; }
          stats.txs += inputs.length;
          return Promise.all(inputs.map(async (i) => ({ signedTransaction: await signTx(i.transaction) })));
        },
      },
    },
  };
  const callback = ({ register }) => register(wallet);
  try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: callback })); } catch {}
  try { window.addEventListener("wallet-standard:app-ready", ({ detail: api }) => callback(api)); } catch {}
})();`;

