#!/usr/bin/env bash
# The site for devnet on the tower (51A, 51F, 51G; dev 2026-10-18): the app and its server,
# reading devnet through your Helius devnet node, on port 8781 - the home network only for
# now (public hosting is the next piece). The practice site stays on 8780.
#
#   sudo deploy/devnet-site.sh setup    asks for your Helius devnet key (typed, not shown) -
#                                       or nothing, for Solana's free public devnet node -
#                                       keeps it in /etc/ziran/devnet-site.env (root only),
#                                       starts the site, opens 8781 to the home network
#                                       (if the firewall is on), and checks it reads devnet
#   sudo deploy/devnet-site.sh status   is it running, is it on devnet, and what its own
#                                       reading costs (credits an hour, and a month at that rate)
#   sudo deploy/devnet-site.sh stop     stops it and keeps it from starting at boot
#   sudo deploy/devnet-site.sh update   the latest code from GitHub (main), its packages, the operator download and the
#                                       page, then a restart - the site only (54E: on the tower
#                                       the practice chain stays on the old code, so the full
#                                       deploy/update.sh isn't run there)
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
PORT=8781
ENVF=/etc/ziran/devnet-site.env
UNIT=ziran-devnet-site.service
DATA=/var/lib/ziran/devnet-site
say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
view() { curl -fsS --max-time 10 "http://127.0.0.1:$PORT$1"; }
field() { python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('$1'))"; }

status() {
  say "the devnet site"
  systemctl is-active -q $UNIT && echo "  running ($UNIT)" || { echo "  NOT running: $(systemctl is-active $UNIT 2>/dev/null || true) - see: journalctl -u $UNIT -n 50"; return 1; }
  local net; net=$(view /api/practice 2>/dev/null | field network || true)
  [ "$net" = "devnet" ] && echo "  reading devnet" || { echo "  NOT reading devnet yet (it says: ${net:-no answer}) - it may still be starting; try again in a minute"; return 1; }
  view /api/site 2>/dev/null | python3 -c "import json,sys; c=json.load(sys.stdin); print(f\"  its own reading: {c['creditsPerHour']:,} credits an hour over {c['minutes']} min (about {c['creditsPerMonth']:,} a month at this rate; Helius free plan: 1,000,000)\")" || true
  local ip; ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)
  echo "  open it on the home network:  http://${ip:-<tower-address>}:$PORT"
}

setup() {
  [ -d /opt/ziran/ziran-protocol ] || die "the tower isn't installed (deploy/install.sh first)"
  say "your Helius devnet node"
  if [ -f "$ENVF" ]; then
    echo "  already set ($ENVF). To change the key: sudo rm $ENVF, then run setup again."
  else
    echo "  Paste your Helius API key (the part after api-key= in your Helius devnet URL),"
    echo "  or press Enter for Solana's free public devnet node (enough for the site's reading)."
    read -r -s -p "  Helius API key: " KEY; echo
    if [ -z "$KEY" ]; then
      RPC=https://api.devnet.solana.com
    else
      [[ "$KEY" =~ ^[A-Za-z0-9-]{20,}$ ]] || die "that doesn't look like a Helius key (letters, digits and dashes)"
      RPC="https://devnet.helius-rpc.com/?api-key=$KEY"
    fi
    umask 077
    printf 'ZIRAN_RPC=%s\nZIRAN_HOME=%s\n' "$RPC" "$DATA" > "$ENVF"
    chmod 600 "$ENVF"
    echo "  kept in $ENVF (root only): $(echo "$RPC" | sed 's/api-key=.*/api-key=(hidden)/')"
  fi
  mkdir -p "$DATA"; chown ziran:ziran "$DATA"
  install -m 644 deploy/systemd/$UNIT /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable -q $UNIT
  systemctl restart $UNIT
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    local ip net
    ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)
    net=$(ip -4 route show scope link 2>/dev/null | awk -v ip="$ip" '$0 ~ ("src " ip "( |$)") && $1 ~ /\// {print $1; exit}')
    [ -n "$net" ] && ufw allow from "$net" to any port $PORT proto tcp >/dev/null && echo "  firewall: $net may reach the devnet site ($PORT); nobody else may"
  fi
  say "waiting for it to read devnet"
  for i in $(seq 1 45); do [ "$(view /api/practice 2>/dev/null | field network || true)" = "devnet" ] && break; sleep 2; done
  status
}

# 54E: the site's own update - the code, its packages, the page; nothing else on the machine.
update() {
  local BASE=/opt/ziran CODE=/opt/ziran/ziran-protocol
  [ -d $CODE/.git ] || die "no $CODE - run the migration (deploy/migrate-devnet-site.sh) or install first"
  run() { runuser -u ziran -- env HOME=$BASE PATH="$BASE/tools/node/bin:/usr/local/bin:/usr/bin:/bin" \
    GIT_SSH_COMMAND="ssh -i $BASE/.ssh/ziran_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=$BASE/.ssh/known_hosts -o StrictHostKeyChecking=yes" \
    bash -c "set -euo pipefail; cd $CODE; $1"; }
  say "the latest code"
  run "git fetch -q origin && git checkout -q --detach origin/main"
  echo "  code: $(run 'git log --oneline -1')"
  say "packages and the page"
  run "npm ci --no-audit --no-fund --loglevel=error"
  run "npm ci --prefix app --no-audit --no-fund --loglevel=error && npm run build --prefix app >$BASE/app-build.log 2>&1" || die "the page didn't build - see $BASE/app-build.log"
  # 60A (Claude's call): the operator download, built from the same code. Only update.sh
  # built it, and update.sh doesn't run on a tower that keeps the old practice chain (54E),
  # so the devnet site offered none. Served at home and on Tailscale only (52D).
  say "the operator download"
  run "deploy/package.sh >$BASE/package.log 2>&1" || die "the operator download didn't build - see $BASE/package.log"
  echo "  $(run 'sed -n "s/.*\"version\": \"\([^\"]*\)\".*/version \1/p" download/manifest.json')"
  install -m 644 $CODE/deploy/systemd/$UNIT /etc/systemd/system/
  systemctl daemon-reload
  systemctl restart $UNIT
  # 61B: the outside market's bot runs the same code; it takes the update too, if it's running.
  if systemctl is-active -q ziran-market.service 2>/dev/null; then
    install -m 644 $CODE/deploy/systemd/ziran-market.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl restart ziran-market.service
    echo "  the outside market's bot restarted on the new code"
  fi
  if systemctl is-active -q ziran-arb.service 2>/dev/null; then
    install -m 644 $CODE/deploy/systemd/ziran-arb.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl restart ziran-arb.service
    echo "  the arbitrage daemon restarted on the new code"
  fi
  say "waiting for it to read devnet"
  for i in $(seq 1 45); do [ "$(view /api/practice 2>/dev/null | field network || true)" = "devnet" ] && break; sleep 2; done
  status
}

case "${1:-}" in
  setup) setup ;;
  update) update ;;
  status) status ;;
  stop) systemctl disable --now -q $UNIT && echo "stopped; it won't start at boot (setup starts it again)" ;;
  *) echo "usage: sudo deploy/devnet-site.sh setup | status | stop | update"; exit 1 ;;
esac
