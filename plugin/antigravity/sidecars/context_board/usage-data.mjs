import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import {
  conversationCatalog,
  conversationCatalogStamp,
  conversationEntryMeta,
  conversationVersion,
  listConversations,
} from './native/context-data.mjs';
import { outputRate, requestRoute } from './native/request-records.mjs';
import { UsageCache } from './usage-cache.mjs';
import { loadConversationTask } from './usage-worker.mjs';

export { conversationCatalog };

const WORKER_URL = new URL('./usage-worker.mjs', import.meta.url);
const RESPONSE_CACHE_MAX = 64;

const F_DUP = 1;
const F_COMPLETE = 2;
const F_IN = 4;
const F_READ = 8;
const F_WRITE = 16;
const F_OUT = 32;
const F_TIMED = 64;
const F_FIRST = 128;

// A fork can contain a byte-for-byte copy of its parent's requests. Attribute a
// shared provider response to its parent first, even when the child is newer.
function parentFirst(conversations) {
  const byId = new Map(conversations.map(chat => [chat.id, chat]));
  const seen = new Set(), ordered = [];
  function visit(chat) {
    if (!chat || seen.has(chat.id)) return;
    seen.add(chat.id);
    for (const id of [chat.parent, ...chat.parents]) visit(byId.get(id));
    ordered.push(chat);
  }
  for (const id of [...byId.keys()].sort()) visit(byId.get(id));
  return ordered;
}

function counters() {
  return {
    requests: 0,
    completeRequests: 0,
    inputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: null,
    timedRequests: 0,
    timedTokens: 0,
    streamSeconds: 0,
    firstRequests: 0,
    firstSeconds: 0,
    responseModels: new Set(),
  };
}

function add(c, row) {
  c.requests++;
  if (row.responseModel) c.responseModels.add(row.responseModel);
  const inTok = row.inputTokens;
  const readTok = row.cacheReadTokens;
  const writeTok = row.cacheWriteTokens;
  const outTok = row.outputTokens;
  if (inTok != null && outTok != null) c.completeRequests++;
  if (inTok != null) c.inputTokens = (c.inputTokens ?? 0) + inTok;
  if (readTok != null) c.cacheReadTokens = (c.cacheReadTokens ?? 0) + readTok;
  if (writeTok != null) c.cacheWriteTokens = (c.cacheWriteTokens ?? 0) + writeTok;
  if (outTok != null) c.outputTokens = (c.outputTokens ?? 0) + outTok;
  if (outputRate(outTok, row.streamSeconds) != null) {
    c.timedRequests++;
    c.timedTokens += outTok;
    c.streamSeconds += row.streamSeconds;
  }
  if (row.firstTokenSeconds > 0 || (row.firstTokenSeconds === 0 && outTok != null)) {
    c.firstRequests++;
    c.firstSeconds += row.firstTokenSeconds;
  }
}

function addIndexed(c, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel) {
  c.requests++;
  if (respModel) c.responseModels.add(respModel);
  if (flags & F_COMPLETE) c.completeRequests++;
  if (flags & F_IN) c.inputTokens = (c.inputTokens ?? 0) + inTok;
  if (flags & F_READ) c.cacheReadTokens = (c.cacheReadTokens ?? 0) + readTok;
  if (flags & F_WRITE) c.cacheWriteTokens = (c.cacheWriteTokens ?? 0) + writeTok;
  if (flags & F_OUT) c.outputTokens = (c.outputTokens ?? 0) + outTok;
  if (flags & F_TIMED) {
    c.timedRequests++;
    c.timedTokens += outTok;
    c.streamSeconds += streamSec;
  }
  if (flags & F_FIRST) {
    c.firstRequests++;
    c.firstSeconds += firstSec;
  }
}

function metrics(c) {
  const inTok = c.inputTokens;
  const readTok = c.cacheReadTokens;
  const writeTok = c.cacheWriteTokens;
  const outTok = c.outputTokens;
  const hasAny = inTok != null || readTok != null || writeTok != null || outTok != null;
  const totalTokens = hasAny ? (inTok ?? 0) + (readTok ?? 0) + (writeTok ?? 0) + (outTok ?? 0) : null;
  return {
    inputTokens: inTok,
    cacheReadTokens: readTok,
    cacheWriteTokens: writeTok,
    outputTokens: outTok,
    totalTokens,
    requests: c.requests,
    completeRequests: c.completeRequests,
    tps: outputRate(c.timedTokens, c.streamSeconds),
    timedRequests: c.timedRequests,
    responseModels: [...c.responseModels].sort(),
    firstTokenSeconds: c.firstRequests ? c.firstSeconds / c.firstRequests : null,
    firstRequests: c.firstRequests,
  };
}

