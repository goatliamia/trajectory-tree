import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCurrentContext, buildRequestContext } from '../../../plugin/trajectory-tools/lib/request-context.js';
import { CurrentContextService } from '../../../plugin/analysis-view/lib/current-context-service.js';
import { buildTracePayload } from '../../../plugin/analysis-view/lib/trace/trace-build.js';
import { traceActors, skillEvents } from '../../../plugin/analysis-view/lib/trace/trace-context.js';
import { readRuntimeEvidence } from '../../../plugin/analysis-view/lib/trace/eval-evidence.js';

test('current items follow the native replacement/projection and existing category totals', () => {
  const message = (role, source, units, body) => ({ role, source, units, content: [{ type: 'text', text: body }] });
  const tools = [{ name: 'read', schema: {} }, { name: 'skill', schema: {} }];
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'request/header', data: { header: { tools } } },
    { type: 'system/message', surfaceOp: 'append', data: { message: message('system', {}, 3, 'old') } },
    { type: 'user/message', surfaceOp: 'append', data: { message: message('user', { kind: 'user' }, 5, 'question') } },
    { type: 'tool/call', data: { callId: 'skill-1', name: 'skill' } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: message('tool', { kind: 'tool', callId: 'skill-1' }, 7, 'skill body') } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'request/header', data: { header: { tools } } },
    { type: 'system/message', surfaceOp: { startSeq: 2, endSeq: 2 }, data: { turn: 1, message: message('system', {}, 11, 'new') } },
  ].map((row, seq) => ({ ...row, seq, time: seq }));
  const projected = message('user', { kind: 'user' }, 2, 'projected question');
  const meter = { canonicalHeader: value => value, estimateToolsTokens: () => 13, estimateMessage: value => value.units,
    deriveEventMessage: (event, projections) => projections?.get(event.seq) ?? event.data.message,
    foldSurface: (_events, projections) => { for (const p of projections) p.project(events[8], {}); return { nodes: [8, 3, 5], replacements: [{ seq: 8, shadowedSeqs: [2] }], projectedMessages: new Map([[3, projected]]) }; } };
  const projections = [{ type: 'projection', project: () => new Map([[3, projected]]) }];
  const current = buildCurrentContext(events, meter, projections);
  assert.deepEqual(current.totals, buildRequestContext(events, meter, projections).current);
  assert.equal(current.items.some(row => row.id === 'message-2'), false);
  assert.equal(current.items.find(row => row.id === 'message-5').category, 'skill');
  assert.equal(current.bodies.get('message-3'), 'projected question');
  assert.equal(current.items.find(row => row.id === 'tool-read').turn, 1, 'unchanged headers preserve original entry turn');
  assert.equal(current.items.find(row => row.id === 'message-8').turn, 2, 'replacement enters in the current turn, not the copied origin turn');
  assert.equal(current.items.some(row => 'body' in row), false, 'full text never rides on sidebar updates');
});

test('sidebar metadata/body cache is revision-bound, bounded and expires', async () => {
  let revision = 'r1', now = 0, reads = 0, disposed = 0;
  const persistence = { stat: async () => ({ revision }) };
  const service = new CurrentContextService({ get: key => key === 'sessionPersistence' ? persistence : undefined }, {
    observe: async () => ({ events: [], revision }), dispose: () => disposed++, queue: { run: task => task() }, now: () => now,
    read: async () => { reads++; return { items: [{ id: 'm', tokens: 1 }], bodies: new Map([['m', 'body']]), cut: 1, totals: { total: 1 } }; },
  });
  try {
    const first = await service.snapshot('a'); assert.equal((await service.snapshot('a')).version, first.version); assert.equal(reads, 1);
    revision = 'r2'; const second = await service.snapshot('a'); assert.notEqual(second.version, first.version);
    assert.equal(service.body('a', first.version, 'm'), null); assert.equal(service.body('a', second.version, 'm').text, 'body');
    await service.snapshot('b'); const third = await service.snapshot('c'); assert.equal(service.entries.size, 2); assert.equal(service.body('a', second.version, 'm'), null);
    now = 90001; assert.equal(service.body('c', third.version, 'm'), null); service.expire(); assert.equal(service.entries.size, 0);
    const recovered = await service.readBody('c', third.version, 'm');
    assert.equal(recovered.text, 'body');
    assert.equal(disposed, reads);
  } finally { service.dispose(); }
});

