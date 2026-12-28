// Official links (151): one place for the community's links, and the protocol's addresses as
// the connected build has them - worked out from its program, never typed in, so the page can't
// show an address that isn't the chain's.
import { PublicKey } from "@solana/web3.js";
import { Addresses } from "../../client/src/accounts";

/** The Discord invite: set never to expire (2026-11-19). If the server ever changes, it changes
 *  here - the page can change; the token's metadata can't (150A keeps it to the website). */
export const DISCORD_URL = "https://discord.gg/WNVHTUjv8M";
/** The site at mainnet; devnet's is devnet.ziranprotocol.org. */
export const SITE_URL = "https://ziranprotocol.org";

/** The source, public since 2026-11-29 (174). */
export const REPO_URL = "https://github.com/sehnsucht-pixel/ziran-protocol";
/** The native miner's own page there: what it is and how to build it. */
export const MINER_URL = `${REPO_URL}/tree/main/tools/ziran-miner`;
/** How to check a download and get past the warnings, for each system (175). */
export const MINER_STEPS_URL = `${MINER_URL}#downloads-98i-175`;
/** The newest published release, with its checksums (176). */
export const MINER_RELEASE_URL = `${REPO_URL}/releases/latest`;
/** The files .github/workflows/miner-release.yml makes, by the names it gives them. */
export const MINER_FILES: { label: string; file: string }[] = [
  { label: "Windows", file: "ziran-miner-windows-x64.exe" },
  { label: "Mac (Apple chip)", file: "ziran-miner-mac-arm64.tar.gz" },
  { label: "Mac (Intel)", file: "ziran-miner-mac-x64.tar.gz" },
  { label: "Linux", file: "ziran-miner-linux-x64.tar.gz" },
];
export const minerFileUrl = (file: string) => `${MINER_RELEASE_URL}/download/${file}`;

export interface OfficialAddress { label: string; address: string }

/** The program and the accounts it made at Genesis, from the program's address. */
export function officialAddresses(programId: PublicKey): OfficialAddress[] {
  const a = new Addresses(programId);
  return [
    { label: "Program", address: programId.toBase58() },
    { label: "ZIRAN (token mint)", address: a.ziranMint.toBase58() },
    { label: "NFT collection", address: a.collection.toBase58() },
    { label: "Genesis record", address: a.genesis.toBase58() },
  ];
}

/** An address on Solana's explorer, on the chain this build is for (`solana:devnet`, `solana:mainnet`). */
export function explorerUrl(address: string, chain: string): string {
  const cluster = chain === "solana:mainnet" ? "" : `?cluster=${chain.replace(/^solana:/, "")}`;
  return `https://explorer.solana.com/address/${address}${cluster}`;
}
