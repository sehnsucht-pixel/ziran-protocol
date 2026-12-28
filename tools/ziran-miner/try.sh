#!/usr/bin/env bash
# Tries a built ziran-miner (175): starts it, checks it answers Ziran's site and refuses another,
# and waits for it to solve a puzzle. Usage: bash tools/ziran-miner/try.sh path/to/ziran-miner
set -euo pipefail
port=47999
url="http://127.0.0.1:$port"
site="Origin: https://ziranprotocol.org"
"$1" --threads 2 --port "$port" --quiet &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT

for _ in $(seq 60); do curl -sf -H "$site" "$url/status" >/dev/null 2>&1 && break; sleep 0.5; done
curl -sf -H "$site" "$url/status" | grep '"miner":"ziran-miner"'

code=$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: https://example.com" "$url/status")
test "$code" = 403 || { echo "another site got $code, not 403"; exit 1; }

curl -sf -X POST -H "$site" -d "{\"challenge\":\"$(printf '07%.0s' $(seq 32))\",\"bits\":6}" "$url/job" >/dev/null
for _ in $(seq 120); do
  if curl -sf -H "$site" "$url/status" | grep -E '"found":[1-9]'; then echo "it solves puzzles"; exit 0; fi
  sleep 0.5
done
echo "no puzzle solved in a minute"; exit 1