test('queued requests share a revision and a failed or disposed read releases its observation', async () => {
  let tail=Promise.resolve(),reads=0,disposed=0,fail=false;
  const persistence={stat:async()=>({revision:'same'})};
  const service=new CurrentContextService({get:key=>key==='sessionPersistence'?persistence:undefined},{
    observe:async()=>({events:[],revision:'same'}),dispose:()=>disposed++,queue:{run(task){const next=tail.then(task);tail=next.catch(()=>{});return next;}},
    read:async()=>{reads++;if(fail)throw Error('projection failed');return {items:[],bodies:new Map(),cut:1,totals:{total:0}};},
  });
  try{
    const responses=await Promise.all(Array.from({length:4},()=>service.snapshot('same')));
    assert.equal(reads,1,'a queued duplicate must reuse the completed snapshot');
    assert.ok(responses.every(value=>value.version===responses[0].version));
    fail=true;await assert.rejects(service.snapshot('failure'),/projection failed/);
    assert.equal(disposed,2,'both success and failure release their native observations');
    const controller=new AbortController();controller.abort();
    await assert.rejects(service.snapshot('same',controller.signal),{name:'AbortError'});
  }finally{service.dispose();}
});

test('an in-flight read cannot publish after disposal',async()=>{
  let release,entered,disposed=0;
  const reading=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  const service=new CurrentContextService({get:()=>undefined},{observe:async()=>({events:[]}),dispose:()=>disposed++,queue:{run:task=>task()},
    read:async()=>{entered();await hold;return {items:[],bodies:new Map(),cut:1,totals:{total:0}};}});
  const pending=service.snapshot('race');await reading;service.dispose();release();
  await assert.rejects(pending,{name:'AbortError'});assert.equal(service.entries.size,0);assert.equal(disposed,1);
});

test('traceActors matches v3/v4 subagent, subagent_fork, subagent_oar launches and preserves pre-resume catalogs', async () => {
  const events = [];
  const push = (type, data, surfaceOp) => events.push({ seq: events.length, time: 1000 + events.length * 10, type, data, ...(surfaceOp ? { surfaceOp } : {}) });
  // Inherited parent catalog before fork seed must be dropped
  push('subagent/catalog', { childId: 'parent-old', name: 'old-worker' });
  push('session/end-seed', { inherited: true });
  // Own turn 1 before resume: subagent (by meta.name), subagent_fork (by text), subagent_oar (by meta.name), legacy v0-v2 (by childId)
  push('turn/start', { turn: 1 });
  push('step/start', { turn: 1, step: 1 });
  push('tool/call', { turn: 1, step: 1, callId: 'c1', name: 'subagent', arguments: '{}' });
  push('subagent/catalog', { childId: 'child-1', name: 'researcher' });
  push('tool/result', { turn: 1, step: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'started subagent researcher' }] }, meta: { kind: 'activation', name: 'researcher' } });
  push('tool/call', { turn: 1, step: 1, callId: 'c2', name: 'subagent_fork', arguments: '{}' });
  push('subagent/catalog', { childId: 'child-2', name: 'forker' });
  push('tool/result', { turn: 1, step: 1, message: { toolCallId: 'c2', content: [{ type: 'text', text: 'started subagent forker' }] } });
  push('step/end', { turn: 1, step: 1 });
  push('turn/end', { turn: 1, reason: { kind: 'completed' } });
  // Untagged restore seed (DSH 0.4 resume) must NOT drop child-1 or child-2!
  push('session/end-seed', {});
  push('turn/start', { turn: 2 });
  push('step/start', { turn: 2, step: 1 });
  push('tool/call', { turn: 2, step: 1, callId: 'c3', name: 'subagent_oar', arguments: '{}' });
  push('subagent/catalog', { childId: 'child-3', name: 'oar-runner' });
  push('tool/result', { turn: 2, step: 1, message: { toolCallId: 'c3', content: [{ type: 'text', text: 'started subagent oar-runner' }] }, meta: { kind: 'activation', name: 'oar-runner' } });
  push('tool/call', { turn: 2, step: 1, callId: 'c4', name: 'subagent', arguments: '{}' });
  push('subagent/catalog', { childId: 'legacy-child-4' });
  push('tool/result', { turn: 2, step: 1, message: { toolCallId: 'c4', content: [{ type: 'text', text: 'spawned legacy-child-4' }] } });
  push('step/end', { turn: 2, step: 1 });
  push('turn/end', { turn: 2, reason: { kind: 'completed' } });

  const payload = buildTracePayload(events, 'main');
  const actors = await traceActors(events, payload, [], async () => []);
  assert.deepEqual(actors.agentBranches.map(b => b.id), ['child-1', 'child-2', 'child-3', 'legacy-child-4']);
  assert.equal(actors.agentBranches[0].turn, 1);
  assert.equal(actors.agentBranches[0].seq, events.find(e => e.data?.callId === 'c1').seq);
  assert.equal(actors.agentBranches[1].turn, 1);
  assert.equal(actors.agentBranches[1].seq, events.find(e => e.data?.callId === 'c2').seq);
  assert.equal(actors.agentBranches[2].turn, 2);
  assert.equal(actors.agentBranches[2].seq, events.find(e => e.data?.callId === 'c3').seq);
  assert.equal(actors.agentBranches[3].turn, 2);
  assert.equal(actors.agentBranches[3].seq, events.find(e => e.data?.callId === 'c4').seq);
});

