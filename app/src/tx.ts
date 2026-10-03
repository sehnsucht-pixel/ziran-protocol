// The transactions the app builds (step 6b-ii-a). The browser builds each one itself, from
// the programs' addresses, and a wallet signs it: the practice wallet's key today
// (wallet.ts), a real wallet on devnet and mainnet later - the same transaction either way.
//
// Nothing here touches the page or the network, so tests/relay.ts builds the same
// transactions and compares them with what the programs' own interface files produce.

import { Buffer } from "buffer";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/** tao-mining's `bless_wallet`, as named in its interface file (daemons/idl/tao_mining.json). */
export const BLESS_WALLET = [210, 127, 209, 154, 59, 244, 135, 218];

/** What a blessing costs besides the gift, in lamports. Solana holds a deposit ("rent") for
 *  every account: the wallet's blessing record (82 bytes) and, if it has none yet, its TAO
 *  account (165 bytes; refundable if the wallet ever closes it). Plus one signature's fee. */
export const RENT_PER_BYTE = 6960;
export const BLESSING_RECORD_DEPOSIT = (82 + 128) * RENT_PER_BYTE;
export const TOKEN_ACCOUNT_DEPOSIT = (165 + 128) * RENT_PER_BYTE;
export const SIGNATURE_FEE = 5000;

export interface Programs {
  mining: string;
  treasury: string;
  amm: string;
}

const seed = (text: string) => new TextEncoder().encode(text);

function u64(n: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

const at = (program: PublicKey, ...seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, program)[0];

/** A wallet's TAO account: its associated token account for the TAO mint. */
export function taoAccountOf(wallet: PublicKey, taoMint: PublicKey): PublicKey {
  return at(ASSOCIATED_TOKEN_PROGRAM, wallet.toBytes(), TOKEN_PROGRAM.toBytes(), taoMint.toBytes());
}

/** Blessing: the wallet gifts the protocol 0.1 SOL and takes a slot of the open window. */
export function blessInstruction(programs: Programs, wallet: PublicKey, window: number): TransactionInstruction {
  const mining = new PublicKey(programs.mining);
  const taoMint = at(mining, seed("tao_mint"));
  return new TransactionInstruction({
    programId: mining,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: at(mining, seed("config")), isSigner: false, isWritable: true },
      { pubkey: at(mining, seed("window"), u64(window)), isSigner: false, isWritable: true },
      { pubkey: at(mining, seed("blessing"), wallet.toBytes()), isSigner: false, isWritable: true },
      { pubkey: at(new PublicKey(programs.treasury), seed("pending_sol")), isSigner: false, isWritable: true },
      { pubkey: taoMint, isSigner: false, isWritable: false },
      { pubkey: taoAccountOf(wallet, taoMint), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(BLESS_WALLET),
  });
}

/** One instruction as a transaction the wallet pays for, ready to sign. */
export function transactionOf(ix: TransactionInstruction, wallet: PublicKey, blockhash: string): Transaction {
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  tx.add(ix);
  return tx;
}
