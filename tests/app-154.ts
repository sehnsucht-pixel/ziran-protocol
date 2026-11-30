// 154: the mainnet piece - ZIRAN's metadata names the site (154A); the upgrade key goes only
// to an autonomous Squads multisig with 2 to approve and a 7-day time lock, at a vault worked
// out from it that matches the one Squads shows (154B); the deploy script's mainnet mode
// (154D); the NFTs' descriptions say maturation starts again with each holder (154F); and
// (155) a transmuted NFT's card shows its opened still on the site, as wallets do.
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "child_process";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ChainView, fullHealth, newHealthCache } from "../client/src";
import { buildRefusal, idlFile } from "../app/src/build";

const load = (f: string) => import(path.resolve(f));
const read = (f: string) => fs.readFileSync(f, "utf8");

/** A Squads v4 Multisig account's bytes. */
async function multisigBytes(o: { config?: PublicKey; threshold: number; timeLock: number; members: number; collector?: boolean }) {
  const { MULTISIG_MARK } = await load("deploy/squads-check.mjs");
  const parts: Buffer[] = [Buffer.from(MULTISIG_MARK), Keypair.generate().publicKey.toBuffer(), (o.config ?? PublicKey.default).toBuffer()];
  const t = Buffer.alloc(2); t.writeUInt16LE(o.threshold); parts.push(t);
  const l = Buffer.alloc(4); l.writeUInt32LE(o.timeLock); parts.push(l);
  parts.push(Buffer.alloc(16));
  parts.push(o.collector ? Buffer.concat([Buffer.from([1]), Keypair.generate().publicKey.toBuffer()]) : Buffer.from([0]));
  parts.push(Buffer.from([254]));
  const n = Buffer.alloc(4); n.writeUInt32LE(o.members); parts.push(n);
  for (let i = 0; i < o.members; i++) parts.push(Keypair.generate().publicKey.toBuffer(), Buffer.from([7]));
  return Buffer.concat(parts);
}