const modeName = row => (Object.hasOwn(row, 'mode') ? row.mode : row.model) || '未记录模式';
const orderedModes = ['协作', '超高强度', '高强度', '中强度', '低强度', '极低强度'];
function compareMode(a, b) {
  const ai = orderedModes.indexOf(a);
  const bi = orderedModes.indexOf(b);
  const rankA = ai >= 0 ? ai : orderedModes.length;
  const rankB = bi >= 0 ? bi : orderedModes.length;
  return rankA - rankB || a.localeCompare(b);
}

function addModelUsage(families, route, row) {
  let family = families.get(route.modelName);
  if (!family) {
    family = { counts: counters(), modes: new Map() };
    families.set(route.modelName, family);
  }
  let mode = family.modes.get(route.mode);
  if (!mode) {
    mode = { counts: counters(), roles: new Set() };
    family.modes.set(route.mode, mode);
  }
  add(family.counts, row);
  add(mode.counts, row);
  if (route.role) mode.roles.add(route.role);
}

function modelUsageRows(families) {
  return [...families].map(([name, family]) => ({
    name,
    ...metrics(family.counts),
    modes: [...family.modes]
      .map(([modeLabel, mode]) => ({ name: modeLabel, roles: [...mode.roles].sort(), ...metrics(mode.counts) }))
      .sort((a, b) => compareMode(a.name, b.name)),
  }));
}

function computeTimeRange(options) {
  const days = Number(options.days);
  const dated = days === 1 || days === 7 || days === 30;
  if (!dated) return { dated: false, startMs: -Infinity, nowMs: Infinity };
  const now = new Date(options.now ?? Date.now());
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return { dated: true, startMs: start.getTime(), nowMs: now.getTime() };
}

export function summarizeUsage(chats, requestedMode, options = {}) {
  const grouped = options.group === 'mode';
  const { dated, startMs, nowMs } = computeTimeRange(options);
  const projects = new Map(), assignments = new Map();
  let ordered = parentFirst(chats);
  if (grouped) {
    const owners = new Map(), roots = [];
    for (const chat of ordered) {
      const owner = owners.get(chat.parent || (!chat.title && chat.parents[0]));
      if (owner) {
        owners.set(chat.id, owner);
        for (const record of chat.records) owner.records.push(record);
        owner.children++;
      } else {
        const root = { ...chat, records: [...chat.records], children: 0 };
        roots.push(root);
        owners.set(chat.id, root);
      }
    }
    ordered = roots;
  }
  for (const chat of ordered) {
    let inherited;
    for (let i = 0; i < chat.parents.length; i++) {
      const p = assignments.get(chat.parents[i]);
      if (p && p !== 'unknown') { inherited = p; break; }
    }
    const project = chat.project || inherited || 'unknown';
    assignments.set(chat.id, project);
    projects.set(project, chat.projectName || projects.get(project) || (project === 'unknown' ? '未归属项目' : project));
  }
  const projectFilter = options.project || '';
  const model = requestedMode || '';
  const available = new Set();
  const seen = new Set(), speeds = new Map(), conversations = [], total = counters();
  const routes = new Map();
  let sharedRequests = 0, undatedRequests = 0;
  let transcriptChats = 0, unavailableChats = 0, staleChats = 0;

  for (const chat of ordered) {
    const chatInProject = !projectFilter || assignments.get(chat.id) === projectFilter;
    if (!chatInProject) {
      for (let i = 0; i < chat.records.length; i++) {
        const reqId = chat.records[i].requestId;
        if (reqId) seen.add(reqId);
      }
      continue;
    }
    if (chat.source === 'transcript') transcriptChats++;
    else if (chat.source === 'unavailable') unavailableChats++;
    if (chat.stale) staleChats++;

    const all = counters(), modes = new Map(), families = new Map();
    let shared = 0;
    for (let i = 0; i < chat.records.length; i++) {
      const row = chat.records[i];
      const reqId = row.requestId;
      const duplicate = Boolean(reqId && seen.has(reqId));
      if (reqId) seen.add(reqId);
      const rawMode = modeName(row);
      const route = grouped ? requestRoute(rawMode, row.responseModel) : null;
      const name = grouped ? route.mode : rawMode;
      if (dated && (row.at == null || row.at < startMs || row.at > nowMs)) {
        if (!duplicate && row.at == null && (!model || name === model)) undatedRequests++;
        continue;
      }
      available.add(name);
      if (duplicate) {
        if (!model || model === name) shared++;
        continue;
      }
      add(all, row);
      if (model && model !== name) continue;
      let speedBucket = speeds.get(name);
      if (!speedBucket) { speedBucket = counters(); speeds.set(name, speedBucket); }
      let modeBucket = modes.get(name);
      if (!modeBucket) { modeBucket = counters(); modes.set(name, modeBucket); }
      add(total, row);
      add(modeBucket, row);
      add(speedBucket, row);
      if (grouped) {
        addModelUsage(families, route, row);
        const key = name + '\0' + route.label;
        let bucket = routes.get(key);
        if (!bucket) {
          bucket = { mode: name, label: route.label, counts: counters(), raw: new Set() };
          routes.set(key, bucket);
        }
        add(bucket.counts, row);
        bucket.raw.add(rawMode);
      }
    }
    sharedRequests += shared;
    if (modes.size || shared || (!dated && !model)) {
      const full = metrics(all);
      conversations.push({
        id: chat.id,
        title: chat.title || '未命名对话',
        children: chat.children || 0,
        shared,
        ...(model ? metrics(modes.get(model) ?? counters()) : full),
        allModeTokens: full.totalTokens,
        ...(grouped ? { modelUsage: modelUsageRows(families) } : {}),
        byMode: [...modes].map(([name, counts]) => ({ name, ...metrics(counts) })),
      });
    }
  }
  const models = [...available].sort(grouped ? compareMode : undefined);
  conversations.sort((a, b) => (b.totalTokens ?? -1) - (a.totalTokens ?? -1) || a.id.localeCompare(b.id));
  const byModel = [...speeds]
    .map(([name, counts]) => ({ name, ...metrics(counts) }))
    .sort((a, b) => (b.tps ?? -1) - (a.tps ?? -1) || a.name.localeCompare(b.name));
  return {
    model,
    models,
    totals: metrics(total),
    byModel,
    conversations,
    sharedRequests,
    undatedRequests,
    projects: [...projects].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    project: projectFilter,
    speeds: [...routes.values()]
      .map(r => ({ mode: r.mode, label: r.label, raw: [...r.raw], ...metrics(r.counts) }))
      .sort((a, b) => compareMode(a.mode, b.mode) || a.label.localeCompare(b.label)),
    transcriptChats,
    unavailableChats,
    staleChats,
  };
}

