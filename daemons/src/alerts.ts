// Phone alerts (step 5e, decisions KKKKKK and RRRRRR/EEEEEEE).
//
// A daemon sends a short message to an ntfy channel (a free push-notification app:
// the message pops up on the operator's phone). The channel's full URL comes from
// TAO_ALERT_URL, e.g. https://ntfy.sh/<long-random-name>; without it, alerts are off
// and only the log line remains.
//
// What is sent: an impossible state seen by the watcher, a pause signal, a low
// signing-key balance. (A daemon that keeps crashing is reported by systemd itself -
// deploy/alert.sh.)
//
// The same alert (same `key`) goes out at most once every 10 minutes, so a problem
// that persists doesn't flood the phone. Sending never throws and never holds up the
// daemon's work: a failed send is only logged.
//
// Every alert that isn't held back is also appended to $TAO_HOME/alerts.jsonl (one JSON
// line each), even with phone alerts off - the results view (6a) shows that history.

import * as fs from "fs";
import * as path from "path";
import { homeDir } from "./chain";

export const ALERT_REPEAT_SECS = 600;

export type Priority = "default" | "high" | "urgent";

export class Alerter {
  private readonly lastSent = new Map<string, number>();

  constructor(
    private readonly from: string,
    private readonly log: (s: string) => void,
    private readonly url: string | undefined = process.env.TAO_ALERT_URL || undefined,
    private readonly now: () => number = () => Date.now() / 1000,
    /** Where the alert history goes; null: nowhere (tests). */
    private readonly historyFile: string | null = path.join(homeDir(), "alerts.jsonl")
  ) {}

  get enabled() {
    return !!this.url;
  }

  /**
   * Sends `message` unless the same `key` was sent less than 10 minutes ago.
   * Returns true when a message was actually delivered.
   */
  async send(key: string, title: string, message: string, priority: Priority = "default"): Promise<boolean> {
    const t = this.now();
    const last = this.lastSent.get(key);
    if (last !== undefined && t - last < ALERT_REPEAT_SECS) return false;
    this.lastSent.set(key, t);
    this.remember(t, key, title, message, priority);
    if (!this.url) return false;
    try {
      const res = await fetch(this.url, {
        method: "POST",
        body: `[${this.from}] ${message}`,
        headers: { Title: `TAO: ${title}`, Priority: priority, Tags: priority === "default" ? "information_source" : "rotating_light" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.log(`alert not delivered (HTTP ${res.status}): ${title}`);
        return false;
      }
      return true;
    } catch (e: any) {
      this.log(`alert not delivered (${e?.name ?? "error"}: ${e?.message ?? e}): ${title}`);
      return false;
    }
  }

  private remember(at: number, key: string, title: string, message: string, priority: Priority) {
    if (!this.historyFile) return;
    try {
      fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
      fs.appendFileSync(this.historyFile, JSON.stringify({ at: Math.floor(at), from: this.from, key, title, priority, message }) + "\n");
    } catch (e: any) {
      this.log(`alert history not written: ${e?.message ?? e}`);
    }
  }
}
