import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SEARCH_SCHEMA_SQL,
  prepareSearchStatements,
  queryTurnSearchIndex,
  writeSearchDocumentTx,
} from '../../tools/search-index.mjs';

export const SQLITE_SCHEMA_VERSION = 2;
export const PROJECTOR_VERSIONS = Object.freeze({
  overview: 1,
  preset_context: 1,
  findings: 1,
  turn_search: 1,
});

const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

function isCorruptionError(error) {
  const msg = String(error?.message ?? error ?? '').toLowerCase();
  const code = String(error?.errcode ?? error?.code ?? '').toLowerCase();
  return msg.includes('malformed') || msg.includes('not a database') || msg.includes('corrupt')
    || msg.includes('file is encrypted') || msg.includes('disk image')
    || code.includes('corrupt') || code.includes('notadb');
}

// Persistent SQLite WAL index for derived Eval Overview summaries.
// Stores per-session summary JSON, model catalog, and file tail metadata
// (file_size, byte_offset, last_seq, boundary_crc32) for incremental pread.
export class OverviewSqliteIndex {
  constructor(dbPath, version, {
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxBytes = DEFAULT_MAX_BYTES,
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
  } = {}) {
    Object.assign(this, { dbPath, version, maxEntries, maxBytes, maxEntryBytes });
    this.db = null;
    this.stmts = null;
    this.closed = false;
    this._openOrRecover();
  }

  reusable(revision) {
    return typeof revision === 'string' && revision !== 'missing' && !revision.startsWith('live:');
  }

  _unlinkFiles() {
    for (const suffix of ['', '-wal', '-shm']) {
      try { rmSync(this.dbPath + suffix, { force: true }); } catch {}
    }
  }

  _open() {
    mkdirSync(dirname(this.dbPath), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    try {
      db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA mmap_size=268435456;
        PRAGMA cache_size=-32768;
        PRAGMA temp_store=MEMORY;
        PRAGMA busy_timeout=5000;
      `);
      db.exec(`
        CREATE TABLE IF NOT EXISTS projector_meta (
          key TEXT PRIMARY KEY,
          int_value INTEGER NOT NULL,
          text_value TEXT NOT NULL
        );
      `);
      const schemaRow = db.prepare('SELECT int_value FROM projector_meta WHERE key = ?').get('schema_version');
      if (schemaRow && schemaRow.int_value !== SQLITE_SCHEMA_VERSION) {
        db.exec(`
          DROP TABLE IF EXISTS sessions;
          DROP TABLE IF EXISTS search_turns_fts;
          DROP TABLE IF EXISTS search_facets;
          DROP TABLE IF EXISTS search_turns;
          DROP TABLE IF EXISTS search_sessions;
          DELETE FROM projector_meta;
        `);
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          session_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          version TEXT NOT NULL,
          revision TEXT NOT NULL,
          file_size INTEGER NOT NULL DEFAULT 0,
          byte_offset INTEGER NOT NULL DEFAULT 0,
          last_seq INTEGER NOT NULL DEFAULT -1,
          boundary_crc32 INTEGER NOT NULL DEFAULT 0,
          models_json TEXT NOT NULL,
          summary_json TEXT NOT NULL,
          checkpoint_json TEXT,
          byte_size INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (session_id, cwd)
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON sessions(updated_at);
        ${SEARCH_SCHEMA_SQL}
      `);
      const upsertMeta = db.prepare(
        'INSERT INTO projector_meta (key, int_value, text_value) VALUES (?, ?, ?) '
        + 'ON CONFLICT(key) DO UPDATE SET int_value = excluded.int_value, text_value = excluded.text_value'
      );
      upsertMeta.run('schema_version', SQLITE_SCHEMA_VERSION, String(SQLITE_SCHEMA_VERSION));
      upsertMeta.run('bundle_version', 1, String(this.version));
      for (const [name, intVal] of Object.entries(PROJECTOR_VERSIONS)) {
        upsertMeta.run(`${name}_projector_v`, intVal, String(intVal));
      }
      this.db = db;
      this.stmts = {
        get: db.prepare(
          'SELECT version, revision, models_json, summary_json, byte_size FROM sessions WHERE session_id = ? AND cwd = ?'
        ),
        getEntry: db.prepare(
          'SELECT version, revision, file_size, byte_offset, last_seq, boundary_crc32, models_json, summary_json, checkpoint_json, updated_at '
          + 'FROM sessions WHERE session_id = ? AND cwd = ?'
        ),
        put: db.prepare(
          'INSERT INTO sessions (session_id, cwd, version, revision, file_size, byte_offset, last_seq, boundary_crc32, models_json, summary_json, checkpoint_json, byte_size, updated_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
          + 'ON CONFLICT(session_id, cwd) DO UPDATE SET '
          + 'version=excluded.version, revision=excluded.revision, file_size=excluded.file_size, '
          + 'byte_offset=excluded.byte_offset, last_seq=excluded.last_seq, boundary_crc32=excluded.boundary_crc32, '
          + 'models_json=excluded.models_json, summary_json=excluded.summary_json, checkpoint_json=excluded.checkpoint_json, '
          + 'byte_size=excluded.byte_size, updated_at=excluded.updated_at'
        ),
        stats: db.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total FROM sessions'),
        knownIds: db.prepare('SELECT session_id FROM sessions WHERE version = ?'),
        oldest: db.prepare('SELECT session_id, cwd, byte_size FROM sessions ORDER BY updated_at ASC LIMIT ?'),
        del: db.prepare('DELETE FROM sessions WHERE session_id = ? AND cwd = ?'),
        ...prepareSearchStatements(db),
      };
    } catch (error) {
      try { db.close(); } catch {}
      throw error;
    }
  }