function compileUsageView(orderedRaw, grouped) {
  let ordered = orderedRaw;
  if (grouped) {
    const owners = new Map(), roots = [];
    for (const chat of orderedRaw) {
      const owner = owners.get(chat.parent || (!chat.title && chat.parents[0]));
      if (owner) {
        owners.set(chat.id, owner);
        for (let i = 0; i < chat.records.length; i++) owner.records.push(chat.records[i]);
        owner.children++;
      } else {
        const root = { ...chat, records: chat.records.slice(), children: 0 };
        roots.push(root);
        owners.set(chat.id, root);
      }
    }
    ordered = roots;
  }

  const projectsMap = new Map(), assignments = new Map();
  for (const chat of ordered) {
    let inherited;
    for (let i = 0; i < chat.parents.length; i++) {
      const p = assignments.get(chat.parents[i]);
      if (p && p !== 'unknown') { inherited = p; break; }
    }
    const project = chat.project || inherited || 'unknown';
    assignments.set(chat.id, project);
    projectsMap.set(project, chat.projectName || projectsMap.get(project) || (project === 'unknown' ? '未归属项目' : project));
  }
  const projectList = [...projectsMap]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const modeNames = [];
  const modeIdByName = new Map();
  const getModeId = name => {
    let id = modeIdByName.get(name);
    if (id === undefined) {
      id = modeNames.length;
      modeNames.push(name);
      modeIdByName.set(name, id);
    }
    return id;
  };

  const familyNames = [];
  const familyIdByName = new Map();
  const getFamilyId = name => {
    let id = familyIdByName.get(name);
    if (id === undefined) {
      id = familyNames.length;
      familyNames.push(name);
      familyIdByName.set(name, id);
    }
    return id;
  };

  const speedSpecs = [];
  const speedIdByKey = new Map();
  const getSpeedId = (mode, label) => {
    const key = mode + '\0' + label;
    let id = speedIdByKey.get(key);
    if (id === undefined) {
      id = speedSpecs.length;
      speedSpecs.push({ mode, label });
      speedIdByKey.set(key, id);
    }
    return id;
  };

  const seen = new Set();
  const allRoots = [];
  const rootsByProject = new Map();
  const countsByProject = new Map();
  const totalScopeCounts = { transcriptChats: 0, unavailableChats: 0, staleChats: 0 };
  let globalMaxAt = -Infinity;

  for (const chat of ordered) {
    const project = assignments.get(chat.id);
    let projCounts = countsByProject.get(project);
    if (!projCounts) {
      projCounts = { transcriptChats: 0, unavailableChats: 0, staleChats: 0 };
      countsByProject.set(project, projCounts);
    }
    if (chat.source === 'transcript') { totalScopeCounts.transcriptChats++; projCounts.transcriptChats++; }
    else if (chat.source === 'unavailable') { totalScopeCounts.unavailableChats++; projCounts.unavailableChats++; }
    if (chat.stale) { totalScopeCounts.staleChats++; projCounts.staleChats++; }

    const n = chat.records.length;
    const atArr = new Float64Array(n);
    const flagsArr = new Uint8Array(n);
    const inArr = new Float64Array(n);
    const readArr = new Float64Array(n);
    const writeArr = new Float64Array(n);
    const outArr = new Float64Array(n);
    const streamArr = new Float64Array(n);
    const firstArr = new Float64Array(n);
    const modeIdArr = new Int32Array(n);
    const familyIdArr = grouped ? new Int32Array(n) : null;
    const speedIdArr = grouped ? new Int32Array(n) : null;
    const roleArr = grouped ? Array.from({ length: n }) : null;
    const rawModeArr = grouped ? Array.from({ length: n }) : null;
    const respModelArr = Array.from({ length: n });

    let minAt = Infinity, maxAt = -Infinity, hasUndated = false;

    for (let i = 0; i < n; i++) {
      const row = chat.records[i];
      const reqId = row.requestId;
      let flags = 0;
      if (reqId) {
        if (seen.has(reqId)) flags |= F_DUP;
        else seen.add(reqId);
      }
      if (row.at == null) {
        atArr[i] = NaN;
        hasUndated = true;
      } else {
        atArr[i] = row.at;
        if (row.at < minAt) minAt = row.at;
        if (row.at > maxAt) maxAt = row.at;
        if (row.at > globalMaxAt) globalMaxAt = row.at;
      }
      const inTok = row.inputTokens;
      const readTok = row.cacheReadTokens;
      const writeTok = row.cacheWriteTokens;
      const outTok = row.outputTokens;
      if (inTok != null) { flags |= F_IN; inArr[i] = inTok; }
      if (readTok != null) { flags |= F_READ; readArr[i] = readTok; }
      if (writeTok != null) { flags |= F_WRITE; writeArr[i] = writeTok; }
      if (outTok != null) { flags |= F_OUT; outArr[i] = outTok; }
      if (inTok != null && outTok != null) flags |= F_COMPLETE;
      if (outputRate(outTok, row.streamSeconds) != null) {
        flags |= F_TIMED;
        streamArr[i] = row.streamSeconds;
      }
      if (row.firstTokenSeconds > 0 || (row.firstTokenSeconds === 0 && outTok != null)) {
        flags |= F_FIRST;
        firstArr[i] = row.firstTokenSeconds;
      }
      flagsArr[i] = flags;
      respModelArr[i] = row.responseModel || null;

      const rawMode = modeName(row);
      if (grouped) {
        const route = requestRoute(rawMode, row.responseModel);
        modeIdArr[i] = getModeId(route.mode);
        familyIdArr[i] = getFamilyId(route.modelName);
        speedIdArr[i] = getSpeedId(route.mode, route.label);
        roleArr[i] = route.role;
        rawModeArr[i] = rawMode;
      } else {
        modeIdArr[i] = getModeId(rawMode);
      }
    }

    const compiled = {
      id: chat.id,
      title: chat.title || '未命名对话',
      children: chat.children || 0,
      len: n,
      minAt,
      maxAt,
      hasUndated,
      atArr,
      flagsArr,
      inArr,
      readArr,
      writeArr,
      outArr,
      streamArr,
      firstArr,
      modeIdArr,
      familyIdArr,
      speedIdArr,
      roleArr,
      rawModeArr,
      respModelArr,
    };
    allRoots.push(compiled);
    let projList = rootsByProject.get(project);
    if (!projList) { projList = []; rootsByProject.set(project, projList); }
    projList.push(compiled);
  }

  return {
    grouped,
    projectList,
    modeNames,
    modeIdByName,
    familyNames,
    speedSpecs,
    allRoots,
    rootsByProject,
    countsByProject,
    totalScopeCounts,
    globalMaxAt,
  };
}

