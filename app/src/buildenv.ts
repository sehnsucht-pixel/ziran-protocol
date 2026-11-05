// The build's settings (102D), from Vite: see build.ts.
const env: Record<string, string | undefined> = (import.meta as any).env ?? {};

export const PLAY_BUILD = env.VITE_ZIRAN_PLAY === "1";
export const FIXED_RPC = env.VITE_ZIRAN_RPC || "https://api.devnet.solana.com";
