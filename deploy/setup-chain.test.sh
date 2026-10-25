#!/usr/bin/env bash
# Checks the 59K pieces of deploy/setup-chain.sh and deploy/sim-start.sh without touching this
# machine:
#  - the 54E guard: on a tower that still runs the pre-rename practice chain (tao.target or
#    tao-localnet.service active - the old units), both refuse before anything changes. The system's commands
#    (systemctl, id) are stood in for by small scripts that record what was asked of them; the
#    runs that get past the guard are stopped right after it (setup-chain.sh answered "no",
#    sim-start.sh given an unknown option), so neither ever reaches a wipe or an update.
#  - setup-chain.sh's wipe, cut out of the script and run on a folder made here: everything
#    goes but the devnet site's data (devnet-site), which is never deleted.
# Run from anywhere:   deploy/setup-chain.test.sh      (exit 0 = all as it should be)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p $T/bin
cat > $T/bin/id <<'S'
#!/bin/sh
echo 0
S
cat > $T/bin/systemctl <<'S'
#!/bin/sh
echo "$*" >> "$STUB_T/systemctl.log"
# is-active answers "active" only for the old units named in STUB_ACTIVE
if [ "$1" = is-active ]; then
  for u in $STUB_ACTIVE; do [ "$3" = "$u" ] && exit 0; done
  exit 3
