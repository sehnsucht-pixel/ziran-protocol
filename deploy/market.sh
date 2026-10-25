#!/usr/bin/env bash
# The devnet shakedown's outside market on the tower (60C, 60D, 60F; 61A-61H, dev 2026-10-25).
#
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh setup       the test tokens (TPINE, TCEDR), their Raydium
#                                                               pools, the activity wallets; then starts the bot
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh status      wallets, pools, swaps, attempts counted
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh ziran-pool  the outside ZIRAN/SOL pool, at the protocol
#                                                               pool's price (once there's mined ZIRAN to seed it)
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh stop        stops the bot (before the testers' deploy, 61F);
#                                                               the pools stay
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh start       starts it again
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh logs        follows the bot's log
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh arb-start   the arbitrage daemon (62A-62H): its wallet funded
#                                                               to 5 SOL from the market wallet, then started; it
#                                                               keeps running through the testers' phase
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh arb-stop    stops it
#   sudo /opt/ziran/ziran-protocol/deploy/market.sh arb-logs    follows its log
#
# It reads devnet through the devnet site's node (/etc/ziran/devnet-site.env), so the devnet
# site must be set up first. Its keys - a market wallet and 3 activity wallets, devnet only -
# are made here and kept in /var/lib/ziran/devnet-market/market/keys (61B). The first setup
# asks you to send devnet SOL to the market wallet from your own wallet.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
BASE=/opt/ziran; CODE=$BASE/ziran-protocol; HOME_DIR=/var/lib/ziran/devnet-market
ENVF=/etc/ziran/devnet-site.env; UNIT=ziran-market.service
say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
[ -f "$ENVF" ] || die "the devnet site isn't set up (it holds the devnet node's address): sudo $CODE/deploy/devnet-site.sh setup"
RPC=$(sed -n 's/^ZIRAN_RPC=//p' "$ENVF")
market() {
  runuser -u ziran -- env HOME=$BASE PATH="$BASE/tools/node/bin:/usr/local/bin:/usr/bin:/bin" ZIRAN_RPC="$RPC" NODE_OPTIONS=--no-deprecation \
    bash -c "cd $CODE && node -r ts-node/register/transpile-only daemons/scripts/market.ts $1 --home $HOME_DIR"
}

case "${1:-}" in
  setup)
    mkdir -p "$HOME_DIR"; chown ziran:ziran "$HOME_DIR"; chmod 700 "$HOME_DIR"
    say "the outside market (devnet)"
    set +e; market setup; code=$?; set -e
    if [ $code = 3 ]; then
      echo
      echo "  Send that devnet SOL from your own wallet (Phantom), then run this again:"
      echo "    sudo $CODE/deploy/market.sh setup"
      exit 0
    fi
    [ $code = 0 ] || die "setup didn't finish - nothing more is done; run it again after fixing what it says"
    install -m 644 deploy/systemd/$UNIT /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable -q --now $UNIT
    say "the activity bot"
    sleep 3
    systemctl is-active -q $UNIT && echo "  running ($UNIT). Its wallets bless themselves in the next open window, then swap about every 20 minutes." \
      || die "the bot didn't stay up - see: sudo journalctl -u $UNIT -n 50"
    ;;
  status)
    systemctl is-active -q $UNIT && echo "activity bot: running" || echo "activity bot: stopped"
    systemctl is-active -q ziran-arb.service && echo "arbitrage: running" || echo "arbitrage: stopped"
    market status
    ;;
  ziran-pool)
    set +e; market ziran-pool; code=$?; set -e
    [ $code = 3 ] && { echo "  Send that devnet SOL to the market wallet, then run this again."; exit 0; }
    exit $code
    ;;
  stop)
    systemctl disable -q --now $UNIT 2>/dev/null || true
    echo "activity bot stopped (the pools stay; 'start' runs it again)"
    ;;
  start)
    [ -f /etc/systemd/system/$UNIT ] || die "not set up yet: sudo $CODE/deploy/market.sh setup"
    systemctl enable -q --now $UNIT
    echo "activity bot running"
    ;;
  logs)
    journalctl -fu $UNIT
    ;;
  arb-start)
    [ -d "$HOME_DIR/market" ] || die "the market isn't set up yet: sudo $CODE/deploy/market.sh setup"
    say "the arbitrage wallet"
    set +e; market arb-fund; code=$?; set -e
    [ $code = 3 ] && { echo "  Send that devnet SOL to the market wallet, then run this again."; exit 0; }
    [ $code = 0 ] || die "couldn't fund the arbitrage wallet"
    install -m 644 deploy/systemd/ziran-arb.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable -q --now ziran-arb.service
    sleep 3
    systemctl is-active -q ziran-arb.service && echo "  arbitrage running (ziran-arb.service): a look every 30 seconds; trades only gaps that beat both pools' fees plus 0.4%" \
      || die "it didn't stay up - see: sudo journalctl -u ziran-arb -n 50"
    ;;
  arb-stop)
    systemctl disable -q --now ziran-arb.service 2>/dev/null || true
    echo "arbitrage stopped ('arb-start' runs it again)"
    ;;
  arb-logs)
    journalctl -fu ziran-arb.service
    ;;
  *)
    echo "usage: sudo deploy/market.sh setup | status | ziran-pool | stop | start | logs | arb-start | arb-stop | arb-logs"
    exit 1
    ;;
esac
