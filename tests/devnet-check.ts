// The devnet deploy's checks (41E, 41F): the parts that read bytes, without a chain.

import { assert } from "chai";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { PROGRAMS, ageWords, codeAddresses, readPythPrice, readTokenMetadata, upgradeAuthorityOf } from "../daemons/scripts/devnet-check";

describe("devnet deploy checks (41E, 41F)", () => {
  it("reads Pyth's SOL/USD price and publish time, as ziran-treasury's pyth.rs lays it out", () => {
    // The test suite's stand-in price account: $150.00 (15,000,000,000 x 10^-8), fully verified.
    const f = JSON.parse(fs.readFileSync(path.join("tests", "fixtures", "pyth-sol-usd.json"), "utf8"));
    const data = Buffer.from(f.account.data[0], "base64");
    assert.deepEqual(readPythPrice(data), { price: BigInt(15_000_000_000), exponent: -8, publishTime: 4_000_000_000 });
    // A "partial" verification level carries one more byte (its signature count) before the feed id.
    const partial = Buffer.concat([data.subarray(0, 40), Buffer.from([0, 5]), data.subarray(41)]);
    assert.deepEqual(readPythPrice(partial), { price: BigInt(15_000_000_000), exponent: -8, publishTime: 4_000_000_000 });
  });

  it("reads a deployed program's upgrade key, or none", () => {
    const key = Keypair.generate().publicKey;
    const pd = Buffer.alloc(45);
    pd.writeUInt32LE(3, 0); // ProgramData
    pd.writeBigUInt64LE(BigInt(123), 4); // deployment slot
    pd.writeUInt8(1, 12);
    key.toBuffer().copy(pd, 13);
    assert.equal(upgradeAuthorityOf(pd), key.toBase58());
    pd.writeUInt8(0, 12); // made immutable
    assert.isNull(upgradeAuthorityOf(pd));
    pd.writeUInt32LE(2, 0); // a Program account, not its data
    assert.throws(() => upgradeAuthorityOf(pd));
  });

  it("the code's addresses are the dev's seven program keys (41C), all distinct", () => {
    const got = codeAddresses(path.join("daemons", "idl"));
    assert.deepEqual(got, {
      ziran_mining: "Fve1ehBmJbPb3gYt14n7KwrFUPXv8q5oxwf5zr59ZZtE",
      ziran_keeper: "6F5D9eJAt1vRCxEwKUoby9YmXjzWztfqAsP9CPeUZwCY",
      ziran_indexer: "BjkRYNzoRsG1sp6tiS9zSjHrQJzQTHcYBWzLDjX31xLE",
      ziran_treasury: "6fSWMNx5js8J21BHLycRGEtTsazUAd7VvJn6YLXiVXWK",
      ziran_amm: "E1s8vvjPCaxbEUc4jfY2PsnS9cnyGvW97aRQFYqbVkHB",
      ziran_governance: "6h75Ljftre2Sg7PRmvFF38g5KVoQye1HjrLScQHBGkxt",
      ziran_practice_exchange: "BGBgwJ918ZVbkt9RyPoXzA3AqS3fLK81DBrBD4TEWQJD",
    });
    assert.equal(new Set(PROGRAMS.map((p) => got[p])).size, 7);
    // ...and Anchor.toml, which the practice chain loads them from, says the same.
    const toml = fs.readFileSync("Anchor.toml", "utf8");
    for (const p of PROGRAMS) assert.include(toml, `${p} = "${got[p]}"`);
    for (const p of PROGRAMS) new PublicKey(got[p]); // each a valid address
  });

  it("says a price's age in seconds and minutes (measured by the chain's clock)", () => {
    assert.equal(ageWords(44), "44 s");
    assert.equal(ageWords(61), "1 min 1 s");
    assert.equal(ageWords(200), "3 min 20 s");
    assert.equal(ageWords(9000), "2.5 h");
  });

  it("reads Metaplex token metadata: name, ticker, link, locked (43A-43C)", () => {
    const authority = Keypair.generate().publicKey, mint = Keypair.generate().publicKey;
    const str = (s: string, pad: number) => { const b = Buffer.alloc(4 + pad); b.writeUInt32LE(pad, 0); Buffer.from(s).copy(b, 4); return b; };
    // Metaplex pads the name to 32 bytes, the ticker to 10 and the link to 200.
    const data = Buffer.concat([
      Buffer.from([4]), authority.toBuffer(), mint.toBuffer(),
      str("Ziran Protocol", 32), str("ZIRAN", 10), str("https://arweave.net/abc", 200),
      Buffer.from([0, 0]), Buffer.from([0]), Buffer.from([0]), Buffer.from([0]),
    ]);
    assert.deepEqual(readTokenMetadata(data), {
      updateAuthority: authority.toBase58(), mint: mint.toBase58(),
      name: "Ziran Protocol", symbol: "ZIRAN", uri: "https://arweave.net/abc", mutable: false,
    });
    data[data.length - 1] = 1;
    assert.isTrue(readTokenMetadata(data).mutable);
  });
});
