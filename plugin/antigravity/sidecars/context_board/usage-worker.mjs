import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { isMainThread, parentPort } from 'node:worker_threads';
import { transcriptRoute, transcriptTokens } from './native/context-data.mjs';
import { readUsageRecordsIncremental } from './native/request-records.mjs';

export async function readTranscriptUsage(path) {
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const steps = new Map();
  try {
    for await (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.type !== 'PLANNER_RESPONSE' || !Number.isInteger(row.step_index)) continue;
      steps.set(row.step_index, {
        seq: row.step_index,
        at: Date.parse(row.created_at) || null,
        ...transcriptRoute(row),
        ...transcriptTokens(row),
      });
    }
  } finally { lines.close(); stream.destroy(); }
  return [...steps.values()];
}

export async function loadConversationTask(task) {
  const { dbPath, path, minIdx = null, expectedMinCount = null } = task;
  let retry = false;
  if (dbPath && existsSync(dbPath)) {
    try {
      const native = await readUsageRecordsIncremental(dbPath, { minIdx, expectedMinCount });
      if (!native.fullScan) {
        if (native.records.some(r => r.at == null && r.seq != null) && path && existsSync(path)) {
          try {
            const times = new Map((await readTranscriptUsage(path)).map(r => [r.seq, r.at]));
            for (const r of native.records) r.at ??= times.get(r.seq) ?? null;
          } catch { retry = true; }
        }
        return { ...native, source: 'database', retry };
      }
      if (native.records.length) {
        if (native.records.some(r => r.at == null && r.seq != null) && path && existsSync(path)) {
          try {
            const times = new Map((await readTranscriptUsage(path)).map(r => [r.seq, r.at]));
            for (const r of native.records) r.at ??= times.get(r.seq) ?? null;
          } catch { retry = true; }
        }
        return { ...native, source: 'database', retry };
      }
    } catch { retry = true; }
  }
  if (path && existsSync(path)) {
    try {
      const records = await readTranscriptUsage(path);
      return { records, genIdxs: null, parents: [], maxGenIdx: null, rowCount: records.length, fullScan: true, minIdxRead: null, source: 'transcript', retry };
    } catch { retry = true; }
  }
  return { records: [], genIdxs: null, parents: [], maxGenIdx: null, rowCount: 0, fullScan: true, minIdxRead: null, source: retry ? 'unavailable' : 'empty', retry };
}

if (!isMainThread && parentPort) {
  parentPort.on('message', async msg => {
    try {
      const result = await loadConversationTask(msg.task);
      parentPort.postMessage({ id: msg.id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({ id: msg.id, ok: false, error: error?.message || String(error) });
    }
  });
}
