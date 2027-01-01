import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EvalWorkspaceService} from '../../../plugin/analysis-view/lib/eval/workspace-service.mjs';
import {summarizeCurrentPreset} from '../../../analyzers/preset-statistics.mjs';
import {buildSkillManagement} from '../../../analyzers/preset-skill-management.mjs';
import {skillWindow,renderSkills} from '../../../view/workspace/skill-manager.js';

test('both forms of launcher overlay prevent edits to the underlying profile',async()=>{
  const url=new URL('http://localhost/analysis-view/workspace/api/management/preview');
  for(const profile of [{overlays:[{id:'example',disabled:true}]},{overlayPaths:['example.yaml']}]){
    const workspace={profile,manager:()=>assert.fail('management must stop before creating an editor')};
    let status;
    await EvalWorkspaceService.prototype.handle.call(workspace,{}, {writeHead:code=>{status=code;},end(){}},url,{});
    assert.equal(status,409);
  }
});

test('published Eval browser modules include every relative dependency',async()=>{
  const root=new URL('../../../plugin/analysis-view/lib/eval/workspace/ui/',import.meta.url),seen=new Set();
  async function visit(url){
    assert.ok(url.href.startsWith(root.href),'browser imports stay in the published UI');
    if(seen.has(url.href))return;seen.add(url.href);
    const source=await readFile(url,'utf8');
    for(const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*|\bimport\(\s*)['"](\.[^'"]+)['"]/g))await visit(new URL(match[1],url));
  }
  await visit(new URL('app.js',root));
});

test('history batches refresh Skill charts and freshness without rebuilding configuration analyses',async t=>{
  const root=await mkdtemp(join(tmpdir(),'trajectory-workspace-'));
  const anchor=join(root,'runtime.json');await writeFile(anchor,'{"version":"fixture"}');
  const now=Date.now(),firstRead=now-2000,modifiedAt=now-1000;
  const preset=id=>{
    const p={id,skills:[{name:'guide',description:'Review configuration',body:'Fixture instructions.',modifiedAt,bodyTokens:4,catalogTokens:2}],
      disabledSkills:[],tools:[],system:[],instructions:[],injections:[]};
    p.statistics=summarizeCurrentPreset(p,null,{estimate:text=>text.length});
    p.skillManagement=buildSkillManagement(p,{capturedAt:now-10000});return p;
  };
  const configuration={presets:[preset('standard'),preset('ptc')],workspace:{path:root},coverage:{}};
  const entry=(id,mode,time)=>({id,project:0,turns:[{no:1,at:time}],presetUsage:{id,preset:mode,createdAt:firstRead-100,lastAt:time,title:id,
    skills:[{name:'guide',loads:1,catalogs:1,loadSeq:8,loadEvents:[{seq:8,time,kind:'skill'}]}],tools:[]}});
  let rows=[entry('first','standard',firstRead),entry('other','ptc',now)],collects=0;
  let resume,firstBatch;const gate=new Promise(resolve=>{resume=resolve;}),published=new Promise(resolve=>{firstBatch=resolve;});
  const overview={scope:()=>({sessions:rows.map(row=>({id:row.id,cwd:root}))}),async *stream(){
    yield {type:'start',projects:[{id:'work'}],latest:now,models:[],categories:[]};
    for(const [index,session]of rows.entries()){
      yield {type:'session',session,done:index+1,unread:0,models:[]};
      if(index===0){firstBatch();await gate;}
    }
    yield {type:'complete',models:[],unread:0};
  }};
  const profile={home:root,dir:root,cwd:root,installAnchor:anchor};
  const ctx={get:key=>key==='workspaceRegistry'?{list:()=>[{id:'work',path:root}]}:undefined};
  const service=new EvalWorkspaceService(ctx,overview,{profile,cacheRoot:join(root,'cache'),collect:async()=>{collects++;return structuredClone(configuration);}});
  t.after(async()=>{resume();service.dispose();await rm(root,{recursive:true,force:true});});
  const before=await service.current('work');assert.equal(skillWindow(before.presets[0]).events.length,0);
  const loading=service.startHistory();await published;
  const partial=await service.current('work'),p=partial.presets[0];
  assert.equal(p.statistics.skills.count,1);
  assert.equal(skillWindow(p).events.length,1,'the visible chart must follow the history batch');
  assert.equal(p.skills[0].freshness.lastLoadedAt,firstRead);
  assert.equal(p.skills[0].freshness.modifiedAfterLastRead,true);
  assert.equal(p.skillManagement.capturedAt,now-10000,'static description checks retain their own capture');
  assert.match(renderSkills(p,partial,{}),/1 次读取/);
  assert.equal(partial.presets[1].skillManagement.events.length,0,'other presets wait for their own records');
  resume();await loading;
  const complete=await service.current('work');assert.equal(complete.presets[1].skillManagement.events.length,1);
  assert.deepEqual(service.configs.get('work').value.presets[0].skillManagement.events,[],'history does not contaminate the cached configuration');
  assert.equal(collects,1);
  rows=[];await service.startHistory({refresh:true});
  const cleared=await service.current('work');
  assert.equal(cleared.presets[0].statistics.skills.count,0);
  assert.deepEqual(cleared.presets[0].skillManagement.events,[]);
  assert.equal(cleared.presets[0].skills[0].freshness.lastLoadedAt,null);
});

