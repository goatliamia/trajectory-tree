// DSH's durable pre-assistant surface is the input anchor. Price the retained
// messages and the effective tool header without using a Context plugin view.
export const requestContextKeys = ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'tool'];
export const requestContextSource = 'DSH recorded surface and token-meter estimate';
export const requestContextBasis = 'Estimated retained messages immediately before each recorded assistant response. Tools use the latest request header. Reported input is separate.';

const count = value => Number.isSafeInteger(value) && value >= 0;
const replacement = event => event.surfaceOp && typeof event.surfaceOp === 'object';
const skillSources = new Set(['skill-catalog', 'skill-invocation']);
let sdk, defaultProjections;

async function importDshPackage(specifier) {
  try { return await import(specifier); } catch {}
  try {
    const [{ createRequire }, { realpathSync }, { fileURLToPath, pathToFileURL }] = await Promise.all([
      import('node:module'), import('node:fs'), import('node:url'),
    ]);
    const anchors = [
      () => realpathSync(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-session/package.json'))),
      () => process.argv[1] && realpathSync(process.argv[1]),
    ];
    for (const getAnchor of anchors) {
      try {
        const base = getAnchor();
        if (!base) continue;
        return await import(pathToFileURL(createRequire(base).resolve(specifier)).href);
      } catch {}
    }
  } catch {}
  return null;
}

function loadSdk() {
  return sdk ??= Promise.all([
    importDshPackage('@deepseek-ai/dsh-session'),
    importDshPackage('@deepseek-ai/dsh-session-store'),
    importDshPackage('@deepseek-ai/dsh-token-meter/estimate'),
  ]).then(([session, store, meter]) => {
    const canonicalHeader = store?.canonicalHeader ?? session?.canonicalHeader;
    const foldSurface = store?.foldSurface;
    const deriveEventMessage = session?.deriveEventMessage;
    if (typeof canonicalHeader !== 'function' || typeof foldSurface !== 'function' || typeof deriveEventMessage !== 'function' || !meter) return null;
    return {
      canonicalHeader, foldSurface, deriveEventMessage,
      estimateMessage: meter.estimateMessage,
      estimateToolsTokens: meter.estimateToolsTokens,
    };
  }, () => null);
}

function loadDefaultProjections() {
  return defaultProjections ??= Promise.resolve().then(async () => {
    const catalog = await importDshPackage('@deepseek-ai/dsh-session-format-catalog/message-projections');
    if (Array.isArray(catalog?.currentSessionMessageProjections)) return [...catalog.currentSessionMessageProjections];
    const offload = await importDshPackage('@deepseek-ai/dsh-compaction-image-offload/projection');
    return offload?.imageOffloadProjection ? [offload.imageOffloadProjection] : [];
  }, () => []);
}

async function resolveProjections(events, projections) {
  const base = Array.isArray(projections) ? projections : [];
  if (base.length > 0 && (!events.some(row => row.type === 'image/offload') || base.some(row => row.type === 'image/offload'))) {
    return base;
  }
  const defaults = await loadDefaultProjections();
  if (!base.length) return defaults;
  const types = new Set(base.map(row => row.type));
  return [...base, ...defaults.filter(row => !types.has(row.type))];
}

const numeric = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;

export function requestUsageEvidence(usage) {
  const input = numeric(usage?.inputTokens) ? usage.inputTokens : null;
  const read = numeric(usage?.cacheReadTokens) ? usage.cacheReadTokens : null;
  const write = numeric(usage?.cacheWriteTokens) ? usage.cacheWriteTokens : null;
  const output = numeric(usage?.outputTokens) ? usage.outputTokens : null;
  const aggregate = numeric(usage?.totalTokens) && output !== null && usage.totalTokens >= output ? usage.totalTokens - output : null;
  const full = input !== null && read !== null && write !== null ? input + read + write : null;
  const knownInput = [input, read, write].filter(n => n !== null).reduce((a, b) => a + b, 0);
  const inconsistent = aggregate !== null && (full !== null ? aggregate !== full : knownInput > aggregate);
  const prompt = inconsistent ? null : aggregate ?? full;
  return { uncachedInputTokens: input, cacheReadTokens: read, cacheWriteTokens: write, outputTokens: output,
    promptTokens: prompt, cacheRate: prompt > 0 && read !== null && read <= prompt ? read / prompt : null,
    available: usage != null, consistent: !inconsistent,
    denominator: inconsistent ? 'inconsistent' : aggregate !== null ? 'reported-total-minus-output' : full !== null ? 'disjoint-input-buckets' : 'unavailable',
    raw: usage || null };
}

function messageCategory(message, tools) {
  const source = message.source;
  if (message.role === 'system') return 'system';
  if (skillSources.has(source?.kind)) return 'skill';
  if (message.role === 'assistant') return 'assistant';
  if (message.role === 'tool') {
    const call = source?.callId ?? message.toolCallId;
    return tools.get(call) === 'skill' && !message.isError ? 'skill' : 'tool';
  }
  return source?.kind === 'user' ? 'user' : 'inject';
}

export function buildRequestContext(events, meter, registeredProjections = []) {
  const requests = [], tools = new Map(), active = new Map(), projectedAt = new Map();
  const buckets = Object.fromEntries(requestContextKeys.map(key => [key, 0]));
  let headerSeq = null, route, pressureTokens, contextWindow;
  const canEstimate = Boolean(meter && events.every((event, index) => event.seq === index));
  // Price each message version at the event that changed it, using the same
  // projection definitions the host uses for its current request surface.
  const projections = registeredProjections.map(projection => ({ type: projection.type, project(event, context) {
    const updates = projection.project(event, context);
    projectedAt.set(event.seq, updates);
    return updates;
  } }));
  const folded = canEstimate ? meter.foldSurface(events, projections) : null;
  const shadowed = new Map((folded?.replacements ?? []).map(row => [row.seq, row.shadowedSeqs]));
  const totals = () => ({ ...buckets, total: requestContextKeys.reduce((sum, key) => sum + buckets[key], 0) });
  const setMessage = (seq, message) => {
    const prior = active.get(seq);
    if (prior) buckets[prior.key] -= prior.tokens;
    const next = message ? { key: messageCategory(message, tools), tokens: meter.estimateMessage(message) } : null;
    if (next) buckets[next.key] += next.tokens;
    active.set(seq, next);
  };

  for (const event of events) {
    const data = event.data ?? {};
    if (event.type === 'request/header' && data.header) {
      headerSeq = event.seq;
      if (canEstimate) buckets.tools = meter.estimateToolsTokens(meter.canonicalHeader(data.header));
    } else if (event.type === 'tool/call' && data.callId != null) {
      tools.set(data.callId, data.name);
    } else if (event.type === 'request/context') {
      if (data.model || data.provider) route = { model: data.model, provider: data.provider, reasoningEffort: data.reasoningEffort };
      contextWindow = count(data.contextWindow) && data.contextWindow > 0 ? data.contextWindow : undefined;
    } else if (event.type === 'model/selection' && (data.model || data.provider)) {
      route = { model: data.model, provider: data.provider, reasoningEffort: data.reasoningEffort };
    }

    if (event.type === 'assistant/message' && !replacement(event) && count(data.turn) && count(data.step)) {
      const evidence = requestUsageEvidence(data.usage), input = evidence.promptTokens;
      if (input !== null) pressureTokens = input;
      const estimated = canEstimate && headerSeq !== null && event.surfaceOp === 'append';
      requests.push({ seq: event.seq, turn: data.turn, step: data.step, time: event.time,
        headerSeq, reportedInput: input,
        provider: typeof data.message?.source?.provider === 'string' ? data.message.source.provider : null,
        model: typeof data.message?.source?.model === 'string' ? data.message.source.model : null,
        usage: { uncachedInputTokens: evidence.uncachedInputTokens, cacheReadTokens: evidence.cacheReadTokens,
          cacheWriteTokens: evidence.cacheWriteTokens, outputTokens: evidence.outputTokens, promptTokens: evidence.promptTokens,
          cacheRate: evidence.cacheRate, available: evidence.available, consistent: evidence.consistent, denominator: evidence.denominator },
        ...(estimated ? totals() : { total: null }) });
    }
    if (!canEstimate) continue;
    for (const [seq, message] of projectedAt.get(event.seq) ?? []) {
      if (active.has(seq)) setMessage(seq, message);
    }
    if (event.surfaceOp !== 'append' && !replacement(event)) continue;
    for (const seq of shadowed.get(event.seq) ?? []) {
      const prior = active.get(seq);
      if (prior) buckets[prior.key] -= prior.tokens;
      active.delete(seq);
    }
    setMessage(event.seq, meter.deriveEventMessage(event));
  }

  const pressure = pressureTokens === undefined && contextWindow === undefined ? null : { pressureTokens, contextWindow };
  return { requests, route, pressure, current: canEstimate && headerSeq !== null ? totals() : null };
}

export async function readRequestContext(events, signal, projections = []) {
  const meter = await loadSdk();
  if (meter) projections = await resolveProjections(events, projections);
  signal?.throwIfAborted();
  try { return buildRequestContext(events, meter, projections); }
  catch { return buildRequestContext(events, null); }
}

// Current retained items use precisely the same surface and category rules as
// the request series. No historical/shadowed message or live token delta enters
// this view. Full bodies stay on the host; the sidebar receives metadata only.
export function buildCurrentContext(events, meter, projections = []) {
  if (!meter || !events.every((event, index) => event.seq === index)) return null;
  const folded = meter.foldSurface(events, projections), calls = new Map(), turns = new Map(), headers = new Map();
  let turn = 0, header, headerSeq = null, contextWindow = null;
  for (const event of events) {
    const data = event.data ?? {};
    if (event.type === 'turn/start' && count(data.turn)) turn = data.turn;
    // A replacement enters now even when it carries the old message's turn.
    turns.set(event.seq, replacement(event) ? turn : count(data.turn) ? data.turn : turn);
    if (event.type === 'tool/call') calls.set(data.callId, data.name);
    if (event.type === 'request/context') contextWindow = count(data.contextWindow) && data.contextWindow > 0 ? data.contextWindow : null;
    if (event.type !== 'request/header' || !data.header) continue;
    header = meter.canonicalHeader(data.header); headerSeq = event.seq;
    const next = new Map();
    for (const tool of header.tools ?? []) {
      const body = JSON.stringify(tool, null, 2), previous = headers.get(tool.name);
      next.set(tool.name, previous?.body === body ? previous : { body, seq: event.seq, turn, name: tool.name });
    }
    headers.clear(); for (const [key, value] of next) headers.set(key, value);
  }
  const items = [], bodies = new Map(), totals = Object.fromEntries(requestContextKeys.map(key => [key, 0]));
  const add = item => {
    const body = item.body; delete item.body;
    items.push({ ...item, preview: body.slice(0, 240), characters: body.length }); bodies.set(item.id, body);
    totals[item.category] += item.tokens;
  };
  const text = message => (message.content ?? []).map(block => {
    if (typeof block.text === 'string') return block.text;
    if (typeof block.thinking === 'string') return block.thinking;
    return JSON.stringify(block);
  }).join('\n');
  for (const seq of folded.nodes) {
    const event = events[seq], message = meter.deriveEventMessage(event, folded.projectedMessages);
    if (!message) continue;
    const category = messageCategory(message, calls), body = text(message);
    const source = message.source;
    const callName = calls.get(source?.callId ?? message.toolCallId);
    const firstLine = body.split('\n', 8).map(line => line.trim()).find(Boolean);
    const name = callName ?? source?.name ?? (['assistant', 'user'].includes(category) ? firstLine?.slice(0, 56) : null) ?? source?.kind ?? message.role;
    add({ id: 'message-' + seq, seq, turn: turns.get(seq) ?? 0, category,
      name: String(name), tokens: meter.estimateMessage(message), body });
  }
  const toolTokens = meter.estimateToolsTokens(header), definitions = [...headers.values()];
  const sizes = definitions.map(row => row.body.length), size = sizes.reduce((a, b) => a + b, 0);
  let allocated = 0, cumulative = 0;
  definitions.forEach((row, index) => {
    cumulative += sizes[index];
    const next = size ? Math.round(cumulative / size * toolTokens) : 0;
    add({ ...row, id: 'tool-' + row.name, category: 'tools', tokens: next - allocated }); allocated = next;
  });
  totals.total = requestContextKeys.reduce((sum, key) => sum + totals[key], 0);
  items.sort((a, b) => a.turn - b.turn || a.seq - b.seq || a.id.localeCompare(b.id));
  return { items, bodies, totals, contextWindow, headerSeq, cut: events.at(-1)?.seq ?? null };
}

export async function readCurrentContext(events, signal, projections = []) {
  const meter = await loadSdk();
  if (meter) projections = await resolveProjections(events, projections);
  signal?.throwIfAborted();
  return buildCurrentContext(events, meter, projections);
}

export function buildRecordedModelTiming(events, { assistantStreamFirstTokenTime, isTokenDelta } = {}) {
  const turns = new Map(), steps = new Map();
  const span = (start, end) => count(start) && count(end) && end >= start ? end - start : null;
  for (const event of events) {
    const { turn, step, stream, chunk } = event.data ?? {};
    const key = turn + ':' + step;
    if (event.type === 'step/start' && count(turn) && count(step)) {
      steps.set(key, { turn, step, start: event.time, first: undefined, response: undefined });
      continue;
    }
    const state = steps.get(key);
    if (!state || replacement(event)) continue;
    if (event.type === 'assistant/live-chunk' && chunk && isTokenDelta?.(chunk)) state.first ??= event.time;
    if (event.type === 'assistant/attempt' || event.type === 'assistant/message') {
      if (Array.isArray(stream)) state.first ??= assistantStreamFirstTokenTime?.(stream);
      if (event.type === 'assistant/message') state.response ??= event.time;
    }
  }
  for (const { turn, step, start, first, response } of steps.values()) {
    if (!turns.has(turn)) turns.set(turn, { turn, steps: [] });
    turns.get(turn).steps.push({ step, ttft: span(start, first), model: span(start, response), decode: span(first, response) });
  }
  return [...turns.values()];
}

export async function readRecordedModelTiming(events, signal) {
  const helpers = await import('@deepseek-ai/dsh-llm').catch(() => undefined);
  signal?.throwIfAborted();
  return buildRecordedModelTiming(events, helpers);
}
