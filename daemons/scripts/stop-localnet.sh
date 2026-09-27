#!/usr/bin/env bash
# Stops the local validator started by start-localnet.sh.
for p in $(pgrep -f "solana-test-validator"); do
  [ "$p" != "$$" ] && kill "$p" 2>/dev/null
done
echo "local validator stopped"
