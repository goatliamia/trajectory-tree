import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { recordedPreset, projectPresetContext } from '../../analyzers/preset-context.mjs';
import { scanContributions, associateSource } from '../../analyzers/preset-source-inventory.mjs';
const require=createRequire(import.meta.url),sdk=createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const {parse}=sdk('acorn');

test('preset follows recorded selection before the first response, not the creation header',()=>{
  const events=[{seq:1,type:'agent-preset/selected',data:{agentPreset:'ptc'}},{seq:20,type:'agent-preset/selected',data:{agentPreset:'standard'}}];
  assert.equal(recordedPreset({agentPreset:'cordis'},events,10),'ptc');
  assert.equal(recordedPreset({},[],10),'unrecorded');
});

test('PTC start and result count once; failed Skill loads are not successful loads',()=>{
  const events=[],append=(type,data)=>events.push({seq:events.length,time:events.length,type,data});
  append('request/header',{header:{tools:[{name:'read'},{name:'skill'},{name:'run_code'}]}});
  append('user/message',{role:'user',source:{kind:'skill-catalog',entries:[{name:'alpha'},{name:'beta'}]}});
  append('assistant/message',{turn:1,step:1,message:{role:'assistant',content:[]}});
  append('tool/call',{callId:'load',name:'skill',arguments:{name:'beta'}});
  append('tool/result',{message:{role:'tool',toolCallId:'load',isError:true,content:[]}});
  append('tool/call',{callId:'read',name:'read',arguments:{file_path:'/skills/alpha/SKILL.md'}});
  append('tool/result',{message:{role:'tool',toolCallId:'read',content:[{type:'text',text:'Body'}]}});
  append('tool/ptc-dispatch-start',{rootCallId:'code',subCallId:'nested',name:'read'});
  append('tool/ptc-dispatch',{rootCallId:'code',subCallId:'nested',name:'read',result:{}});
  const runtime={deriveEventMessage:event=>event.data.message??event.data};
  const {session}=projectPresetContext({id:'example',agentPreset:'ptc',delegationDepth:1},events,runtime);
  assert.equal(session.requests,1);
  assert.equal(session.tools.find(row=>row.name==='read').calls,2);
  assert.equal(session.tools.find(row=>row.name==='read').requests,1);
  assert.equal(session.skills.find(row=>row.name==='alpha').loads,1);
  assert.equal(session.skills.find(row=>row.name==='beta').loads,0);
  assert.equal(session.initial.available,false,'child histories are not new-session baselines');
});

test('source extraction does not execute plugin code or guess dynamic registrations',()=>{
  const code='throw Error("must not run"); ctx.tools.register(defineTool({name:"read",description:"Read one file"})); ctx.tools.register(buildDefinition()); ctx.systemPrompt.context({name:"project:context",text:"Exact contextual facts that are long enough to match."});';
  const result=scanContributions(code,{package:'example',file:'example.js',version:'1'},parse);
  assert.equal(result.parsed,true);assert.deepEqual(result.rows.map(row=>[row.kind,row.name]),[['tool','read'],['context','project:context']]);
});

test('generic plugin source is never attributed to every plugin producer',()=>{
  const inventory={contributions:[{kind:'producer',name:'plugin',package:'unrelated'},{kind:'context',name:'sandbox:policy',package:'sandbox'}]};
  const result=associateSource({producer:'plugin',recordedPlugin:'actual-publisher',sections:[]},inventory);
  assert.deepEqual(result.candidates,[]);assert.equal(result.recordedPublisher,'actual-publisher');
  const scoped=associateSource({producer:'plugin',sections:[{name:'sandbox:policy'}]},inventory);
  assert.deepEqual(scoped.candidates.map(row=>row.package),['sandbox']);
});

test('description match narrows current source candidates without claiming historical ownership',()=>{
  const inventory={contributions:[{kind:'tool',name:'read',description:'old',package:'a'},{kind:'tool',name:'read',description:'current',package:'b'}]};
  const result=associateSource({kind:'tool',name:'read',description:'current'},inventory);
  assert.deepEqual(result.candidates.map(row=>row.package),['b']);assert.equal(result.historicalOwnerConfirmed,false);
});

