// Who signs (114B-114E): a key held in the page (the play build's practice wallet, a helper
// key, the tests' keys) or a real wallet (Phantom, Solflare, Backpack), which keeps its own
// key and asks its owner to approve. Everything the site sends goes through one of these,
// and several transactions can be signed together - one approval in a wallet for a whole
// pass of work.
import { Keypair, type PublicKey, type Transaction } from "@solana/web3.js";

export interface Signer {
  publicKey: PublicKey;
  /** "key": signs in the page, silently. "wallet": a wallet asks its owner each time. */
  kind: "key" | "wallet";
  /** Signs every transaction given, together (one approval for a wallet), in order. */
  signAll(txs: Transaction[]): Promise<Transaction[]>;
}

/** A signer, or a key to sign with. */
export type SignerLike = Signer | Keypair;

/** Whether `s` is a plain key. */
export function isKeypair(s: SignerLike): s is Keypair {
  return (s as Keypair).secretKey instanceof Uint8Array && !("signAll" in s);
}

/** A key as a signer. */
export function keypairSigner(k: Keypair): Signer {
  return {
    publicKey: k.publicKey,
    kind: "key",
    signAll: async (txs) => {
      for (const t of txs) t.partialSign(k);
      return txs;
    },
  };
}

export function asSigner(s: SignerLike): Signer {
  return isKeypair(s) ? keypairSigner(s) : s;
}

// Keypair is used above only as a type at run time; keep the import live for bundlers.
void Keypair;
