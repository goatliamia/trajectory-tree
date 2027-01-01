// Read-only evidence adapters. Numerical composition remains owned by the
// registered projections; surface placement remains owned by foldSurface.
import { createHash } from 'node:crypto';
const KEYS = ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'tool'];
const COMPOSITION_KEYS = ['contextPressure', 'contextBreakdown', 'contextTimeline'];
const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const clone = value => JSON.parse(JSON.stringify(value));
const text = message => (message?.content || []).filter(b => b.type === 'text').map(b => b.text || '').join('\n');
const excerpt = (value, limit = 560) => {
  const s = String(value || '');
  return { text: Buffer.from(s.slice(0, limit), 'utf16le').toString('utf16le'), omitted: Math.max(0, s.length - limit) };
};
const sourceOf = message => message?.source || {};
const messageOf = event => event.type === 'user/message' ? event.data : event.data?.message;
const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
const payloadHash = message => createHash('sha256').update(JSON.stringify(canonical({ role: message?.role, source: message?.source, content: message?.content }))).digest('hex');

function decodeSection(section, content) {
  if (!section || typeof section !== 'object') return { name: null, characters: 0, excerpt: excerpt('', 220) };
  if (typeof section.text === 'string') {
    return { name: section.name, characters: section.text.length, excerpt: excerpt(section.text, 220) };
  }
  const state = typeof section.state === 'string' ? section.state : null;
  const blockText = state === 'retired'
    ? ''
    : Number.isInteger(section.contentIndex) && typeof content?.[section.contentIndex]?.text === 'string'
      ? content[section.contentIndex].text
      : '';
  return {
    name: section.name,
    ...(state ? { state } : {}),
    ...(Number.isInteger(section.contentIndex) ? { contentIndex: section.contentIndex } : {}),
    ...(Array.isArray(section.noticeIndex) ? { noticeIndex: [...section.noticeIndex] } : {}),
    characters: blockText.length,
    excerpt: excerpt(blockText, 220),
  };
}

