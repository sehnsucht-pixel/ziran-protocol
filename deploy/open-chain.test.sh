#!/usr/bin/env bash
# Checks deploy/open-chain.sh without touching this machine: the system's commands (ip,
# ufw, systemctl, curl, id) are stood in for by small scripts that record what was asked
# of them. Run from anywhere:   deploy/open-chain.test.sh      (exit 0 = all as it should be)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p $T/bin
cat > $T/bin/id <<'S'
#!/bin/sh
echo 0
S
cat > $T/bin/ip <<'S'
#!/bin/sh
case "$*" in
  *"route get"*) echo "1.1.1.1 via ${STUB_GW:-192.168.0.1} dev eno1 src ${STUB_IP:-192.168.0.60} uid 0" ;;
  *"route show"*) echo "172.17.0.0/16 dev docker0 proto kernel scope link src 172.17.0.1 linkdown"; echo "${STUB_NET:-192.168.0.0/24} dev eno1 proto kernel scope link src ${STUB_IP:-192.168.0.60} metric 100" ;;
esac
S
cat > $T/bin/ufw <<'S'
#!/bin/sh
if [ "$1" = status ]; then echo "Status: ${STUB_UFW:-active}"; grep -h allow "$STUB_T/ufw.log" 2>/dev/null | sed 's/^allow //'; exit 0; fi
echo "$*" >> "$STUB_T/ufw.log"
S
cat > $T/bin/systemctl <<'S'
#!/bin/sh
echo "$*" >> "$STUB_T/systemctl.log"
S
cat > $T/bin/curl <<'S'
#!/bin/sh
# The node answers at every address of its machine (as the real one does), unless it is down.
[ "${STUB_NODE:-up}" = up ] && echo '{"result":"x"}'
S
cat > $T/bin/sleep <<'S'
#!/bin/sh
exit 0
S
chmod +x $T/bin/*
export STUB_T=$T
fails=0
ok() { printf 'PASS  %s\n' "$*"; }
bad() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
fresh() { rm -f $T/ufw.log $T/systemctl.log; }
run() { PATH="$T/bin:$PATH" bash "$HERE/open-chain.sh" "$@" > $T/out 2>&1; echo $? > $T/code; }
code() { cat $T/code; }

# 1. firewall on: the home network, and only it, is let in to the node, the site and the indexers
fresh; run
[ "$(code)" = 0 ] && grep -q "Kept to: the home network only" $T/out && ok "firewall on: opened, and it says the firewall keeps it to the home network" || bad "with the firewall on: exit $(code): $(tail -3 $T/out)"
want="allow from 192.168.0.0/24 to any port 8899:8900 proto tcp
allow from 192.168.0.0/24 to any port 8780 proto tcp
allow from 192.168.0.0/24 to any port 8765:8799 proto tcp"
[ "$(cat $T/ufw.log)" = "$want" ] && ok "exactly three rules, each from 192.168.0.0/24 only" || bad "the firewall was asked: $(cat $T/ufw.log)"
grep -qv "from 192.168.0.0/24" $T/ufw.log && bad "a rule not limited to the home network" || ok "no rule lets anyone else in"
grep -q 9900 $T/ufw.log && bad "the faucet's own port was opened" || ok "the faucet's port is never opened"
[ ! -f $T/systemctl.log ] && ok "nothing is restarted: the chain isn't touched" || bad "systemctl: $(cat $T/systemctl.log)"
grep -q "http://192.168.0.60:8780" $T/out && grep -q "http://192.168.0.60:8899" $T/out && ok "it says the site's and the node's addresses" || bad "addresses not said"

# 2. --close with the firewall on: the node's and indexers' rules go; the site's stays
run --close
[ "$(code)" = 0 ] && grep -q "delete allow from 192.168.0.0/24 to any port 8899:8900 proto tcp" $T/ufw.log && grep -q "delete allow from 192.168.0.0/24 to any port 8765:8799 proto tcp" $T/ufw.log && ! grep -q "delete.*8780" $T/ufw.log && ok "--close: the node's and indexers' rules removed, the site's kept" || bad "--close: exit $(code): $(grep delete $T/ufw.log)"

# 3. firewall off: it does not pretend - the network reaches the node already; says how to turn the firewall on safely
fresh; STUB_UFW=inactive run
[ "$(code)" = 0 ] && grep -q "firewall (ufw) is OFF" $T/out && grep -q "reaches it already" $T/out && grep -q "NOT limited by this machine" $T/out && grep -q "your ssh port" $T/out && ok "firewall off: says the home network reaches the node already, and that nothing here limits it" || bad "firewall off: exit $(code): $(head -4 $T/out)"
[ ! -f $T/ufw.log ] && [ ! -f $T/systemctl.log ] && ok "firewall off: nothing was changed (no firewall turned on behind your back)" || bad "firewall off: something was changed"
fresh; STUB_UFW=inactive run --close
[ "$(code)" = 1 ] && grep -q "CAN'T CLOSE" $T/out && [ ! -f $T/ufw.log ] && ok "--close with the firewall off: says it can't, changes nothing" || bad "--close, firewall off: exit $(code)"

# 4. a machine sitting on a public network: never opened
fresh; STUB_IP=203.0.113.7 STUB_NET=203.0.113.0/24 run
[ "$(code)" = 1 ] && grep -q "not a private home-network range" $T/out && [ ! -f $T/ufw.log ] && ok "a public network: refused, no rule made" || bad "a public network: exit $(code): $(head -2 $T/out)"
fresh; STUB_IP=203.0.113.7 STUB_NET=203.0.113.0/24 STUB_UFW=inactive run
[ "$(code)" = 1 ] && grep -q "reachable on that network already" $T/out && ok "a public network with the firewall off: refused, and it says the node is exposed" || bad "a public network, firewall off: exit $(code)"

# 5. other private ranges are home networks too
for n in "10.0.0.5 10.0.0.0/24" "172.16.4.9 172.16.4.0/22"; do
  set -- $n; fresh; STUB_IP=$1 STUB_NET=$2 run
  [ "$(code)" = 0 ] && grep -q "allow from $2 to any port 8899:8900" $T/ufw.log && ok "$2: opened to that network" || bad "$2: exit $(code)"
done

# 6. the chain isn't running: said, and no rule made
fresh; STUB_NODE=down run
[ "$(code)" = 1 ] && grep -q "start the chain first" $T/out && [ ! -f $T/ufw.log ] && ok "no chain running: stopped before any rule" || bad "no chain: exit $(code)"

# 7. --status changes nothing
fresh; run --status
[ "$(code)" = 0 ] && grep -q "the node is closed to other machines" $T/out && [ ! -f $T/ufw.log ] && ok "--status, firewall on and no rules: says closed, changes nothing" || bad "--status: $(cat $T/out)"
fresh; STUB_UFW=inactive run --status
[ "$(code)" = 0 ] && grep -q "every machine on 192.168.0.0/24 reaches the node" $T/out && ok "--status, firewall off: says the whole network reaches it" || bad "--status, firewall off: $(cat $T/out)"

echo; [ $fails = 0 ] && echo "ALL AS IT SHOULD BE" || echo "$fails NOT AS IT SHOULD BE"
exit $fails
