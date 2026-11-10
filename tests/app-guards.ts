// The site's build guards (120F, O-06): what a build may be made for, and where a page may run.
import { assert } from "chai";
import * as fs from "fs";
import { GENERATED_IDL, buildRefusal, chainRefusal, idlFile, localHost, privateHost, runRefusal } from "../app/src/build";

const DEVNET = "Dev1111111111111111111111111111111111111111";
const LOCAL = "71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW";
const committed = { "solana:devnet": DEVNET, "solana:mainnet": "" };

describe("the site's build guards (120F)", () => {
  it("knows a private address from a public one", () => {
    for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "192.168.0.20", "172.16.4.1", "172.31.0.1", "100.64.0.1", "100.127.255.1", "169.254.1.1", "[::1]", "fd12:3456::1", "tower", "tower.local", "nas.lan"])
      assert.isTrue(privateHost(h), h);
    for (const h of ["devnet.ziranprotocol.org", "ziranprotocol.org", "8.8.8.8", "172.32.0.1", "100.128.0.1", "100.63.255.1", "tower.tail1234.ts.net", "2001:db8::1", ""])
      assert.isFalse(privateHost(h), h);
    assert.isTrue(localHost("127.0.0.1") && localHost("localhost") && localHost("[::1]"));
    assert.isFalse(localHost("10.0.0.5"));
  });

  it("a play build: never for a public address, and only VITE_ZIRAN_PLAY=1 makes one", () => {
    assert.isNull(buildRefusal({ play: "1" }, LOCAL, committed));
    assert.isNull(buildRefusal({ play: "1", siteUrl: "http://100.101.102.103:5173" }, LOCAL, committed));
    assert.match(buildRefusal({ play: "1", siteUrl: "https://devnet.ziranprotocol.org" }, LOCAL, committed)!, /public address/);
    assert.match(buildRefusal({ play: "true", rpc: "https://api.devnet.solana.com" }, DEVNET, committed)!, /set it to 1/);
  });

  it("any other build names its chain and carries that chain's committed program", () => {
    assert.match(buildRefusal({}, DEVNET, committed)!, /VITE_ZIRAN_RPC/);
    assert.match(buildRefusal({ rpc: "not a url" }, DEVNET, committed)!, /isn't an address/);
    assert.isNull(buildRefusal({ rpc: "https://devnet.helius-rpc.com/?api-key=x" }, DEVNET, committed));
    assert.match(buildRefusal({ rpc: "https://devnet.helius-rpc.com/" }, LOCAL, committed)!, /is for 71jDE9[^ ]*, not solana:devnet's program/);
    assert.match(buildRefusal({ rpc: "https://devnet.helius-rpc.com/" }, null, committed)!, /missing/);
    assert.match(buildRefusal({ rpc: "https://mainnet.helius-rpc.com/", chain: "solana:mainnet" }, DEVNET, committed)!, /No program address is committed for solana:mainnet/);
  });

  it("a check build against a chain on this computer may carry any program", () => {
    assert.isNull(buildRefusal({ rpc: "http://127.0.0.1:8899" }, LOCAL, committed));
    assert.isNull(buildRefusal({ rpc: "http://localhost:8899" }, null, committed));
    assert.match(buildRefusal({ rpc: "http://10.0.0.5:8899" }, LOCAL, committed)!, /is for 71jDE9/, "a home network's chain isn't this computer");
    assert.match(buildRefusal({ rpc: "http://10.0.0.5:8899" }, LOCAL, committed, "app/src/generated/ziran.json")!, /a play chain left behind/, "the copied interface, named as such");
  });

  it("the committed addresses are read from deploy/program-addresses.json", () => {
    const file = JSON.parse(fs.readFileSync("deploy/program-addresses.json", "utf8"));
    assert.property(file, "solana:devnet");
    assert.property(file, "solana:mainnet");
  });

  it("a build for a real chain reads the interface committed for it; play and local checks the copied one (121B)", () => {
    assert.equal(idlFile({ rpc: "https://devnet.helius-rpc.com/?api-key=x" }), "deploy/devnet/ziran.json");
    assert.equal(idlFile({ rpc: "https://mainnet.helius-rpc.com/", chain: "solana:mainnet" }), "deploy/mainnet/ziran.json");
    assert.equal(idlFile({ play: "1" }), GENERATED_IDL);
    assert.equal(idlFile({ rpc: "http://127.0.0.1:8899" }), GENERATED_IDL);
    assert.equal(idlFile({}), GENERATED_IDL);
    assert.match(buildRefusal({ rpc: "https://devnet.helius-rpc.com/" }, null, committed)!, /deploy\/devnet\/ziran.json\) is missing - deploy\/devnet.sh build writes it/);
    assert.match(buildRefusal({ rpc: "https://devnet.helius-rpc.com/" }, LOCAL, committed)!, /deploy\/devnet\/ziran.json\) is for 71jDE9/);
  });

  it("a play page at a public address doesn't start", () => {
    assert.isNull(runRefusal(true, "100.101.102.103"));
    assert.isNull(runRefusal(true, "localhost"));
    assert.match(runRefusal(true, "devnet.ziranprotocol.org")!, /play build/);
    assert.isNull(runRefusal(false, "devnet.ziranprotocol.org"));
  });

  it("a real build refuses a test or play build of the program, unless the chain is on this computer", () => {
    assert.match(chainRefusal(false, "https://devnet.helius-rpc.com/", true)!, /test build/);
    assert.isNull(chainRefusal(false, "https://devnet.helius-rpc.com/", false));
    assert.isNull(chainRefusal(false, "http://127.0.0.1:8899", true));
    assert.isNull(chainRefusal(true, "http://100.101.102.103:8899", true));
  });
});