test('global configuration is collected once while usage still spans all workspaces',async t=>{
  const root=await mkdtemp(join(tmpdir(),'trajectory-global-')),anchor=join(root,'runtime.json');await writeFile(anchor,'{"version":"fixture"}');
  const now=Date.now(),seen=[],workspaces=[{id:'one',path:join(root,'one')},{id:'two',path:join(root,'two')}];
  const collect=async options=>{
    seen.push(options);const p={id:'custom',configurationScope:options.configurationScope??'workspace',skills:[],disabledSkills:[],tools:[],system:[],instructions:[],injections:[]};
    p.statistics=summarizeCurrentPreset(p,null,{estimate:text=>text.length});p.skillManagement=buildSkillManagement(p);
    return {presets:[p],workspace:{path:options.cwd},coverage:{}};
  };
  const service=new EvalWorkspaceService({get:key=>key==='workspaceRegistry'?{list:()=>workspaces}:undefined},{},{profile:{home:root,dir:root,installAnchor:anchor},collect});
  t.after(async()=>{service.dispose();assert.ok(root.startsWith(join(tmpdir(),'trajectory-global-')));await rm(root,{recursive:true,force:true});});
  service.data={projects:workspaces,sessions:workspaces.map((w,project)=>({id:w.id,project,turns:[{no:1,at:now}],presetUsage:{id:w.id,preset:'custom',lastAt:now,tools:[],skills:[]}}))};
  const global=await service.current('all');assert.equal(seen.length,1);assert.equal(seen[0].configurationScope,'global');
  assert.equal(global.presets[0].configurationScope,'global');assert.equal(global.presets[0].statistics.usage.sessions,2);
  const selected=await service.current('one');assert.equal(selected.presets[0].configurationScope,'workspace');assert.equal(selected.presets[0].statistics.usage.sessions,1);
  workspaces.length=0;assert.equal(service.workspace('all').scope,'all','global configuration does not require a registered project');
});

test('overview page emits single base href without duplicating workspace prefix',()=>{
  const html=EvalWorkspaceService.prototype.page.call({});
  assert.match(html,/<head><base href="\/analysis-view\/workspace\/">/);
  assert.doesNotMatch(html,/\/analysis-view\/workspace\/analysis-view\/workspace\//);
});

test('workspace service resolves DSH 0.4 defaultEnvironmentId directories without Workspace.path',()=>{
  const registry={
    environments:{mainDirectory:id=>({env1:'/tmp/proj-one',env2:'/tmp/proj-two'})[id]},
    list:()=>[
      {id:'w1',defaultEnvironmentId:'env1',title:''},
      {id:'w2',defaultEnvironmentId:'env2',title:'Custom Two'},
      {id:'w3',defaultEnvironmentId:'missing',title:''},
    ],
  };
  const service=new EvalWorkspaceService({get:key=>key==='workspaceRegistry'?registry:undefined},{});
  try{
    assert.deepEqual(service.workspaces(),[
      {id:'w1',name:'proj-one',path:'/tmp/proj-one'},
      {id:'w2',name:'Custom Two',path:'/tmp/proj-two'},
      {id:'w3',name:'w3',path:''},
    ]);
  }finally{service.dispose();}
});