export function buildUsageIndex(chats) {
  return {
    orderedRaw: parentFirst(chats),
    views: new Map(),
  };
}

function ensureUsageView(index, grouped) {
  let view = index.views.get(grouped);
  if (!view) {
    view = compileUsageView(index.orderedRaw, grouped);
    index.views.set(grouped, view);
  }
  return view;
}

export function queryUsageIndex(index, requestedMode, options = {}) {
  const grouped = options.group === 'mode';
  const view = ensureUsageView(index, grouped);

  const { dated, startMs, nowMs } = computeTimeRange(options);
  const projectFilter = options.project || '';
  const model = requestedMode || '';
  const filterModeId = model ? (view.modeIdByName.get(model) ?? -2) : -1;

  const scopeRoots = projectFilter ? (view.rootsByProject.get(projectFilter) || []) : view.allRoots;
  const scopeCounts = projectFilter
    ? (view.countsByProject.get(projectFilter) || { transcriptChats: 0, unavailableChats: 0, staleChats: 0 })
    : view.totalScopeCounts;

  const numModes = view.modeNames.length;
  const numSpeeds = view.speedSpecs.length;
  const availableFlags = new Uint8Array(numModes);
  const speedsArr = Array.from({ length: numModes });
  const routesArr = grouped ? Array.from({ length: numSpeeds }) : null;
  const total = counters();
  const conversations = [];
  let sharedRequests = 0, undatedRequests = 0;

  for (let r = 0; r < scopeRoots.length; r++) {
    const root = scopeRoots[r];
    if (dated && !root.hasUndated && (root.maxAt < startMs || root.minAt > nowMs)) continue;

    const n = root.len;
    const {
      atArr, flagsArr, inArr, readArr, writeArr, outArr, streamArr, firstArr,
      modeIdArr, familyIdArr, speedIdArr, roleArr, rawModeArr, respModelArr,
    } = root;

    const all = counters();
    let modeBuckets = null;
    let modeOrder = null;
    let familyBuckets = null;
    let familyOrder = null;
    let shared = 0;

    for (let i = 0; i < n; i++) {
      const flags = flagsArr[i];
      const duplicate = (flags & F_DUP) !== 0;
      const mId = modeIdArr[i];
      if (dated) {
        const at = atArr[i];
        if (Number.isNaN(at)) {
          if (!duplicate && (filterModeId === -1 || mId === filterModeId)) undatedRequests++;
          continue;
        }
        if (at < startMs || at > nowMs) continue;
      }
      availableFlags[mId] = 1;
      if (duplicate) {
        if (filterModeId === -1 || mId === filterModeId) shared++;
        continue;
      }
      const inTok = inArr[i];
      const readTok = readArr[i];
      const writeTok = writeArr[i];
      const outTok = outArr[i];
      const streamSec = streamArr[i];
      const firstSec = firstArr[i];
      const respModel = respModelArr[i];

      addIndexed(all, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);
      if (filterModeId !== -1 && mId !== filterModeId) continue;

      let speedBucket = speedsArr[mId];
      if (!speedBucket) { speedBucket = counters(); speedsArr[mId] = speedBucket; }
      if (!modeBuckets) { modeBuckets = new Map(); modeOrder = []; }
      let modeBucket = modeBuckets.get(mId);
      if (!modeBucket) { modeBucket = counters(); modeBuckets.set(mId, modeBucket); modeOrder.push(mId); }

      addIndexed(total, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);
      addIndexed(modeBucket, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);
      addIndexed(speedBucket, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);

      if (grouped) {
        const fId = familyIdArr[i];
        if (!familyBuckets) { familyBuckets = new Map(); familyOrder = []; }
        let fam = familyBuckets.get(fId);
        if (!fam) { fam = { counts: counters(), modes: new Map() }; familyBuckets.set(fId, fam); familyOrder.push(fId); }
        let famMode = fam.modes.get(mId);
        if (!famMode) { famMode = { counts: counters(), roles: new Set() }; fam.modes.set(mId, famMode); }
        addIndexed(fam.counts, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);
        addIndexed(famMode.counts, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);
        const role = roleArr[i];
        if (role) famMode.roles.add(role);

        const sId = speedIdArr[i];
        let routeBucket = routesArr[sId];
        if (!routeBucket) {
          const spec = view.speedSpecs[sId];
          routeBucket = { mode: spec.mode, label: spec.label, counts: counters(), raw: new Set() };
          routesArr[sId] = routeBucket;
        }
        addIndexed(routeBucket.counts, flags, inTok, readTok, writeTok, outTok, streamSec, firstSec, respModel);
        routeBucket.raw.add(rawModeArr[i]);
      }
    }

    sharedRequests += shared;
    const hasModes = modeOrder !== null && modeOrder.length > 0;
    if (hasModes || shared || (!dated && !model)) {
      const full = metrics(all);
      const selectedMetrics = model
        ? metrics((modeBuckets && filterModeId >= 0 ? modeBuckets.get(filterModeId) : null) ?? counters())
        : full;
      const byMode = modeOrder
        ? modeOrder.map(mId => ({ name: view.modeNames[mId], ...metrics(modeBuckets.get(mId)) }))
        : [];
      const conv = {
        id: root.id,
        title: root.title,
        children: root.children,
        shared,
        ...selectedMetrics,
        allModeTokens: full.totalTokens,
        ...(grouped ? {
          modelUsage: familyOrder
            ? familyOrder.map(fId => {
              const fam = familyBuckets.get(fId);
              return {
                name: view.familyNames[fId],
                ...metrics(fam.counts),
                modes: [...fam.modes]
                  .map(([mId, m]) => ({ name: view.modeNames[mId], roles: [...m.roles].sort(), ...metrics(m.counts) }))
                  .sort((a, b) => compareMode(a.name, b.name)),
              };
            })
            : [],
        } : {}),
        byMode,
      };
      conversations.push(conv);
    }
  }

  const models = [];
  for (let mId = 0; mId < numModes; mId++) {
    if (availableFlags[mId]) models.push(view.modeNames[mId]);
  }
  models.sort(grouped ? compareMode : undefined);

  conversations.sort((a, b) => (b.totalTokens ?? -1) - (a.totalTokens ?? -1) || a.id.localeCompare(b.id));

  const byModel = [];
  for (let mId = 0; mId < numModes; mId++) {
    const counts = speedsArr[mId];
    if (counts) byModel.push({ name: view.modeNames[mId], ...metrics(counts) });
  }
  byModel.sort((a, b) => (b.tps ?? -1) - (a.tps ?? -1) || a.name.localeCompare(b.name));

  const speeds = [];
  if (routesArr) {
    for (let sId = 0; sId < numSpeeds; sId++) {
      const r = routesArr[sId];
      if (r) speeds.push({ mode: r.mode, label: r.label, raw: [...r.raw], ...metrics(r.counts) });
    }
    speeds.sort((a, b) => compareMode(a.mode, b.mode) || a.label.localeCompare(b.label));
  }

  return {
    model,
    models,
    totals: metrics(total),
    byModel,
    conversations,
    sharedRequests,
    undatedRequests,
    projects: view.projectList,
    project: projectFilter,
    speeds,
    transcriptChats: scopeCounts.transcriptChats,
    unavailableChats: scopeCounts.unavailableChats,
    staleChats: scopeCounts.staleChats,
  };
}

