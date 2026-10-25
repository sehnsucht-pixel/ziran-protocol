#!/usr/bin/env bash
# Builds Raydium's standard-pool program (raydium-cp-swap) from its open-source code, for the
# outside market's local check (daemons/scripts/e2e-market.sh; decision 61H). Never deployed
# anywhere: on devnet the market uses Raydium's own deployment.
#
#   daemons/scripts/build-raydium.sh        # -> ~/.ziran/raydium/raydium_cp_swap.so
#
# Pinned to the commit the market was built and tested against. Its `localnet` feature makes
# the local wallet (~/.config/solana/id.json) the program's admin, so the check can create the
# 0.25% fee tier that Raydium's admin made on devnet. Needs the Solana 3.x build tools
# (cargo-build-sbf; it downloads platform-tools v1.52 the first time) - Raydium's code is built
# with a newer toolchain than ours.
set -euo pipefail
COMMIT=f4b9b26342afe9122d5ff67cd7a4f19ded4ac0a5
OUT=${ZIRAN_RAYDIUM_DIR:-$HOME/.ziran/raydium}
mkdir -p "$OUT"
command -v cargo-build-sbf >/dev/null || { echo "cargo-build-sbf isn't on PATH (the Solana 3.x release's bin folder)"; exit 1; }
ADMIN=$(solana-keygen pubkey "${ZIRAN_PAYER:-$HOME/.config/solana/id.json}")
if [ ! -d "$OUT/src/.git" ]; then
  git clone -q https://github.com/raydium-io/raydium-cp-swap "$OUT/src"
fi
git -C "$OUT/src" fetch -q origin
git -C "$OUT/src" checkout -q --detach "$COMMIT"
( cd "$OUT/src/programs/cp-swap" && CPSWAP_LOCALNET_ADMIN=$ADMIN cargo-build-sbf --features localnet )
cp "$OUT/src/target/deploy/raydium_cp_swap.so" "$OUT/raydium_cp_swap.so"
echo "built: $OUT/raydium_cp_swap.so (raydium-cp-swap ${COMMIT:0:7}, admin $ADMIN)"
