import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {collectCurrentPreset,collectCurrentWorkspaces} from '../../analyzers/dsh-current-preset.mjs';

test('all-workspace history uses cwd-free configuration and native global Skill winners',async()=>{
  const local=createRequire(import.meta.url);let anchor;
  try{anchor=local.resolve('@deepseek-ai/dsh-config-editor/package.json');}
  catch{anchor=createRequire(local.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/dsh-config-editor/package.json');}
  const sdk=createRequire(anchor),yaml=sdk('yaml');
  await mkdir('.dsh/configuration-tests',{recursive:true});
  const root=await mkdtemp(resolve('.dsh/configuration-tests/scope-')),home=join(root,'home'),profileRoot=join(home,'profiles','web'),project=join(root,'project'),agents=join(root,'agents');
  const bundle=join(profileRoot,'node_modules','fixture-bundle'),explicitRoot=join(project,'explicit-skills');
  for(const path of [bundle,join(project,'.git'),agents])await mkdir(path,{recursive:true});
  await writeFile(join(profileRoot,'package.json'),JSON.stringify({name:'scope-fixture',dsh:{profile:{bundles:['fixture-bundle']}}}));
  await writeFile(join(bundle,'package.json'),JSON.stringify({name:'fixture-bundle',version:'1.0.0',type:'module',main:'index.js',dsh:{bundle:{patch:'cordis.patch.yml'}}}));
  await writeFile(join(bundle,'index.js'),"throw Error('configuration collection must not activate plugins');\nexport function apply(ctx){ctx.tools.register({name:'scope_tool',description:'A static fixture.',parameters:{}});}");
  await writeFile(join(bundle,'cordis.patch.yml'),yaml.stringify([{insert:[{id:'preset-custom',name:'@deepseek-ai/dsh-agent-preset',config:{id:'custom',plugins:[
    {id:'instructions',name:'@deepseek-ai/dsh-agent-instructions',config:{agentsHome:agents}},
    {id:'skills',name:'@deepseek-ai/dsh-skill-filesystem',config:{agentsHome:agents,customSkillDirs:[explicitRoot]}},
    {id:'tools',name:'fixture-bundle'},
  ]}}]}]));
  await writeFile(join(home,'AGENTS.md'),'Shared global instructions.');await writeFile(join(project,'AGENTS.md'),'Project-specific instructions.');
  async function skill(dir,name,body){await mkdir(dir,{recursive:true});await writeFile(join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: ${body}\n---\n\n${body}\n`);}
  await skill(join(home,'skills','shared'),'shared','Global shared guidance');
  await skill(join(project,'.dsh','skills','shared'),'shared','Project override');
  await skill(join(project,'.agents','skills','project-only'),'project-only','Project-only guidance');
  await skill(join(explicitRoot,'explicit'),'explicit','Explicit preset guidance');
  const options={home,profileRoot,anchor},workspaces=[{id:'missing',path:join(root,'not-created')},{id:'project',path:project}];
  const global=await collectCurrentWorkspaces({...options,workspaces}),selected=await collectCurrentPreset({...options,cwd:project});
  const common=global.presets[0],scoped=selected.presets[0];
  assert.equal(global.workspace.id,'all');assert.equal(common.configurationScope,'global');assert.equal(global.workspaces.length,2);
  assert.deepEqual(common.instructions.map(row=>row.path),[join(home,'AGENTS.md')]);
  assert.deepEqual(new Set(common.skills.map(row=>row.name)),new Set(['shared','explicit']));
  assert.match(common.skills.find(row=>row.name==='shared').body,/Global shared guidance/);
  assert.equal(scoped.configurationScope,'workspace');assert.equal(scoped.instructions.length,2);
  assert.match(scoped.skills.find(row=>row.name==='shared').body,/Project override/);
  assert.ok(scoped.skills.some(row=>row.name==='project-only'));
  assert.deepEqual(common.tools.map(row=>row.name),scoped.tools.map(row=>row.name));
  assert.equal(common.statistics.instructions.files,1);assert.ok(common.statistics.total<scoped.statistics.total);
  common.tools[0].staticParameters.changedByConsumer=true;
  const repeated=await collectCurrentWorkspaces({...options,workspaces});
  assert.equal(repeated.presets[0].tools[0].staticParameters.changedByConsumer,undefined,'memoized declarations cannot be mutated through a returned snapshot');
  await writeFile(join(bundle,'index.js'),"throw Error('configuration collection must not activate plugins');\nexport function apply(ctx){ctx.tools.register({name:'scope_tool',description:'Updated fixture text.',parameters:{}});}");
  const updated=await collectCurrentWorkspaces({...options,workspaces});
  assert.equal(updated.presets[0].tools[0].description,'Updated fixture text.','changed source bytes invalidate the registration memo');

  const overlayFile=join(root,'launcher.patch.yml');
  const addPreset=id=>[{insert:[{id:'preset-launch',name:'@deepseek-ai/dsh-agent-preset',config:{id,plugins:[]}}]}];
  await writeFile(overlayFile,yaml.stringify(addPreset('launch-first')));
  const withFile=await collectCurrentWorkspaces({...options,workspaces,overlayPaths:[overlayFile]});
  assert.ok(withFile.presets.some(preset=>preset.id==='launch-first'));
  assert.ok(withFile.coverage.configFiles.includes(overlayFile));
  await writeFile(overlayFile,yaml.stringify(addPreset('launch-reloaded')));
  const reloaded=await collectCurrentWorkspaces({...options,workspaces,overlayPaths:[overlayFile]});
  assert.ok(reloaded.presets.some(preset=>preset.id==='launch-reloaded'));
  assert.ok(!reloaded.presets.some(preset=>preset.id==='launch-first'));
  const legacy=await collectCurrentWorkspaces({...options,workspaces,overlays:addPreset('launch-legacy')});
  assert.ok(legacy.presets.some(preset=>preset.id==='launch-legacy'));

  // Regression: third-party bundles (e.g. archify-dsh-ui) configure bundledSkillDir
  // with a !!js expression, and DSH 0.2.3-alpha.4+ invokes ctx.inject in FileSystemSkillProvider.
  await skill(join(bundle,'skills','bundle-skill'),'bundle-skill','Bundle-owned skill');
  const dynamicBundlePatch=join(root,'dynamic-skill.patch.yml');
  await writeFile(dynamicBundlePatch,yaml.stringify([
    {insert:[
      {id:'preset-minimal-like',name:'@deepseek-ai/dsh-agent-preset',config:{id:'minimal-like',plugins:[]}},
      {id:'bundle-skill-provider',name:'@deepseek-ai/dsh-skill-filesystem',config:{
        providerName:'fixture-bundle',includeDefaultRoots:false,
        bundledSkillDir:{__jsExpr:"process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('fixture-bundle/package.json')), 'skills')"},
      }},
      {id:'unknown-skill-provider',name:'@deepseek-ai/dsh-skill-filesystem',config:{
        providerName:'unknown-dynamic',includeDefaultRoots:false,
        bundledSkillDir:{__jsExpr:'unsupportedExpression()'},
      }},
    ]},
  ]));
  const withDynamic=await collectCurrentWorkspaces({...options,workspaces,overlayPaths:[dynamicBundlePatch]});
  const dynPreset=withDynamic.presets.find(p=>p.id==='minimal-like');
  assert.ok(dynPreset.skills.some(s=>s.name==='bundle-skill'&&s.package==='fixture-bundle'),'statically resolves package-relative bundledSkillDir expressions');
  assert.ok(dynPreset.skillIssues.some(msg=>msg.includes('动态内置 Skill 目录')),'unresolved dynamic bundledSkillDir records an issue without crashing');

  // DSH 0.4: native tool registry allow-list (chat preset) and tool-skill excludedSkills (cordis preset).
  const rc2Patch=join(root,'dsh04-preset.patch.yml');
  await writeFile(rc2Patch,yaml.stringify([
    {insert:[
      {id:'preset-chat-like',name:'@deepseek-ai/dsh-agent-preset',config:{id:'chat-like',plugins:[
        {id:'native-reg',name:'@deepseek-ai/dsh-tool-registry-native',config:{allow:['web_search','web_fetch']}},
        {id:'web',name:'@deepseek-ai/dsh-tool-web',config:{fetch:true}},
        {id:'fs',name:'@deepseek-ai/dsh-tool-fs',config:{read:true,write:true}},
      ]}},
      {id:'preset-empty-allow',name:'@deepseek-ai/dsh-agent-preset',config:{id:'empty-allow',plugins:[
        {id:'native-reg-empty',name:'@deepseek-ai/dsh-tool-registry-native',config:{allow:[]}},
        {id:'web-empty',name:'@deepseek-ai/dsh-tool-web',config:{fetch:true}},
      ]}},
      {id:'preset-cordis-like',name:'@deepseek-ai/dsh-agent-preset',config:{id:'cordis-like',plugins:[
        {id:'skills',name:'@deepseek-ai/dsh-skill-filesystem',config:{agentsHome:agents,customSkillDirs:[explicitRoot]}},
        {id:'tool-skill',name:'@deepseek-ai/dsh-tool-skill',config:{excludedSkills:['explicit']}},
      ]}},
    ]},
  ]));
  const withRc2=await collectCurrentWorkspaces({...options,workspaces,overlayPaths:[rc2Patch]});
  const chatLike=withRc2.presets.find(p=>p.id==='chat-like');
  assert.deepEqual(chatLike.tools.map(t=>t.name),['web_fetch','web_search'],'native registry allow filters effective preset tools');
  const emptyAllow=withRc2.presets.find(p=>p.id==='empty-allow');
  assert.deepEqual(emptyAllow.tools,[],'empty allow array admits zero tools');
  const cordisLike=withRc2.presets.find(p=>p.id==='cordis-like');
  assert.ok(!cordisLike.skills.some(s=>s.name==='explicit'),'excludedSkills removes skill from active catalog');
  const excludedRow=cordisLike.disabledSkills.find(s=>s.name==='explicit');
  assert.ok(excludedRow&&excludedRow.excluded===true,'excludedSkills marks skill excluded in disabledSkills');
});