async function runTasksWithWorkers(tasks, workerCount) {
  const results = Array.from({ length: tasks.length });
  let nextIdx = 0;
  let completed = 0;
  const workers = [];

  await new Promise(resolveAll => {
    let activeWorkers = 0;
    const finishIfDone = () => {
      if (completed >= tasks.length || activeWorkers === 0) resolveAll();
    };

    const runFallback = async idx => {
      try { results[idx] = await loadConversationTask(tasks[idx].payload); }
      catch {
        results[idx] = { records: [], genIdxs: null, parents: [], maxGenIdx: null, rowCount: 0, fullScan: true, minIdxRead: null, source: 'unavailable', retry: true };
      }
      completed++;
      finishIfDone();
    };

    for (let w = 0; w < workerCount; w++) {
      let worker;
      try {
        worker = new Worker(WORKER_URL, { execArgv: [] });
      } catch {
        continue;
      }
      worker.unref();
      workers.push(worker);
      activeWorkers++;
      let currentIdx = -1;

      const dispatch = () => {
        if (nextIdx >= tasks.length) {
          activeWorkers--;
          finishIfDone();
          return;
        }
        currentIdx = nextIdx++;
        worker.postMessage({ id: currentIdx, task: tasks[currentIdx].payload });
      };

      worker.on('message', msg => {
        const idx = msg.id;
        currentIdx = -1;
        if (msg.ok) {
          results[idx] = msg.result;
          completed++;
          dispatch();
          finishIfDone();
        } else {
          dispatch();
          runFallback(idx);
        }
      });

      const handleWorkerDown = () => {
        if (activeWorkers > 0) activeWorkers--;
        const failedIdx = currentIdx;
        currentIdx = -1;
        if (failedIdx >= 0 && results[failedIdx] === undefined) {
          runFallback(failedIdx);
        } else {
          finishIfDone();
        }
      };

      worker.on('error', handleWorkerDown);
      worker.on('exit', code => {
        if (code !== 0 && currentIdx >= 0) handleWorkerDown();
      });

      dispatch();
    }

    if (activeWorkers === 0) resolveAll();
  });

  await Promise.allSettled(workers.map(w => w.terminate()));

  // Run any tasks that remained unassigned if all workers exited prematurely
  for (let i = 0; i < tasks.length; i++) {
    if (results[i] === undefined) {
      results[i] = await loadConversationTask(tasks[i].payload);
    }
  }
  return results;
}