describe("154B: the multisig the upgrade key goes to", () => {
  it("reads a Squads v4 multisig: approvals, time lock, members, config authority", async () => {
    const { parseMultisig, problems, SEVEN_DAYS } = await load("deploy/squads-check.mjs");
    for (const collector of [false, true]) {
      const m = parseMultisig(await multisigBytes({ threshold: 2, timeLock: SEVEN_DAYS, members: 3, collector }));
      assert.equal(m.threshold, 2);
      assert.equal(m.timeLock, 604_800);
      assert.lengthOf(m.members, 3);
      assert.equal(m.configAuthority, "11111111111111111111111111111111");
      assert.deepEqual(problems(m), [], "2 of 3, 7 days, autonomous: fine");
    }
  });

  it("refuses a multisig that couldn't keep the whitepaper's promise", async () => {
    const { parseMultisig, problems } = await load("deploy/squads-check.mjs");
    const bad = problems(parseMultisig(await multisigBytes({ config: Keypair.generate().publicKey, threshold: 1, timeLock: 3 * 86_400, members: 3 })));
    assert.lengthOf(bad, 3);
    assert.match(bad[0], /config authority/);
    assert.match(bad[1], /at least 2/);
    assert.match(bad[2], /7 days/);
    assert.throws(() => parseMultisig(Buffer.alloc(200)), /isn't a Squads multisig/);
  });

  it("works the vault out from the multisig (Squads v4's seeds), and the script must match it to the one Squads shows", async () => {
    const { vaultOf, SQUADS_V4 } = await load("deploy/squads-check.mjs");
    const ms = Keypair.generate().publicKey;
    const want = PublicKey.findProgramAddressSync([Buffer.from("multisig"), ms.toBuffer(), Buffer.from("vault"), Buffer.from([0])], new PublicKey(SQUADS_V4))[0].toBase58();
    assert.equal(vaultOf(ms.toBase58()), want);
    assert.notEqual(vaultOf(ms.toBase58(), 1), want);
    const sh = read("deploy/devnet.sh");
    assert.include(sh, 'CHECK=$(node deploy/squads-check.mjs "$RPC" "$MULTISIG")');
    assert.include(sh, '[ "$VAULT" = "$SHOWN_VAULT" ] || fail');
    assert.notInclude(sh, '--new-upgrade-authority "$SHOWN_VAULT"', "the key goes to the worked-out vault, never only the typed one");
  });
});

describe("154D: the deploy script's mainnet mode", () => {
  /** A copy of what `key` writes into, with deploy/mainnet.sh and stand-in key tools. */
  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mainnet-"));
    const repo = path.join(dir, "repo");
    for (const f of ["deploy/devnet.sh", "deploy/mainnet.sh", "deploy/program-addresses.json", "programs/ziran/src/lib.rs", "client/src/constants.ts"]) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.copyFileSync(f, path.join(repo, f));
    }
    // As before mainnet's own \`key\` (since 2026-11-28 the real list names mainnet's address).
    const list = path.join(repo, "deploy/program-addresses.json");
    const addrs = JSON.parse(fs.readFileSync(list, "utf8")); delete addrs["solana:mainnet"];
    fs.writeFileSync(list, JSON.stringify(addrs, null, 2) + "\n");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "solana-keygen"), `#!/usr/bin/env bash
if [ "$1" = new ]; then o=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && o="$2"; shift; done; printf 'Main1111111111111111111111111111111111111111' > "$o"; exit 0; fi
if [ "$1" = pubkey ]; then cat "$2"; echo; fi
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "solana"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
    const run = (args: string[], rpc: string | null) => {
      const env: Record<string, string> = { ...(process.env as Record<string, string>), HOME: dir, PATH: `${bin}:${process.env.PATH}` };
      delete env.ZIRAN_MAINNET_RPC;
      if (rpc !== null) env.ZIRAN_MAINNET_RPC = rpc;
      const r = spawnSync("bash", ["deploy/mainnet.sh", ...args], { cwd: repo, env, encoding: "utf8" });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    return { dir, repo, run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  it("needs your mainnet node, and refuses a devnet one", () => {
    const t = setup();
    const none = t.run(["status"], null);
    assert.equal(none.code, 1);
    assert.include(none.out, "export ZIRAN_MAINNET_RPC=");
    const dev = t.run(["status"], "https://devnet.helius-rpc.com/?api-key=X");
    assert.equal(dev.code, 1);
    assert.include(dev.out, "needs a mainnet one");
    t.done();
  });

  it("key: mainnet's own key and address, the program's line marked mainnet; devnet's entries left as they are", () => {
    const t = setup();
    const before = JSON.parse(read(path.join(t.repo, "deploy/program-addresses.json")));
    const constants = read(path.join(t.repo, "client/src/constants.ts"));
    const r = t.run(["key"], "https://mainnet.helius-rpc.com/?api-key=X");
    assert.equal(r.code, 0, r.out);
    assert.isTrue(fs.existsSync(path.join(t.dir, "ziran-keys", "mainnet-program.json")));
    const after = JSON.parse(read(path.join(t.repo, "deploy/program-addresses.json")));
    assert.equal(after["solana:mainnet"], "Main1111111111111111111111111111111111111111");
    assert.equal(after["solana:devnet"], before["solana:devnet"]);
    assert.include(read(path.join(t.repo, "programs/ziran/src/lib.rs")), 'declare_id!("Main1111111111111111111111111111111111111111"); // mainnet-address');
    assert.equal(read(path.join(t.repo, "client/src/constants.ts")), constants, "the client's devnet constant untouched");
    assert.include(r.out, "bash deploy/mainnet.sh build");
    t.done();
  });

  it("no fresh deploy on mainnet", () => {
    const t = setup();
    const r = t.run(["key", "--fresh"], "https://mainnet.helius-rpc.com/?api-key=X");
    assert.equal(r.code, 1);
    assert.include(r.out, "one mainnet program");
    t.done();
  });

  it("the site's build for mainnet reads deploy/mainnet's interface and mainnet's listed address", async () => {
    const s = { rpc: "https://api.mainnet-beta.solana.com", chain: "solana:mainnet", siteUrl: "https://ziranprotocol.org" };
    assert.equal(idlFile(s), "deploy/mainnet/ziran.json");
    assert.match(buildRefusal(s, "Main1", { "solana:mainnet": "" }), /No program address is committed for solana:mainnet/);
    assert.isNull(buildRefusal(s, "Main1", { "solana:mainnet": "Main1" }));
  });
});

describe("154A, 154F: what wallets and marketplaces show", () => {
  it("ZIRAN's metadata names the site, and the uploader sends it", () => {
    const m = JSON.parse(read("deploy/token/metadata.json"));
    assert.equal(m.external_url, "https://ziranprotocol.org");
    assert.deepEqual(m.extensions, { website: "https://ziranprotocol.org" });
    const up = read("deploy/token/upload-metadata.mjs");
    assert.include(up, "external_url: saved.external_url");
    assert.include(up, "extensions: saved.extensions");
  });

  it("every NFT's description ends with the maturation line, sealed and transmuted", async () => {
    const { MATURATION_LINE, sealedFile } = await load("deploy/nft/sealed.mjs");
    const { chapterFile } = await load("deploy/nft/upload-nfts.mjs");
    assert.include(MATURATION_LINE, "50% maturation with each new holder");
    assert.include(MATURATION_LINE, "other wallet");
    for (const c of [1, 42, 81]) {
      assert.isTrue(sealedFile(c, "https://arweave.net/S", "https://ziranprotocol.org").description.endsWith(MATURATION_LINE));
      assert.isTrue(chapterFile(c, "https://arweave.net/T", {}, true).description.endsWith(MATURATION_LINE));
    }
  });

  it("the rewrite puts up both sets of chapter files once, keeping the links before", async function () {
    this.timeout(60_000);
    const NFT = path.resolve("deploy/nft");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-154f-"));
    const nft = path.join(dir, "deploy", "nft");
    fs.mkdirSync(nft, { recursive: true });
    for (const f of fs.readdirSync(NFT)) {
      if (["node_modules", "staging", "art"].includes(f)) continue;
      fs.cpSync(path.join(NFT, f), path.join(nft, f), { recursive: true });
    }
    // What the uploader reads from outside its folder.
    fs.cpSync(path.resolve("app/public/chapters"), path.join(dir, "app", "public", "chapters"), { recursive: true });
    fs.mkdirSync(path.join(dir, "deploy", "token"), { recursive: true });
    fs.copyFileSync("deploy/token/metadata.json", path.join(dir, "deploy", "token", "metadata.json"));
    fs.rmSync(path.join(nft, "rewrite-154f.txt"), { force: true });
    const before = { sealed: read(path.join(nft, "chapters-uri.txt")).trim(), transmuted: read(path.join(nft, "transmuted-uri.txt")).trim() };
    let ids = 0;
    const uploaded: string[] = [];
    const turbo = {
      getFreeStatus: async () => ({ bytesRemaining: null }),
      uploadFolder: async ({ folderPath }: { folderPath: string }) => {
        uploaded.push(path.basename(folderPath));
        return { fileResponses: [], manifestResponse: { id: `new-${++ids}` } };
      },
    };
    const { rewriteMain } = await load(path.join(nft, "upload-nfts.mjs"));
    const log = console.log;
    console.log = () => {};
    try { await rewriteMain({ turbo, secret: new Uint8Array(64), gateway: "" }); } finally { console.log = log; }
    assert.deepEqual(uploaded, ["sealed", "transmuted"], "only the chapter files - the stills and pages are reused");
    assert.equal(read(path.join(nft, "chapters-uri.txt")).trim(), "https://arweave.net/new-1");
    assert.equal(read(path.join(nft, "transmuted-uri.txt")).trim(), "https://arweave.net/new-2");
    const record = read(path.join(nft, "rewrite-154f.txt"));
    assert.include(record, `# chapters-uri ${before.sealed}`);
    assert.include(record, `# transmuted-uri ${before.transmuted}`);
    const twelve = JSON.parse(read(path.join(nft, "staging", "sealed", "12.json")));
    assert.equal(twelve.image, `${read(path.join(nft, "sealed-art-uri.txt")).trim()}/12.jpg`, "pointing at the stills already up");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("155: a transmuted NFT's card shows its opened still", () => {
  it("the card itself shows the still wherever it's drawn - My NFTs as well as the NFT's page - gold only without one", () => {
    const card = read("app/src/pages/NftCard.tsx");
    assert.include(card, "transmutedStill(chapter, TRANSMUTED_ART)");
    assert.include(card, "onError={() => setFailed(true)}");
    assert.match(read("app/src/pages/Nfts.tsx"), /<NftCard [^>]*transmuted=\{n\.transmuted\}/);
    assert.notInclude(read("app/src/pages/NftDetail.tsx"), "transmutedStill(", "the page uses the card, not its own copy");
  });
});

describe("154G: the look for burns asks nothing of its own while none can be waiting", () => {
  /** A Core collection account's bytes: `minted` ever, `current` still existing. */
  function collection(minted: number, current: number) {
    const name = Buffer.from("Ziran Protocol"), uri = Buffer.from("https://arweave.net/c");
    const n = Buffer.alloc(4); n.writeUInt32LE(name.length);
    const u = Buffer.alloc(4); u.writeUInt32LE(uri.length);
    const c = Buffer.alloc(8); c.writeUInt32LE(minted, 0); c.writeUInt32LE(current, 4);
    return Buffer.concat([Buffer.from([5]), Buffer.alloc(32), n, name, u, uri, c]);
  }
  const COLLECTION = Keypair.generate().publicKey;
  async function view(current: number | null, ledger: { nftCount: number; burned: number } | null) {
    const v = new ChainView({ timing: { start: 0, first: 0, windowSecs: 10_800, meditationSecs: 43_200 }, addr: { collection: COLLECTION } } as any);
    const accounts = new Map();
    if (current !== null) accounts.set(COLLECTION.toBase58(), { data: collection(40, current) });
    v.snap = { slot: 1, readAt: 0, from: 0, to: 0, entries: new Map(), draws: new Map(), ledger, accounts };
    return v;
  }

  it("none waiting when Core counts as many NFTs as the program; can't say without the collection or the ledger", async () => {
    assert.isTrue((await view(37, { nftCount: 40, burned: 3 })).noBurnsWaiting());
    assert.isFalse((await view(36, { nftCount: 40, burned: 3 })).noBurnsWaiting(), "one burned from a wallet, not counted");
    assert.isUndefined((await view(null, { nftCount: 40, burned: 3 })).noBurnsWaiting());
    assert.isUndefined((await view(37, null)).noBurnsWaiting());
  });

  it("Health's 5-minute scan skips the burns read when the reading shows none waiting", async () => {
    let scans = 0;
    const z: any = { timing: { start: 10_000, first: 0, windowSecs: 10_800, meditationSecs: 43_200 }, async uncountedBurns() { scans++; return [7]; } };
    const r = { entry: async () => ({}), drawRecord: async () => null, noBurnsWaiting: () => true };
    const h = await fullHealth(z, 0, 6, r, newHealthCache(), 1_000_000);
    assert.equal(scans, 0);
    assert.equal(h.burnsUncounted, 0);
    await fullHealth(z, 0, 6, { ...r, noBurnsWaiting: () => undefined }, newHealthCache(), 1_000_000);
    assert.equal(scans, 1, "can't say: it reads, as before");
  });

  it("the helper watches the collection, and its look for burns asks the reading first", () => {
    const chores = read("client/src/chores.ts");
    assert.include(chores, "this.view.watch(z.addr.collection)");
    assert.include(chores, "this.view.noBurnsWaiting?.() === true ? new Set() : new Set(await this.z.uncountedBurns())");
    assert.include(read("app/src/pages/Keep.tsx"), "useViewSnap(z ? [z.addr.collection] : [])");
  });
});

describe("154B: the squads step, end to end against a stand-in chain", function () {
  this.timeout(60_000);
  const http = require("http");
  const { spawn } = require("child_process");
  const PROGRAM = "97djy6PSVgdaytXYkN32DyexEp99suB8SJ7dSBTyp3tD";
  const LAPTOP = "LaptopKey1111111111111111111111111111111111";

  /** Runs `mainnet.sh squads <multisig> <vault>` with the multisig served by a local node and
   *  stand-in `solana` tools; returns the output and the `solana` calls made. */
  async function squads(bytes: Buffer, owner: string, vaultGiven: (multisig: string) => string) {
    const { vaultOf } = await load("deploy/squads-check.mjs");
    const multisig = Keypair.generate().publicKey.toBase58();
    const server = http.createServer((req: any, res: any) => {
      let body = "";
      req.on("data", (d: any) => (body += d));
      req.on("end", () => {
        const q = JSON.parse(body);
        const value = q.params[0] === multisig ? { data: [bytes.toString("base64"), "base64"], owner, lamports: 1, executable: false, rentEpoch: 0, space: bytes.length } : null;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: { context: { slot: 1 }, value } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const rpc = `http://127.0.0.1:${server.address().port}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squads-"));
    const repo = path.join(dir, "repo");
    for (const f of ["deploy/devnet.sh", "deploy/mainnet.sh", "deploy/squads-check.mjs", "programs/ziran/src/lib.rs", "client/src/constants.ts"]) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.copyFileSync(f, path.join(repo, f));
    }
    fs.symlinkSync(path.resolve("node_modules"), path.join(repo, "node_modules"));
    fs.writeFileSync(path.join(repo, "deploy/program-addresses.json"), JSON.stringify({ "solana:mainnet": PROGRAM }));
    const bin = path.join(dir, "bin"), log = path.join(dir, "log"), handed = path.join(dir, "handed");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "solana-keygen"), `#!/usr/bin/env bash\necho ${LAPTOP}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "solana"), `#!/usr/bin/env bash
echo "$*" >> ${log}
case "$*" in
  *"program show"*) echo "Program Id: ${PROGRAM}"; if [ -f ${handed} ]; then echo "Authority: $(cat ${handed})"; else echo "Authority: ${LAPTOP}"; fi; exit 0;;
  *"set-upgrade-authority"*) a=""; while [ $# -gt 0 ]; do [ "$1" = --new-upgrade-authority ] && a="$2"; shift; done; echo "$a" > ${handed}; exit 0;;
  *account*) exit 0;;
esac
`, { mode: 0o755 });
    const given = vaultGiven(multisig);
    const out: string = await new Promise((resolve) => {
      const p = spawn("bash", ["deploy/mainnet.sh", "squads", multisig, given], { cwd: repo, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, ZIRAN_MAINNET_RPC: rpc, ZIRAN_DEVNET_TEST: "", ZIRAN_DEPLOYER: path.join(dir, "id.json") } });
      let o = "";
      p.stdout.on("data", (d: any) => (o += d));
      p.stderr.on("data", (d: any) => (o += d));
      p.on("close", (code: number) => resolve(`${o}\nexit ${code}`));
      p.stdin.end("yes\n");
    });
    server.close();
    const calls = fs.existsSync(log) ? read(log) : "";
    const result = { out, calls, handedTo: fs.existsSync(handed) ? read(handed).trim() : null, vault: vaultOf(multisig) };
    fs.rmSync(dir, { recursive: true, force: true });
    return result;
  }

  it("a good multisig and the vault Squads shows: the key goes to that vault", async () => {
    const { SQUADS_V4, SEVEN_DAYS, vaultOf } = await load("deploy/squads-check.mjs");
    const r = await squads(await multisigBytes({ threshold: 2, timeLock: SEVEN_DAYS, members: 3 }), SQUADS_V4, (m) => vaultOf(m));
    assert.include(r.out, "exit 0", r.out);
    assert.include(r.out, "time lock: 604800 seconds (7.00 days)");
    assert.equal(r.handedTo, r.vault);
  });

  it("a vault that isn't the multisig's: refused, nothing sent", async () => {
    const { SQUADS_V4, SEVEN_DAYS } = await load("deploy/squads-check.mjs");
    const r = await squads(await multisigBytes({ threshold: 2, timeLock: SEVEN_DAYS, members: 3 }), SQUADS_V4, () => Keypair.generate().publicKey.toBase58());
    assert.include(r.out, "exit 1");
    assert.include(r.out, "They must match");
    assert.isNull(r.handedTo);
    assert.notInclude(r.calls, "set-upgrade-authority");
  });

  it("no time lock, or not Squads' account: refused, nothing sent", async () => {
    const { SQUADS_V4, vaultOf } = await load("deploy/squads-check.mjs");
    const noLock = await squads(await multisigBytes({ threshold: 2, timeLock: 0, members: 3 }), SQUADS_V4, (m) => vaultOf(m));
    assert.include(noLock.out, "exit 1");
    assert.include(noLock.out, "the whitepaper promises 7 days");
    assert.isNull(noLock.handedTo);
    const notSquads = await squads(await multisigBytes({ threshold: 2, timeLock: 604_800, members: 3 }), "11111111111111111111111111111111", (m) => vaultOf(m));
    assert.include(notSquads.out, "isn't a Squads v4 multisig");
    assert.isNull(notSquads.handedTo);
  });
});
