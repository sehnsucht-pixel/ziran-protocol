// The lines that differ between the play build (a practice wallet in the browser, play SOL) and
// a public build - devnet, mainnet - where a real wallet signs (145). One source, so a page
// can't show the play build's words to a visitor; tests/app-145.ts checks the pages use these.
// Pure, with the build passed in, so the tests can ask for each.

export interface Build { play: boolean; chain: string }

/** No wallet yet: what to do first (145B). `then`: what follows, e.g. "then mint an NFT on Mint". */
export function walletFirst(b: Build, then?: string): string {
  const first = b.play ? "Make a practice wallet first" : "Connect a wallet first";
  return `${first} (the wallet button, top right)${then ? `, ${then}` : ""}.`;
}

/** The same, short, for a link's label (Home's card). */
export function walletFirstShort(b: Build): string {
  return b.play ? "Make a practice wallet first" : "Connect a wallet first";
}

/** The wallet is low on SOL (145C). */
export function lowSol(b: Build): string {
  if (b.play) return `You're low on practice SOL. Use "Get practice SOL" in the wallet.`;
  if (b.chain.endsWith("devnet")) return "You're low on SOL. Devnet SOL is free: get some from a devnet faucet.";
  return "You're low on SOL for tickets' rent and fees.";
}
