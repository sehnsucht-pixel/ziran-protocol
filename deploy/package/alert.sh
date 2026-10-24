#!/usr/bin/env bash
# Phone alert for an operator service that systemd gave up restarting
# (ziran-operator-alert@.service, the OnFailure= of each operator's service), or a test:
#   alert.sh test
# Sends to the ntfy channel in ZIRAN_ALERT_URL (/etc/ziran-operator/operator.env; set it with
# `sudo ziran-operator alerts <address>`). Without one, nothing is sent. Never fails loudly.
UNIT="${1:-unknown}"
if [ "$UNIT" = "test" ]; then
  TITLE="Ziran Protocol: test alert"; PRIO="default"
  MSG="[$(hostname)] Test alert from your Ziran Protocol operator. If you can read this on your phone, alerts work."
else
  TITLE="Ziran Protocol: $UNIT stopped"; PRIO="urgent"
  MSG="[$(hostname)] $UNIT crashed 5 times in 10 minutes and systemd stopped restarting it. Check: sudo ziran-operator logs ${UNIT#*@}"
  MSG=${MSG%.service}
fi
[ -n "${ZIRAN_ALERT_URL:-}" ] || { echo "no alert channel set (sudo ziran-operator alerts <address>) - no phone alert sent"; exit 0; }
curl -fsS --max-time 15 -H "Title: $TITLE" -H "Priority: $PRIO" -H "Tags: rotating_light" -d "$MSG" "$ZIRAN_ALERT_URL" >/dev/null \
  && echo "alert sent: $TITLE" || echo "alert NOT delivered: $TITLE"
exit 0
