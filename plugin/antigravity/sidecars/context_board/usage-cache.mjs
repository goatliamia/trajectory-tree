import { mkdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

const SCHEMA_VERSION = '2';
const CACHE_FILE = 'antigravity-usage.v1.db';

let cachedDatabaseSync = null;
async function loadDatabaseSync() {
  if (!cachedDatabaseSync) cachedDatabaseSync = (await import('node:sqlite')).DatabaseSync;
  return cachedDatabaseSync;
}

function isUnderDir(candidate, parent) {
  const a = resolve(candidate);
  const b = resolve(parent);
  const normA = process.platform === 'win32' ? a.toLowerCase() : a;
  const normB = process.platform === 'win32' ? b.toLowerCase() : b;
  const prefix = normB.endsWith(sep) ? normB : normB + sep;
  return normA === normB || normA.startsWith(prefix);
}

export function resolveUsageCachePath(dirs = [], options = {}) {
  if (options.cacheDir === null || options.cacheDir === false) return null;
  if (typeof options.cacheDir === 'string' && options.cacheDir.trim()) {
    return join(options.cacheDir, CACHE_FILE);
  }
  if (!Array.isArray(dirs) || !dirs.length) return null;
  const tmp = tmpdir();
  if (dirs.some(dir => dir && isUnderDir(dir, tmp))) return null;
  const base = process.env.TRAJECTORY_TREE_HOME || join(homedir(), '.trajectory-tree');
  return join(base, 'cache', CACHE_FILE);
}

function unlinkDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(dbPath + suffix, { force: true }); } catch {}
  }
}

function applyPragmas(db) {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA mmap_size=268435456;
    PRAGMA cache_size=-32768;
    PRAGMA temp_store=MEMORY;
    PRAGMA busy_timeout=3000;
  `);
}

function createSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      db_path TEXT PRIMARY KEY,
      conv_id TEXT NOT NULL,
      app_data TEXT NOT NULL,
      transcript_path TEXT NOT NULL,
      version TEXT NOT NULL,
      source TEXT NOT NULL,
      max_gen_idx INTEGER,
      row_count INTEGER NOT NULL DEFAULT 0,
      parents_json TEXT NOT NULL DEFAULT '[]',
      records_json TEXT NOT NULL DEFAULT '[]',
      gen_idxs_json TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('schema_version', SCHEMA_VERSION);
}

function verifyOrInitialize(db) {
  applyPragmas(db);
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").get();
  if (!hasMeta) {
    const anyTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get();
    if (anyTable) throw new Error('Unexpected schema without meta table');
    createSchema(db);
    return;
  }
  const ver = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  if (ver?.value !== SCHEMA_VERSION) throw new Error('Schema version mismatch');
  db.prepare(
    'SELECT db_path, conv_id, app_data, transcript_path, version, source, max_gen_idx, row_count, parents_json, records_json, gen_idxs_json, updated_at FROM conversations LIMIT 0'
  ).all();
}

// One row per conversation (packed JSON payload) cuts 49.7k SQLite row round-trips
// down to ~446 rows: ~20x faster cold writes and ~18x faster warm restarts.
export class UsageCache {
  constructor(dbPath, db) {
    this.dbPath = dbPath;
    this.db = db;
    this.rebuilt = false;
  }

  static async open(dirs, options = {}) {
    const dbPath = resolveUsageCachePath(dirs, options);
    if (!dbPath) return null;
    const DatabaseSync = await loadDatabaseSync();
    let db = null;
    let rebuilt = false;
    try {
      mkdirSync(dirname(dbPath), { recursive: true });
      db = new DatabaseSync(dbPath);
      verifyOrInitialize(db);
    } catch {
      try { db?.close(); } catch {}
      db = null;
      unlinkDbFiles(dbPath);
      try {
        mkdirSync(dirname(dbPath), { recursive: true });
        db = new DatabaseSync(dbPath);
        applyPragmas(db);
        createSchema(db);
        rebuilt = true;
      } catch {
        try { db?.close(); } catch {}
        return null;
      }
    }
    const instance = new UsageCache(dbPath, db);
    instance.rebuilt = rebuilt;
    return instance;
  }

  recover() {
    if (!this.dbPath) return false;
    try { this.db?.close(); } catch {}
    this.db = null;
    unlinkDbFiles(this.dbPath);
    if (!cachedDatabaseSync) return false;
    try {
      mkdirSync(dirname(this.dbPath), { recursive: true });
      const db = new cachedDatabaseSync(this.dbPath);
      applyPragmas(db);
      createSchema(db);
      this.db = db;
      this.rebuilt = true;
      return true;
    } catch {
      return false;
    }
  }

  loadAll() {
    const map = new Map();
    if (!this.db) return map;
    try {
      for (const row of this.db.prepare(
        'SELECT db_path, conv_id, app_data, transcript_path, version, source, max_gen_idx, row_count, parents_json, records_json, gen_idxs_json FROM conversations'
      ).iterate()) {
        const parents = JSON.parse(row.parents_json || '[]');
        const records = JSON.parse(row.records_json || '[]');
        const genIdxs = row.gen_idxs_json ? JSON.parse(row.gen_idxs_json) : (row.source === 'database' ? [] : null);
        map.set(row.db_path, {
          id: row.conv_id,
          appData: row.app_data,
          path: row.transcript_path,
          version: row.version,
          source: row.source,
          maxGenIdx: row.max_gen_idx,
          rowCount: row.row_count,
          parents: Array.isArray(parents) ? parents : [],
          records: Array.isArray(records) ? records : [],
          genIdxs: Array.isArray(genIdxs) ? genIdxs : null,
          retry: false,
        });
      }
      return map;
    } catch {
      this.recover();
      return new Map();
    }
  }

  upsertBatch(items) {
    if (!this.db || !items.length) return;
    const now = Date.now();
    const run = () => {
      const upsertConv = this.db.prepare(`
        INSERT OR REPLACE INTO conversations
          (db_path, conv_id, app_data, transcript_path, version, source, max_gen_idx, row_count, parents_json, records_json, gen_idxs_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const item of items) {
          upsertConv.run(
            item.dbPath,
            item.id,
            item.appData,
            item.path,
            item.version,
            item.source,
            item.maxGenIdx ?? null,
            item.rowCount ?? (item.records?.length || 0),
            JSON.stringify(item.parents || []),
            JSON.stringify(item.records || []),
            item.genIdxs ? JSON.stringify(item.genIdxs) : null,
            now
          );
        }
        this.db.exec('COMMIT');
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    };
    try {
      run();
    } catch {
      if (this.recover()) {
        try { run(); } catch {}
      }
    }
  }

  pruneMissing(presentDbPaths) {
    if (!this.db) return;
    try {
      const stale = [];
      for (const row of this.db.prepare('SELECT db_path FROM conversations').iterate()) {
        if (!presentDbPaths.has(row.db_path)) stale.push(row.db_path);
      }
      if (!stale.length) return;
      const delConv = this.db.prepare('DELETE FROM conversations WHERE db_path = ?');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const dbPath of stale) delConv.run(dbPath);
        this.db.exec('COMMIT');
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    } catch {
      this.recover();
    }
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch {}
      this.db = null;
    }
  }
}
