import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DISCOVERY_CACHE_SCHEMA = 'trajectory-discovery/1';

export function defaultStateDir({ env = process.env, home = homedir() } = {}) {
  return env.TRAJECTORY_TREE_HOME || join(home, '.trajectory-tree');
}

export function defaultCacheDir(options = {}) {
  return join(defaultStateDir(options), 'cache', 'discovery');
}

export function discoveryCacheVersion(salt = '') {
  return createHash('sha256').update(`${DISCOVERY_CACHE_SCHEMA}:${salt}`).digest('hex').slice(0, 24);
}

// Self-contained versioned disk cache in lib/ (zero upward imports) following
// the atomic writeFile -> rename -> prune publication contract.
export class DiscoveryCache {
  constructor(root = defaultCacheDir(), { version = discoveryCacheVersion(), maxBytes = 32 * 1024 * 1024, maxEntries = 4096, maxEntryBytes = 4 * 1024 * 1024 } = {}) {
    this.root = root;
    this.version = version;
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.maxEntryBytes = maxEntryBytes;
    this.writes = Promise.resolve();
    this.inventory = null;
    this.hits = 0;
    this.misses = 0;
  }

  static keyFor(host, id) {
    return `${host}:${id}`;
  }

  entryPath(id, locatorKey) {
    return join(this.root, createHash('sha256').update(JSON.stringify([id, locatorKey])).digest('hex') + '.json');
  }

  reusable(revision) {
    return typeof revision === 'string' && revision !== 'missing' && !revision.startsWith('live:');
  }

  async get(host, id, locatorKey, revision, signal) {
    const cacheId = DiscoveryCache.keyFor(host, id);
    if (this.reusable(revision)) {
      try {
        const file = this.entryPath(cacheId, locatorKey);
        const info = await stat(file);
        if (info.size <= this.maxEntryBytes) {
          const row = JSON.parse(await readFile(file, { encoding: 'utf8', signal }));
          signal?.throwIfAborted();
          if (row.version === this.version && row.id === cacheId && row.locatorKey === locatorKey && row.revision === revision && Object.hasOwn(row, 'data')) {
            this.hits++;
            return { hit: true, value: row.data };
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
      }
    }
    this.misses++;
    return { hit: false, value: null };
  }

  put(host, id, locatorKey, revision, data, signal) {
    if (!this.reusable(revision)) return Promise.resolve();
    const cacheId = DiscoveryCache.keyFor(host, id);
    const text = JSON.stringify({ version: this.version, id: cacheId, locatorKey, revision, data: data ?? null });
    if (Buffer.byteLength(text) > this.maxEntryBytes) return Promise.resolve();
    const operation = this.writes.catch(() => {}).then(async () => {
      signal?.throwIfAborted();
      await mkdir(this.root, { recursive: true });
      const file = this.entryPath(cacheId, locatorKey);
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, text, { mode: 0o600, signal });
        signal?.throwIfAborted();
        await rename(temp, file);
        await this.prune({ file, bytes: Buffer.byteLength(text), at: Date.now() });
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    this.writes = operation;
    return operation.catch(() => { signal?.throwIfAborted(); });
  }

  async prune(updated) {
    if (!this.inventory) {
      this.inventory = new Map();
      for (const name of await readdir(this.root)) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const file = join(this.root, name);
        const info = await stat(file).catch(() => null);
        if (info) this.inventory.set(file, { file, bytes: info.size, at: info.mtimeMs });
      }
    }
    this.inventory.set(updated.file, updated);
    const rows = [...this.inventory.values()].sort((a, b) => b.at - a.at);
    let bytes = 0;
    for (const [index, row] of rows.entries()) {
      bytes += row.bytes;
      if (index >= this.maxEntries || bytes > this.maxBytes) {
        await unlink(row.file).catch(() => {});
        this.inventory.delete(row.file);
      }
    }
  }

  resetStats() {
    this.hits = 0;
    this.misses = 0;
  }

  stats() {
    return { root: this.root, version: this.version, hits: this.hits, misses: this.misses };
  }

  async inspectDisk() {
    try {
      const names = await readdir(this.root);
      let entries = 0;
      let bytes = 0;
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const info = await stat(join(this.root, name)).catch(() => null);
        if (!info) continue;
        entries++;
        bytes += info.size;
      }
      return { root: this.root, exists: true, entries, bytes };
    } catch (error) {
      if (error.code === 'ENOENT') return { root: this.root, exists: false, entries: 0, bytes: 0 };
      return { root: this.root, exists: false, entries: 0, bytes: 0, error: error.message };
    }
  }
}
