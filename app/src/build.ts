// Which kind of site this is (102D). The play build (`VITE_ZIRAN_PLAY=1`, made by
// deploy/play.sh) keeps a practice wallet in the browser and can be pointed at any chain with
// `?rpc=` - right for play money on the tower's chain. Any other build talks to one fixed chain
// (`VITE_ZIRAN_RPC`, devnet's public node by default) and never keeps a key: a link can't
// point it at a made-up chain, and real wallets sign. The build's own settings are read in
// buildenv.ts; these are plain functions, tested without a browser.

/** The chain's address for a page at this location. */
export function chooseRpc(play: boolean, search: string, protocol: string, hostname: string, fixed: string): string {
  if (!play) return fixed;
  return new URLSearchParams(search).get("rpc") ?? `${protocol}//${hostname}:8899`;
}

/** Whether this build may keep a practice wallet (a key in browser storage). */
export const practiceWalletAllowed = (play: boolean) => play;
