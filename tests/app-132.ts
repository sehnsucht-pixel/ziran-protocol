// 126L and 126M (132A-132E): the Mine page says what the miner is really doing, and a page
// connected with a different wallet from the one that last held NFTs here says so.
import { assert } from "chai";
import { minerLine, minerStatus, minerTag } from "../app/src/minerstatus";
import { lastNftWallet, noteNftWallet, nftWalletKey, otherWalletLine } from "../app/src/walletmemo";
import type { Store } from "../app/src/proofstore";

const seat = (state: string, onChain: number, found: number) => ({ state, onChain, found });

describe("what the miner is really doing (126L, 132A)", () => {
  it("stopped, between windows, still looking, or no NFTs - never 'Running'", () => {
    assert.equal(minerStatus(false, 4, 3, []).kind, "stopped");
    assert.equal(minerStatus(true, null, 3, []).kind, "between");
    assert.equal(minerStatus(true, 4, null, []).kind, "loading");
    assert.equal(minerStatus(true, 4, 0, []).kind, "no-nfts");
    for (const s of [minerStatus(false, 4, 3, []), minerStatus(true, null, 3, []), minerStatus(true, 4, 0, [])]) assert.isFalse(minerTag(s).text === "Running");
  });

  it("every seat full on the chain: says so, and when mining resumes", () => {
    const s = minerStatus(true, 11, 5, Array(5).fill(seat("full", 50, 0)));
    assert.deepEqual(s, { kind: "all-full", seats: 5, window: 11, onChain: true });
    assert.equal(minerTag(s).text, "All seats full");
    assert.equal(minerLine(s, "1:42"), "All 5 seats full for window 12 - mining resumes when window 13 opens, in 1:42.");
  });

  it("every seat's proofs found but some not yet sent: filled, waiting to be sent", () => {
    const s = minerStatus(true, 11, 2, [seat("full", 50, 0), seat("waiting", 10, 40)]);
    assert.equal(s.kind, "all-full");
    assert.equal(minerTag(s).text, "All seats filled");
    assert.include(minerLine(s, "0:30")!, "waiting to be sent");
  });

  it("a seat still to fill: Running, with nothing more to say", () => {
    const s = minerStatus(true, 11, 2, [seat("full", 50, 0), seat("mining", 0, 12)]);
    assert.equal(s.kind, "running");
    assert.deepEqual(minerTag(s), { text: "Running", on: true });
    assert.isNull(minerLine(s, "1:00"));
  });

  it("the lines for no NFTs and between windows", () => {
    assert.include(minerLine({ kind: "no-nfts" }, "")!, "holds no NFTs");
    assert.include(minerLine({ kind: "between" }, "")!, "next window");
  });
});

describe("the wallet that last held NFTs here (126M, 132D)", () => {
  function memStore(): Store {
    const d = new Map<string, string>();
    return { getItem: (k) => d.get(k) ?? null, setItem: (k, v) => { d.set(k, v); }, removeItem: (k) => { d.delete(k); } };
  }
  const short = (a: string) => `${a.slice(0, 4)}…`;
  const K = nftWalletKey({ program: { programId: { toBase58: () => "P" } }, timing: { start: 7 } });

  it("remembered only when it holds NFTs; a wallet holding none doesn't replace it", () => {
    const s = memStore();
    noteNftWallet(s, K, { address: "AAAAxx", name: "Phantom" }, 3);
    noteNftWallet(s, K, { address: "BBBBxx", name: "Solflare" }, 0);
    assert.deepEqual(lastNftWallet(s, K), { address: "AAAAxx", name: "Phantom" });
  });

  it("another wallet connected: the warning names both; the same one, or none remembered: nothing", () => {
    const last = { address: "AAAAxx", name: "Phantom" };
    assert.equal(otherWalletLine(last, "BBBBxx", short), "Connected: BBBB…. NFTs were last mined here with AAAA… (Phantom). Switch wallets if you meant that one.");
    assert.isNull(otherWalletLine(last, "AAAAxx", short));
    assert.isNull(otherWalletLine(null, "BBBBxx", short));
  });

  it("the new wallet seen holding NFTs takes over, and the warning goes", () => {
    const s = memStore();
    noteNftWallet(s, K, { address: "AAAAxx", name: "Phantom" }, 3);
    noteNftWallet(s, K, { address: "BBBBxx", name: "Solflare" }, 1);
    assert.isNull(otherWalletLine(lastNftWallet(s, K), "BBBBxx", short));
  });

  it("damaged storage or storage off: no warning, nothing breaks", () => {
    const s = memStore();
    s.setItem(K, "{oops");
    assert.isNull(lastNftWallet(s, K));
    assert.isNull(lastNftWallet(null, K));
    noteNftWallet(null, K, { address: "A", name: "x" }, 2);
  });
});
