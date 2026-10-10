#!/usr/bin/env bash
# Installs the Tao Protocol operator software on this machine, from the unpacked download
# (decisions 11T-11X). Safe to run again: it replaces the software and keeps your
# operators, their keys and your settings.
#
#   sudo ./tao-operator/install.sh --site http://<the site's address>
#   sudo ./tao-operator/install.sh --site http://... --rpc https://<your Solana node>
#
# What it does: makes an account `tao-operator` that can't log in; puts the software in
# /opt/tao-operator, its data in /var/lib/tao-operator and its settings in
# /etc/tao-operator; installs the `tao-operator` command and the service files. It starts
# nothing and asks for no key. Then:  sudo tao-operator join keeper --owner <your wallet>
set -euo pipefail
PREFIX=/opt/tao-operator; DATA=/var/lib/tao-operator; ETC=/etc/tao-operator
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)

SITE=""; RPC=""
while [ $# -gt 0 ]; do case "$1" in
  --site) SITE=${2:-}; shift 2 ;;
  --rpc) RPC=${2:-}; shift 2 ;;
  *) die "unknown option $1   (usage: sudo ./tao-operator/install.sh --site http://<the site> [--rpc <your Solana node>])" ;;
esac; done

[ "$(id -u)" = 0 ] || die "run it with sudo"
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || die "this download is for Linux on x86_64 machines"
command -v systemctl >/dev/null || die "this machine has no systemd, which runs the operator as a service"
SYSTEMD_VERSION=$(systemctl --version | head -1 | awk '{print $2}')
[ "${SYSTEMD_VERSION:-0}" -ge 250 ] || die "systemd 250 or newer is needed to lock the signing key to this machine (found $SYSTEMD_VERSION)"
[ -x "$here/bin/node" ] && [ -f "$here/lib/keeper.js" ] || die "run this from inside the unpacked download (its files are missing here)"
(cd "$here" && bin/node -e 'require("better-sqlite3")') 2>/dev/null || die "this machine's system libraries are too old for the download (it needs a Linux from about 2022 or newer)"
[ -f $ETC/operator.env ] || [ -n "$SITE" ] || die "say which site this operator belongs to:  --site http://<the site's address>"

id tao-operator >/dev/null 2>&1 || useradd --system --home-dir $DATA --shell /usr/sbin/nologin --user-group tao-operator
mkdir -p $PREFIX $DATA $ETC /etc/credstore.encrypted
chown tao-operator:tao-operator $DATA && chmod 700 $DATA
chown root:tao-operator $ETC && chmod 750 $ETC
chmod 700 /etc/credstore.encrypted

# The software: replaced whole, owned by root (the service can read it, not change it).
if [ "$here" != "$PREFIX" ]; then
  rm -rf $PREFIX.new && cp -a "$here" $PREFIX.new && chown -R root:root $PREFIX.new && chmod -R go-w $PREFIX.new
  rm -rf $PREFIX.old; [ -d $PREFIX ] && mv $PREFIX $PREFIX.old
  mv $PREFIX.new $PREFIX && rm -rf $PREFIX.old
fi
ln -sf $PREFIX/tao-operator /usr/local/bin/tao-operator

# Settings: written once; yours are kept on later runs.
if [ ! -f $ETC/operator.env ]; then
  info=$(cd $PREFIX && NODE_OPTIONS=--no-deprecation bin/node lib/operator.js site --site "$SITE") || die "couldn't read the network's settings from $SITE"
  [ -n "$RPC" ] || RPC=$(printf '%s\n' "$info" | sed -n 's/^rpc=//p')
  [ -n "$RPC" ] || die "the site named no Solana node; give one with --rpc"
  # The node must answer from THIS machine (14F) - asked now, not found out later by a
  # service that can't start.
  reach=$(cd $PREFIX && NODE_OPTIONS=--no-deprecation bin/node lib/operator.js site --site "$SITE" --rpc "$RPC" | sed -n 's/^reach=//p') || reach=0
  if [ "$reach" != 1 ]; then
    practice=$(printf '%s\n' "$info" | sed -n 's/^practice=//p')
    die "the Solana node at $RPC doesn't answer from this machine.$( [ "$practice" = 1 ] && printf '\n  On a practice chain this is usually the firewall of the machine the chain runs on, keeping\n  other machines out. On that machine:   sudo /opt/tao/tao-protocol/deploy/open-chain.sh\n  (it lets the home network in, or says how things stand). Then run this install again.' || printf '\n  Give a node this machine can reach with  --rpc <address>.')"
  fi
  cat > $ETC/operator.env <<ENV
# Tao Protocol operator settings (read by every operator service on this machine).
# After editing:  sudo systemctl restart 'tao-operator-*'
TAO_HOME=$DATA
# The site this operator belongs to: its network settings and its updates.
TAO_SITE=${SITE%/}
# The Solana node the daemons use.
TAO_RPC=$RPC
# The system log keeps the daemons' lines; no separate log files.
TAO_LOG_FILES=0
# Phone alerts (optional): an ntfy channel address, e.g. https://ntfy.sh/<a name only you know>
#TAO_ALERT_URL=
ENV
elif [ -n "$RPC" ]; then
  sed -i "s|^TAO_RPC=.*|TAO_RPC=$RPC|" $ETC/operator.env
fi
# --- adopt_machine_alerts: an operator on a machine that already has a Tao Protocol alert channel
#     (the tower's, /etc/tao/tao.env) uses it, unless it has its own (23L). $1: the
#     operator's settings file, $2: the machine's. Prints what it did.
adopt_machine_alerts() {
  grep -qE '^TAO_ALERT_URL=.+' "$1" && return 0
  local url; url=$(sed -n 's/^TAO_ALERT_URL=//p' "$2" 2>/dev/null | tail -1)
  [ -n "$url" ] || return 0
  sed -i '/^#\{0,1\}TAO_ALERT_URL=/d' "$1"
  echo "TAO_ALERT_URL=$url" >> "$1"
  echo "adopted"
}
# --- end adopt_machine_alerts
adopted=$(adopt_machine_alerts $ETC/operator.env /etc/tao/tao.env)
chown root:tao-operator $ETC/operator.env && chmod 640 $ETC/operator.env

install -m 644 $PREFIX/systemd/*.service /etc/systemd/system/
systemctl daemon-reload

cat <<DONE

INSTALLED: Tao Protocol operator software, version $(cat $PREFIX/VERSION).
  Site:  $(sed -n 's/^TAO_SITE=//p' $ETC/operator.env)
  Node:  $(sed -n 's/^TAO_RPC=//p' $ETC/operator.env)

Next, set up an operator. The site shows this command with your wallet's address filled in:
    sudo tao-operator join keeper --owner <your wallet's address>
    sudo tao-operator join indexer --owner <your wallet's address>
DONE
if [ -n "$adopted" ]; then echo "Phone alerts: this machine's Tao Protocol alert channel is used (sudo tao-operator alerts shows it)."
elif ! grep -qE '^TAO_ALERT_URL=.+' $ETC/operator.env; then
  echo "Phone alerts are off. To get one when an operator here needs you (optional):"
  echo "    sudo tao-operator alerts https://ntfy.sh/<a name only you know>"
fi
