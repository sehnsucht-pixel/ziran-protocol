#!/usr/bin/env bash
# The rename's tower step (54E, dev 2026-10-23): moves the DEVNET SITE from the old
# tao-* setup to the new ziran-* one, and leaves everything else as it is.
#
# Left alone, on purpose (the dev: the practice chain stays running): the practice chain,
# the simulator, the practice site on 8780, the practice operators - everything under
# /opt/tao, /etc/tao and /var/lib/tao keeps running the old code. Its update script is
# retired (replaced by a note), so the renamed code can't be pulled into it by habit.
#
# What it does, safe to run again:
#   1. a `ziran` system account (like `tao`) and /opt/ziran, /etc/ziran, /var/lib/ziran
#   2. Node copied from /opt/tao/tools (the site needs only Node), the read-only GitHub
#      deploy key copied (the same key - GitHub keeps it on the renamed repo)
#   3. the renamed code from GitHub (main) into /opt/ziran/ziran-protocol, its packages
#      and the page built
#   4. the settings: ziran.env from tao.env, devnet-site.env from the old one (your Helius
#      key and phone-alert channel kept; setting names TAO_* -> ZIRAN_*); a fresh data
#      folder (the old site's history is of the retired programs)
#   5. stops tao-devnet-site, starts ziran-devnet-site on the same port (8781), and checks
#      it reads devnet - Tailscale's https address keeps working, it points at the port
#   6. retires /opt/tao/tao-protocol/deploy/update.sh (a copy is kept beside it)
#
#   sudo bash migrate-devnet-site.sh
set -euo pipefail

