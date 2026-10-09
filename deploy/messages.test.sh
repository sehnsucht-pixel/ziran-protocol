#!/usr/bin/env bash
# Checks pieces of the deploy scripts that nothing else runs, without touching this machine:
#  - the closing messages of setup-chain.sh and sim-start.sh, each cut out of its script and
#    run on its own the way the script runs it (set -euo pipefail), with and without a network
#    address. A message that stops its script - as one did on 2026-10-08, so sim-start.sh never
#    started the users - fails.
#  - check-tower.sh's reading of `tao-operator status` (22D), on the tower's real output.
#  - the operator command lets through every command it handles (`windows` didn't, 2026-10-09).
# Run from anywhere:   deploy/messages.test.sh      (exit 0 = all as it should be)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p $T/bin
cat > $T/bin/hostname <<'S'
#!/bin/sh
echo "${STUB_IP:-}"
S
chmod +x $T/bin/*
fails=0; n=0
check() { n=$((n+1)); if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; fails=$((fails+1)); fi; }

# setup-chain.sh: from where the address is worked out to the end.
{ echo 'set -euo pipefail; CODE=/opt/tao/tao-protocol'; sed -n '/^ip=\$(hostname/,$p' "$HERE/setup-chain.sh"; echo 'echo REACHED-THE-END'; } > $T/setup-tail.sh
for ip in "" 192.168.0.60; do
  out=$(STUB_IP=$ip PATH=$T/bin:$PATH bash $T/setup-tail.sh 2>&1); code=$?
  want="The site: http://${ip:-<this machine>}:8780"
  check "setup-chain.sh's closing message runs to the end (address '${ip:-none}')" '[ $code = 0 ] && grep -q REACHED-THE-END <<<"$out"'
  check "  and names the site as $want" 'grep -qF "$want" <<<"$out"'
  check "  and names the scripts by their real place" 'grep -qF "sudo /opt/tao/tao-protocol/deploy/check-tower.sh" <<<"$out"'
done

# sim-start.sh: its closing message, for both speeds.
{ echo 'set -euo pipefail; CODE=/opt/tao/tao-protocol; SCENARIO=grassroots; seed=42'; echo 'SPEED=$1'; sed -n '/^cat <<DONE/,/^DONE/p' "$HERE/sim-start.sh"; echo 'echo REACHED-THE-END'; } > $T/sim-tail.sh
for speed in 10x test; do
  out=$(bash $T/sim-tail.sh $speed 2>&1); code=$?
  check "sim-start.sh's closing message runs to the end ($speed)" '[ $code = 0 ] && grep -q REACHED-THE-END <<<"$out" && grep -q "SIMULATION RUNNING" <<<"$out"'
done

# check-tower.sh: which operators wait for their owner's SOL, read from `tao-operator status`
#   (the tower's own output, 2026-10-08: indexer-1 and the seven keepers funded, 2 and 3 not).
sed -n '/^# --- waiting_operators/,/^# --- end waiting_operators/p' "$HERE/check-tower.sh" > $T/waiting.sh
cat > $T/status.txt <<'S'
indexer-1 (indexer)
  signing address  ANQtDseiph6wqKcMdgVjfZZAyadGNQpDv5CTbpLnJaxt   holds 0.049985 SOL
  owner's wallet   BkXC9TLDh8sxsE7LQnXCDychJjEbwdUfxz8by51TA52T
  on the chain     active, stake 1 SOL (required today: 1 SOL)
  heartbeat        last one 16 minutes ago
indexer-2 (indexer)
  signing address  AAjawXWQGgDgTyKwxy6d6SsmYEpGc7NTMM4pDypQ3L5w   holds 0 SOL
  owner's wallet   BkXC9TLDh8sxsE7LQnXCDychJjEbwdUfxz8by51TA52T
  on the chain     not registered - waiting for SOL (registers itself at 1.01570024 SOL; the site shows what to send in all)
indexer-3 (indexer)
  signing address  AssV8hHbxvoDeGrqfn5Bfpu6oz5yeNvmyJrhFSi5bhbc   holds 0 SOL
  owner's wallet   BkXC9TLDh8sxsE7LQnXCDychJjEbwdUfxz8by51TA52T
  on the chain     not registered - waiting for SOL (registers itself at 1.01570024 SOL; the site shows what to send in all)
keeper-1 (keeper)
  signing address  74HtgAbd6Rm6WwStCWMWfHqKXCcuqqhrG9Mn8RXiK6C2   holds 1.04691456 SOL
  owner's wallet   BkXC9TLDh8sxsE7LQnXCDychJjEbwdUfxz8by51TA52T
  on the chain     active, stake 0.5 SOL (required today: 0.5 SOL)
  duty             not on duty for window null; 7 transactions landed
indexer-1: the service is active
indexer-2: the service is active
keeper-1: the service is active
S
got=$(bash -c ". $T/waiting.sh; waiting_operators" < $T/status.txt | tr '\n' ' ')
check "check-tower.sh reads indexer-2 and indexer-3 as waiting for SOL, and nobody else (got: $got)" '[ "$got" = "indexer-2 indexer-3 " ]'
got=$(bash -c ". $T/waiting.sh; waiting_operators" < /dev/null | tr -d '\n')
check "  and nobody when there is nothing to read" '[ -z "$got" ]'

# The operator command: every command it handles gets through its first check.
gate=$(grep -m1 '^case "\$cmd" in ' "$HERE/package/tao-operator")
for c in $(sed -n '/^case "\$cmd" in$/,$p' "$HERE/package/tao-operator" | grep -oE '^[a-z]+\)$' | tr -d ')'); do
  check "tao-operator lets '$c' through" 'grep -qE "[ |]$c[|)]" <<<"$gate"'
done

echo; [ $fails = 0 ] && echo "$n of $n as they should be" || echo "$fails of $n NOT as they should be"
[ $fails = 0 ]
