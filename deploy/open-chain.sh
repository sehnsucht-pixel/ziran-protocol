#!/usr/bin/env bash
# Lets the home network - and nothing else - reach the practice chain's node (decisions
# 14F, 19D), so operators on other machines (a laptop's keepers and indexers) can use it
# the way they will use a node provider on devnet.
#
#   sudo /opt/ziran/ziran-protocol/deploy/open-chain.sh           # open to the home network
#   sudo /opt/ziran/ziran-protocol/deploy/open-chain.sh --close   # back to this machine only
#   sudo /opt/ziran/ziran-protocol/deploy/open-chain.sh --status  # who can reach it now
#
# How it stands (found 2026-10-07, measured on the node itself): Solana's practice node
# ALWAYS listens on every address its machine has - ports 8899, 8900 and its faucet's
# 9900 - whatever it is told; it has no setting for that. So what decides who reaches it
# is this machine's firewall (ufw), and behind that the router:
#   - firewall ON:  nobody outside this machine reaches the node until a rule lets them.
#                   This script makes the rules: the home network only.
#   - firewall OFF: the whole home network reaches it already, and only the router stands
#                   between it and the internet. This script can't narrow that; it says
#                   so, and says how to turn the firewall on without locking yourself out.
# It lets the home network reach: the node (8899 and 8900), the site (8780), and indexers
# living on this machine (8765-8799). Never the faucet's own port. It never touches the
# router: the practice chain doesn't leave the house.
set -euo pipefail
PORTS_NODE=8899:8900; PORT_SITE=8780; PORTS_INDEXERS=8765:8799
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
MODE=open
for a in "$@"; do case "$a" in --close) MODE=close ;; --status) MODE=status ;; *) echo "unknown option $a"; exit 1 ;; esac; done

IP=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)
[ -n "$IP" ] || { echo "this machine has no address on a network"; exit 1; }
# The network that address is on, as the system's own routes name it (e.g. 192.168.0.0/24).
NET=$(ip -4 route show scope link 2>/dev/null | awk -v ip="$IP" '$0 ~ ("src " ip "( |$)") && $1 ~ /\// {print $1; exit}')
[ -n "$NET" ] || { echo "couldn't work out the home network from this machine's routes (its address is $IP)"; exit 1; }
PRIVATE=1
case "$NET" in 10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*) ;; *) PRIVATE=0 ;; esac

ufw_on() { command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; }
answers() { curl -fsS --max-time 5 -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "http://$1:8899" 2>/dev/null | grep -q '"result"'; }
turn_on() { cat <<HOW
To turn the firewall on WITHOUT locking yourself out, allow what you already use first -
your SSH port above all - then enable it:
    sudo ufw allow from $NET to any port <your ssh port> proto tcp
    (and the same for anything else on this machine you reach from the network)
    sudo ufw enable
then run this again. Turning a firewall on blocks every port you didn't allow.
HOW
}

if [ "$MODE" = status ]; then
  echo "this machine: $IP on $NET"
  answers 127.0.0.1 && echo "the node is running" || echo "the node is not answering on this machine (is ziran-localnet running?)"
  if ufw_on; then
    echo "the firewall is on; what it lets $NET reach:"; ufw status | grep -F "$NET" || echo "  (nothing: the node is closed to other machines)"
  else
    echo "the firewall (ufw) is OFF: every machine on $NET reaches the node (8899, 8900), its faucet (9900),"
    echo "the site and any indexer here; only the router stands between them and the internet"
  fi
  exit 0
fi

if [ "$PRIVATE" = 0 ]; then
  echo "This machine's network is $NET, which is not a private home-network range."
  echo "Letting it reach the practice chain would open the chain to the internet. Nothing changed."
  ufw_on || echo "NOTE: this machine's firewall is off, so the node is reachable on that network already. Turn the firewall on."
  exit 1
fi

if [ "$MODE" = close ]; then
  if ufw_on; then
    for p in $PORTS_NODE $PORTS_INDEXERS; do ufw delete allow from "$NET" to any port "$p" proto tcp >/dev/null 2>&1 || true; done
    echo "CLOSED: the firewall no longer lets $NET reach the node or this machine's indexers"
    echo "(the site on port $PORT_SITE is left as it was). Operators on other machines can no longer use this node."
    exit 0
  fi
  echo "CAN'T CLOSE: this machine's firewall (ufw) is off, and the practice node listens on every"
  echo "address whatever it is told. Only a firewall keeps other machines from it."; echo; turn_on
  exit 1
fi

echo "== the practice chain and the home network $NET (this machine is $IP)"
answers 127.0.0.1 || { echo "the node isn't answering on this machine - start the chain first (deploy/setup-chain.sh), then run this again"; exit 1; }
if ufw_on; then
  for p in $PORTS_NODE $PORT_SITE $PORTS_INDEXERS; do ufw allow from "$NET" to any port "$p" proto tcp >/dev/null; done
  echo "firewall: $NET may reach the node ($PORTS_NODE), the site ($PORT_SITE) and this machine's indexers ($PORTS_INDEXERS); nobody else may"
  LIMIT="the home network only (this machine's firewall)"
else
  echo "NOTE: this machine's firewall (ufw) is OFF. Nothing needed opening: the practice node listens"
  echo "on every address, so the whole home network reaches it already - with its faucet (port 9900)"
  echo "and everything else this machine serves. Only the router keeps the internet out: don't"
  echo "forward ports 8899, 8900 or 9900 on it. Decision 19D asked for the firewall to do this:"
  echo; turn_on; echo
  LIMIT="NOT limited by this machine - the router alone"
fi
answers "$IP" || { echo "the node doesn't answer at http://$IP:8899 - see: journalctl -u ziran-localnet -n 50"; exit 1; }
cat <<DONE

OPERATORS ON THE HOME NETWORK CAN USE THIS NODE.   Kept to: $LIMIT
  The site:  http://$IP:$PORT_SITE
  The node:  http://$IP:8899   (the site hands this address to an operator's installer by itself)

On another machine (a laptop), the site's Keepers page gives the command to run. To check
that machine reaches the node first:
    curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://$IP:8899
should print a line with "ok" in it.
DONE
