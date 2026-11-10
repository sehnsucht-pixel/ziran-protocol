// The command-line chore runner's key (120M, O-12): never the Solana command line's own key,
// never the program's upgrade key.
import { assert } from "chai";
import { Keypair, PublicKey } from "@solana/web3.js";
import { keyRefusal, upgradeKey } from "../client/bin/chores";

describe("the chore runner's key (120M)", () => {
  const home = "/home/someone";
  const k = Keypair.generate().publicKey;

  it("refuses the Solana command line's own key file, however the path is written", () => {
    assert.match(keyRefusal("/home/someone/.config/solana/id.json", k, null, home)!, /command line's own key/);
    assert.match(keyRefusal("/home/someone/.config/solana/../solana/id.json", k, null, home)!, /command line's own key/);
    assert.isNull(keyRefusal("/home/someone/.ziran-play/chores.json", k, null, home));
  });

  it("refuses the program's upgrade key", () => {
    assert.match(keyRefusal("/keys/chores.json", k, k, home)!, /upgrade key/);
    assert.isNull(keyRefusal("/keys/chores.json", k, Keypair.generate().publicKey, home));
  });

  it("reads the upgrade key from the program's data account", async () => {
    const program = Keypair.generate().publicKey;
    const authority = Keypair.generate().publicKey;
    const data = Buffer.alloc(45 + 100);
    data.writeUInt32LE(3, 0); // ProgramData
    data.writeBigUInt64LE(1234n, 4);
    data[12] = 1;
    authority.toBuffer().copy(data, 13);
    const conn = { getAccountInfo: async () => ({ data }) } as any;
    assert.isTrue((await upgradeKey(conn, program))!.equals(authority));
    const none = Buffer.from(data);
    none[12] = 0; // upgrades given up
    assert.isNull(await upgradeKey({ getAccountInfo: async () => ({ data: none }) } as any, program));
    assert.isNull(await upgradeKey({ getAccountInfo: async () => null } as any, program));
    assert.instanceOf(authority, PublicKey);
  });
});
