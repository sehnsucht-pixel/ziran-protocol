// 147A-147E: one NFT a wallet a window - the client's rule matches the program's
// (`WalletRecord::may_mint_in`), and the wallet record's address.
import { assert } from "chai";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Addresses, mayMintIn } from "../client/src/accounts";

describe("147: one NFT a wallet a window", () => {
  it("a wallet that never minted may mint anywhere; after a mint, only in later windows", () => {
    assert.isTrue(mayMintIn(null, 0));
    assert.isTrue(mayMintIn(null, 5_287));
    assert.isFalse(mayMintIn(5, 5), "the same window");
    assert.isFalse(mayMintIn(5, 4), "a win kept back from an older window");
    assert.isTrue(mayMintIn(5, 6));
    assert.isFalse(mayMintIn(0, 0), "minted in window 0");
  });

  it("each wallet's record has its own address: [\"wallet_record\", wallet]", () => {
    const program = Keypair.generate().publicKey;
    const a = new Addresses(program);
    const w = Keypair.generate().publicKey;
    const [want] = PublicKey.findProgramAddressSync([Buffer.from("wallet_record"), w.toBuffer()], program);
    assert.isTrue(a.walletRecord(w).equals(want));
    assert.isFalse(a.walletRecord(Keypair.generate().publicKey).equals(want));
  });
});
