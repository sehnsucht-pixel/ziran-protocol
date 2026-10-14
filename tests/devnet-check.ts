// The devnet deploy's checks (41E, 41F): the parts that read bytes, without a chain.

import { assert } from "chai";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { PROGRAMS, codeAddresses, readPythPrice, upgradeAuthorityOf } from "../daemons/scripts/devnet-check";

describe("devnet deploy checks (41E, 41F)", () => {
  it("reads Pyth's SOL/USD price and publish time, as tao-treasury's pyth.rs lays it out", () => {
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
      tao_mining: "5UAc6HtdyjJp2oD2A2Hy19Vv5g1Z5psNBpcoa9YvibAa",
      tao_keeper: "FbqQHoBhM3uE4BXJsCguNf99wepgPaXrJWxjmLFGhzmn",
      tao_indexer: "7VUJHPvhZZVj8Ykv2mgjGE2tMhcJxitUjG9X2PbQHRG5",
      tao_treasury: "4FUXLP9TW6weqE87CvSUzDmGc6F6nUxsZbsqtbTRNvNr",
      tao_amm: "8NHVvtgFFyi4Ht6KtU4Xjp9Qjc3Fd7MyqC7Z8Nxgm25G",
      tao_governance: "7CV8kD8UjoyRXdYJJLbPDFvncADjSwEjEjDdDVMoaXE3",
      tao_practice_exchange: "DmQ1d969pTXvBCeSn2Qgh2FUXRtyoxJvpVcafDSNDHJn",
    });
    assert.equal(new Set(PROGRAMS.map((p) => got[p])).size, 7);
    // ...and Anchor.toml, which the practice chain loads them from, says the same.
    const toml = fs.readFileSync("Anchor.toml", "utf8");
    for (const p of PROGRAMS) assert.include(toml, `${p} = "${got[p]}"`);
    for (const p of PROGRAMS) new PublicKey(got[p]); // each a valid address
  });
});
