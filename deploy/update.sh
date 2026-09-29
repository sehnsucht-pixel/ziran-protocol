#!/usr/bin/env bash
# Brings this machine to the latest code on GitHub's main branch and rebuilds
# (decision UUUUUU: only pushed code runs here; nothing is edited on this machine).
#
#   sudo /opt/tao/tao-protocol/deploy/update.sh              # update, rebuild, restart the daemons
#   sudo /opt/tao/tao-protocol/deploy/update.sh --no-restart # (used by install.sh)
set -euo pipefail
BASE=/opt/tao; TOOLS=$BASE/tools; CODE=$BASE/tao-protocol; KEY=$BASE/.ssh/tao_deploy
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
FEATURES=$(grep '^TAO_BUILD_FEATURES=' /etc/tao/tao.env 2>/dev/null | cut -d= -f2- || true)
as_tao() { runuser -u tao -- env HOME=$BASE PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:$TOOLS/cargo/bin:/usr/local/bin:/usr/bin:/bin" \
  CARGO_HOME=$TOOLS/cargo RUSTUP_HOME=$TOOLS/rustup \
  GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$BASE/.ssh/known_hosts -o StrictHostKeyChecking=yes" \
  bash -c "set -euo pipefail; cd $CODE; $1"; }

programs_hash() { if ls $CODE/target/deploy/*.so >/dev/null 2>&1; then cat $CODE/target/deploy/*.so | sha256sum | cut -c1-16; fi; }
before=$(programs_hash)
as_tao "git fetch -q origin && git checkout -q --detach origin/main"
echo "code: $(as_tao 'git log --oneline -1')"
echo "installing packages (npm ci)..."
as_tao "npm ci --no-audit --no-fund --loglevel=error"
echo "building the programs${FEATURES:+ with --features $FEATURES} (a few minutes the first time)..."
if [ -n "$FEATURES" ]; then as_tao "anchor build -- --features $FEATURES >$BASE/build.log 2>&1" || { echo "BUILD FAILED - see $BASE/build.log"; exit 1; }
else as_tao "anchor build >$BASE/build.log 2>&1" || { echo "BUILD FAILED - see $BASE/build.log"; exit 1; }; fi
after=$(programs_hash)
echo "build done"

if [ "${1:-}" != "--no-restart" ]; then
  units=$(systemctl list-units --plain --no-legend 'tao-keeper@*' 'tao-indexer@*' | awk '{print $1}')
  [ -n "$units" ] && systemctl restart $units && echo "restarted: $(echo $units)"
fi
if [ -n "$before" ] && [ "$before" != "$after" ] && [ -f /var/lib/tao/ledger/genesis.bin ]; then
  echo
  echo "NOTE: the programs changed. The practice chain still runs the old ones -"
  echo "      start a fresh one with:  sudo $CODE/deploy/setup-chain.sh"
fi
