#!/usr/bin/env bash
# Phone alert for a Ziran Protocol service that systemd gave up restarting (ziran-alert@.service),
# or a test alert:  deploy/alert.sh test
# Sends to the ntfy channel in ZIRAN_ALERT_URL (/etc/ziran/ziran.env), and records it in
# $ZIRAN_HOME/alerts.jsonl for the results view. Never fails loudly.
UNIT="${1:-unknown}"
if [ "$UNIT" = "test" ]; then
  TITLE="Ziran Protocol: test alert"; PRIO="default"
  MSG="[$(hostname)] Test alert from the Ziran Protocol tower. If you can read this on your phone, alerts work."
else
  TITLE="Ziran Protocol: $UNIT stopped"; PRIO="urgent"
  MSG="[$(hostname)] $UNIT crashed 5 times in 10 minutes and systemd stopped restarting it. Check: journalctl -u $UNIT -n 50"
fi
# The alert history the results view shows (6a): one JSON line, even with phone alerts off.
if [ -n "${ZIRAN_HOME:-}" ] && [ "$UNIT" != "test" ]; then
  printf '{"at":%s,"from":"%s","key":"stopped-%s","title":"%s","priority":"%s","message":"%s"}\n' \
    "$(date +%s)" "systemd" "$UNIT" "${TITLE#Ziran Protocol: }" "$PRIO" "${MSG//\"/\'}" >> "$ZIRAN_HOME/alerts.jsonl" 2>/dev/null || true
fi
[ -n "${ZIRAN_ALERT_URL:-}" ] || { echo "ZIRAN_ALERT_URL is not set - no phone alert sent"; exit 0; }
curl -fsS --max-time 15 -H "Title: $TITLE" -H "Priority: $PRIO" -H "Tags: rotating_light" -d "$MSG" "$ZIRAN_ALERT_URL" >/dev/null \
  && echo "alert sent: $TITLE" || echo "alert NOT delivered: $TITLE"
exit 0
