#!/usr/bin/env bash
# Writes a readout of the run so far - what has happened on this machine's chain, how the
# daemons and the simulation have done, and each kind of alert taken apart - as one text
# file to hand to whoever is reviewing the run.
#
#   sudo /opt/ziran/ziran-protocol/deploy/report.sh
#
# It only reads. No key and no secret setting goes into the file (the phone-alert channel's
# address is left out). The file is kept in /var/lib/ziran/reports/, and the newest one can be
# opened from the site at  http://<this machine>:8780/api/report  (anyone on the home
# network who can open the site can read it).
set -uo pipefail
BASE=/opt/ziran; TOOLS=$BASE/tools; CODE=$BASE/ziran-protocol; DATA=/var/lib/ziran; ETC=/etc/ziran
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
env_of() { grep "^$1=" $ETC/ziran.env 2>/dev/null | cut -d= -f2- || true; }
OUT=$DATA/reports/ziran-report-$(date -u +%Y%m%d-%H%M%S).txt
mkdir -p $DATA/reports && chown ziran:ziran $DATA/reports

echo "reading the chain, the site and the databases (a minute or so)..."
runuser -u ziran -- env HOME=$BASE PATH="$TOOLS/node/bin:/usr/local/bin:/usr/bin:/bin" ZIRAN_HOME=$DATA ZIRAN_RPC="$(env_of ZIRAN_RPC)" \
  ZIRAN_BUILD_FEATURES="$(env_of ZIRAN_BUILD_FEATURES)" ZIRAN_MY_WALLET="$(env_of ZIRAN_MY_WALLET)" NODE_OPTIONS=--no-deprecation \
  bash -c "cd $CODE && node -r ts-node/register/transpile-only daemons/scripts/report.ts $*" > "$OUT" 2>&1 || echo "(the readout's first part stopped early - what it had is in the file)"

# The services, which only root can ask about.
{
  echo; echo "=============================================================================="
  echo "9. THE SERVICES"
  echo "=============================================================================="
  printf '  %-34s %-9s %-9s %-10s %-12s %s\n' service state restarts "memory MB" "CPU minutes" "running since"
  for u in $(systemctl list-units --all --plain --no-legend 'ziran-*' 'ziran-operator-*' 2>/dev/null | awk '{print $1}' | grep -vE '^ziran-(operator-)?alert@' | sort -V); do
    prop() { systemctl show "$u" -p "$1" --value 2>/dev/null; }
    mem=$(prop MemoryCurrent); cpu=$(prop CPUUsageNSec)
    case "$mem" in ''|*[!0-9]*) memmb="-" ;; *) memmb=$((mem / 1048576)) ;; esac
    case "$cpu" in ''|*[!0-9]*) cpumin="-" ;; *) cpumin=$((cpu / 60000000000)) ;; esac
    printf '  %-34s %-9s %-9s %-10s %-12s %s\n' "$u" "$(prop ActiveState)" "$(prop NRestarts)" "$memmb" "$cpumin" "$(prop ActiveEnterTimestamp)"
  done
  echo
  echo "--- lines in each service's log over the last 24 hours that say something went wrong"
  echo "    (counts by wording, numbers and addresses blanked; then the newest three in full)"
  for u in $(systemctl list-units --all --plain --no-legend 'ziran-keeper@*' 'ziran-indexer@*' 'ziran-dashboard*' 'ziran-sim@*' 'ziran-localnet*' 'ziran-operator-keeper@*' 'ziran-operator-indexer@*' 2>/dev/null | awk '{print $1}' | sort -V); do
    bad=$(journalctl -u "$u" --since "24 hours ago" --no-pager -o cat 2>/dev/null | grep -E "FAILED|ALERT|WARNING|Error|error:|refused|unreachable|doesn.t answer|NOT BEING READ|NOBODY READ|NONE of the|ACCUSED|STRIKE|SLASHED|NOT COUNTED FOR PAY|timed out|panicked" | grep -v "skipped (" || true)
    total=$(journalctl -u "$u" --since "24 hours ago" --no-pager -o cat 2>/dev/null | wc -l)
    echo; echo "  $u: $(printf '%s' "$bad" | grep -c . ) such lines of $total"
    printf '%s\n' "$bad" | sed -E 's/^[0-9TZ:.-]+ //; s/[1-9A-HJ-NP-Za-km-z]{32,}/<address>/g; s/[0-9]+(\.[0-9]+)?/#/g' | cut -c1-150 | sort | uniq -c | sort -rn | head -12 | sed 's/^/      /'
    printf '%s\n' "$bad" | tail -3 | cut -c1-300 | sed 's/^/      newest: /'
  done
  echo
  echo "--- the practice chain's own log, last 15 lines"
  journalctl -u ziran-localnet --no-pager -n 15 -o cat 2>/dev/null | cut -c1-220 | sed 's/^/  /'
  echo
  echo "--- settings (the phone-alert channel's address is left out)"
  grep -v '^#' $ETC/ziran.env 2>/dev/null | grep -v '^$' | sed -E 's/^(ZIRAN_ALERT_URL)=.*/\1=(set, not shown)/' | sed 's/^/  /'
  echo
  echo "END OF READOUT"
} >> "$OUT" 2>&1
chown ziran:ziran "$OUT"; chmod 644 "$OUT"
ln -sfn "$(basename "$OUT")" $DATA/reports/latest.txt
echo
echo "READOUT WRITTEN: $OUT  ($(wc -l < "$OUT") lines, $(du -h "$OUT" | cut -f1))"
echo "Open it from another device at:  http://<this machine's address>:8780/api/report"
echo "then save the page (Ctrl+S) and attach the file."
