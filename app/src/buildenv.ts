// The build's settings (102D), from Vite: see build.ts.
const env: Record<string, string | undefined> = (import.meta as any).env ?? {};

export const PLAY_BUILD = env.VITE_ZIRAN_PLAY === "1";
export const FIXED_RPC = env.VITE_ZIRAN_RPC || "https://api.devnet.solana.com";
/** The chain a real wallet is asked to sign for (120M, O-10): a mainnet build sets
 *  `VITE_ZIRAN_CHAIN=solana:mainnet`; devnet by default. */
export const WALLET_CHAIN = (env.VITE_ZIRAN_CHAIN || "solana:devnet") as `solana:${string}`;