test('traceActors skill replay and eval-evidence readRuntimeEvidence fold image/offload and prefer getProjections', async () => {
  const llm = await import('@deepseek-ai/dsh-llm');
  const events = [];
  const push = (type, data, surfaceOp) => events.push({ seq: events.length, time: 2000 + events.length * 10, type, data, ...(surfaceOp ? { surfaceOp } : {}) });
  push('turn/start', { turn: 1 });
  push('step/start', { turn: 1, step: 1 });
  push('request/header', { turn: 1, step: 1, header: { config: { provider: 'deepseek', model: 'deepseek-v4-pro' }, tools: [{ name: 'skill', description: 'load skill', parameters: { type: 'object', properties: {} } }] } });
  push('user/message', llm.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'img' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }), 'append');
  push('tool/call', { turn: 1, step: 1, callId: 'sk1', name: 'skill', arguments: '{"name":"demo"}' });
  const skillResultSeq = events.length;
  push('tool/result', { turn: 1, step: 1, message: llm.createToolResultMessage({ callId: 'sk1', content: [{ type: 'text', text: '<skill_content name="demo"><skill_instructions>Follow demo rules.</skill_instructions></skill_content>' }], isError: false }) }, 'append');
  push('image/offload', { targets: [{ seq: 3, imageIndexes: [0] }] });
  push('assistant/message', { turn: 1, step: 1, message: llm.createAssistantMessage({ source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-pro' }, content: [{ type: 'text', text: 'done' }] }) }, 'append');
  push('step/end', { turn: 1, step: 1 });
  push('turn/end', { turn: 1, reason: { kind: 'completed' } });

  const payload = buildTracePayload(events, 'skill-session');
  const skills = skillEvents(events, payload.sessions[0]);
  const actors = await traceActors(events, payload, skills, async () => []);
  assert.ok(actors.skillAnalysis, 'skillAnalysis succeeds when image/offload is present');
  assert.equal(actors.skillAnalysis.records.length, 1);
  assert.equal(actors.skillAnalysis.records[0].intervals[0].fromSeq, skillResultSeq);

  const dataHandle = { readonly: true };
  let getProjCalled = 0;
  const ctx = {
    get(name) {
      if (name === 'sessionProjections') {
        return {
          getProjections(subject, keys) {
            getProjCalled++;
            assert.equal(subject, dataHandle);
            assert.deepEqual(keys, ['contextPressure']);
            return { asOfSeq: events.at(-1).seq, values: { contextPressure: { pressureTokens: 500, contextWindow: 128000 } }, meta: { contextPressure: { seq: events.at(-1).seq, error: false } } };
          },
        };
      }
      return undefined;
    },
  };
  const evidence = await readRuntimeEvidence(ctx, { sessionId: 'skill-session', payload, data: dataHandle }, events, new AbortController().signal);
  assert.equal(getProjCalled, 1);
  assert.equal(evidence.projections.source, 'sessionProjections.getProjections');
  assert.equal(evidence.projections.values.contextPressure.pressureTokens, 500);
  assert.ok(evidence.retainedSkills instanceof Set);
  assert.equal(evidence.retainedSkills.has(skillResultSeq), true, 'readRetainedSkills folds image/offload cleanly and retains skill node');

  // When snapshot.error is set, readProjections rejects the stopped projection cleanly
  const errorCtx = {
    get(name) {
      if (name === 'sessionProjections') {
        return {
          getProjections() {
            return { asOfSeq: events.at(-1).seq, values: { contextPressure: { pressureTokens: 999 } }, meta: { contextPressure: { seq: 1, error: true } }, error: new Error('stopped') };
          },
        };
      }
      return undefined;
    },
  };
  const degraded = await readRuntimeEvidence(errorCtx, { sessionId: 'skill-session', payload, data: dataHandle }, events, new AbortController().signal);
  assert.equal(degraded.projections, null, 'stopped contextPressure snapshot is not returned');
});
