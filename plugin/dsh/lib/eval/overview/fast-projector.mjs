// Direct multi-frame Zstd reader, O(delta) incremental tail pread, fast
// single-pass overview projection, and bounded LPT worker pool.
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { crc32, zstdDecompressSync } from 'node:zlib';
import { projectOverviewSession } from './data.mjs';
import { createOverviewModels } from './shared.mjs';
import { OverviewSqliteIndex } from './sqlite-index.mjs';
import { enrichFindingPowerShell } from '../pwsh-evidence.mjs';
import { projectPresetContext } from '../workspace/runtime/analyzers/preset-context.mjs';
import { extractSearchDocument } from '../../tools/search-index.mjs';

const ZSTD_MAGIC = 4247762216; // 0x28B52FFD
const BOUNDARY_WINDOW_BYTES = 64;

/** Locate complete concatenated zstd frames without decompressing blocks. */
export function scanZstdFrames(buffer, maxFrames = Infinity) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) return { frames, tornStart: start };
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`invalid zstd magic at byte ${offset}`);
    offset += 4;
    if (offset === buffer.length) return { frames, tornStart: start };
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 24) !== 0) throw new Error(`reserved frame-header bit at ${offset - 1}`);
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start };
    offset += remainingHeaderBytes;
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 3;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) throw new Error(`reserved block type at ${offset - 3}`);
      const payloadBytes = blockType === 1 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start };
      offset += payloadBytes;
      if (lastBlock) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    frames.push({ start, end: offset });
    if (frames.length === maxFrames) return { frames };
  }
  return { frames };
}

function decodeSeqRanges(value) {
  if (!Array.isArray(value)) return value;
  let hasRange = false;
  for (let i = 0; i < value.length; i++) {
    if (Array.isArray(value[i])) { hasRange = true; break; }
  }
  if (!hasRange) return value;
  const output = [];
  for (const entry of value) {
    if (!Array.isArray(entry)) {
      output.push(entry);
      continue;
    }
    if (entry.length !== 2) throw new Error('invalid sourceEventSeqs range');
    for (let seq = entry[0]; seq <= entry[1]; seq++) output.push(seq);
  }
  return output;
}

function parseEventLine(line) {
  const event = JSON.parse(line);
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('event row is not an object');
  }
  if (!Number.isSafeInteger(event.seq) || typeof event.type !== 'string') {
    throw new Error('event row missing seq or type');
  }
  if (event.sourceEventSeqs !== undefined) {
    event.sourceEventSeqs = decodeSeqRanges(event.sourceEventSeqs);
  }
  return event;
}

function splitLinesFromText(text) {
  const lines = [];
  let lineStart = 0;
  for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', lineStart)) {
    let end = nl;
    if (end > lineStart && text.charCodeAt(end - 1) === 13) end--;
    while (end > lineStart && (text.charCodeAt(end - 1) === 32 || text.charCodeAt(end - 1) === 9)) end--;
    if (end > lineStart) lines.push(text.slice(lineStart, end));
    lineStart = nl + 1;
  }
  if (lineStart < text.length && text.slice(lineStart).trim().length > 0) {
    throw new Error('unterminated trailing jsonl line');
  }
  return lines;
}

function decodeBufferToLines(buffer) {
  // Single C++ zstdDecompressSync natively handles multi-frame concatenated Zstd streams,
  // avoiding tens of thousands of JS<->C++ N-API crossings on per-event framed logs.
  const raw = zstdDecompressSync(buffer);
  return splitLinesFromText(raw.toString('utf8'));
}

function computeBoundaryCrc32(buffer, byteOffset) {
  const start = Math.max(0, byteOffset - BOUNDARY_WINDOW_BYTES);
  return crc32(buffer.subarray(start, byteOffset)) >>> 0;
}

