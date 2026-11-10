// What deploy/devnet.sh relies on in the repository (121A, 121C): the lines it writes devnet's
// address into, and the files it reads. The script itself was run end to end on a local chain
// (ARCHITECTURE.md, 121); this keeps the repository in the shape it expects.
import { assert } from "chai";
import * as fs from "fs";

const read = (p: string) => fs.readFileSync(p, "utf8");

describe("what deploy/devnet.sh writes into and reads (121)", () => {
  it("the program has a local address for localnet builds and a marked devnet line for the rest", () => {
    const lib = read("programs/ziran/src/lib.rs");
    assert.match(lib, /#\[cfg\(feature = "localnet"\)\]\ndeclare_id!\("71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"\);/);
    assert.match(lib, /#\[cfg\(not\(feature = "localnet"\)\)\]\ndeclare_id!\("[1-9A-HJ-NP-Za-km-z]{32,44}"\); \/\/ devnet-address\n/);
    assert.equal((lib.match(/declare_id!/g) ?? []).length, 2);
  });

  it("the client's devnet constant and the list of addresses agree with the program's line", () => {
    const lib = read("programs/ziran/src/lib.rs");
    const inLib = /declare_id!\("([1-9A-HJ-NP-Za-km-z]+)"\); \/\/ devnet-address/.exec(lib)![1];
    const listed = JSON.parse(read("deploy/program-addresses.json"))["solana:devnet"];
    const constants = read("client/src/constants.ts");
    const line = /^export const DEVNET_PROGRAM_ID: PublicKey \| null = (.*); \/\/ devnet-address$/m.exec(constants);
    assert.ok(line, "the client's marked line");
    if (!listed) {
      assert.equal(line![1], "null", "no address yet: the client says so");
      assert.equal(inLib, "71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW", "and the program's devnet line still stands in with the local one");
    } else {
      assert.equal(inLib, listed);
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
