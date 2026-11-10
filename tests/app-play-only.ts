// The site's play-only parts (102D): the practice wallet and `?rpc=` work only in the play
// build; any other build talks to its one fixed chain and keeps no key.
import { assert } from "chai";
import { chooseRpc, practiceWalletAllowed } from "../app/src/build";

describe("the site's play-only parts (102D)", () => {
  it("the play build follows ?rpc=, else the page's own host on port 8899", () => {
    assert.equal(chooseRpc(true, "?rpc=http://10.0.0.5:8899", "http:", "100.101.102.103", "unused"), "http://10.0.0.5:8899");
    assert.equal(chooseRpc(true, "", "http:", "100.101.102.103", "unused"), "http://100.101.102.103:8899");
  });

  it("any other build ignores ?rpc= and uses its fixed chain", () => {
    const fixed = "https://api.devnet.solana.com";
    assert.equal(chooseRpc(false, "?rpc=https://evil.example", "https:", "devnet.ziranprotocol.org", fixed), fixed);
    assert.equal(chooseRpc(false, "", "https:", "devnet.ziranprotocol.org", fixed), fixed);
  });

  it("only the play build keeps a practice wallet", () => {
    assert.isTrue(practiceWalletAllowed(true));
    assert.isFalse(practiceWalletAllowed(false));
  });
});
