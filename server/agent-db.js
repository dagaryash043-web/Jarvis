import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// One SQLite file holds the optional agent-hub state: memory, subagent tasks,
// pairing tables, device tokens and audit entries. Secrets never live here.
export class AgentDB {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.file = path.join(this.dataDir, 'agent.sqlite');
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memories(
        rid INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, tags, content='memories', content_rowid='rid');
      CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, text, tags) VALUES (new.rid, new.text, new.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, text, tags) VALUES ('delete', old.rid, old.text, old.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, text, tags) VALUES ('delete', old.rid, old.text, old.tags);
        INSERT INTO memories_fts(rowid, text, tags) VALUES (new.rid, new.text, new.tags);
      END;
      CREATE TABLE IF NOT EXISTS subagent_tasks(
        id TEXT PRIMARY KEY,
        parentChatId TEXT,
        parentMessageId TEXT,
        objective TEXT NOT NULL,
        status TEXT NOT NULL,
        model TEXT,
        tools TEXT NOT NULL DEFAULT '[]',
        maxTurns INTEGER NOT NULL DEFAULT 6,
        turns INTEGER NOT NULL DEFAULT 0,
        timeoutSeconds INTEGER NOT NULL DEFAULT 120,
        result TEXT,
        error TEXT,
        source TEXT NOT NULL DEFAULT 'ui',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        finishedAt TEXT
      );
      CREATE TABLE IF NOT EXISTS subagent_events(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        taskId TEXT NOT NULL REFERENCES subagent_tasks(id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        data TEXT
      );
      CREATE TABLE IF NOT EXISTS gateway_pairs(
        code TEXT PRIMARY KEY,
        platform TEXT,
        expiresAt INTEGER NOT NULL,
        usedAt INTEGER,
        createdAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gateway_identities(
        platform TEXT NOT NULL,
        externalId TEXT NOT NULL,
        userId TEXT NOT NULL,
        displayName TEXT,
        pairedAt TEXT NOT NULL,
        PRIMARY KEY(platform, externalId)
      );
      CREATE TABLE IF NOT EXISTS gateway_sessions(
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        externalId TEXT NOT NULL,
        chatId TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        UNIQUE(platform, externalId)
      );
      CREATE TABLE IF NOT EXISTS gateway_audit(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        platform TEXT,
        externalId TEXT,
        kind TEXT NOT NULL,
        detail TEXT
      );
      CREATE TABLE IF NOT EXISTS web_tokens(
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        tokenHash TEXT UNIQUE NOT NULL,
        createdAt TEXT NOT NULL,
        lastUsedAt TEXT,
        revokedAt TEXT
      );
      CREATE TABLE IF NOT EXISTS web_pairs(
        code TEXT PRIMARY KEY,
        expiresAt INTEGER NOT NULL,
        usedAt INTEGER,
        createdAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS web_audit(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT
      );
      CREATE TABLE IF NOT EXISTS audit_log(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        actor TEXT,
        detail TEXT
      );
      CREATE TABLE IF NOT EXISTS model_usage(
        day TEXT NOT NULL,
        model TEXT NOT NULL,
        provider TEXT NOT NULL,
        requests INTEGER NOT NULL,
        input INTEGER NOT NULL,
        output INTEGER NOT NULL,
        cost REAL,
        PRIMARY KEY(day, model, provider)
      );
    `);
    if (!this.db.prepare("PRAGMA table_info(subagent_tasks)").all().some(column => column.name === 'plan')) {
      this.db.exec('ALTER TABLE subagent_tasks ADD COLUMN plan TEXT');
    }
  }

  getJson(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM kv WHERE key=?').get(key);
    if (!row) return fallback;
    try { return JSON.parse(row.value); } catch { return fallback; }
  }

  setJson(key, value) {
    this.db.prepare('INSERT INTO kv(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, JSON.stringify(value));
  }

  audit(kind, detail, actor = 'local') {
    this.db.prepare('INSERT INTO audit_log(at,kind,actor,detail) VALUES (?,?,?,?)')
      .run(new Date().toISOString(), String(kind), String(actor), JSON.stringify(detail ?? null));
  }

  close() {
    try { this.db.close(); } catch { /* already closed */ }
  }
}

export function openAgentDB(dataDir) {
  return new AgentDB(dataDir);
}
