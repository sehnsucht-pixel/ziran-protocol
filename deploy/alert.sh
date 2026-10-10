#!/usr/bin/env bash
# Phone alert for a Tao Protocol service that systemd gave up restarting (tao-alert@.service),
# or a test alert:  deploy/alert.sh test
# Sends to the ntfy channel in TAO_ALERT_URL (/etc/tao/tao.env), and records it in
# $TAO_HOME/alerts.jsonl for the results view. Never fails loudly.
UNIT="${1:-unknown}"
if [ "$UNIT" = "test" ]; then
  TITLE="Tao Protocol: test alert"; PRIO="default"
  MSG="[$(hostname)] Test alert from the Tao Protocol tower. If you can read this on your phone, alerts work."
else
  TITLE="Tao Protocol: $UNIT stopped"; PRIO="urgent"
  MSG="[$(hostname)] $UNIT crashed 5 times in 10 minutes and systemd stopped restarting it. Check: journalctl -u $UNIT -n 50"
fi
# The alert history the results view shows (6a): one JSON line, even with phone alerts off.
if [ -n "${TAO_HOME:-}" ] && [ "$UNIT" != "test" ]; then
  printf '{"at":%s,"from":"%s","key":"stopped-%s","title":"%s","priority":"%s","message":"%s"}\n' \
    "$(date +%s)" "systemd" "$UNIT" "${TITLE#Tao Protocol: }" "$PRIO" "${MSG//\"/\'}" >> "$TAO_HOME/alerts.jsonl" 2>/dev/null || true
fi
[ -n "${TAO_ALERT_URL:-}" ] || { echo "TAO_ALERT_URL is not set - no phone alert sent"; exit 0; }
curl -fsS --max-time 15 -H "Title: $TITLE" -H "Priority: $PRIO" -H "Tags: rotating_light" -d "$MSG" "$TAO_ALERT_URL" >/dev/null \
  && echo "alert sent: $TITLE" || echo "alert NOT delivered: $TITLE"
exit 0