test('DSH 0.4 system/message contentIndex sections and image/offload projections fold without crashing',async()=>{
  const [sessionMod,storeMod,meterMod,catalogMod,llmMod]=await Promise.all([
    import('@deepseek-ai/dsh-session'),
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-token-meter/estimate'),
    import('@deepseek-ai/dsh-session-format-catalog/message-projections'),
    import('@deepseek-ai/dsh-llm'),
  ]);
  const events=[];
  const append=(type,data,surfaceOp)=>events.push({seq:events.length,time:1000+events.length,type,data,...(surfaceOp?{surfaceOp}:{})});
  append('system/message',{turn:1,step:1,message:{
    id:'sys-1',role:'system',
    source:{kind:'system-prompt',reset:true,sections:[
      {name:'core:base',state:'active',order:0,contentIndex:0},
      {name:'legacy:retired',state:'retired',noticeIndex:[1]},
    ]},
    content:[{type:'text',text:'Follow strict workspace rules.'},{type:'text',text:'Retired section notice.'}],
  }},'append');
  append('user/message',llmMod.createUserMessage({
    source:{kind:'runtime-context'},
    content:[{type:'text',text:'Screenshot context'},{type:'image',data:'AAAA',mimeType:'image/png'}],
  }),'append');
  append('image/offload',{targets:[{seq:1,imageIndexes:[0]}]});
  append('request/header',{turn:1,step:1,header:{config:{provider:'deepseek',model:'deepseek-v4-pro'},tools:[{name:'read',description:'Read a file',parameters:{type:'object',properties:{}}}]}});
  append('assistant/message',{turn:1,step:1,message:llmMod.createAssistantMessage({source:{kind:'model',provider:'deepseek',model:'deepseek-v4-pro'},content:[{type:'text',text:'ok'}]})},'append');

  const runtime={
    deriveEventMessage:sessionMod.deriveEventMessage,
    foldSurface:storeMod.foldSurface,
    projections:catalogMod.currentSessionMessageProjections,
    estimateMessage:meterMod.estimateMessage,
    estimateContent:meterMod.estimateContent,
    estimateToolsTokens:meterMod.estimateToolsTokens,
  };
  const projected=projectPresetContext({id:'v4-sys',agentPreset:'standard'},events,runtime);
  assert.equal(projected.session.initial.available,true,projected.session.initial.reason);
  const sysItem=projected.session.initial.items.find(item=>item.category==='system');
  assert.ok(sysItem);
  assert.equal(sysItem.sections.length,2);
  assert.equal(sysItem.sections[0].name,'core:base');
  assert.equal(sysItem.sections[0].text,'Follow strict workspace rules.');
  assert.ok(sysItem.sections[0].tokens>0);
  assert.equal(sysItem.sections[1].name,'legacy:retired');
  assert.equal(sysItem.sections[1].text,'');
  assert.equal(sysItem.sections[1].tokens,0);
});

test('seedEnd prefers inherited fork seed and ignores untagged restore seeds',()=>{
  const makeEvents=seeds=>{
    const events=[];
    const add=(type,data)=>events.push({seq:events.length,time:events.length,type,data});
    add('assistant/message',{turn:1,step:1,message:{role:'assistant',content:[]}});
    for(const seed of seeds){
      add('session/end-seed',seed);
      add('assistant/message',{turn:2,step:1,message:{role:'assistant',content:[]}});
    }
    return events;
  };
  const runtime={deriveEventMessage:e=>e.data.message??e.data};
  // Forked session (inherited: true) later resumed (untagged {}): counts both post-fork responses (2), not only post-resume (1).
  const forkedResumed=makeEvents([{inherited:true},{}]);
  assert.equal(projectPresetContext({id:'fork-resumed',isSeeded:true,delegationDepth:1},forkedResumed,runtime).session.requests,2);
  // Non-seeded session later resumed (untagged {}): counts both pre-resume and post-resume responses (2).
  const plainResumed=makeEvents([{}]);
  assert.equal(projectPresetContext({id:'plain-resumed',isSeeded:false,delegationDepth:1},plainResumed,runtime).session.requests,2);
  // Legacy seeded session without inherited flag still skips pre-seed work and does not re-cut at later restore seed.
  const legacySeeded=makeEvents([{},{}]);
  assert.equal(projectPresetContext({id:'legacy-seeded',isSeeded:true,delegationDepth:1},legacySeeded,runtime).session.requests,2);
});
