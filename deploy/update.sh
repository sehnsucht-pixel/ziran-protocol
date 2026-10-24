#!/usr/bin/env bash
# Brings this machine to the latest code on GitHub's main branch and rebuilds
# (decision UUUUUU: only pushed code runs here; nothing is edited on this machine).
#
#   sudo /opt/ziran/ziran-protocol/deploy/update.sh              # update, rebuild, restart the daemons
#   sudo /opt/ziran/ziran-protocol/deploy/update.sh --no-restart # (used by install.sh)
set -euo pipefail
BASE=/opt/ziran; TOOLS=$BASE/tools; CODE=$BASE/ziran-protocol; KEY=$BASE/.ssh/ziran_deploy
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
# 54E: a tower that still runs the pre-rename practice chain (tao-*) keeps it on the old code;
# here only the devnet site is updated (deploy/devnet-site.sh update). This full update would
# start ziran-* practice services beside the old ones.
if systemctl is-active -q tao.target 2>/dev/null || systemctl is-active -q tao-localnet.service 2>/dev/null; then # the old practice chain
  echo "This machine still runs the pre-rename practice chain (tao-*), which stays on the old code."
  echo "To update the devnet site only:  sudo $CODE/deploy/devnet-site.sh update"
  exit 1
fi
FEATURES=$(grep '^ZIRAN_BUILD_FEATURES=' /etc/ziran/ziran.env 2>/dev/null | cut -d= -f2- || true)
as_ziran() { runuser -u ziran -- env HOME=$BASE PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:$TOOLS/cargo/bin:/usr/local/bin:/usr/bin:/bin" \
  CARGO_HOME=$TOOLS/cargo RUSTUP_HOME=$TOOLS/rustup \
  GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$BASE/.ssh/known_hosts -o StrictHostKeyChecking=yes" \
  bash -c "set -euo pipefail; cd $CODE; $1"; }

programs_hash() { if ls $CODE/target/deploy/*.so >/dev/null 2>&1; then cat $CODE/target/deploy/*.so | sha256sum | cut -c1-16; fi; }
before=$(programs_hash)
as_ziran "git fetch -q origin && git checkout -q --detach origin/main"
echo "code: $(as_ziran 'git log --oneline -1')"
echo "installing packages (npm ci)..."
as_ziran "npm ci --no-audit --no-fund --loglevel=error"
echo "building the programs${FEATURES:+ with --features $FEATURES} (a few minutes the first time)..."
if [ -n "$FEATURES" ]; then as_ziran "anchor build -- --features $FEATURES >$BASE/build.log 2>&1" || { echo "BUILD FAILED - see $BASE/build.log"; exit 1; }
else as_ziran "anchor build >$BASE/build.log 2>&1" || { echo "BUILD FAILED - see $BASE/build.log"; exit 1; }; fi
after=$(programs_hash)
echo "build done"
# 48B: the interface copies everything off the chain uses must match this build (and its
# addresses); otherwise stop here, before the site, the download or a fresh chain use them.
as_ziran "node daemons/scripts/check-idl.cjs" || exit 1
echo "building the results page (app)..."
as_ziran "npm ci --prefix app --no-audit --no-fund --loglevel=error && npm run build --prefix app >$BASE/app-build.log 2>&1" || { echo "PAGE BUILD FAILED - see $BASE/app-build.log"; exit 1; }
echo "page built"
# The operator download the site offers (deploy/package.sh): rebuilt from this same code.
as_ziran "deploy/package.sh >$BASE/package.log 2>&1" && echo "operator download built ($(as_ziran 'cat download/manifest.json' | sed -n 's/.*"version": "\([^"]*\)".*/\1/p'))" || { echo "PACKAGE BUILD FAILED - see $BASE/package.log"; exit 1; }

# Service files: refreshed from the code every time, so an update that adds a service
# needs nothing extra (the results view arrived this way in 6a).
if [ -d /etc/systemd/system ]; then
  install -m 644 $CODE/deploy/systemd/ziran.target $CODE/deploy/systemd/*.service /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable -q ziran-dashboard.service
fi

if [ "${1:-}" != "--no-restart" ]; then
  # The practice chain was started with other settings than the code now has (e.g. how
  # much history it keeps): restart it first. It resumes where it was - nothing is wiped.
  # (It notes its settings when it starts, so this works on the very update that changes them.)
  started_with=$(cat /var/lib/ziran/ledger/started-with 2>/dev/null || echo none)
  if [ "$started_with" != "$(sha256sum $CODE/deploy/localnet-run.sh | cut -c1-16)" ] && systemctl is-active -q ziran-localnet; then
    systemctl restart ziran-localnet && echo "restarted: ziran-localnet.service (resumed, nothing wiped)"
    for i in $(seq 1 60); do as_ziran "solana slot -u http://127.0.0.1:8899 >/dev/null 2>&1" && break; sleep 2; done
  fi
  units=$(systemctl list-units --plain --no-legend 'ziran-keeper@*' 'ziran-indexer@*' 'ziran-sim@*' 'ziran-dashboard.service' | awk '{print $1}')
  [ -n "$units" ] && systemctl restart $units && echo "restarted: $(echo $units)"
  systemctl is-active -q ziran-localnet && ! systemctl is-active -q ziran-dashboard && systemctl start ziran-dashboard && echo "started: ziran-dashboard.service"
  # 51F: the devnet site (deploy/devnet-site.sh), if it was set up, takes the new code too.
  systemctl is-enabled -q ziran-devnet-site.service 2>/dev/null && systemctl restart ziran-devnet-site.service && echo "restarted: ziran-devnet-site.service"
  # 23K: operators installed on this machine from the download take the new download too
  # (from this site, as anyone's would): they restart for a few seconds and carry on.
  if command -v ziran-operator >/dev/null && [ -f /etc/ziran-operator/operator.env ]; then
    for i in $(seq 1 30); do curl -fsS --max-time 3 http://127.0.0.1:8780/api/state >/dev/null 2>&1 && break; sleep 2; done
    ziran-operator update || echo "the operators on this machine weren't updated - run:  sudo ziran-operator update"
  fi
fi
if [ -n "$before" ] && [ "$before" != "$after" ] && [ -f /var/lib/ziran/ledger/genesis.bin ]; then
  echo
  echo "NOTE: the programs changed. The practice chain still runs the old ones -"
  echo "      start a fresh one with:  sudo $CODE/deploy/setup-chain.sh"
fi
