// The line on Mine and My NFTs when the connected wallet isn't the one that last held NFTs in
// this browser (126M, 132D).
import { useChain } from "./chain";
import { shortKey } from "./format";
import { browserStore } from "./proofstore";
import { lastNftWallet, nftWalletKey, otherWalletLine } from "./walletmemo";
import { Note } from "./ui";

export function OtherWalletNote() {
  const { z, wallet } = useChain();
  if (!z || !wallet || wallet.kind !== "wallet") return null;
  const line = otherWalletLine(lastNftWallet(browserStore(), nftWalletKey(z)), wallet.publicKey.toBase58(), shortKey);
  return line ? <Note icon="info">{line}</Note> : null;
}