export function decodeZstdSessionBuffer(buffer, { legacyCatalog = null, hasChildren = false } = {}) {
  if (!buffer || buffer.length < 4) throw new Error('empty zstd session artifact');
  let lines;
  try {
    lines = decodeBufferToLines(buffer);
  } catch (err) {
    // Validate frame boundaries for clear diagnostics on torn or invalid frames.
    const { frames, tornStart } = scanZstdFrames(buffer);
    if (frames.length === 0) throw new Error('empty zstd session artifact');
    if (tornStart !== undefined) throw new Error('torn zstd frame in session artifact');
    throw err;
  }
  if (lines.length === 0) throw new Error('missing session header');
  const header = JSON.parse(lines[0]);
  if (!header || typeof header !== 'object' || header.type !== 'session') {
    throw new Error(`unsupported session header: ${header?.type}`);
  }
  const byteOffset = buffer.length;
  const boundaryCrc32 = computeBoundaryCrc32(buffer, byteOffset);

  if (header.version === 4) {
    const events = Array.from({ length: lines.length - 1 });
    let inheritedEventCount = 0;
    for (let i = 1; i < lines.length; i++) {
      const ev = parseEventLine(lines[i]);
      if (ev.seq !== i - 1) throw new Error(`non-contiguous seq: expected ${i - 1}, got ${ev.seq}`);
      if (ev.type === 'session/end-seed' && ev.data?.inherited === true) {
        inheritedEventCount = ev.seq;
      }
      events[i - 1] = ev;
    }
    return {
      header,
      events,
      inheritedEventCount,
      byteOffset,
      boundaryCrc32,
      lastSeq: events.length ? events[events.length - 1].seq : -1,
      fileSize: buffer.length,
    };
  }

  // Historical generations (v0 / v2 / v3) without child sessions can be migrated
  // directly to v4 in parallel worker threads via the official format catalog.
  if (hasChildren || !legacyCatalog || typeof header.version !== 'number' || header.version < 0 || header.version > 3) {
    throw new Error(`unsupported session header version: ${header?.version}`);
  }
  const restore = legacyCatalog.createRestore(header, { recovery: 'recoverable', validation: 'current' });
  for (let i = 1; i < lines.length; i++) {
    restore.decodeRow(JSON.parse(lines[i]));
  }
  const migrated = restore.finish();
  const events = migrated.events ?? [];
  return {
    header: migrated.header ?? header,
    events,
    inheritedEventCount: migrated.inheritedEventCount ?? 0,
    byteOffset,
    boundaryCrc32,
    lastSeq: events.length ? events[events.length - 1].seq : -1,
    fileSize: buffer.length,
  };
}