async function importDshPackage(specifier) {
  try { return await import(specifier); } catch {}
  try {
    const [{ createRequire }, { realpathSync }, { fileURLToPath, pathToFileURL }] = await Promise.all([
      import('node:module'), import('node:fs'), import('node:url'),
    ]);
    for (const getAnchor of [
      () => realpathSync(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-session/package.json'))),
      () => process.argv[1] && realpathSync(process.argv[1]),
    ]) {
      try {
        const base = getAnchor();
        if (!base) continue;
        return await import(pathToFileURL(createRequire(base).resolve(specifier)).href);
      } catch {}
    }
  } catch {}
  return null;
}

async function loadMessageProjections(ctx, provided) {
  if (Array.isArray(provided)) return provided;
  const live = ctx?.get?.('sessions')?.messageProjections;
  if (Array.isArray(live) && live.length) return live;
  const catalog = await importDshPackage('@deepseek-ai/dsh-session-format-catalog/message-projections');
  if (Array.isArray(catalog?.currentSessionMessageProjections)) return [...catalog.currentSessionMessageProjections];
  const offload = await importDshPackage('@deepseek-ai/dsh-compaction-image-offload/projection');
  return offload?.imageOffloadProjection ? [offload.imageOffloadProjection] : [];
}

export function evidenceCut(session, events, asOfSeq = events.at(-1)?.seq ?? -1) {
  if (!Number.isSafeInteger(asOfSeq) || asOfSeq < -1 || asOfSeq > (events.at(-1)?.seq ?? -1)) throw Error('Invalid evidence cut');
  if (events.some((event, i) => event.seq !== i)) throw Error('A complete contiguous session prefix is required for positional evidence');
  return { session, asOfSeq, eventCount: asOfSeq + 1 };
}

/** Preserve the official views at exactly the same cut; never scale source
 * estimates to make them equal provider usage. dsh-context is an optional,
 * separately attributed enrichment, not part of the official token meter. */
export function readCompositionEvidence({ cut, projections, sources = {} }) {
  if (projections.asOfSeq !== cut.asOfSeq) throw Error('Composition projection and evidence cut differ');
  const values = projections.values || {}, meta = projections.meta || {};
  const valid = key => !meta[key]?.error;
  const p = valid('contextPressure') ? (values.contextPressure || null) : null;
  const b = valid('contextBreakdown') ? (values.contextBreakdown || null) : null;
  const timeline = valid('contextTimeline') ? values.contextTimeline : null;
  const current = timeline?.current;
  const detailed = !timeline?.unsupported && timeline?.ok !== false && KEYS.every(k => numeric(current?.[k]));
  const basic = ['systemTokens', 'toolsTokens', 'messageTokens'].every(k => numeric(b?.[k]));
  const categories = detailed ? KEYS.map(key => ({ key, tokens: current[key] })) : [
    { key: 'system', tokens: b?.systemTokens }, { key: 'tools', tokens: b?.toolsTokens }, { key: 'messages', tokens: b?.messageTokens },
  ].filter(() => basic);
  const failedKeys = Object.entries(meta).filter(([, m]) => m?.error).map(([k]) => k);
  const projectionError = projections.error !== undefined
    ? String(projections.error?.message ?? projections.error)
    : failedKeys.length ? `Projection unit failed: ${failedKeys.join(', ')}` : undefined;
  return clone({ cut, available: categories.length > 0, categories,
    estimate: { total: categories.length ? categories.reduce((n, row) => n + row.tokens, 0) : null, detailed,
      source: detailed ? sources.contextTimeline || { name: 'dsh-context/contextTimeline' } : sources.contextBreakdown || { name: '@deepseek-ai/dsh-token-meter/contextBreakdown' },
      basis: 'source-estimate', raw: detailed ? current : b },
    occupancy: { reportedInputTokens: numeric(p?.pressureTokens) ? p.pressureTokens : null,
      projectedInputTokens: numeric(p?.projectedTokens) ? p.projectedTokens : null,
      contextWindow: numeric(p?.contextWindow) ? p.contextWindow : null,
      source: sources.contextPressure || { name: '@deepseek-ai/dsh-token-meter/contextPressure' },
      basis: 'Independent last reported usage, official projected input, and route capacity; not one atomic request observation.' },
    nodeCategories: detailed ? Object.fromEntries((timeline.nodes || []).filter(n => typeof n.cat === 'string').map(n => [n.seq, n.cat])) : {},
    nodeEstimates: detailed ? Object.fromEntries((timeline.nodes || []).filter(n => numeric(n.tokens)).map(n => [n.seq, n.tokens])) : {},
    coverage: { numericalAtSeq: cut.asOfSeq, detailed: detailed ? 'available' : 'unavailable',
      earliestTimelineTurn: timeline?.requests?.[0]?.turn ?? null,
      ...(projectionError ? { error: projectionError } : {}),
      limits: ['Source estimates are not billed usage or per-message attribution.', 'request/context counts metadata changes, not model requests.'] } });
}

/** Compact deterministic lineage; no model judgment, caller API inference,
 * token positioning or claim that submitted content was used by a model. */
export function buildInjectionIndex({ session, events, foldSurface, deriveEventMessage, projections = [], SurfaceManager, asOfSeq = events.at(-1)?.seq ?? -1, nodeCategories = {} }) {
  const cut = evidenceCut(session, events, asOfSeq);
  const useFold = typeof foldSurface === 'function' && typeof deriveEventMessage === 'function';
  if (!useFold && typeof SurfaceManager !== 'function') throw Error('Official foldSurface/deriveEventMessage or SurfaceManager is required');
  const scoped = events.slice(0, asOfSeq + 1);
  const folded = useFold ? foldSurface(scoped, projections) : null;
  const prefix = [], surface = useFold ? null : new SurfaceManager(prefix), queues = { 'next-step': [], 'next-turn': [] };
  const records = [], claims = new Map(), bySeq = new Map(), shadowed = new Map();
  if (folded) {
    for (const rep of folded.replacements ?? []) {
      for (const s of rep.shadowedSeqs ?? []) if (!shadowed.has(s)) shadowed.set(s, rep.seq);
    }
  }
  let turn = null, step = null;
  const describe = message => {
    const source = sourceOf(message), body = text(message);
    return { messageId: message?.id || null, producer: source.kind || null, form: source.form || null,
      noticeSummary: source.form === 'notice' && typeof source.summary === 'string' ? excerpt(source.summary, 120) : null,
      role: message?.role || 'user', payloadHash: payloadHash(message), blockTypes: [...new Set((message?.content || []).map(b => b.type))],
      toolChanges: (message?.content || []).filter(b => ['tool-addition', 'tool-removal'].includes(b.type)).map(b => ({ type: b.type, toolName: b.toolName })),
      characters: (message?.content || []).reduce((sum, b) => sum + (typeof b.text === 'string' ? b.text.length : 0), 0),
      excerpt: excerpt(body),
      sections: (source.form === 'snapshot' || source.kind === 'system-prompt' || message?.role === 'system') && Array.isArray(source.sections)
        ? source.sections.map(s => decodeSection(s, message?.content)) : [],
      instructionChanges: Array.isArray(source.changes) ? source.changes.map(c => ({ action: c.action, path: c.path, scope: c.scope })) : [] };
  };
  for (const event of scoped) {
    const d = event.data || {}, replacement = event.surfaceOp && typeof event.surfaceOp === 'object';
    const before = surface && replacement ? [...surface.nodes] : null;
    prefix.push(event);
    if (surface && replacement) {
      const after = new Set(surface.nodes);
      for (const seq of before) if (!after.has(seq)) shadowed.set(seq, event.seq);
    }
    if (event.type === 'turn/start') { turn = d.turn; step = null; }
    if (event.type === 'step/start') { turn = d.turn; step = d.step; }
    if (event.type === 'agent/inbox/spliced') {
      const queue = queues[d.target];
      if (!queue || !Number.isSafeInteger(d.start) || d.start < 0 || d.start > queue.length || !Array.isArray(d.inserted)
        || !Number.isSafeInteger(d.removedCount ?? 0) || (d.removedCount ?? 0) < 0 || d.start + (d.removedCount ?? 0) > queue.length) throw Error('Invalid durable inbox splice at seq ' + event.seq);
      const added = d.inserted.map((message, i) => {
        const record = { id: 'queue:' + event.seq + ':' + i, ...describe(message),
          queued: { seq: event.seq, target: d.target, time: event.time, outcome: 'pending', exitSeq: null },
          admitted: null, replacement: null, callerApi: null, evidence: [event.seq], presence: 'pending' };
        records.push(record); return record;
      });
      for (const record of queue.splice(d.start, d.removedCount || 0, ...added)) {
        record.queued.exitSeq = event.seq; record.evidence.push(event.seq);
        record.queued.outcome = d.outcome === 'canceled' ? 'canceled' : 'removed-for-claim';
        record.presence = d.outcome === 'canceled' ? 'canceled' : 'claimed-uncommitted';
        if (d.outcome !== 'canceled' && record.messageId) {
          if (!claims.has(record.messageId)) claims.set(record.messageId, []);
          claims.get(record.messageId).push(record);
        }
      }
    }
    const tracked = ['system/message', 'developer/message', 'user/message'].includes(event.type)
      || replacement && event.type === 'tool/result';
    if (!tracked) continue;
    const message = messageOf(event);
    if (!message) continue;
    const own = describe(message), candidates = own.messageId ? (claims.get(own.messageId) || []).filter(r => !r.admitted) : [];
    const claimed = candidates.length === 1 ? candidates[0] : null;
    let record = claimed;
    if (!record) {
      record = { id: 'surface:' + event.seq, ...own, queued: null, admitted: null, callerApi: null, evidence: [] };
      records.push(record);
    } else {
      record.queuedProducer = record.producer;
      record.queuedPayloadHash = record.payloadHash;
      record.payloadChangedOnAdmission = record.payloadHash !== own.payloadHash;
      Object.assign(record, own);
    }
    record.admitted = { seq: event.seq, turn: d.turn ?? turn, step: d.step ?? step, time: event.time,
      operation: event.surfaceOp === 'append' ? 'append' : replacement ? 'replace' : 'unknown' };
    record.queueCorrelation = candidates.length === 1 ? 'unique-claimed-message-id' : candidates.length > 1 ? 'ambiguous-message-id' : 'no-claimed-message-id';
    record.declarationHeader = event.type === 'developer/message' && Number.isSafeInteger(d.headerSeq)
      ? { seq: d.headerSeq, resolved: d.headerSeq < event.seq && prefix[d.headerSeq]?.type === 'request/header' } : null;
    record.replacement = replacement ? { startSeq: event.surfaceOp.startSeq, endSeq: event.surfaceOp.endSeq,
      sourceEventSeqs: event.sourceEventSeqs || [], meteringSeq: ['compaction/summary', 'compaction/prune'].includes(prefix.at(-2)?.type) ? prefix.at(-2).seq : null } : null;
    if (record.declarationHeader?.resolved) record.evidence.push(record.declarationHeader.seq);
    record.evidence.push(event.seq); record.presence = 'committed'; bySeq.set(event.seq, record);
  }
  const nodes = folded ? folded.nodes : surface.nodes, nodeSet = new Set(nodes), slots = [];
  for (const seq of nodes) {
    const event = prefix[seq];
    const message = folded ? deriveEventMessage(event, folded.projectedMessages) : surface.deriveEventMessage(event);
    if (!message) continue;
    const source = sourceOf(message), record = bySeq.get(seq);
    slots.push({ seq, ordinal: slots.length, role: message.role, producer: source.kind || null, form: source.form || null,
      turn: record?.admitted?.turn ?? event.data?.turn ?? null, step: record?.admitted?.step ?? event.data?.step ?? null,
      category: nodeCategories[seq] || (message.role === 'system' ? 'system' : message.role === 'assistant' ? 'assistant' : message.role === 'tool' ? 'tool' : source.kind === 'user' ? 'user' : 'inject'),
      categoryBasis: nodeCategories[seq] ? 'registered-projection' : 'role-source-display-only',
      recordId: record?.id || null, excerpt: excerpt(text(message), 95) });
  }
  const position = new Map(slots.map(s => [s.seq, s.ordinal]));
  for (const record of records) if (record.admitted) {
    const seq = record.admitted.seq;
    record.ordinal = position.get(seq) ?? null;
    record.shadowedAt = shadowed.get(seq) ?? null;
    record.presence = position.has(seq) ? 'retained' : nodeSet.has(seq) ? 'empty-surface-node' : 'shadowed';
  }
  const latestSnapshot = new Map();
  for (const record of records) if (record.admitted && record.form === 'snapshot') latestSnapshot.set(record.producer, record.admitted.seq);
  for (const record of records) record.laterSnapshotSeq = record.form === 'snapshot' && latestSnapshot.get(record.producer) > record.admitted?.seq ? latestSnapshot.get(record.producer) : null;
  const summary = { records: records.length, admitted: records.filter(r => r.admitted).length,
    queued: records.filter(r => r.queued).length, canceled: records.filter(r => r.presence === 'canceled').length,
    pending: records.filter(r => r.presence === 'pending').length, claimedUncommitted: records.filter(r => r.presence === 'claimed-uncommitted').length,
    retained: records.filter(r => r.presence === 'retained').length, shadowed: records.filter(r => r.presence === 'shadowed').length,
    logicalMessages: slots.length };
  return clone({ cut, summary, records, slots,
    coverage: { source: useFold ? 'durable-events + official foldSurface' : 'durable-events + official SurfaceManager', positions: 'logical-message-order',
      callerApi: 'not-recorded', modelAttention: 'not-observable', providerTokenOffsets: 'not-provided',
      limits: ['No queue match does not prove that content was lost.', 'A retained older snapshot may be superseded semantically.', 'Message identity alone does not prove unchanged payload.', 'Fallback role/source colors do not constitute numerical category attribution.'] } });
}

export function readInjectionEvidence(index, { producer, presence, offset = 0, limit = 30 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw Error('Invalid evidence page');
  const rows = index.records.filter(r => (!producer || r.producer === producer) && (!presence || r.presence === presence));
  return clone({ cut: index.cut, summary: index.summary, coverage: index.coverage, total: rows.length,
    items: rows.slice(offset, offset + limit), nextOffset: offset + limit < rows.length ? offset + limit : null });
}

/** A production caller can use this against the existing host service. It
 * retains one observation only for this read and never writes checkpoints. */
export async function observeContextEvidence(ctx, session, { asOfSeq, signal, foldSurface, deriveEventMessage, projections, SurfaceManager, sources, parts = ['composition', 'injections'] } = {}) {
  if (!Array.isArray(parts) || !parts.length || parts.some(p => !['composition', 'injections'].includes(p))) throw Error('Unknown evidence part');
  const query = ctx.get('sessionQuery'), registry = ctx.get('sessionProjections');
  if (!query?.observeSession) throw Error('sessionQuery.observeSession is required');
  const observed = await query.observeSession(session, { projectionMode: 'none', ...(signal ? { signal } : {}) });
  try {
    signal?.throwIfAborted();
    if (observed.header?.id && observed.header.id !== session) throw Error('Observed session identity differs');
    const events = observed.events || [], cut = evidenceCut(session, events, asOfSeq ?? observed.cursor ?? events.at(-1)?.seq ?? -1);
    let projection = observed.projections?.asOfSeq === cut.asOfSeq ? observed.projections : null;
    if (parts.includes('composition') && !projection && registry) {
      const live = ctx.get('sessions')?.get?.(session);
      const subject = observed.data ?? live;
      if (subject && typeof registry.getProjections === 'function') {
        try {
          const snapshot = registry.getProjections(subject, COMPOSITION_KEYS);
          if (snapshot?.asOfSeq === cut.asOfSeq) {
            const meta = snapshot.meta || {};
            const failedKeys = COMPOSITION_KEYS.filter(key => meta[key]?.error);
            const values = Object.fromEntries(
              COMPOSITION_KEYS.filter(key => !meta[key]?.error && snapshot.values?.[key] !== undefined).map(key => [key, snapshot.values[key]])
            );
            const error = snapshot.error !== undefined
              ? String(snapshot.error?.message ?? snapshot.error)
              : failedKeys.length ? `Projection unit failed: ${failedKeys.join(', ')}` : undefined;
            projection = {
              asOfSeq: snapshot.asOfSeq,
              values,
              ...(snapshot.meta ? { meta: snapshot.meta } : {}),
              ...(error ? { error } : {}),
            };
          }
        } catch (error) {
          if (signal?.aborted) throw error;
          projection = { asOfSeq: cut.asOfSeq, values: {}, error: String(error?.message ?? error) };
        }
      } else if (typeof registry.restore === 'function' && observed.header) {
        let checkpoint = {}, result;
        const deadline = performance.now() + 8000;
        try {
          for (let i = 0; i <= cut.asOfSeq; i += 1000) {
            signal?.throwIfAborted(); if (performance.now() > deadline) throw Error('Projection restore time budget exceeded');
            const batch = events.slice(i, Math.min(i + 1000, cut.asOfSeq + 1));
            result = registry.restore(checkpoint, batch, batch[0].seq, observed.header, observed.inheritedEventCount || 0);
            checkpoint = result.checkpoint; await new Promise(resolve => setImmediate(resolve));
          }
          projection = result?.snapshot || { asOfSeq: cut.asOfSeq, values: {} };
        } catch (error) {
          if (signal?.aborted) throw error;
          projection = { asOfSeq: cut.asOfSeq, values: {}, error: String(error.message) };
        }
      }
    }
    projection ||= { asOfSeq: cut.asOfSeq, values: {} };
    const composition = parts.includes('composition') ? readCompositionEvidence({ cut, projections: projection, sources }) : null;
    let injections = null;
    if (parts.includes('injections')) {
      let resolvedFold = foldSurface, resolvedDerive = deriveEventMessage, resolvedProjections = projections;
      if ((typeof resolvedFold !== 'function' || typeof resolvedDerive !== 'function') && typeof SurfaceManager !== 'function') {
        const [sessionMod, storeMod] = await Promise.all([
          importDshPackage('@deepseek-ai/dsh-session'),
          importDshPackage('@deepseek-ai/dsh-session-store'),
        ]);
        resolvedFold = storeMod?.foldSurface;
        resolvedDerive = sessionMod?.deriveEventMessage;
      }
      if (typeof resolvedFold === 'function' && typeof resolvedDerive === 'function') {
        resolvedProjections = await loadMessageProjections(ctx, resolvedProjections);
      }
      injections = buildInjectionIndex({
        session, events, foldSurface: resolvedFold, deriveEventMessage: resolvedDerive,
        projections: resolvedProjections, SurfaceManager, asOfSeq: cut.asOfSeq, nodeCategories: composition?.nodeCategories,
      });
    }
    return { cut, composition, injections };
  } finally {
    const dispose = observed[Symbol.dispose] || observed.dispose;
    if (typeof dispose === 'function') dispose.call(observed);
  }
}
