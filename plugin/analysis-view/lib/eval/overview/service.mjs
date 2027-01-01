import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { observationSource, sameSource } from '../../trace/trace-cache.js';
import { projectOverviewSession } from './data.mjs';
import { ProjectorPool, remapOverviewModelsInPlace } from './fast-projector.mjs';
import { createOverviewModels, overviewCategories } from './shared.mjs';
import { restoreOverviewModels } from './persisted-cache.mjs';

const ownerOf = service => service?.[Symbol.for('cordis.original')] ?? service;

function storedSource(persistence, stored) {
  if (stored === undefined) return { owner: ownerOf(persistence), revision: 'missing' };
  return typeof stored.revision === 'string' ? { owner: ownerOf(persistence), revision: stored.revision } : null;
}

async function statOverviewSource(ctx, sessionId, signal) {
  const sessions = ctx.get('sessions');
  const live = sessions?.get?.(sessionId);
  if (typeof live?.seq === 'number') {
    return { source: { owner: ownerOf(sessions), revision: 'live:' + live.seq }, location: null, sizeBytes: 0 };
  }
  const persistence = ctx.get('sessionPersistence');
  if (typeof persistence?.stat !== 'function') return { source: null, location: null, sizeBytes: 0 };
  try {
    const stored = await persistence.stat(sessionId, signal ? { signal } : undefined);
    const attached = sessions?.get?.(sessionId);
    if (typeof attached?.seq === 'number') {
      return { source: { owner: ownerOf(sessions), revision: 'live:' + attached.seq }, location: null, sizeBytes: 0 };
    }
    return {
      source: storedSource(persistence, stored),
      location: stored?.location ?? null,
      sizeBytes: Number.isFinite(stored?.sizeBytes) ? stored.sizeBytes : 0,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { source: null, location: null, sizeBytes: 0 };
  }
}

function resolveSdk(name) {
  const local = createRequire(import.meta.url);
  if (isAbsolute(process.argv[1] ?? '')) {
    try { return createRequire(process.argv[1]).resolve(name); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  return local.resolve(name);
}

let runtime;
function loadRuntime() {
  const sdk = async name => import(pathToFileURL(resolveSdk(name)).href);
  async function pressureProjection() {
    const root = dirname(resolveSdk('@deepseek-ai/dsh-token-meter/package.json'));
    const module = await import(pathToFileURL(join(root, 'lib/types/usage-projection.js')).href);
    return module.contextPressureProjectionDefinition;
  }
  return runtime ??= Promise.all([
    sdk('@deepseek-ai/dsh-llm').catch(() => ({})),
    sdk('@deepseek-ai/dsh-llm/assistant-stream').catch(() => ({})),
    pressureProjection().catch(() => null),
  ]).then(([llm, stream, pressure]) => ({ stream: { ...llm, ...stream }, pressure }));
}

function workspaceDirectory(registry, workspace) {
  if (typeof workspace?.path === 'string' && workspace.path) return workspace.path;
  if (workspace?.defaultEnvironmentId && typeof registry?.environments?.mainDirectory === 'function') {
    try {
      const directory = registry.environments.mainDirectory(workspace.defaultEnvironmentId);
      if (typeof directory === 'string' && directory) return directory;
    } catch {}
  }
  return '';
}

const CACHE_BYTES = 128 * 1024 * 1024;
const CACHE_SESSIONS = 1024;

export class OverviewService {
  constructor(ctx, { observe, dispose, timeout, queue, sdk = loadRuntime, disk, augment, directProjection = true, installAnchor = '', directAugment = false, cr = null }) {
    Object.assign(this, { ctx, observe, release: dispose, timeout, queue, sdk, disk, augment, directProjection, installAnchor, directAugment, cr });
    this.catalog = createOverviewModels();
    this.cache = new Map();
    this.bytes = 0;
    this.pool = null;
    this.controller = new AbortController();
  }

  _getPool() {
    if (!this.pool) {
      this.pool = new ProjectorPool({
        installAnchor: this.installAnchor,
        includePresetContext: Boolean(this.directAugment),
        cr: this.cr,
      });
    }
    return this.pool;
  }

  scope() {
    const registry = this.ctx.get('workspaceRegistry');
    if (typeof registry?.list !== 'function') return null;
    const archived = new Set(registry.archivedSessionIds);
    const projects = [], sessions = [], seen = new Set();
    for (const workspace of [...registry.list()].sort((a,b) => new Date(b.updatedAt ?? 0)-new Date(a.updatedAt ?? 0))) {
      const project = projects.length;
      const cwd = workspaceDirectory(registry, workspace);
      projects.push({ id: workspace.id, name: workspace.title || (cwd ? basename(cwd) : workspace.id) });
      for (const id of [...workspace.sessionIds].reverse()) {
        if (archived.has(id) || seen.has(id)) continue;
        seen.add(id);
        sessions.push({ id, cwd, project });
      }
    }
    return { projects, sessions };
  }

  async session({ id, cwd }, sdk, signal) {
    // Revision checks and compact cache hits must not wait behind a large trace
    // projection. The shared low-priority queue still admits only one raw log.
    const statInfo = await this.timeout(stop => statOverviewSource(this.ctx, id, stop), 1500, signal).catch(error => {
      if (signal.aborted) throw error;
      return { source: null, location: null, sizeBytes: 0 };
    });
    const source = statInfo.source;
    const cached = this.cache.get(id);
    if (cached && sameSource(cached.source, source) && cached.cwd === cwd) {
      this.cache.delete(id);
      this.cache.set(id, cached);
      return cached.data;
    }
    const saved=await this.disk?.get(id,cwd,source?.revision,signal);
    if(saved){
      const data=typeof this.disk?.putEntry==='function'
        ? remapOverviewModelsInPlace(saved.data,saved.models,this.catalog)
        : restoreOverviewModels(saved.data,saved.models,this.catalog);
      this.remember(id,{source,cwd,data});return data;
    }

    const canDirect = Boolean(
      this.directProjection !== false
      && statInfo.location?.kind === 'jsonl'
      && typeof statInfo.location.path === 'string'
      && statInfo.location.path.endsWith('.v4.jsonl.zstd')
      && typeof source?.revision === 'string'
      && source.revision !== 'missing'
      && !source.revision.startsWith('live:')
      && (!this.augment || this.directAugment)
    );
    if (canDirect) {
      try {
        const result = await this._getPool().run({
          filePath: statInfo.location.path,
          id,
          cwd,
          sizeBytes: statInfo.sizeBytes,
          includePresetContext: Boolean(this.directAugment),
        }, signal);
        signal.throwIfAborted();
        if (typeof this.disk?.putEntry === 'function') {
          await this.disk.putEntry({
            id,
            cwd,
            revision: source.revision,
            data: result.overview,
            models: result.models,
            fileSize: result.meta.fileSize,
            byteOffset: result.meta.byteOffset,
            lastSeq: result.meta.lastSeq,
            boundaryCrc32: result.meta.boundaryCrc32,
          }, signal);
        } else {
          await this.disk?.put(id, cwd, source.revision, result.overview, result.models, signal);
        }
        const data = restoreOverviewModels(result.overview, result.models, this.catalog);
        this.remember(id, { source, cwd, data });
        return data;
      } catch (error) {
        if (signal.aborted) throw error;
        // Fall back to sanctioned observation on torn/non-v4/corrupt artifacts.
      }
    }

    return this.queue.run(async () => {
      // Another viewer may have filled this entry while it waited in the queue.
      const ready=this.cache.get(id);
      if(ready&&ready.cwd===cwd&&sameSource(ready.source,source))return ready.data;
      this.forget(id);
      const observation = await this.timeout(stop => this.observe(id, stop), 8000, signal);
      let data, captured;const localCatalog=createOverviewModels();
      try {
        signal.throwIfAborted();
        data = projectOverviewSession(id, observation.events ?? [], {
          cwd, inherited: observation.inheritedEventCount ?? 0,
        }, localCatalog, sdk);
        if(data&&this.augment)Object.assign(data,await this.augment(id,cwd,observation,signal,data));
        captured = observationSource(this.ctx, observation, source);
      } finally { this.release(observation); }
      signal.throwIfAborted();
      await this.disk?.put(id,cwd,captured?.revision,data,localCatalog.models,signal);
      data=restoreOverviewModels(data,localCatalog.models,this.catalog);
      if (captured) {
        this.remember(id,{source:captured,cwd,data});
      }
      return data;
    }, signal, 2);
  }

  remember(id,entry){
    const bytes=entry.data?Buffer.byteLength(JSON.stringify(entry.data)):0;
    if(bytes>CACHE_BYTES)return;
    this.forget(id);this.cache.set(id,{...entry,bytes});this.bytes+=bytes;
    while(this.cache.size>CACHE_SESSIONS||this.bytes>CACHE_BYTES)this.forget(this.cache.keys().next().value);
  }

  forget(id) {
    this.bytes -= this.cache.get(id)?.bytes ?? 0;
    this.cache.delete(id);
  }

  async *stream(scope, requestSignal) {
    const request = new AbortController();
    const signal = AbortSignal.any([this.controller.signal, requestSignal, request.signal]);
    yield { type: 'start', projects: scope.projects, total: scope.sessions.length, latest: Date.now(),
      models: this.catalog.models, categories: overviewCategories };
    const pending = new Map();
    let next = 0, done = 0, unread = 0;
    try {
      const sdk = await this.sdk();
      // Warm summaries first also prevents an LRU sweep from evicting every
      // not-yet-read cache entry when the workspace exceeds the byte budget.
      const entries = [...scope.sessions].sort((a,b) => Number(this.cache.has(b.id))-Number(this.cache.has(a.id)));
      const fill = () => {
        while (next < entries.length && pending.size < 4) {
          const entry = entries[next++];
          pending.set(entry, this.session(entry, sdk, signal).then(data => ({ entry, data }), error => ({ entry, error })));
        }
      };
      fill();
      while (pending.size) {
        signal.throwIfAborted();
        const { entry, data, error } = await Promise.race(pending.values());
        pending.delete(entry);
        if (error) { signal.throwIfAborted(); unread++; }
        yield { type: 'session', done: ++done, unread, models: this.catalog.models,
          ...(data ? { session: { ...data, project: entry.project } } : {}) };
        await setImmediate(undefined, { signal });
        fill();
      }
      yield { type: 'complete', models: this.catalog.models, categories: overviewCategories, unread };
    } finally {
      request.abort();
    }
  }

  dispose() {
    this.controller.abort();
    if (this.pool) {
      const pool = this.pool;
      this.pool = null;
      pool.dispose().catch(() => {});
    }
    this.disk?.close?.();
    this.cache.clear();
    this.bytes = 0;
  }
}
