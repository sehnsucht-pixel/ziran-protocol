#!/usr/bin/env bash
# Checks that the Ziran Protocol setup on this machine works (step 5e, decision FFFFFFF).
# Prints one PASS/FAIL line per check, and a summary. Paste the output to Claude.
#
#   sudo /opt/ziran/ziran-protocol/deploy/check-tower.sh
#
# It restarts one keeper on purpose, if one lives on this machine (a hard kill, to prove systemd brings it back)
# and sends one test alert to your phone. Nothing else is changed.
set -uo pipefail
BASE=/opt/ziran; CODE=$BASE/ziran-protocol; DATA=/var/lib/ziran
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
fails=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
slot() { runuser -u ziran -- $BASE/tools/solana-release/bin/solana slot -u http://127.0.0.1:8899 2>/dev/null; }

echo "Ziran Protocol tower check - $(date -Is) - code $(runuser -u ziran -- git -C $CODE log --oneline -1 2>/dev/null)"

# 1. the practice chain is up and producing blocks
s1=$(slot); sleep 3; s2=$(slot)
if [ -n "$s1" ] && [ -n "$s2" ] && [ "$s2" -gt "$s1" ]; then pass "practice chain producing blocks (slot $s2)"; else fail "practice chain not producing blocks (slots: '${s1:-none}' -> '${s2:-none}')"; fi

# 2. the operators installed on this machine from the download (13P: the chain has none
#    of its own - they are people's, here or on other machines)
OPDATA=/var/lib/ziran-operator
units=$(systemctl list-units --all --plain --no-legend 'ziran-operator-keeper@*' 'ziran-operator-indexer@*' 2>/dev/null | awk '{print $1}' || true)
count=0
for u in $units; do
  count=$((count + 1))
  if systemctl is-active -q "$u"; then pass "$u running"; else fail "$u is $(systemctl is-active "$u")"; fi
done
[ "$count" -ge 1 ] && pass "$count operator(s) installed on this machine" || echo "INFO  no operators are installed on this machine (join from the site's Keepers page; they can also live on another machine)"

# 2b. the results view (6a) is running and answering
if systemctl is-active -q ziran-dashboard.service; then
  if curl -fsS --max-time 10 http://127.0.0.1:8780/api/state 2>/dev/null | grep -q '"protocol"'; then
    ip=$(hostname -I 2>/dev/null | awk '{print $1}')
    pass "results view answering - open http://${ip:-<tower-address>}:8780 on the home network"
  else fail "results view running but not answering on port 8780"; fi
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active" && ! ufw status 2>/dev/null | grep -qE "^8780"; then
    echo "INFO  the firewall (ufw) is on and doesn't allow port 8780 yet - to open it to the home network only:"
    echo "      sudo ufw allow from 192.168.0.0/16 to any port 8780 proto tcp"
  fi
else fail "ziran-dashboard.service is $(systemctl is-active ziran-dashboard.service)"; fi

# 2c. where the protocol stands
phase=$(curl -fsS --max-time 10 http://127.0.0.1:8780/api/state 2>/dev/null | python3 -c "import json,sys; s=json.load(sys.stdin); print(s['protocol']['phase'], len([k for k in s['keepers'] if k['status']=='active']), len([i for i in s['indexers'] if i['status']=='active']))" 2>/dev/null || true)
if [ -n "$phase" ]; then
  read -r ph nk ni <<<"$phase"
  if [ "$ph" = preGenesis ]; then echo "INFO  Genesis not started yet: $nk of 3 keepers active, $ni indexer(s) - the keepers start it themselves once 3 are active and an indexer answers them"
  else pass "the protocol is in $ph with $nk keeper(s) and $ni indexer(s) active"; fi
fi

# 2d. who can reach the node (14F). The practice node listens on every address of this
#     machine whatever it is told: the firewall is what decides.
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  if ufw status | grep -E '^8899:8900/tcp' | grep -q Anywhere; then fail "the firewall lets ANYONE reach the node (ports 8899:8900) - it should be the home network only: sudo $CODE/deploy/open-chain.sh --status"
  elif ufw status | grep -qE '^8899:8900/tcp'; then pass "the node is open to the home network only (firewall rule in place)"
  else echo "INFO  the firewall keeps the node to this machine (operators on other machines can't use it): sudo $CODE/deploy/open-chain.sh lets the home network in"; fi
else echo "INFO  the firewall (ufw) is OFF: every machine on the home network reaches the node, and only the router keeps the internet out (sudo $CODE/deploy/open-chain.sh --status)"; fi

# 3. no readable signing keys on disk; every operator's key is an encrypted credential
if ls $DATA/keys/*.json $OPDATA/keys/*.json >/dev/null 2>&1; then fail "readable key files in $DATA/keys or $OPDATA/keys"; else pass "no readable signing keys on disk"; fi
ncred=$(ls /etc/credstore.encrypted/ziran-operator-*.cred 2>/dev/null | wc -l)
[ "$ncred" -ge "$count" ] && pass "$ncred encrypted signing key(s) for $count operator(s)" || fail "only $ncred encrypted signing keys for $count operators"

# 4. each operator here: heartbeats in the last 10 minutes; each keeper's watcher all clear and current.
#    One waiting for its owner's SOL is asked of the chain (ziran-operator status), not looked
#    for in its log: it says so only once (22D).
# --- waiting_operators: reads `ziran-operator status` on stdin, prints the names not registered
waiting_operators() { awk '/^[^ ]+ \((keeper|indexer)\)$/ { n = $1 } /^  on the chain +not registered/ { print n }'; }
# --- end waiting_operators
waiting=$(command -v ziran-operator >/dev/null && ziran-operator status 2>/dev/null | waiting_operators || true)
for u in $units; do
  n=${u#*@}; n=${n%.service}
  if grep -qx "$n" <<<"$waiting" || journalctl -u "$u" --since "-10min" --no-pager -q 2>/dev/null | grep -q "not registered yet"; then echo "INFO  $n is waiting for its owner's SOL (not registered on this chain yet)"; continue; fi
  beats=$(journalctl -u "$u" --since "-10min" --no-pager -q 2>/dev/null | grep -c "did heartbeat" || true)
  [ "$beats" -ge 1 ] && pass "$n sent $beats heartbeat(s) in the last 10 minutes" || fail "$n sent no heartbeat in the last 10 minutes"
  case "$n" in keeper-*)
    f=$OPDATA/status/$n.json
    if [ ! -f "$f" ]; then echo "INFO  $n: no watcher status yet"; continue; fi
    age=$(( $(date +%s) - $(stat -c %Y "$f") ))
    ok=$(grep -c '"ok": true' "$f" || true)
    if [ "$ok" = 1 ] && [ "$age" -le 120 ]; then pass "$n watcher: all clear (checked ${age}s ago)"
    else fail "$n watcher: $( [ "$ok" = 1 ] && echo "status is ${age}s old" || grep -A3 '"problems"' "$f" | tr -s ' \n' ' ')"; fi ;;
  esac
done

# 5. windows are moving
w=$(grep -ho '"windowsCheckedUpTo": [-0-9]*' $DATA/status/*.json $OPDATA/status/*.json 2>/dev/null | awk '{print $2}' | sort -n | tail -1)
[ -n "$w" ] && [ "$w" -ge 0 ] && pass "windows settled and checked up to window $w" || echo "INFO  no window settled yet (normal in the first few minutes)"

# 5b. a simulation, if one is running (5f-ii)
if [ -f $DATA/sim/status.json ] && systemctl list-units --plain --no-legend 'ziran-sim@*' | grep -q running; then
  s=$DATA/sim/status.json
  read -r scen seed users v misses finished < <(python3 -c "
import json; s = json.load(open('$s')); r = s.get('violationsByRule', {})
stress = s['scenario'].startswith('stress')
# In a stress run, missed transactions (check 5) are what it measures, not a failure.
other = sum(n for k, n in r.items() if not (stress and k == '5'))
print(s['scenario'], s['seed'], s['users'], other, r.get('5', 0) if stress else '-', 'yes' if (s.get('stress') or {}).get('finished') else 'no')")
  done_note=""; [ "$finished" = yes ] && done_note=" - finished, summary in $DATA/sim/stress-summary.json"
  echo "INFO  simulation '$scen', seed $seed: $users users$done_note"
  [ "$misses" != "-" ] && echo "INFO  stress run: windows with missed transactions so far: $misses (that's what it measures)"
  [ "${v:-0}" = 0 ] && pass "simulation's user-level checks: all clear" || fail "simulation's user-level checks found $v problem(s) - see the results view's alerts"
fi

# 6. a killed keeper comes back by itself within 30 seconds (if one lives on this machine)
k=$(echo "$units" | tr ' ' '\n' | grep -m1 'ziran-operator-keeper@' || true)
if [ -z "$k" ]; then echo "INFO  no keeper lives on this machine: the kill-and-return check is skipped"
else
  old=$(systemctl show -p MainPID --value $k)
  systemctl kill -s SIGKILL $k
  t=0; new=$old
  while [ $t -lt 30 ]; do
    sleep 1; t=$((t + 1))
    new=$(systemctl show -p MainPID --value $k)
    if [ "$new" != "0" ] && [ "$new" != "$old" ] && systemctl is-active -q $k; then break; fi
  done
  if [ "$new" != "0" ] && [ "$new" != "$old" ] && systemctl is-active -q $k; then pass "$k killed and back by itself in ${t}s"; else fail "$k not back within 30s"; fi
fi

# 7. a test alert to your phone
set -a; . /etc/ziran/ziran.env; set +a
out=$(runuser -u ziran -- env ZIRAN_ALERT_URL="$ZIRAN_ALERT_URL" $CODE/deploy/alert.sh test)
case "$out" in "alert sent"*) pass "test alert sent - check that it arrived on your phone" ;; *) fail "test alert: $out" ;; esac

echo
[ $fails -eq 0 ] && echo "ALL CHECKS PASSED" || echo "$fails CHECK(S) FAILED"
