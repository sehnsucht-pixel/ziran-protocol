// The site's alert history (6a, 23L, 27D): what /api/alerts and the readout show.
//
// Operators' alerts arrive inside their signed readings (23L) and go into
// $ZIRAN_HOME/alerts.jsonl, each one once. 27D (dev, 2026-10-09): an alert about the protocol
// itself rather than one operator - a short deposit float, a stall, a broken rule - is seen
// by every keeper, so several report it. Within an hour of the first report those are one
// line in the history, naming everyone who reported it. Each operator's own phone still
// gets its own alert: in production each operator is a different person.

import * as fs from "fs";
import type { AlertRecord } from "./alerts";
import type { Store } from "./store";

/** Alert keys about the protocol itself, not about the operator that sent them. */
export const SHARED_ALERT = /^(float-short|too-few-keepers|genesis-started|stall-|rule-|pause-)/;
export const SHARED_ALERT_SECS = 3600;

export function alertTables(store: Store) {
  store.exec("CREATE TABLE IF NOT EXISTS operator_alerts (by TEXT, at INTEGER, key TEXT, PRIMARY KEY (by, at, key))");
  store.exec("CREATE TABLE IF NOT EXISTS shared_alerts (key TEXT, first_at INTEGER, names TEXT, PRIMARY KEY (key, first_at))");
}

/** An operator's alerts, from its signed reading, into the history - named by operator, each once. */
export function takeOperatorAlerts(store: Store, file: string, by: string, name: string, alerts: AlertRecord[]) {
  const from = String(name).slice(0, 64);
  for (const a of alerts) {
    const fresh = store.run("INSERT OR IGNORE INTO operator_alerts VALUES (?, ?, ?)", by, a.at, a.key) > 0;
    if (!fresh) continue;
    let shared = false;
    if (SHARED_ALERT.test(a.key)) {
      // Already said by another operator within the hour: this one's name is added to it.
      const row = store.all(
        "SELECT first_at, names FROM shared_alerts WHERE key = ? AND first_at BETWEEN ? AND ? ORDER BY first_at DESC LIMIT 1",
        a.key, a.at - SHARED_ALERT_SECS, a.at + SHARED_ALERT_SECS
      )[0];
      if (row) {
        const names: string[] = JSON.parse(row.names);
        if (!names.includes(from)) store.run("UPDATE shared_alerts SET names = ? WHERE key = ? AND first_at = ?", JSON.stringify([...names, from]), a.key, row.first_at);
        continue;
      }
      store.run("INSERT OR IGNORE INTO shared_alerts VALUES (?, ?, ?)", a.key, a.at, JSON.stringify([from]));
      shared = true;
    }
    try {
      fs.appendFileSync(file, JSON.stringify({ at: a.at, from, key: a.key, title: a.title, priority: a.priority, message: a.message, operator: by, ...(shared ? { shared: true } : {}) }) + "\n");
    } catch { /* the history is best-effort, as the daemons' own */ }
  }
}

/** The newest `limit` alerts, newest first; a shared one names everyone who reported it. */
export function readAlerts(store: Store, file: string, limit = 200): any[] {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).slice(-limit);
  return lines
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .map((a: any) => {
      if (!a.shared) return a;
      const row = store.all("SELECT names FROM shared_alerts WHERE key = ? AND first_at = ?", a.key, a.at)[0];
      const names: string[] = row ? JSON.parse(row.names) : [a.from];
      return { ...a, from: names.join(", "), reporters: names.length };
    })
    .reverse();
}
