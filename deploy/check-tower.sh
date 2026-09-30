#!/usr/bin/env bash
# Checks that the TAO setup on this machine works (step 5e, decision FFFFFFF).
# Prints one PASS/FAIL line per check, and a summary. Paste the output to Claude.
#
#   sudo /opt/tao/tao-protocol/deploy/check-tower.sh
#
# It restarts one keeper on purpose (a hard kill, to prove systemd brings it back)
# and sends one test alert to your phone. Nothing else is changed.
set -uo pipefail
BASE=/opt/tao; CODE=$BASE/tao-protocol; DATA=/var/lib/tao
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
fails=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
slot() { runuser -u tao -- $BASE/tools/solana-release/bin/solana slot -u http://127.0.0.1:8899 2>/dev/null; }

echo "TAO tower check - $(date -Is) - code $(runuser -u tao -- git -C $CODE log --oneline -1 2>/dev/null)"

# 1. the practice chain is up and producing blocks
s1=$(slot); sleep 3; s2=$(slot)
if [ -n "$s1" ] && [ -n "$s2" ] && [ "$s2" -gt "$s1" ]; then pass "practice chain producing blocks (slot $s2)"; else fail "practice chain not producing blocks (slots: '${s1:-none}' -> '${s2:-none}')"; fi

# 2. every daemon service is running
units=$(ls /etc/systemd/system/tao.target.wants/ 2>/dev/null | grep -E '^tao-(keeper|indexer)@' || true)
count=0
for u in $units; do
  count=$((count + 1))
  if systemctl is-active -q "$u"; then pass "$u running"; else fail "$u is $(systemctl is-active "$u")"; fi
done
[ "$count" -ge 8 ] && pass "$count daemons installed (7 keepers + 1 indexer expected)" || fail "only $count daemons installed (expected 8)"

# 2b. the results view (6a) is running and answering
if systemctl is-active -q tao-dashboard.service; then
  if curl -fsS --max-time 10 http://127.0.0.1:8780/api/state 2>/dev/null | grep -q '"protocol"'; then
    ip=$(hostname -I 2>/dev/null | awk '{print $1}')
    pass "results view answering - open http://${ip:-<tower-address>}:8780 on the home network"
  else fail "results view running but not answering on port 8780"; fi
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active" && ! ufw status 2>/dev/null | grep -qE "^8780"; then
    echo "INFO  the firewall (ufw) is on and doesn't allow port 8780 yet - to open it to the home network only:"
    echo "      sudo ufw allow from 192.168.0.0/16 to any port 8780 proto tcp"
  fi
else fail "tao-dashboard.service is $(systemctl is-active tao-dashboard.service)"; fi

# 3. no readable signing keys on disk; every key is an encrypted credential
if ls $DATA/keys/*.json >/dev/null 2>&1; then fail "readable key files still in $DATA/keys"; else pass "no readable signing keys on disk"; fi
ncred=$(ls /etc/credstore.encrypted/tao-*.cred 2>/dev/null | wc -l)
[ "$ncred" -ge 8 ] && pass "$ncred encrypted signing keys" || fail "only $ncred encrypted signing keys"

# 4. each keeper: heartbeats in the last 10 minutes, and its watcher reports all clear and is current
for u in $units; do
  n=${u#*@}; n=${n%.service}
  beats=$(journalctl -u "$u" --since "-10min" --no-pager -q 2>/dev/null | grep -c "did heartbeat" || true)
  [ "$beats" -ge 1 ] && pass "$n sent $beats heartbeat(s) in the last 10 minutes" || fail "$n sent no heartbeat in the last 10 minutes"
  case "$n" in keeper-*)
    f=$DATA/status/$n.json
    if [ ! -f "$f" ]; then fail "$n: no watcher status yet"; continue; fi
    age=$(( $(date +%s) - $(stat -c %Y "$f") ))
    ok=$(grep -c '"ok": true' "$f" || true)
    if [ "$ok" = 1 ] && [ "$age" -le 120 ]; then pass "$n watcher: all clear (checked ${age}s ago)"
    else fail "$n watcher: $( [ "$ok" = 1 ] && echo "status is ${age}s old" || grep -A3 '"problems"' "$f" | tr -s ' \n' ' ')"; fi ;;
  esac
done

# 5. windows are moving
w=$(grep -ho '"windowsCheckedUpTo": [-0-9]*' $DATA/status/*.json 2>/dev/null | awk '{print $2}' | sort -n | tail -1)
[ -n "$w" ] && [ "$w" -ge 0 ] && pass "windows settled and checked up to window $w" || echo "INFO  no window settled yet (normal in the first few minutes)"

# 5b. a simulation, if one is running (5f-ii)
if [ -f $DATA/sim/status.json ] && systemctl list-units --plain --no-legend 'tao-sim@*' | grep -q running; then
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

# 6. a killed keeper comes back by itself within 30 seconds
k=tao-keeper@keeper-3.service
old=$(systemctl show -p MainPID --value $k)
systemctl kill -s SIGKILL $k
t=0; new=$old
while [ $t -lt 30 ]; do
  sleep 1; t=$((t + 1))
  new=$(systemctl show -p MainPID --value $k)
  if [ "$new" != "0" ] && [ "$new" != "$old" ] && systemctl is-active -q $k; then break; fi
done
if [ "$new" != "0" ] && [ "$new" != "$old" ] && systemctl is-active -q $k; then pass "keeper-3 killed and back by itself in ${t}s"; else fail "keeper-3 not back within 30s"; fi

# 7. a test alert to your phone
set -a; . /etc/tao/tao.env; set +a
out=$(runuser -u tao -- env TAO_ALERT_URL="$TAO_ALERT_URL" $CODE/deploy/alert.sh test)
case "$out" in "alert sent"*) pass "test alert sent - check that it arrived on your phone" ;; *) fail "test alert: $out" ;; esac

echo
[ $fails -eq 0 ] && echo "ALL CHECKS PASSED" || echo "$fails CHECK(S) FAILED"
