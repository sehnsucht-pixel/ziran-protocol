// 166A-166C: a wallet's history counts what its mining key sends for it - the mints it makes
// for the wallet, and their fees and rent - and a history counted the old way is read again.
import { assert } from "chai";
import * as fs from "fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { HISTORY_VERSION, type WalletHistory, emptyHistory, instructionRoles, walletHistory } from "../client/src/history";
import { cached } from "../app/src/historycache";

const pk = (n: number) => new PublicKey(Buffer.alloc(32, n));
const programId = pk(7);
const me = pk(9);
const myKey = pk(10);
const other = pk(11);
const otherKey = pk(12);
const filler = pk(13);

const disc = (n: number) => Array.from({ length: 8 }, (_, i) => n * 10 + i);
const idl = {
  address: programId.toBase58(),
  metadata: { name: "z", version: "0.0.0", spec: "0.1.0" },
  instructions: [
    { name: "mint_nft", discriminator: disc(1), accounts: [{ name: "wallet" }, { name: "genesis" }], args: [] },
    { name: "mint_nft_by_key", discriminator: disc(2), accounts: [{ name: "key" }, { name: "holder" }, { name: "genesis" }], args: [] },
    { name: "submit_proofs_by_key", discriminator: disc(3), accounts: [{ name: "key" }, { name: "holder" }], args: [] },
  ],
  accounts: [], events: [], types: [],
};

/** A transaction: `keys` its accounts (the first pays), one instruction of the program
 *  with `ix` discriminator over `accts` (indexes into keys), `bal` each account's change in
 *  lamports apart from the fee, and its log lines. */
function tx(keys: PublicKey[], ix: number, accts: number[], bal: number[], logs: string[] = [], fee = 5_000) {
  const all = [...keys, programId];
  const pre = all.map(() => 1_000_000_000);
  const post = pre.map((p, i) => p + (bal[i] ?? 0) - (i === 0 ? fee : 0));
  return {
    blockTime: 1_000,
    meta: {
      fee, err: null, preBalances: pre, postBalances: post, loadedAddresses: { writable: [], readonly: [] },
      logMessages: [`Program ${programId.toBase58()} invoke [1]`, ...logs, `Program ${programId.toBase58()} success`],
    },
    transaction: {
      message: {
        getAccountKeys: () => ({ staticAccountKeys: all, get: (i: number) => all[i] }),
        compiledInstructions: [{ programIdIndex: all.length - 1, accountKeyIndexes: accts, data: Uint8Array.from(disc(ix)) }],
      },
    },
  };
}

function nodeWith(txs: any[]) {
  const conn = new Connection("http://127.0.0.1:1");
  const sigs = txs.map((_, i) => `sig${i + 1}`);
  const reads: number[] = [];
  (conn as any).getSignaturesForAddress = async (_w: PublicKey, o: { until?: string; before?: string; limit: number }) => {
    let list = [...sigs].reverse();
    if (o.until) list = list.slice(0, list.indexOf(o.until));
    if (o.before) list = list.slice(list.indexOf(o.before) + 1);
    return list.slice(0, o.limit).map((signature) => ({ signature, blockTime: 1_000 }));
  };
  (conn as any).getTransactions = async (s: string[]) => { reads.push(s.length); return s.map((x) => txs[Number(x.slice(3)) - 1]); };
  return { conn, reads };
}
const z = (conn: Connection) => ({ conn, program: { programId, idl } }) as any;
const quick = { sleep: async () => {} };
const minted = (n: number) => `Program log: NFT #${n} minted: chapter 1, window 3, draw 0`;