fi
exit 0
S
chmod +x $T/bin/*
export STUB_T=$T
fails=0
ok() { printf 'PASS  %s\n' "$*"; }
bad() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
fresh() { rm -f $T/systemctl.log; }
run() { local s=$1; shift; PATH="$T/bin:$PATH" bash "$HERE/$s" "$@" > $T/out 2>&1 < $T/in; echo $? > $T/code; }
code() { cat $T/code; }
only_asked_is_active() { [ ! -f $T/systemctl.log ] || ! grep -qv '^is-active ' $T/systemctl.log; }

# 1. the old practice chain running (either unit): both scripts refuse, and ask systemctl nothing else
for active in tao.target tao-localnet.service "tao.target tao-localnet.service"; do # the old units, alone and together
  for s in "setup-chain.sh --yes" "sim-start.sh grassroots"; do
    fresh; echo yes > $T/in; STUB_ACTIVE="$active" run $s
    [ "$(code)" = 1 ] && grep -q "pre-rename practice chain (tao-\*)" $T/out && grep -q "devnet-site.sh update" $T/out \
      && ok "${s%% *} with '$active' active: refused, and it says how to update the devnet site" || bad "${s%% *} with '$active' active: exit $(code): $(head -3 $T/out)"
    only_asked_is_active && ok "  nothing stopped, started or changed" || bad "  systemctl was asked: $(grep -v '^is-active ' $T/systemctl.log)"
  done
done

# 2. no old practice chain: both go on past the guard (stopped right after it, before any change)
fresh; echo no > $T/in; STUB_ACTIVE="" run setup-chain.sh
[ "$(code)" = 0 ] && grep -q "nothing changed" $T/out && ! grep -q "pre-rename" $T/out \
  && ok "setup-chain.sh with no old (pre-rename) chain running: goes on to its question (answered no)" || bad "setup-chain.sh, no old chain: exit $(code): $(head -3 $T/out)"
grep -q "devnet site's data, /var/lib/ziran/devnet-site, is kept" $T/out && ok "  its question says the devnet site's data is kept" || bad "  the question doesn't say the devnet site's data is kept: $(head -2 $T/out)"
only_asked_is_active && ok "  nothing stopped, started or changed" || bad "  systemctl was asked: $(grep -v '^is-active ' $T/systemctl.log)"
fresh; : > $T/in; STUB_ACTIVE="" run sim-start.sh grassroots --not-an-option
[ "$(code)" = 1 ] && grep -q "unknown option --not-an-option" $T/out && ! grep -q "pre-rename" $T/out \
  && ok "sim-start.sh with no old (pre-rename) chain running: goes on past the guard (stopped at its options)" || bad "sim-start.sh, no old chain: exit $(code): $(head -3 $T/out)"

# 3. the guard comes before anything in sim-start.sh that changes the machine
g=$(grep -n 'is-active -q tao.target' "$HERE/sim-start.sh" | head -1 | cut -d: -f1) # the old chain's guard
w=$(grep -n -E '^(sed -i|bash .*update\.sh|bash .*setup-chain\.sh|if \[ -f \$DATA/sim/sim\.sqlite)' "$HERE/sim-start.sh" | head -1 | cut -d: -f1)
[ -n "$g" ] && [ -n "$w" ] && [ "$g" -lt "$w" ] && ok "sim-start.sh: the guard (line $g) comes before the first change (line $w)" || bad "sim-start.sh: guard at line '$g', first change at line '$w'"
g=$(grep -n 'is-active -q tao.target' "$HERE/setup-chain.sh" | head -1 | cut -d: -f1) # the old chain's guard
w=$(grep -n -E '^(systemctl stop|rm -rf|if \[ -d "\$\{DATA)' "$HERE/setup-chain.sh" | head -1 | cut -d: -f1)
[ -n "$g" ] && [ -n "$w" ] && [ "$g" -lt "$w" ] && ok "setup-chain.sh: the guard (line $g) comes before the first change (line $w)" || bad "setup-chain.sh: guard at line '$g', first change at line '$w'"

# 4. the wipe, cut out of setup-chain.sh and run on a folder made here
sed -n '/^# --- wipe/,/^# --- end wipe/p' "$HERE/setup-chain.sh" > $T/wipe-body.sh
grep -q 'find' $T/wipe-body.sh || bad "the wipe wasn't found between its markers in setup-chain.sh"
{ echo 'set -euo pipefail'; echo 'DATA=$1; STORE=$2'; cat $T/wipe-body.sh; echo 'echo REACHED-THE-END'; } > $T/wipe.sh
D=$T/data; S=$T/store
mkdir -p $D/devnet-site/db $D/keeper-1 $D/sim $D/ledger/rocksdb $S
echo site > $D/devnet-site/db/site.sqlite; echo env > $D/devnet-site/.hidden
echo k > $D/keeper-1/state.json; echo s > $D/sim/sim.sqlite; echo l > $D/ledger/rocksdb/x; echo f > $D/faucet.json; echo h > $D/.dotfile
mkdir -p $D/devnet-site-old; echo o > $D/devnet-site-old/x   # a look-alike name is not spared
echo c > $S/ziran-keeper-1.cred; echo c > $S/ziran-indexer-1.cred; echo c > $S/other.cred
out=$(bash $T/wipe.sh $D $S 2>&1); c=$?
[ $c = 0 ] && grep -q REACHED-THE-END <<<"$out" && ok "the wipe runs to the end" || bad "the wipe: exit $c: $out"
[ -f $D/devnet-site/db/site.sqlite ] && [ -f $D/devnet-site/.hidden ] && ok "the devnet site's data is kept, all of it" || bad "the devnet site's data was touched: $(ls -A $D/devnet-site 2>&1)"
[ "$(ls -A $D)" = devnet-site ] && ok "everything else in the data folder is gone (dot-files and look-alike names too)" || bad "left in the data folder: $(ls -A $D | tr '\n' ' ')"
[ ! -e $S/ziran-keeper-1.cred ] && [ ! -e $S/ziran-indexer-1.cred ] && [ -f $S/other.cred ] && ok "the chain's keeper and indexer credentials go, nothing else in the store" || bad "the store: $(ls -A $S | tr '\n' ' ')"
rm -rf $D; out=$(bash $T/wipe.sh $D $S 2>&1); c=$?
[ $c = 0 ] && grep -q REACHED-THE-END <<<"$out" && ok "no data folder yet: the wipe goes on (as before)" || bad "no data folder: exit $c: $out"
mkdir -p $D; out=$(bash $T/wipe.sh $D $S 2>&1); c=$?
[ $c = 0 ] && [ -z "$(ls -A $D)" ] && ok "an empty data folder (no devnet site): the wipe goes on, nothing made" || bad "empty data folder: exit $c: $out"

echo; [ $fails = 0 ] && echo "ALL AS IT SHOULD BE" || echo "$fails NOT AS IT SHOULD BE"
exit $fails
