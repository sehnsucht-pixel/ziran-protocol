#!/usr/bin/env bash
# Checks the closing messages of setup-chain.sh and sim-start.sh without touching this
# machine: each message is cut out of its script and run on its own, the way the script
# runs it (set -euo pipefail), with and without a network address. A message that stops
# its script - as one did on 2026-10-08, so sim-start.sh never started the users - fails.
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

echo; [ $fails = 0 ] && echo "$n of $n as they should be" || echo "$fails of $n NOT as they should be"
[ $fails = 0 ]