function mergeIncrementalResult(prev, fresh, entry) {
  if (fresh.fullScan || !prev || prev.source !== 'database' || !Array.isArray(prev.genIdxs) || fresh.minIdxRead == null) {
    return {
      records: fresh.records,
      genIdxs: fresh.genIdxs,
      parents: fresh.parents,
      maxGenIdx: fresh.maxGenIdx,
      rowCount: fresh.rowCount,
      source: fresh.source,
      retry: fresh.retry,
      deltaStartOrd: null,
    };
  }
  let cutOrd = prev.genIdxs.length;
  for (let i = 0; i < prev.genIdxs.length; i++) {
    if (prev.genIdxs[i] >= fresh.minIdxRead) { cutOrd = i; break; }
  }
  const mergedRecords = [...prev.records.slice(0, cutOrd), ...fresh.records];
  const mergedGenIdxs = [...prev.genIdxs.slice(0, cutOrd), ...fresh.genIdxs];
  if (!mergedRecords.length && entry.path && existsSync(entry.path)) {
    return null; // Signal caller to do full fallback load
  }
  return {
    records: mergedRecords,
    genIdxs: mergedGenIdxs,
    parents: fresh.parents,
    maxGenIdx: fresh.maxGenIdx,
    rowCount: fresh.rowCount,
    source: 'database',
    retry: fresh.retry,
    deltaStartOrd: cutOrd,
  };
}

