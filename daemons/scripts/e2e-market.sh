#!/usr/bin/env bash
# The outside market end to end (61H) on test timing, against Raydium's real program: a fresh
# chain with the protocol's programs and Raydium's (built by daemons/scripts/build-raydium.sh),
# 7 keepers + the indexer, the market's setup, the activity bot, the outside ZIRAN pool.
# About 10 minutes; exit code 0 = PASS. See daemons/scripts/e2e-market.ts.
set -uo pipefail
cd "$(dirname "$0")/../.."
SO=${ZIRAN_RAYDIUM_SO:-$HOME/.ziran/raydium/raydium_cp_swap.so}
[ -f "$SO" ] || { echo "no Raydium program at $SO - build it first: daemons/scripts/build-raydium.sh"; exit 1; }
# The local build keeps Raydium's own (mainnet) address and pool-fee account.
export ZIRAN_RAYDIUM_PROGRAM=CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C
export ZIRAN_RAYDIUM_FEE_ACCOUNT=DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8
# Raydium's pool-creation fee goes to a wrapped-SOL token account at a fixed address, which
# exists on devnet (and mainnet) but not on a fresh chain: put an empty one there.
FEE_JSON=$(dirname "$SO")/create-pool-fee-account.json
node -e '
const { PublicKey } = require("@solana/web3.js");
const [addr, file] = process.argv.slice(1);
const d = Buffer.alloc(165);
new PublicKey("So11111111111111111111111111111111111111112").toBuffer().copy(d, 0); // mint: wrapped SOL
new PublicKey(addr).toBuffer().copy(d, 32);  // owner (any; nothing here spends from it)
d.writeUInt8(1, 108);                        // state: initialized
d.writeUInt32LE(1, 109);                     // is native: yes,
d.writeBigUInt64LE(2039280n, 113);           //   holding its rent-exempt minimum
require("fs").writeFileSync(file, JSON.stringify({ pubkey: addr, account: { lamports: 2039280, data: [d.toString("base64"), "base64"],
  owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, rentEpoch: 0, space: 165 } }));
' "$ZIRAN_RAYDIUM_FEE_ACCOUNT" "$FEE_JSON" || exit 1
ZIRAN_EXTRA_PROGRAM="$ZIRAN_RAYDIUM_PROGRAM $SO" ZIRAN_EXTRA_ACCOUNT="$ZIRAN_RAYDIUM_FEE_ACCOUNT $FEE_JSON" daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-market.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