  _openOrRecover() {
    try {
      this._open();
    } catch (error) {
      if (!isCorruptionError(error)) throw error;
      this._resetCorrupt();
    }
  }

  _resetCorrupt() {
    try { this.db?.close(); } catch {}
    this.db = null;
    this.stmts = null;
    this._unlinkFiles();
    if (!this.closed) this._open();
  }

  _ensureOpen() {
    if (this.closed) return false;
    if (!this.db) this._openOrRecover();
    return Boolean(this.db);
  }

  _prune() {
    if (!this.stmts) return;
    const { cnt, total } = this.stmts.stats.get();
    if (cnt <= this.maxEntries && total <= this.maxBytes) return;
    let remainingCount = cnt;
    let remainingBytes = total;
    while (remainingCount > this.maxEntries || remainingBytes > this.maxBytes) {
      const batchLimit = Math.max(16, Math.min(256, remainingCount - this.maxEntries + 16));
      const rows = this.stmts.oldest.all(batchLimit);
      if (!rows.length) break;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of rows) {
          this.stmts.del.run(row.session_id, row.cwd);
          remainingCount--;
          remainingBytes -= row.byte_size;
          if (remainingCount <= this.maxEntries && remainingBytes <= this.maxBytes) break;
        }
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    }
  }

  async get(id, cwd, revision, signal) {
    signal?.throwIfAborted();
    if (!this.reusable(revision) || !this._ensureOpen()) return null;
    try {
      const row = this.stmts.get.get(id, cwd);
      signal?.throwIfAborted();
      if (!row || row.version !== this.version || row.revision !== revision) return null;
      const models = JSON.parse(row.models_json);
      const data = JSON.parse(row.summary_json);
      if (!Array.isArray(models)) return null;
      return { version: row.version, id, cwd, revision: row.revision, data, models, byteSize: row.byte_size };
    } catch (error) {
      signal?.throwIfAborted();
      if (isCorruptionError(error)) this._resetCorrupt();
      return null;
    }
  }

  async getEntry(id, cwd, signal) {
    signal?.throwIfAborted();
    if (!this._ensureOpen()) return null;
    try {
      const row = this.stmts.getEntry.get(id, cwd);
      signal?.throwIfAborted();
      if (!row) return null;
      const models = JSON.parse(row.models_json);
      const data = JSON.parse(row.summary_json);
      const checkpoint = row.checkpoint_json ? JSON.parse(row.checkpoint_json) : null;
      return {
        id,
        cwd,
        version: row.version,
        revision: row.revision,
        fileSize: row.file_size,
        byteOffset: row.byte_offset,
        lastSeq: row.last_seq,
        boundaryCrc32: row.boundary_crc32 >>> 0,
        models: Array.isArray(models) ? models : [],
        data,
        checkpoint,
        updatedAt: row.updated_at,
      };
    } catch (error) {
      signal?.throwIfAborted();
      if (isCorruptionError(error)) this._resetCorrupt();
      return null;
    }
  }

  _serializeEntry({ id, cwd, revision, data, models, fileSize = 0, byteOffset = 0, lastSeq = -1, boundaryCrc32 = 0, checkpoint = null }) {
    if (!this.reusable(revision)) return null;
    const summaryJson = JSON.stringify(data === undefined ? null : data);
    const modelsJson = JSON.stringify(Array.isArray(models) ? models : []);
    const checkpointJson = checkpoint == null ? null : JSON.stringify(checkpoint);
    const byteSize = Buffer.byteLength(summaryJson) + Buffer.byteLength(modelsJson) + (checkpointJson ? Buffer.byteLength(checkpointJson) : 0);
    if (byteSize > this.maxEntryBytes) return null;
    return {
      id,
      cwd,
      revision,
      fileSize: Number.isSafeInteger(fileSize) ? fileSize : 0,
      byteOffset: Number.isSafeInteger(byteOffset) ? byteOffset : 0,
      lastSeq: Number.isSafeInteger(lastSeq) ? lastSeq : -1,
      boundaryCrc32: Number.isFinite(boundaryCrc32) ? (boundaryCrc32 >>> 0) : 0,
      modelsJson,
      summaryJson,
      checkpointJson,
      byteSize,
      updatedAt: Date.now(),
    };
  }

  async put(id, cwd, revision, data, models, signal) {
    return this.putEntry({ id, cwd, revision, data, models }, signal);
  }

  async putEntry(entry, signal) {
    signal?.throwIfAborted();
    if (!this._ensureOpen()) return;
    const row = this._serializeEntry(entry);
    if (!row) return;
    const writeOne = () => {
      if (entry.searchDoc) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.stmts.put.run(
            row.id, row.cwd, this.version, row.revision,
            row.fileSize, row.byteOffset, row.lastSeq, row.boundaryCrc32,
            row.modelsJson, row.summaryJson, row.checkpointJson,
            row.byteSize, row.updatedAt
          );
          writeSearchDocumentTx(this.stmts, entry.searchDoc, row.revision);
          this.db.exec('COMMIT');
        } catch (err) {
          try { this.db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      } else {
        this.stmts.put.run(
          row.id, row.cwd, this.version, row.revision,
          row.fileSize, row.byteOffset, row.lastSeq, row.boundaryCrc32,
          row.modelsJson, row.summaryJson, row.checkpointJson,
          row.byteSize, row.updatedAt
        );
      }
      this._prune();
    };
    try {
      writeOne();
    } catch (error) {
      signal?.throwIfAborted();
      if (isCorruptionError(error)) {
        this._resetCorrupt();
        try { writeOne(); } catch {}
      }
    }
  }

  async putBatch(entries, signal) {
    signal?.throwIfAborted();
    if (!entries?.length || !this._ensureOpen()) return;
    const rows = [];
    for (const entry of entries) {
      const serialized = this._serializeEntry(entry);
      if (serialized) rows.push({ row: serialized, searchDoc: entry.searchDoc ?? null });
    }
    if (!rows.length) return;
    const writeAll = () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const { row, searchDoc } of rows) {
          this.stmts.put.run(
            row.id, row.cwd, this.version, row.revision,
            row.fileSize, row.byteOffset, row.lastSeq, row.boundaryCrc32,
            row.modelsJson, row.summaryJson, row.checkpointJson,
            row.byteSize, row.updatedAt
          );
          if (searchDoc) writeSearchDocumentTx(this.stmts, searchDoc, row.revision);
        }
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw error;
      }
      this._prune();
    };
    try {
      writeAll();
    } catch (error) {
      signal?.throwIfAborted();
      if (isCorruptionError(error)) {
        this._resetCorrupt();
        try { writeAll(); } catch {}
      }
    }
  }

  upsertSearchDocument(doc, revision) {
    if (!doc || !doc.sessionId || !this._ensureOpen()) return false;
    const writeDoc = () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        writeSearchDocumentTx(this.stmts, doc, revision);
        this.db.exec('COMMIT');
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    };
    try {
      writeDoc();
      return true;
    } catch (error) {
      if (isCorruptionError(error)) {
        this._resetCorrupt();
        try { writeDoc(); return true; } catch {}
      }
      return false;
    }
  }

  getSearchSessionRevision(sessionId) {
    if (!sessionId || !this._ensureOpen()) return null;
    try {
      const row = this.stmts.getSessionRev.get(sessionId);
      return row ? { revision: row.revision, logId: row.log_id, title: row.title } : null;
    } catch (error) {
      if (isCorruptionError(error)) this._resetCorrupt();
      return null;
    }
  }

  searchTurns(options = {}) {
    if (!this._ensureOpen()) return { totalHits: 0, nextOffset: null, items: [] };
    try {
      return queryTurnSearchIndex(this.db, options);
    } catch (error) {
      if (isCorruptionError(error)) this._resetCorrupt();
      return { totalHits: 0, nextOffset: null, items: [] };
    }
  }

  getKnownIdSet() {
    const set = new Set();
    if (!this._ensureOpen()) return set;
    try {
      for (const row of this.stmts.knownIds.iterate(this.version)) set.add(row.session_id);
    } catch (error) {
      if (isCorruptionError(error)) this._resetCorrupt();
    }
    return set;
  }

  stats() {
    if (!this._ensureOpen()) return { entries: 0, bytes: 0, schemaVersion: SQLITE_SCHEMA_VERSION, projectorVersions: PROJECTOR_VERSIONS };
    try {
      const { cnt, total } = this.stmts.stats.get();
      return { entries: cnt, bytes: total, schemaVersion: SQLITE_SCHEMA_VERSION, projectorVersions: PROJECTOR_VERSIONS };
    } catch {
      return { entries: 0, bytes: 0, schemaVersion: SQLITE_SCHEMA_VERSION, projectorVersions: PROJECTOR_VERSIONS };
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const db = this.db;
    this.db = null;
    this.stmts = null;
    if (db) {
      try { db.close(); } catch {}
    }
  }
}