OLD=/opt/tao; OLD_CODE=$OLD/tao-protocol; OLD_ETC=/etc/tao
BASE=/opt/ziran; TOOLS=$BASE/tools; CODE=$BASE/ziran-protocol; ETC=/etc/ziran; DATA=/var/lib/ziran
KEY=$BASE/.ssh/ziran_deploy
REPO=git@github.com:sehnsucht-pixel/ziran-protocol.git
PORT=8781

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
as_ziran() { runuser -u ziran -- env HOME=$BASE PATH="$TOOLS/node/bin:/usr/local/bin:/usr/bin:/bin" \
  GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$BASE/.ssh/known_hosts -o StrictHostKeyChecking=yes" \
  bash -c "set -euo pipefail; cd $BASE; $1"; }
# Settings files: the same lines, with the names TAO_* -> ZIRAN_* (values unchanged).
renamed() { sed -E 's/^TAO_/ZIRAN_/; s/^# Tao Protocol/# Ziran Protocol/'; }

[ "$(id -u)" = 0 ] || die "run it with sudo:  sudo bash migrate-devnet-site.sh"
[ -d $OLD_CODE ] || die "no $OLD_CODE here - this is for the tower set up before the rename"
[ -f $OLD_ETC/devnet-site.env ] || die "no $OLD_ETC/devnet-site.env - the devnet site was never set up here (deploy/devnet-site.sh setup does that)"

say "1/6 the ziran account and folders"
id ziran >/dev/null 2>&1 || useradd --system --home-dir $BASE --shell /usr/sbin/nologin --user-group ziran
mkdir -p $BASE $TOOLS $DATA $ETC
chown ziran:ziran $BASE $TOOLS
chown ziran:ziran $DATA && chmod 700 $DATA
chown root:ziran $ETC && chmod 750 $ETC
echo "account 'ziran' and folders ready"

say "2/6 Node and the GitHub key"
if [ ! -x $TOOLS/node/bin/node ]; then
  cp -a $OLD/tools/node $TOOLS/node && chown -R ziran:ziran $TOOLS/node
fi
echo "node $(as_ziran 'node -v')"
mkdir -p -m 700 $BASE/.ssh
[ -f $KEY ] || { install -m 600 $OLD/.ssh/tao_deploy $KEY; install -m 644 $OLD/.ssh/tao_deploy.pub $KEY.pub; }
install -m 644 $OLD/.ssh/known_hosts $BASE/.ssh/known_hosts
chown -R ziran:ziran $BASE/.ssh
as_ziran "git ls-remote $REPO HEAD >/dev/null 2>&1" || die "this machine can't read $REPO - was the repo renamed on GitHub yet? (Settings -> Repository name: ziran-protocol)"
echo "GitHub access works (read-only)"

say "3/6 the renamed code, its packages, the page"
[ -d $CODE/.git ] || as_ziran "git clone -q $REPO $CODE"
as_ziran "cd $CODE && git fetch -q origin && git checkout -q --detach origin/main"
echo "code: $(as_ziran "cd $CODE && git log --oneline -1")"
as_ziran "cd $CODE && npm ci --no-audit --no-fund --loglevel=error"
as_ziran "cd $CODE && npm ci --prefix app --no-audit --no-fund --loglevel=error && npm run build --prefix app >$BASE/app-build.log 2>&1" || die "the page didn't build - see $BASE/app-build.log"
echo "page built"

say "4/6 settings (your Helius key and alert channel kept)"
if [ ! -f $ETC/ziran.env ]; then
  renamed < $OLD_ETC/tao.env | sed -E "s#^ZIRAN_HOME=.*#ZIRAN_HOME=$DATA#" > $ETC/ziran.env
fi
chown root:ziran $ETC/ziran.env && chmod 640 $ETC/ziran.env
if [ ! -f $ETC/devnet-site.env ]; then
  ( umask 077; renamed < $OLD_ETC/devnet-site.env | sed -E "s#^ZIRAN_HOME=.*#ZIRAN_HOME=$DATA/devnet-site#" > $ETC/devnet-site.env )
fi
chmod 600 $ETC/devnet-site.env
grep -q '^ZIRAN_RPC=' $ETC/devnet-site.env || die "$ETC/devnet-site.env has no ZIRAN_RPC - the old file had no node in it"
echo "  devnet node: $(grep '^ZIRAN_RPC=' $ETC/devnet-site.env | cut -d= -f2- | sed 's/api-key=.*/api-key=(hidden)/')"
mkdir -p $DATA/devnet-site && chown ziran:ziran $DATA/devnet-site

say "5/6 the site: tao-devnet-site off, ziran-devnet-site on (port $PORT)"
if systemctl list-unit-files tao-devnet-site.service >/dev/null 2>&1; then
  systemctl disable --now -q tao-devnet-site.service 2>/dev/null || true
fi
install -m 644 $CODE/deploy/systemd/ziran-devnet-site.service $CODE/deploy/systemd/ziran-alert@.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q ziran-devnet-site.service
systemctl restart ziran-devnet-site.service
for i in $(seq 1 45); do
  net=$(curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/practice" 2>/dev/null | python3 -c "import json,sys; print(json.load(sys.stdin).get('network'))" 2>/dev/null || true)
  [ "$net" = "devnet" ] && break
  sleep 2
done
[ "${net:-}" = "devnet" ] || die "ziran-devnet-site doesn't answer as devnet yet - see: journalctl -u ziran-devnet-site -n 50"
echo "  ziran-devnet-site is running and reading devnet"

say "6/6 the old update script, retired"
OLD_UPDATE=$OLD_CODE/deploy/update.sh
if ! grep -q "RETIRED (54E)" $OLD_UPDATE 2>/dev/null; then
  cp -p $OLD_UPDATE $OLD_UPDATE.retired
  cat > $OLD_UPDATE <<'NOTE'
#!/usr/bin/env bash
# RETIRED (54E, the rename to Ziran Protocol, 2026-10-23). This copy runs the practice chain
# on the old code, on purpose, and is never updated again. The devnet site moved to
# /opt/ziran/ziran-protocol; update it with:  sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update
# (The old script is kept beside this one as update.sh.retired.)
echo "This update script is retired: the practice chain stays on the old code."
echo "The devnet site:  sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update"
exit 1
NOTE
fi
echo "  $OLD_UPDATE now only says it's retired (the old one: update.sh.retired)"

cat <<DONE

MIGRATION DONE.
  The devnet site runs as ziran-devnet-site on port $PORT, from $CODE.
  The practice chain, simulator, practice site and practice operators are untouched.
  Updating the devnet site from now on:  sudo $CODE/deploy/devnet-site.sh update
DONE