async function preadExact(fh, position, length, signal) {
  const buf = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await fh.read(buf, filled, length - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled === length ? buf : buf.subarray(0, filled);
}

/**
 * Direct multi-frame Zstd reader with true O(delta) incremental tail pread.
 * Validates the trailing 64-byte boundary CRC32 before reading appended frames,
 * and falls back cleanly to a full file decode on shrink, CRC mismatch, or torn tail.
 */
export async function readSessionEventsIncremental(filePath, priorState = null, signal = null, decodeOptions = undefined) {
  signal?.throwIfAborted();
  const fh = await open(filePath, 'r');
  try {
    const st = await fh.stat();
    const fileSize = st.size;
    signal?.throwIfAborted();

    const canIncremental = Boolean(
      priorState
      && priorState.header?.type === 'session'
      && priorState.header?.version === 4
      && Number.isSafeInteger(priorState.byteOffset)
      && priorState.byteOffset > 0
      && priorState.byteOffset <= fileSize
      && Number.isFinite(priorState.boundaryCrc32)
      && Number.isSafeInteger(priorState.lastSeq)
    );

    if (canIncremental) {
      const checkLen = Math.min(BOUNDARY_WINDOW_BYTES, priorState.byteOffset);
      const checkBuf = await preadExact(fh, priorState.byteOffset - checkLen, checkLen, signal);
      const actualCrc = crc32(checkBuf) >>> 0;
      if (checkBuf.length === checkLen && actualCrc === (priorState.boundaryCrc32 >>> 0)) {
        if (fileSize === priorState.byteOffset) {
          return {
            mode: 'incremental',
            unchanged: true,
            header: priorState.header,
            newEvents: [],
            inheritedEventCount: priorState.inheritedEventCount ?? 0,
            byteOffset: priorState.byteOffset,
            boundaryCrc32: priorState.boundaryCrc32 >>> 0,
            lastSeq: priorState.lastSeq,
            fileSize,
          };
        }
        const deltaLen = fileSize - priorState.byteOffset;
        const deltaBuf = await preadExact(fh, priorState.byteOffset, deltaLen, signal);
        if (deltaBuf.length === deltaLen) {
          try {
            const { frames, tornStart } = scanZstdFrames(deltaBuf);
            if (tornStart === undefined && frames.length > 0) {
              const deltaEnd = frames[frames.length - 1].end;
              const lines = decodeBufferToLines(deltaEnd === deltaBuf.length ? deltaBuf : deltaBuf.subarray(0, deltaEnd));
              const newEvents = [];
              let expectedSeq = priorState.lastSeq + 1;
              let inheritedEventCount = priorState.inheritedEventCount ?? 0;
              let contiguous = true;
              for (const line of lines) {
                const ev = parseEventLine(line);
                if (ev.seq <= priorState.lastSeq) continue;
                if (ev.seq !== expectedSeq) { contiguous = false; break; }
                if (ev.type === 'session/end-seed' && ev.data?.inherited === true) {
                  inheritedEventCount = ev.seq;
                }
                newEvents.push(ev);
                expectedSeq++;
              }
              if (contiguous) {
                const newByteOffset = priorState.byteOffset + deltaEnd;
                const tailLen = Math.min(BOUNDARY_WINDOW_BYTES, newByteOffset);
                let tailBuf;
                if (deltaEnd >= tailLen) {
                  tailBuf = deltaBuf.subarray(deltaEnd - tailLen, deltaEnd);
                } else {
                  const needFromCheck = tailLen - deltaEnd;
                  tailBuf = Buffer.concat([
                    checkBuf.subarray(checkBuf.length - needFromCheck),
                    deltaBuf.subarray(0, deltaEnd),
                  ]);
                }
                return {
                  mode: 'incremental',
                  unchanged: false,
                  header: priorState.header,
                  newEvents,
                  inheritedEventCount,
                  byteOffset: newByteOffset,
                  boundaryCrc32: crc32(tailBuf) >>> 0,
                  lastSeq: newEvents.length ? newEvents[newEvents.length - 1].seq : priorState.lastSeq,
                  fileSize,
                };
              }
            }
          } catch {
            // Fall through to full decode on corrupt or misaligned incremental delta.
          }
        }
      }
    }

    const fullBuf = await preadExact(fh, 0, fileSize, signal);
    const parsed = decodeZstdSessionBuffer(fullBuf, decodeOptions);
    return {
      mode: 'full',
      unchanged: false,
      header: parsed.header,
      events: parsed.events,
      newEvents: parsed.events,
      inheritedEventCount: parsed.inheritedEventCount,
      byteOffset: parsed.byteOffset,
      boundaryCrc32: parsed.boundaryCrc32,
      lastSeq: parsed.lastSeq,
      fileSize: parsed.fileSize,
    };
  } finally {
    await fh.close();
  }
}

function resolveSdkModule(name, installAnchor) {
  if (installAnchor) {
    try { return createRequire(installAnchor).resolve(name); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  const local = createRequire(import.meta.url);
  if (isAbsolute(process.argv[1] ?? '')) {
    try { return createRequire(process.argv[1]).resolve(name); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  return local.resolve(name);
}

const overviewSdkCache = new Map();
export function loadOverviewSdk(installAnchor = '') {
  const key = installAnchor || '__default__';
  let pending = overviewSdkCache.get(key);
  if (pending) return pending;
  const sdkImport = async name => import(pathToFileURL(resolveSdkModule(name, installAnchor)).href);
  const loadPressure = async () => {
    const root = dirname(resolveSdkModule('@deepseek-ai/dsh-token-meter/package.json', installAnchor));
    const mod = await import(pathToFileURL(join(root, 'lib/types/usage-projection.js')).href);
    return mod.contextPressureProjectionDefinition;
  };
  pending = Promise.all([
    sdkImport('@deepseek-ai/dsh-llm').catch(() => ({})),
    sdkImport('@deepseek-ai/dsh-llm/assistant-stream').catch(() => ({})),
    loadPressure().catch(() => null),
  ]).then(([llm, stream, pressure]) => ({ stream: { ...llm, ...stream }, pressure }));
  overviewSdkCache.set(key, pending);
  return pending;
}

const presetRuntimeCache = new Map();
export function loadPresetRuntime(installAnchor = '') {
  const key = installAnchor || '__default__';
  let pending = presetRuntimeCache.get(key);
  if (pending) return pending;
  const tryLoad = async name => {
    try { return await import(pathToFileURL(resolveSdkModule(name, installAnchor)).href); }
    catch { return null; }
  };
  pending = Promise.all([
    tryLoad('@deepseek-ai/dsh-session'),
    tryLoad('@deepseek-ai/dsh-session-store'),
    tryLoad('@deepseek-ai/dsh-token-meter/estimate'),
    tryLoad('@deepseek-ai/dsh-session-format-catalog/message-projections'),
  ]).then(async ([session, store, meter, catalog]) => {
    const deriveEventMessage = session?.deriveEventMessage;
    const foldSurface = store?.foldSurface;
    const canonicalHeader = store?.canonicalHeader ?? session?.canonicalHeader;
    if (typeof deriveEventMessage !== 'function' || typeof foldSurface !== 'function') {
      return null;
    }
    let projections = Array.isArray(catalog?.currentSessionMessageProjections)
      ? [...catalog.currentSessionMessageProjections] : null;
    if (!projections) {
      const offload = await tryLoad('@deepseek-ai/dsh-compaction-image-offload/projection');
      projections = offload?.imageOffloadProjection ? [offload.imageOffloadProjection] : [];
    }
    return {
      deriveEventMessage,
      foldSurface,
      canonicalHeader,
      projections,
      estimateMessage: meter?.estimateMessage,
      estimateContent: meter?.estimateContent,
      estimateToolsTokens: meter?.estimateToolsTokens,
    };
  });
  presetRuntimeCache.set(key, pending);
  return pending;
}

const legacyCatalogCache = new Map();
export function loadLegacyFormatCatalog(installAnchor = '') {
  const key = installAnchor || '__default__';
  let pending = legacyCatalogCache.get(key);
  if (pending) return pending;
  pending = Promise.resolve().then(async () => {
    try {
      const mod = await import(pathToFileURL(resolveSdkModule('@deepseek-ai/dsh-session-format-catalog', installAnchor)).href);
      return typeof mod?.createSessionFormatCatalogWithChildren === 'function'
        ? mod.createSessionFormatCatalogWithChildren([])
        : null;
    } catch {
      return null;
    }
  });
  legacyCatalogCache.set(key, pending);
  return pending;
}

export async function projectOverviewFromFile(filePath, {
  id,
  cwd = '',
  inherited,
  header: headerOverride,
  catalog,
  sdk,
  presetRuntime,
  legacyCatalog,
  hasChildren = false,
  includePresetContext = false,
  installAnchor = '',
  cr,
  enrichPowerShell = Boolean(includePresetContext || cr),
  signal,
} = {}) {
  const resolvedLegacyCatalog = legacyCatalog !== undefined
    ? legacyCatalog
    : (!filePath.endsWith('.v4.jsonl.zstd') && !hasChildren ? await loadLegacyFormatCatalog(installAnchor) : null);
  const decoded = await readSessionEventsIncremental(filePath, null, signal, {
    legacyCatalog: resolvedLegacyCatalog,
    hasChildren,
  });
  signal?.throwIfAborted();
  const header = headerOverride ?? decoded.header;
  const sessionId = id ?? header.id;
  const effectiveInherited = Number.isSafeInteger(inherited) ? inherited : (decoded.inheritedEventCount ?? 0);
  const localCatalog = catalog ?? createOverviewModels();
  const runtime = sdk ?? await loadOverviewSdk(installAnchor);
  signal?.throwIfAborted();

  let overview = projectOverviewSession(sessionId, decoded.events, {
    cwd,
    inherited: effectiveInherited,
  }, localCatalog, runtime);

  let presetUsage = null;
  if (overview && (presetRuntime || includePresetContext)) {
    const resolvedPresetRuntime = presetRuntime ?? await loadPresetRuntime(installAnchor);
    if (resolvedPresetRuntime) {
      const projected = projectPresetContext(header, decoded.events, resolvedPresetRuntime, {
        summaryOnly: true,
        inheritedEventCount: effectiveInherited,
      });
      signal?.throwIfAborted();
      presetUsage = projected?.session ?? null;
      if (enrichPowerShell) {
        const findingCalls = await enrichFindingPowerShell(overview.findingCalls, decoded.events, cr, signal);
        overview = {
          ...overview,
          preset: projected?.session.preset ?? header.agentPreset ?? 'unrecorded',
          title: projected?.session.title ?? sessionId,
          presetUsage,
          findingCalls,
        };
      }
    }
  }

  const searchDoc = extractSearchDocument(sessionId, header, decoded.events, {
    title: overview?.title || undefined,
  });

  return {
    overview,
    presetUsage,
    searchDoc,
    models: localCatalog.models,
    meta: {
      fileSize: decoded.fileSize,
      byteOffset: decoded.byteOffset,
      boundaryCrc32: decoded.boundaryCrc32,
      lastSeq: decoded.lastSeq,
      inheritedEventCount: effectiveInherited,
    },
  };
}

export class ProjectorPool {
  constructor({
    workers = Math.min(4, Math.max(2, availableParallelism() - 1)),
    installAnchor = '',
    includePresetContext = false,
    cr = null,
  } = {}) {
    this.size = Math.max(1, Math.min(8, workers));
    this.installAnchor = installAnchor;
    this.includePresetContext = includePresetContext;
    this.cr = cr;
    this.workers = [];
    this.idle = [];
    this.queue = [];
    this.inFlight = new Map();
    this.nextJobId = 1;
    this.disposed = false;
  }

  _spawnWorker() {
    const workerUrl = new URL('./projector-worker.mjs', import.meta.url);
    const worker = new Worker(workerUrl, {
      execArgv: [],
      workerData: {
        installAnchor: this.installAnchor,
        includePresetContext: this.includePresetContext,
        cr: this.cr,
      },
    });
    worker.unref();
    const slot = { worker, activeJobId: null };
    worker.on('message', msg => {
      const pending = this.inFlight.get(msg.jobId);
      if (pending) {
        this.inFlight.delete(msg.jobId);
        pending.cleanup?.();
        if (msg.ok) pending.resolve(msg.result);
        else pending.reject(new Error(msg.error || 'projector worker failed'));
      }
      slot.activeJobId = null;
      if (!this.disposed) {
        this.idle.push(slot);
        this._drain();
      }
    });
    const onFail = err => {
      const idx = this.workers.indexOf(slot);
      if (idx !== -1) this.workers.splice(idx, 1);
      const idleIdx = this.idle.indexOf(slot);
      if (idleIdx !== -1) this.idle.splice(idleIdx, 1);
      if (slot.activeJobId != null) {
        const pending = this.inFlight.get(slot.activeJobId);
        if (pending) {
          this.inFlight.delete(slot.activeJobId);
          pending.cleanup?.();
          pending.reject(err instanceof Error ? err : new Error(String(err || 'projector worker exited')));
        }
        slot.activeJobId = null;
      }
      if (!this.disposed) this._drain();
    };
    worker.on('error', onFail);
    worker.on('exit', code => {
      if (!this.disposed && (code !== 0 || slot.activeJobId != null)) {
        onFail(new Error(`projector worker exited with code ${code}`));
      }
    });
    this.workers.push(slot);
    this.idle.push(slot);
  }

  _drain() {
    if (this.disposed || this.queue.length === 0) return;
    while (this.queue.length > 0) {
      if (this.idle.length === 0) {
        if (this.workers.length < this.size) this._spawnWorker();
        else break;
      }
      const slot = this.idle.pop();
      // LPT scheduling: pick largest sizeBytes pending job first.
      let bestIdx = 0;
      let bestSize = this.queue[0].sizeBytes;
      for (let i = 1; i < this.queue.length; i++) {
        if (this.queue[i].sizeBytes > bestSize) {
          bestSize = this.queue[i].sizeBytes;
          bestIdx = i;
        }
      }
      const item = this.queue.splice(bestIdx, 1)[0];
      if (item.signal?.aborted) {
        this.idle.push(slot);
        continue;
      }
      slot.activeJobId = item.jobId;
      this.inFlight.set(item.jobId, item);
      slot.worker.postMessage({
        jobId: item.jobId,
        filePath: item.filePath,
        id: item.id,
        cwd: item.cwd,
        inherited: item.inherited,
        hasChildren: item.hasChildren,
        includePresetContext: item.includePresetContext,
      });
    }
  }

  run({ filePath, id, cwd = '', sizeBytes = 0, inherited, hasChildren = false, includePresetContext }, signal) {
    if (this.disposed) return Promise.reject(new Error('ProjectorPool disposed'));
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
    const jobId = this.nextJobId++;
    return new Promise((resolve, reject) => {
      const item = {
        jobId,
        filePath,
        id,
        cwd,
        sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
        inherited,
        hasChildren: Boolean(hasChildren),
        includePresetContext: includePresetContext ?? this.includePresetContext,
        signal,
        resolve,
        reject,
        cleanup: null,
      };
      if (signal) {
        const onAbort = () => {
          const qIdx = this.queue.indexOf(item);
          if (qIdx !== -1) this.queue.splice(qIdx, 1);
          this.inFlight.delete(jobId);
          reject(signal.reason ?? new Error('Aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        item.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.queue.push(item);
      this._drain();
    });
  }

  async runBatch(jobs, signal) {
    if (!jobs?.length) return [];
    const indexed = jobs.map((job, idx) => ({ job, idx, sizeBytes: job.sizeBytes ?? 0 }));
    indexed.sort((a, b) => b.sizeBytes - a.sizeBytes);
    const results = Array.from({ length: jobs.length });
    await Promise.all(indexed.map(async ({ job, idx }) => {
      results[idx] = await this.run(job, signal);
    }));
    return results;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const err = new Error('ProjectorPool disposed');
    while (this.queue.length) {
      const item = this.queue.pop();
      item.cleanup?.();
      item.reject(err);
    }
    for (const item of this.inFlight.values()) {
      item.cleanup?.();
      item.reject(err);
    }
    this.inFlight.clear();
    const workers = this.workers.splice(0);
    this.idle.length = 0;
    await Promise.all(workers.map(slot => slot.worker.terminate().catch(() => {})));
  }
}

/**
 * In-place model-index remapping for freshly JSON.parse'd disk cache objects
 * (avoids redundant structuredClone over large session summaries).
 */
export function remapOverviewModelsInPlace(data, models, catalog) {
  if (data === null) return null;
  const map = models.map((route, index) => index === 0 ? 0 : catalog.index({ provider: route.provider, model: route.name }));
  const remap = value => map[value] ?? 0;
  for (const turn of data.turns ?? []) {
    turn.model = remap(turn.model);
    for (const request of turn.requests ?? []) request.model = remap(request.model);
  }
  for (const row of data.occupancy?.actions ?? []) row[10] = remap(row[10]);
  return data;
}

/**
 * End-to-end benchmark harness helper:
 * Cold run through 4-Worker LPT ProjectorPool + SQLite WAL persistence,
 * followed by warm reload from a fresh OverviewSqliteIndex instance.
 */
export async function benchmarkSamplePool(sample, {
  sdk: _sdk,
  presetRuntime,
  installAnchor = '',
  includePresetContext = true,
  workers = Math.min(4, Math.max(2, availableParallelism() - 1)),
} = {}) {
  const rawJobs = await Promise.all((sample ?? []).map(async (entry, i) => {
    const filePath = typeof entry === 'string' ? entry : (entry.filePath ?? entry.path ?? entry.file ?? entry.location?.path);
    if (!filePath || !filePath.endsWith('.v4.jsonl.zstd')) return null;
    const st = await stat(filePath).catch(() => null);
    if (!st) return null;
    const id = typeof entry === 'string' ? `sample-${i}` : (entry.id ?? entry.header?.id ?? `sample-${i}`);
    const cwd = typeof entry === 'string' ? '' : (entry.cwd ?? entry.header?.cwd ?? '');
    const revision = (typeof entry === 'object' && entry.revision) ? entry.revision : `${st.size}:${st.mtimeMs}`;
    const sizeBytes = (typeof entry === 'object' && Number.isFinite(entry.sizeBytes ?? entry.size))
      ? (entry.sizeBytes ?? entry.size) : st.size;
    const inherited = typeof entry === 'object' ? entry.inherited : undefined;
    return { filePath, id, cwd, revision, sizeBytes, inherited };
  }));
  const jobs = rawJobs.filter(Boolean);

  const tmpDir = await mkdtemp(join(tmpdir(), 'eval-pool-bench-'));
  const dbPath = join(tmpDir, 'eval-index.sqlite');
  const version = 'bench-v1';
  const pool = new ProjectorPool({
    workers,
    installAnchor,
    includePresetContext: Boolean(presetRuntime || includePresetContext),
    cr: null,
  });
  let coldIndex = null;
  let warmIndex = null;
  try {
    const tCold = performance.now();
    coldIndex = new OverviewSqliteIndex(dbPath, version);
    const results = await pool.runBatch(jobs);
    await coldIndex.putBatch(jobs.map((job, idx) => ({
      id: job.id,
      cwd: job.cwd,
      revision: job.revision,
      data: results[idx].overview,
      models: results[idx].models,
      fileSize: results[idx].meta.fileSize,
      byteOffset: results[idx].meta.byteOffset,
      lastSeq: results[idx].meta.lastSeq,
      boundaryCrc32: results[idx].meta.boundaryCrc32,
    })));
    coldIndex.close();
    coldIndex = null;
    const coldMs = performance.now() - tCold;

    const tWarm = performance.now();
    warmIndex = new OverviewSqliteIndex(dbPath, version);
    const catalog = createOverviewModels();
    let warmHits = 0;
    for (const job of jobs) {
      const saved = await warmIndex.get(job.id, job.cwd, job.revision);
      if (saved) {
        remapOverviewModelsInPlace(saved.data, saved.models, catalog);
        warmHits++;
      }
    }
    warmIndex.close();
    warmIndex = null;
    const warmMs = performance.now() - tWarm;

    return { coldMs, warmMs, count: warmHits };
  } finally {
    coldIndex?.close();
    warmIndex?.close();
    await pool.dispose();
    await rm(tmpDir, { recursive: true, force: true });
  }
}
