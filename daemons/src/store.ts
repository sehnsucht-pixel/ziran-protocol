// Each daemon's own SQLite file (decision HHHHH): what it has already seen and done,
// so a restart picks up where it left off.

import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";

export class Store {
  private db: Database.Database;

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chores (
        id TEXT PRIMARY KEY,          -- e.g. "close:12"
        first_seen INTEGER NOT NULL,  -- chain time the chore was first seen due
        done_at INTEGER               -- chain time this daemon saw it done
      );
      CREATE TABLE IF NOT EXISTS actions (
        at INTEGER NOT NULL, chore TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT
      );
    `);
  }

  get(k: string): string | undefined {
    return (this.db.prepare("SELECT v FROM kv WHERE k = ?").get(k) as any)?.v;
  }
  set(k: string, v: string | number): void {
    this.db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, String(v));
  }

  /** When this daemon first saw `chore` due (recording `now` the first time). */
  firstSeen(chore: string, now: number): number {
    this.db.prepare("INSERT OR IGNORE INTO chores (id, first_seen) VALUES (?, ?)").run(chore, now);
    return (this.db.prepare("SELECT first_seen FROM chores WHERE id = ?").get(chore) as any).first_seen;
  }

  record(now: number, chore: string, ok: boolean, detail = ""): void {
    this.db.prepare("INSERT INTO actions (at, chore, ok, detail) VALUES (?, ?, ?, ?)").run(now, chore, ok ? 1 : 0, detail);
  }

  actionCounts(): { ok: number; failed: number } {
    const r = this.db.prepare("SELECT SUM(ok) ok, SUM(1 - ok) failed FROM actions").get() as any;
    return { ok: r.ok ?? 0, failed: r.failed ?? 0 };
  }

  /** Direct access for a daemon's own tables. */
  exec(sql: string): void {
    this.db.exec(sql);
  }
  all(sql: string, ...params: unknown[]): any[] {
    return this.db.prepare(sql).all(...params);
  }
  /** Runs a statement; returns how many rows it changed. */
  run(sql: string, ...params: unknown[]): number {
    return Number((this.db.prepare(sql).run(...(params as any[])) as any).changes ?? 0);
  }

  close(): void {
    this.db.close();
  }
}