export function createUsageOverview(dirs, options = {}) {
  const cache = new Map();
  const responseCache = new Map();
  const workerThreshold = options.workerThreshold ?? 8;
  const maxWorkersOption = options.maxWorkers ?? null;
  let diskCache = null;
  let diskLoaded = false;
  let loading = null;
  let dataRevision = 0;
  let lastCatalogStamp = null;
  let lastTitles = new Map();
  let lastChats = [];
  let usageIndex = null;
  let usageIndexRev = -1;
  let hasTransientEntries = false;

  async function ensureDiskCache() {
    if (diskLoaded) return;
    diskLoaded = true;
    diskCache = await UsageCache.open(dirs, options);
    if (diskCache) {
      const persisted = diskCache.loadAll();
      for (const [dbPath, item] of persisted) cache.set(dbPath, item);
    }
  }

  async function load() {
    await ensureDiskCache();
    // Skip deep brain/<id>/.system_generated/logs/ statSync on DB-backed conversations
    // whose cached records are already complete (no undated seq != null rows needing transcript).
    const skipTranscriptStats = new Map();
    for (const [dbPath, item] of cache) {
      if (item.source === 'database' && item.records.length > 0 && item.version.includes(':db:')) {
        skipTranscriptStats.set(dbPath, item.path);
      }
    }
    const entries = listConversations(dirs, skipTranscriptStats.size ? { skipTranscriptStats } : undefined);
    const catalogStamp = conversationCatalogStamp(dirs);
    const catalogChanged = catalogStamp !== lastCatalogStamp;
    const titles = catalogChanged ? await conversationCatalog(dirs) : lastTitles;
    lastCatalogStamp = catalogStamp;
    lastTitles = titles;

    const present = new Set();
    let removedCount = 0;
    for (let i = 0; i < entries.length; i++) present.add(entries[i].dbPath);
    for (const path of cache.keys()) {
      if (!present.has(path)) {
        cache.delete(path);
        removedCount++;
      }
    }
    if (removedCount && diskCache) diskCache.pruneMissing(present);

    const dirty = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const meta = conversationEntryMeta(entry);
      const prev = cache.get(entry.dbPath);
      const useDbVersion = Boolean(meta?.dbExists && prev?.source === 'database' && prev.records.length > 0 && prev.version.includes(':db:'));
      const version = useDbVersion ? meta.dbVersion : (meta ? meta.version : conversationVersion(entry));
      if (!prev || prev.version !== version || prev.path !== entry.path) {
        const canIncremental = Boolean(
          prev && prev.source === 'database' && prev.maxGenIdx != null &&
          prev.rowCount > 0 && Array.isArray(prev.genIdxs)
        );
        const sizeBytes = meta ? (meta.dbSize || meta.pathSize || 0) : 0;
        dirty.push({
          entry,
          meta,
          version,
          prev,
          sizeBytes,
          payload: {
            dbPath: entry.dbPath,
            path: entry.path,
            minIdx: canIncremental ? prev.maxGenIdx : null,
            expectedMinCount: canIncremental ? prev.rowCount : null,
          },
        });
      }
    }

    if (dataRevision > 0 && !dirty.length && !removedCount && !catalogChanged && !hasTransientEntries) {
      return lastChats;
    }

    let freshResults = [];
    if (dirty.length >= workerThreshold) {
      // LPT scheduling: dispatch largest conversation DBs first to minimize makespan.
      dirty.sort((a, b) => b.sizeBytes - a.sizeBytes);
      const defaultWorkers = Math.min(4, Math.max(2, availableParallelism() - 1));
      const workerCount = Math.min(dirty.length, maxWorkersOption ?? defaultWorkers);
      freshResults = await runTasksWithWorkers(dirty, workerCount);
    } else if (dirty.length > 0) {
      freshResults = Array.from({ length: dirty.length });
      for (let i = 0; i < dirty.length; i++) {
        await yieldToHost();
        freshResults[i] = await loadConversationTask(dirty[i].payload);
      }
    }

    const transientByDbPath = new Map();
    const toPersist = [];
    for (let i = 0; i < dirty.length; i++) {
      const { entry, meta, version, prev } = dirty[i];
      let fresh = freshResults[i];
      let merged = mergeIncrementalResult(prev, fresh, entry);
      if (merged === null) {
        fresh = await loadConversationTask({ dbPath: entry.dbPath, path: entry.path });
        merged = mergeIncrementalResult(null, fresh, entry);
      }
      if (merged.retry && prev?.source === 'database') {
        transientByDbPath.set(entry.dbPath, { ...prev, stale: true });
      } else if (merged.retry) {
        cache.delete(entry.dbPath);
        transientByDbPath.set(entry.dbPath, merged);
      } else {
        const needsTranscript = merged.source === 'database' && merged.records.some(r => r.at == null && r.seq != null);
        const storedVersion = merged.source === 'database' && merged.records.length > 0 && !needsTranscript && meta?.dbVersion
          ? meta.dbVersion
          : version;
        const stored = {
          id: entry.id,
          appData: entry.appData,
          path: entry.path,
          version: storedVersion,
          source: merged.source,
          maxGenIdx: merged.maxGenIdx,
          rowCount: merged.rowCount,
          parents: merged.parents,
          records: merged.records,
          genIdxs: merged.genIdxs,
          retry: false,
        };
        cache.set(entry.dbPath, stored);
        toPersist.push({
          dbPath: entry.dbPath,
          ...stored,
          deltaStartOrd: merged.deltaStartOrd,
        });
      }
    }

    if (toPersist.length && diskCache) diskCache.upsertBatch(toPersist);

    hasTransientEntries = transientByDbPath.size > 0;
    const chats = Array.from({ length: entries.length });
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const data = transientByDbPath.get(entry.dbPath) || cache.get(entry.dbPath);
      const titleInfo = titles.get(join(entry.appData, entry.id));
      chats[i] = titleInfo
        ? { ...data, id: entry.id, title: '', ...titleInfo }
        : { ...data, id: entry.id, title: '' };
    }

    lastChats = chats;
    dataRevision++;
    responseCache.clear();
    return chats;
  }

  async function overview(data = {}) {
    loading ??= load().finally(() => { loading = null; });
    const chats = await loading;
    if (usageIndexRev !== dataRevision) {
      usageIndex = buildUsageIndex(chats);
      usageIndexRev = dataRevision;
    }

    const requestedMode = data.mode ?? data.model ?? '';
    const group = data.group || '';
    const days = data.days ?? '';
    const project = data.project || '';
    const explicitNow = data.now ?? (typeof options.now === 'function' ? options.now() : options.now);
    const daysNum = Number(days);
    const isDated = daysNum === 1 || daysNum === 7 || daysNum === 30;
    const effectiveNow = explicitNow ?? Date.now();

    let nowKey = '';
    if (isDated) {
      if (explicitNow != null) {
        nowKey = String(explicitNow);
      } else {
        const view = ensureUsageView(usageIndex, group === 'mode');
        if (view.globalMaxAt > effectiveNow) {
          nowKey = String(effectiveNow);
        } else {
          const d = new Date(effectiveNow);
          nowKey = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        }
      }
    }

    const respKey = `${dataRevision}\0${group}\0${days}\0${project}\0${requestedMode}\0${nowKey}`;
    let cachedResp = responseCache.get(respKey);
    if (!cachedResp) {
      const result = queryUsageIndex(usageIndex, requestedMode, {
        group,
        project,
        days,
        now: effectiveNow,
      });
      const etag = createHash('sha256').update(JSON.stringify(result)).digest('hex').slice(0, 24);
      cachedResp = { result, etag };
      responseCache.set(respKey, cachedResp);
      while (responseCache.size > RESPONSE_CACHE_MAX) {
        responseCache.delete(responseCache.keys().next().value);
      }
    }
    return data.etag === cachedResp.etag
      ? { etag: cachedResp.etag, unchanged: true }
      : { ...cachedResp.result, etag: cachedResp.etag };
  }

  overview.dispose = () => {
    diskCache?.close();
    diskCache = null;
  };

  return overview;
}
