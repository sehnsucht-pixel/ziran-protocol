// What deploy/devnet.sh relies on in the repository (121A, 121C): the lines it writes devnet's
// address into, and the files it reads. The script itself was run end to end on a local chain
// (ARCHITECTURE.md, 121); this keeps the repository in the shape it expects.
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "child_process";

const read = (p: string) => fs.readFileSync(p, "utf8");

describe("what deploy/devnet.sh writes into and reads (121)", () => {
  it("the program has a local address for localnet builds and a marked devnet line for the rest", () => {
    const lib = read("programs/ziran/src/lib.rs");
    assert.match(lib, /#\[cfg\(feature = "localnet"\)\]\ndeclare_id!\("71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"\);/);
    assert.match(lib, /#\[cfg\(not\(feature = "localnet"\)\)\]\ndeclare_id!\("[1-9A-HJ-NP-Za-km-z]{32,44}"\); \/\/ (devnet|mainnet)-address\n/);
    assert.equal((lib.match(/declare_id!/g) ?? []).length, 2);
  });

  it("the client's devnet constant and the list of addresses agree with the program's line", () => {
    const lib = read("programs/ziran/src/lib.rs");
    // 154D: the program's line carries the address of the chain it's marked for.
    const [, inLib, chain] = /declare_id!\("([1-9A-HJ-NP-Za-km-z]+)"\); \/\/ (devnet|mainnet)-address/.exec(lib)!;
    const addresses = JSON.parse(read("deploy/program-addresses.json"));
    if (chain === "mainnet") assert.equal(inLib, addresses["solana:mainnet"], "the mainnet line is the listed mainnet address");
    const listed = addresses["solana:devnet"];
    const constants = read("client/src/constants.ts");
    const line = /^export const DEVNET_PROGRAM_ID: PublicKey \| null = (.*); \/\/ devnet-address$/m.exec(constants);
    assert.ok(line, "the client's marked line");
    if (!listed) {
      assert.equal(line![1], "null", "no address yet: the client says so");
      assert.equal(inLib, "71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW", "and the program's devnet line still stands in with the local one");
    } else {
      if (chain === "devnet") assert.equal(inLib, listed);
      assert.equal(line![1], `new PublicKey("${listed}")`);
    }
  });

  it("the local scripts build the interface with localnet, so it carries the local address", () => {
    for (const f of ["deploy/test-ziran.sh", "deploy/play.sh"]) assert.match(read(f), /anchor idl build -p ziran [^\n]*-- --features localnet/, f);
  });

  it("Vercel builds the site alone, from the repository's top", () => {
    const v = JSON.parse(read("vercel.json"));
    assert.equal(v.outputDirectory, "app/dist");
    assert.include(v.installCommand, "npm ci");
    assert.equal(v.buildCommand, "cd app && npx vite build");
  });

  it("the link files the build checks exist", () => {
    for (const f of ["deploy/token/metadata-uri.txt", "deploy/nft/collection-uri.txt", "deploy/nft/chapters-uri.txt", "deploy/nft/transmuted-uri.txt", "deploy/nft/transmuted-art-uri.txt"])
      assert.isTrue(fs.existsSync(f), f);
  });
});

describe("devnet.sh close-old says when its lookup failed (126O, 133D)", () => {
  /** Runs close-old with a stand-in `solana` whose program lookups print `show` and end with `code`. */
  function run(show: string, code: number, opts: { rpc?: string; failFirst?: number } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closeold-"));
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // failFirst: the first lookups answer 429, as a node limiting requests does.
    const count = path.join(dir, "count");
    fs.writeFileSync(path.join(bin, "solana"), `#!/usr/bin/env bash\ncase "$*" in *--programs*|*--buffers*) n=$(cat ${count} 2>/dev/null || echo 0); echo $((n+1)) > ${count}; if [ $n -lt ${opts.failFirst ?? 0} ]; then echo "Error: HTTP status client error (429 Too Many Requests)"; exit 1; fi; printf '%b\\n' ${JSON.stringify(show)}; exit ${code};; *balance*) echo "1 SOL";; esac\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "solana-keygen"), "#!/usr/bin/env bash\necho LaptopKey1111111111111111111111111111111111\n", { mode: 0o755 });
    const r = spawnSync("bash", ["deploy/devnet.sh", "close-old"], {
      env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, ZIRAN_DEVNET_RPC: opts.rpc ?? "https://devnet.helius-rpc.com/?api-key=SECRET", CLOSE_OLD_WAIT: "0", ZIRAN_DEPLOYER: path.join(dir, "id.json") },
      encoding: "utf8", input: "no\n",
    });
    fs.rmSync(dir, { recursive: true, force: true });
    return { code: r.status, out: r.stdout + r.stderr };
  }

  it("a failed lookup is said, with the node (its key hidden) and the command to try - not 'none'", () => {
    const r = run("Error: 429 Too Many Requests", 1);
    assert.equal(r.code, 1);
    assert.include(r.out, "Couldn't look up the laptop key's programs");
    assert.include(r.out, "429 Too Many Requests");
    assert.include(r.out, "api-key=***");
    assert.notInclude(r.out, "SECRET");
    assert.include(r.out, "ZIRAN_DEVNET_RPC=https://api.devnet.solana.com bash deploy/devnet.sh close-old");
    assert.notMatch(r.out, /^\s*none/m);
  });

  it("a lookup that worked and found nothing says none, and that it worked", () => {
    const r = run("Program Id | Slot | Authority | Balance", 0);
    assert.equal(r.code, 0);
    assert.include(r.out, "none (the lookup on");
  });

  it("what it finds is listed before anything is closed", () => {
    const r = run("Program Id | Slot | Authority | Balance\nHw5DuP9x2bTq7CkKz3Jm8RfVnYgLsE4aWp6NoQ1tUiXy | 5 | LaptopKey | 1 SOL", 0);
    assert.include(r.out, "program Hw5DuP9x2bTq7CkKz3Jm8RfVnYgLsE4aWp6NoQ1tUiXy");
  });

  it("a node limiting requests (429) is waited out and tried again (134A)", () => {
    const r = run("Program Id | Slot | Authority | Balance", 0, { failFirst: 2 });
    assert.equal(r.code, 0);
    assert.include(r.out, "trying again in 15 s (1 of 3)");
    assert.include(r.out, "none (the lookup on");
  });

  it("still refused on devnet's public node: try again later, not 'try the public node' (134A)", () => {
    const r = run("Error: 429 Too Many Requests", 1, { rpc: "https://api.devnet.solana.com" });
    assert.equal(r.code, 1);
    assert.include(r.out, "(3 of 3)");
    assert.include(r.out, "Try again in a few minutes");
    assert.notInclude(r.out, "ZIRAN_DEVNET_RPC=https://api.devnet.solana.com bash");
  });
});

describe("devnet.sh key --fresh: a new address for a fresh deploy (126P, 144A)", () => {
  /** A copy of the files `key` writes into, a stand-in `solana` (`deployed`: the addresses with a
   *  program on the chain) and `solana-keygen`, and a home with `keys` in ~/ziran-keys. */
  function setup(deployed: string[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keyfresh-"));
    const repo = path.join(dir, "repo");
    for (const f of ["deploy/devnet.sh", "deploy/program-addresses.json", "programs/ziran/src/lib.rs", "client/src/constants.ts"]) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.copyFileSync(f, path.join(repo, f));
    }
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // solana-keygen: `new -o f` writes a made-up address into f; `pubkey f` prints it.
    fs.writeFileSync(path.join(bin, "solana-keygen"), `#!/usr/bin/env bash
if [ "$1" = new ]; then o=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && o="$2"; shift; done; n=$(cat ${dir}/n 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${dir}/n; printf 'Fresh%s1111111111111111111111111111111111111' "$n" | cut -c1-44 > "$o"; exit 0; fi
if [ "$1" = pubkey ]; then cat "$2"; echo; fi
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "solana"), `#!/usr/bin/env bash
for a in ${deployed.join(" ")}; do case "$*" in *"program show $a"*) echo "Program Id: $a"; exit 0;; esac; done
exit 1
`, { mode: 0o755 });
    const run = (...args: string[]) => {
      const r = spawnSync("bash", ["deploy/devnet.sh", "key", ...args], { cwd: repo, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const keys = path.join(dir, "ziran-keys");
    const listed = () => JSON.parse(fs.readFileSync(path.join(repo, "deploy/program-addresses.json"), "utf8"))["solana:devnet"];
    return { dir, repo, run, keys, listed, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  it("without --fresh, a written address another key's is refused, and says how to start fresh", () => {
    const t = setup([]);
    const r = t.run();
    assert.equal(r.code, 1);
    assert.include(r.out, "already names");
    assert.include(r.out, "key --fresh");
    t.done();
  });

  it("--fresh: the deployed program's key kept aside, a new one made and its address written everywhere", () => {
    const t = setup([]);
    const old = t.listed();
    // The key of the program deployed now.
    fs.mkdirSync(t.keys, { recursive: true });
    fs.writeFileSync(path.join(t.keys, "devnet-program.json"), old);
    const t2 = { ...t };
    fs.writeFileSync(path.join(t.dir, "bin", "solana"), `#!/usr/bin/env bash
case "$*" in *"program show ${old}"*) echo "Program Id: ${old}"; exit 0;; esac
exit 1
`, { mode: 0o755 });
    const r = t2.run("--fresh");
    assert.equal(r.code, 0, r.out);
    assert.equal(fs.readFileSync(path.join(t.keys, "devnet-program-run1.json"), "utf8"), old, "the old key kept, not deleted");
    const fresh = fs.readFileSync(path.join(t.keys, "devnet-program.json"), "utf8").trim();
    assert.notEqual(fresh, old);
    assert.equal(t.listed(), fresh);
    assert.include(fs.readFileSync(path.join(t.repo, "programs/ziran/src/lib.rs"), "utf8"), `declare_id!("${fresh}"); // devnet-address`);
    assert.include(fs.readFileSync(path.join(t.repo, "client/src/constants.ts"), "utf8"), `new PublicKey("${fresh}"); // devnet-address`);
    assert.include(r.out, "close-old");
    // Run again: the new key isn't deployed yet, so it's kept - not set aside for another.
    const again = t2.run("--fresh");
    assert.equal(again.code, 0, again.out);
    assert.include(again.out, "isn't deployed yet");
    assert.equal(fs.readFileSync(path.join(t.keys, "devnet-program.json"), "utf8").trim(), fresh);
    assert.isFalse(fs.existsSync(path.join(t.keys, "devnet-program-run2.json")));
    t.done();
  });
});

describe("devnet.sh won't deploy or set up Genesis from another address's build (144b)", () => {
  /** A copy of the repository's files the steps read, with build.txt and the interface for
   *  `builtFor`, the address written `address`, and stand-in tools: the program `deployed` or not. */
  function run(step: string[], builtFor: string, address: string, deployed: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stale-"));
    const repo = path.join(dir, "repo");
    for (const f of ["deploy/devnet.sh", "programs/ziran/src/lib.rs", "client/src/constants.ts"]) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.copyFileSync(f, path.join(repo, f));
    }
    fs.writeFileSync(path.join(repo, "deploy/program-addresses.json"), JSON.stringify({ "solana:devnet": address }));
    fs.mkdirSync(path.join(repo, "deploy/devnet"), { recursive: true });
    fs.writeFileSync(path.join(repo, "deploy/devnet/build.txt"), `program: ${builtFor}\ncommit: abc\nhash: HASH\n`);
    fs.writeFileSync(path.join(repo, "deploy/devnet/ziran.json"), JSON.stringify({ address: builtFor }));
    fs.mkdirSync(path.join(repo, "target/deploy"), { recursive: true });
    fs.writeFileSync(path.join(repo, "target/deploy/ziran.so"), "so");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "solana-verify"), "#!/usr/bin/env bash\necho HASH\n", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "solana-keygen"), "#!/usr/bin/env bash\necho LaptopKey1111111111111111111111111111111111\n", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "solana"), `#!/usr/bin/env bash\ncase "$*" in *"program show"*) ${deployed ? `echo "Program Id: ${address}"; echo "Authority: LaptopKey1111111111111111111111111111111111"; exit 0` : "exit 1"};; *deploy*) echo DEPLOYED-SENT; exit 0;; *balance*) echo "50 SOL";; *rent*) echo "Rent-exempt minimum: 1 SOL";; *account*) exit 1;; esac\n`, { mode: 0o755 });
    const r = spawnSync("bash", ["deploy/devnet.sh", ...step], { cwd: repo, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, ZIRAN_DEPLOYER: path.join(dir, "id.json") }, encoding: "utf8", input: "yes\n" });
    fs.rmSync(dir, { recursive: true, force: true });
    return { code: r.status, out: r.stdout + r.stderr };
  }
  const RUN1 = "B2ANi9Nt8DuhpM4eq5uDA7KZ3PJvFB6iGHhVwqkEGLwd", FRESH = "97djy6PSVgdaytXYkN32DyexEp99suB8SJ7dSBTyp3tD";

  it("deploy: run 1's build at the fresh address is refused - nothing sent - and says to build", () => {
    const r = run(["deploy"], RUN1, FRESH, false);
    assert.equal(r.code, 1);
    assert.include(r.out, `is the build for ${RUN1}, not ${FRESH}`);
    assert.include(r.out, "devnet.sh build");
    assert.notInclude(r.out, "DEPLOYED-SENT");
  });
  it("init: run 1's interface at the fresh address is refused - it read run 1's Genesis before", () => {
    const r = run(["init", "2030-01-01 18:00 CST"], RUN1, FRESH, true);
    assert.equal(r.code, 1);
    assert.include(r.out, `is the interface for ${RUN1}, not ${FRESH}`);
  });
  it("status says when the build is another address's", () => {
    const r = run(["status"], RUN1, FRESH, true);
    assert.include(r.out, `for ${RUN1}, NOT this address: run build`);
  });
});

/** An upgrade of FRESH from a build of `soBytes` bytes, against a program on the chain with
   *  room for `has`; every `solana` call is written to a log, in order. `genesis`: whether Genesis
   *  is set up there. */
function spawnUpgrade(soBytes: number, has: number, genesisOnChain: number | null, dropWrites = false) {
  const genesis = genesisOnChain !== null;
    const FRESH = "97djy6PSVgdaytXYkN32DyexEp99suB8SJ7dSBTyp3tD";
    // Hashes as solana-verify prints them: 64 hex characters.
    const OLD = "a".repeat(64), NEW = "b".repeat(64);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-"));
    const repo = path.join(dir, "repo");
    for (const f of ["deploy/devnet.sh", "programs/ziran/src/lib.rs", "client/src/constants.ts"]) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.copyFileSync(f, path.join(repo, f));
    }
    fs.writeFileSync(path.join(repo, "deploy/program-addresses.json"), JSON.stringify({ "solana:devnet": FRESH }));
    fs.mkdirSync(path.join(repo, "deploy/devnet"), { recursive: true });
    fs.writeFileSync(path.join(repo, "deploy/devnet/build.txt"), `program: ${FRESH}\ncommit: abc\nhash: ${NEW}\n`);
    // The build's interface: a genesis record of 8 + 8 = 16 bytes (146C).
    fs.writeFileSync(path.join(repo, "deploy/devnet/ziran.json"), JSON.stringify({ address: FRESH, types: [{ name: "GenesisRecord", type: { kind: "struct", fields: [{ name: "a", type: "u64" }] } }] }));
    fs.mkdirSync(path.join(repo, "target/deploy"), { recursive: true });
    fs.writeFileSync(path.join(repo, "target/deploy/ziran.so"), Buffer.alloc(soBytes, 1)); // not zeros: an empty buffer must differ
    const bin = path.join(dir, "bin"), log = path.join(dir, "log"), sent = path.join(dir, "sent"), buf = path.join(dir, "buffer");
    fs.mkdirSync(bin);
    // The chain's hash is the old one until the upgrade is sent, then the build's.
    fs.writeFileSync(path.join(bin, "solana-verify"), `#!/usr/bin/env bash\ncase "$1" in get-executable-hash) echo ${NEW};; get-program-hash) [ -f ${sent} ] && echo ${NEW} || echo ${OLD};; esac\n`, { mode: 0o755 });
    // 156A: \`new -o f\` writes the buffer's made-up address into f; \`pubkey\` prints it, else the laptop key's.
    fs.writeFileSync(path.join(bin, "solana-keygen"), `#!/usr/bin/env bash
case "$1" in
  new) while [ $# -gt 0 ]; do [ "$1" = -o ] && o="$2"; shift; done; echo BufferKey11111111111111111111111111111111111 > "$o";;
  pubkey) if [ -f "$2" ] && grep -q BufferKey "$2"; then cat "$2"; else echo LaptopKey1111111111111111111111111111111111; fi;;
  *) echo LaptopKey1111111111111111111111111111111111;;
esac
`, { mode: 0o755 });
    // The upload (156A): write-buffer fills the buffer with the build - or, dropWrites, leaves it zeros, as
    // mainnet's first deploy did (2026-11-28); dump reads it back.
    fs.writeFileSync(path.join(bin, "solana"), `#!/usr/bin/env bash
echo "$*" >> ${log}
case "$*" in
  *"program show"*) echo "Program Id: ${FRESH}"; echo "Authority: LaptopKey1111111111111111111111111111111111"; echo "Data Length: ${has} (0x0) bytes"; exit 0;;
  *"program extend"*) echo "Extended Program Id ${FRESH} by $5 bytes"; exit 0;;
  *"program write-buffer"*) ${dropWrites ? `head -c ${soBytes} /dev/zero > ${buf}` : `cp target/deploy/ziran.so ${buf}`}; exit 0;;
  *"program dump"*) cp ${buf} "\${@: -1}"; exit 0;;
  *"program deploy"*) touch ${sent}; echo "Signature: x"; exit 0;;
  *balance*) echo "50 SOL";;
  *rent*) echo "Rent-exempt minimum: 0.14 SOL";;
  *account*json*) ${genesis ? `echo '{"account":{"space":${genesisOnChain}}}'; exit 0` : "exit 1"};;
  *account*) ${genesis ? "exit 0" : "exit 1"};;
esac
`, { mode: 0o755 });
    const r = spawnSync("bash", ["deploy/devnet.sh", "deploy"], {
      cwd: repo,
      env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, ZIRAN_DEPLOYER: path.join(dir, "id.json"), EXTEND_WAIT: "0", NODE_PATH: path.resolve("node_modules") },
      encoding: "utf8", input: "yes\n",
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
    fs.rmSync(dir, { recursive: true, force: true });
    return { code: r.status, out: r.stdout + r.stderr, calls };
}

describe("devnet.sh upgrades a grown program: room first, on its own (147)", () => {
  const run = (soBytes: number, has: number, genesis: boolean) => spawnUpgrade(soBytes, has, genesis ? 16 : null);
  const order = (calls: string[], what: string) => calls.findIndex((c) => c.includes(what));

  it("a bigger build: room given first (the growth plus 20,480 to spare), then the upgrade", () => {
    const r = run(1_000, 900, true);
    assert.equal(r.code, 0, r.out);
    assert.include(r.out, "The program has grown: 1000 bytes against the 900");
    const extend = r.calls.find((c) => c.includes("program extend"))!;
    assert.include(extend, "97djy6PSVgdaytXYkN32DyexEp99suB8SJ7dSBTyp3tD 20580", "100 more, and 20,480 to spare");
    assert.isBelow(order(r.calls, "program extend"), order(r.calls, "program deploy"), "room before the upgrade, in its own call");
    assert.include(r.out, `matches the build: ${"b".repeat(64)}`);
  });

  it("a build that fits: no room given", () => {
    const r = run(800, 900, true);
    assert.equal(r.code, 0, r.out);
    assert.equal(order(r.calls, "program extend"), -1);
    assert.notInclude(r.out, "has grown");
  });

  it("after an upgrade with Genesis set up: no 'Next: init'", () => {
    const r = run(800, 900, true);
    assert.include(r.out, "Upgraded in place: Genesis and every account kept. No init");
    assert.notInclude(r.out, "Next: bash deploy/devnet.sh init");
    const fresh = run(800, 900, false);
    assert.include(fresh.out, "Next: bash deploy/devnet.sh init");
  });
});

describe("devnet.sh deploys only from a checked buffer (156A, 156B)", () => {
  it("the upload goes to a kept buffer, is checked byte for byte, and the deploy uses that buffer", () => {
    const r = spawnUpgrade(1_000, 2_000, 16);
    assert.equal(r.code, 0, r.out);
    const at = (what: string) => r.calls.findIndex((c) => c.includes(what));
    assert.isAbove(at("program write-buffer"), -1);
    assert.include(r.calls[at("program write-buffer")], "--buffer");
    assert.isBelow(at("program write-buffer"), at("program dump"), "uploaded, then read back");
    assert.isBelow(at("program dump"), at("program deploy"), "read back before the deploy");
    assert.include(r.calls[at("program deploy")], "--buffer BufferKey11111111111111111111111111111111111");
    assert.include(r.out, "holds this build, byte for byte");
  });
  it("an upload that lands nothing: no deploy, and it says how far off the buffer is", () => {
    const r = spawnUpgrade(1_000, 2_000, 16, true);
    assert.equal(r.code, 1);
    assert.include(r.out, "1000 of its 1000 bytes still differ");
    assert.include(r.out, "Nothing was deployed");
    assert.notInclude(r.calls.join("\n"), "program deploy");
  });
});

describe("devnet.sh won't upgrade over a genesis record of another shape (146C)", () => {
  it("a build whose record differs in size from the chain's: refused, nothing sent, a fresh deploy named", () => {
    // Reuses the upgrade's stand-ins above through a fresh copy: the record on the chain is 20 bytes.
    const r = spawnUpgrade(800, 900, 20);
    assert.equal(r.code, 1);
    assert.include(r.out, "This build's genesis record is 16 bytes; the one on the chain is 20");
    assert.include(r.out, "key --fresh");
    assert.notInclude(r.calls.join("\n"), "program deploy");
    assert.notInclude(r.calls.join("\n"), "program extend");
  });
});

describe("devnet.sh and play.sh pin the same tools (146D)", () => {
  it("the Solana command line, Anchor and the platform tools", () => {
    const dev = fs.readFileSync("deploy/devnet.sh", "utf8"), play = fs.readFileSync("deploy/play.sh", "utf8");
    const v = (src: string, name: string) => new RegExp(`^${name}=(\\S+)$`, "m").exec(src)?.[1];
    assert.equal(v(dev, "SOLANA_PIN"), v(play, "SOLANA_VERSION"));
    assert.equal(v(dev, "ANCHOR_PIN"), v(play, "ANCHOR_VERSION"));
    assert.equal(v(dev, "TOOLS_VERSION"), v(play, "PLATFORM_TOOLS"));
  });
});