describe("166A: a mint counts when it's made for this wallet, whoever sent it", () => {
  it("the roles read from the program's own instructions", () => {
    const r = instructionRoles(idl);
    assert.deepEqual(r.get(Buffer.from(disc(1)).toString("hex")), { holder: 0, key: undefined, mint: true });
    assert.deepEqual(r.get(Buffer.from(disc(2)).toString("hex")), { holder: 1, key: 0, mint: true });
    assert.deepEqual(r.get(Buffer.from(disc(3)).toString("hex")), { holder: 1, key: 0, mint: false });
  });

  it("minted by its mining key: counted (was missed - the key paid, not the wallet)", async () => {
    const { conn } = nodeWith([tx([myKey, me, filler], 2, [0, 1, 2], [], [minted(28)])]);
    const h = await walletHistory(z(conn), me, undefined, quick);
    assert.deepEqual(h.minted, [28]);
  });

  it("minted by the wallet itself: counted, as before", async () => {
    const { conn } = nodeWith([tx([me, filler], 1, [0, 1], [], [minted(5)])]);
    const h = await walletHistory(z(conn), me, undefined, quick);
    assert.deepEqual(h.minted, [5]);
  });

  it("a mint for someone else, though it names this wallet somewhere: not counted", async () => {
    const { conn } = nodeWith([tx([otherKey, other, me], 2, [0, 1, 2], [], [minted(40)])]);
    const h = await walletHistory(z(conn), me, undefined, quick);
    assert.deepEqual(h.minted, []);
  });
});

describe("166B: what its mining key pays for it counts in its costs", () => {
  it("a key's proofs for this wallet: the fee and the key's rent counted, said as sent by the key", async () => {
    const { conn } = nodeWith([
      tx([myKey, me], 3, [0, 1], [-2_000_000]), // the key puts down rent
      tx([myKey, me, filler], 2, [0, 1, 2], [1_500_000], [minted(3)]), // a ticket's rent back to the key
    ]);
    const h = await walletHistory(z(conn), me, undefined, quick);
    assert.equal(h.fees, 10_000);
    assert.equal(h.rentPaid, 2_000_000);
    assert.equal(h.rentBack, 1_500_000);
    assert.equal(h.byKey, 2);
  });

  it("the wallet's own: as before, and not counted as the key's", async () => {
    const { conn } = nodeWith([tx([me, filler], 1, [0, 1], [-3_000_000])]);
    const h = await walletHistory(z(conn), me, undefined, quick);
    assert.equal(h.fees, 5_000);
    assert.equal(h.rentPaid, 3_000_000);
    assert.equal(h.byKey, 0);
  });

  it("another wallet's key, in a transaction that names this one: not this wallet's cost", async () => {
    const { conn } = nodeWith([tx([otherKey, other, me], 3, [0, 1], [-2_000_000])]);
    const h = await walletHistory(z(conn), me, undefined, quick);
    assert.equal(h.fees, 0);
    assert.equal(h.rentPaid, 0);
    assert.equal(h.byKey, 0);
  });

  it("the You page says so", () => {
    const you = fs.readFileSync("app/src/pages/You.tsx", "utf8");
    assert.include(you, "including its mining key's for it");
  });
});

describe("166C: a history counted the old way is read again from the start", () => {
  const three = () => nodeWith([
    tx([myKey, me, filler], 2, [0, 1, 2], [], [minted(1)]),
    tx([myKey, me, filler], 2, [0, 1, 2], [], [minted(2)]),
    tx([myKey, me], 3, [0, 1], []),
  ]);

  it("an old one (no version) carries on nothing: every transaction read, the mints found", async () => {
    const old: WalletHistory = { ...emptyHistory(me), newest: "sig3", transactions: 3, version: undefined };
    const { conn, reads } = three();
    const h = await walletHistory(z(conn), me, old, quick);
    assert.deepEqual(reads, [3]);
    assert.deepEqual(h.minted, [1, 2]);
    assert.equal(h.version, HISTORY_VERSION);
  });

  it("a current one carries on from where it stopped, as before", async () => {
    const { conn: c1 } = three();
    const first = await walletHistory(z(c1), me, undefined, quick);
    const { conn: c2, reads } = three();
    await walletHistory(z(c2), me, first, quick);
    assert.deepEqual(reads, []);
  });

  it("the browser's copy of an old one isn't shown or carried on", () => {
    const store: Record<string, string> = {};
    (globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
    store.old = JSON.stringify({ ...emptyHistory(me), version: undefined });
    store.now = JSON.stringify(emptyHistory(me));
    assert.isUndefined(cached("old"));
    assert.equal(cached("now")?.version, HISTORY_VERSION);
    delete (globalThis as any).localStorage;
  });
});
