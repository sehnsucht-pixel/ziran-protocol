#!/usr/bin/env bash
# Stops the simulated users (decision VVVVVVV). The practice chain, the keepers and the
# results view keep running, so you can still look around. Nothing is deleted; a new
# sim-start.sh starts a fresh chain.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
units=$(systemctl list-units --plain --no-legend --all 'ziran-sim@*' | awk '{print $1}')
[ -n "$units" ] || { echo "no simulation is running"; exit 0; }
systemctl disable -q --now $units
echo "stopped: $units"
f=/var/lib/ziran/sim/status.json
[ -f $f ] && echo "last status: $(tr -d '\n ' < $f | cut -c1-400)"
exit 0
