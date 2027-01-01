import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import {serialize} from 'node:v8';
import { scanContributions } from './preset-source-inventory.mjs';
import { configuredPresets, flattenConfiguredRows, configuredContribution } from './preset-current.mjs';
import { contentHash } from './preset-context.mjs';
import { summarizeCurrentPreset } from './preset-statistics.mjs';
import { readDshBundles, sourceForModule, statFingerprint } from './read-dsh-bundles.mjs';
import { buildSkillManagement } from './preset-skill-management.mjs';
import { readConfiguredSkills } from './dsh-skill-catalog.mjs';

// Source registrations depend on source bytes, configuration and module identity.
// Keep their bounded, plain-data results across configuration checks, never ASTs.
const CONTRIBUTION_MEMO_MAX_ENTRIES = 2048;
const CONTRIBUTION_MEMO_MAX_BYTES = 16 * 1024 * 1024;
const CONTRIBUTION_MEMO_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const RACY_STAT_MS = 50;
const SNAPSHOT_CACHE_MAX = 8;

const contributionMemo=new Map();let contributionMemoBytes=0;
const contributionStatMemo=new Map();
const snapshotCache=new Map();
let defaultAnchorCache;

function resolveDefaultAnchor(){
  return defaultAnchorCache ??= createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
}

function contributionRows(text,module,parse,config){
  let key;try{key=contentHash(Buffer.concat([Buffer.from(text),serialize([module.file,module.package,module.version,config])]));}catch{}
  const cached=key&&contributionMemo.get(key);
  if(cached){contributionMemo.delete(key);contributionMemo.set(key,cached);return structuredClone(cached.rows);}
  const rows=scanContributions(text,module,parse,{config}).rows;
  if(key){
    const bytes=Buffer.byteLength(JSON.stringify(rows));
    if(bytes<=CONTRIBUTION_MEMO_MAX_ENTRY_BYTES){
      contributionMemo.set(key,{bytes,rows:structuredClone(rows)});contributionMemoBytes+=bytes;
      while(contributionMemo.size>CONTRIBUTION_MEMO_MAX_ENTRIES||contributionMemoBytes>CONTRIBUTION_MEMO_MAX_BYTES){const [old,value]=contributionMemo.entries().next().value;contributionMemo.delete(old);contributionMemoBytes-=value.bytes;}
    }
  }
  return rows;
}

function contributionRowsForModule(module,parse,config,configHash){
  let statKey=null;
  try{
    const st=statSync(module.file,{bigint:true});
    const mtimeMs=Number(st.mtimeNs/1_000_000n);
    if(Date.now()-mtimeMs>RACY_STAT_MS){
      statKey=`${module.file}\0${st.ino}\0${st.size}\0${st.mtimeNs}\0${module.package}\0${module.version}\0${configHash}`;
      const hit=contributionStatMemo.get(statKey);
      if(hit){contributionStatMemo.delete(statKey);contributionStatMemo.set(statKey,hit);return structuredClone(hit.rows);}
    }
  }catch{}
  const text=readFileSync(module.file,'utf8');
  const rows=contributionRows(text,module,parse,config);
  if(statKey){
    contributionStatMemo.delete(statKey);
    contributionStatMemo.set(statKey,{rows:structuredClone(rows)});
    while(contributionStatMemo.size>CONTRIBUTION_MEMO_MAX_ENTRIES){
      contributionStatMemo.delete(contributionStatMemo.keys().next().value);
    }
  }
  return rows;
}

function addNodeModulesWatch(dir,watched){
  watched.add(dir);
  let entries;
  try{entries=readdirSync(dir,{withFileTypes:true});}catch{return;}
  for(const entry of entries){
    if(entry.name.startsWith('@')&&(entry.isDirectory()||entry.isSymbolicLink()))watched.add(join(dir,entry.name));
  }
}

function collectSnapshotWatchPaths({home,profileRoot,anchor,cwd,isGlobal,overlayPaths,data,extraDirs}){
  const watched=new Set([
    home,
    profileRoot,
    join(profileRoot,'package.json'),
    join(profileRoot,'cordis.patch.yml'),
    join(profileRoot,'compatibility.json'),
    join(home,'cordis.patch.yml'),
    join(home,'AGENTS.md'),
    join(home,'CLAUDE.md'),
    join(home,'skills'),
    join(home,'.agents','skills'),
    join(homedir(),'.agents','skills'),
    anchor,
  ]);
  addNodeModulesWatch(join(profileRoot,'node_modules'),watched);
  addNodeModulesWatch(join(dirname(anchor),'node_modules'),watched);
  for(const file of overlayPaths)watched.add(resolve(file));
  for(const file of data.coverage?.configFiles??[])watched.add(file);
  if(!isGlobal&&cwd){
    watched.add(join(cwd,'.dsh','skills'));
    watched.add(join(cwd,'.agents','skills'));
    let cur=cwd;
    for(let depth=0;depth<16;depth++){
      watched.add(cur);
      watched.add(join(cur,'AGENTS.md'));
      watched.add(join(cur,'CLAUDE.md'));
      if(existsSync(join(cur,'.git')))break;
      const parent=dirname(cur);
      if(parent===cur)break;
      cur=parent;
    }
  }
  for(const dir of extraDirs){
    watched.add(dir);
    try{
      for(const entry of readdirSync(dir,{withFileTypes:true})){
        if(entry.isDirectory()||entry.isSymbolicLink())watched.add(join(dir,entry.name));
      }
    }catch{}
  }
  for(const preset of data.presets??[]){
    for(const row of preset.modules??[]){
      if(row.file){
        watched.add(row.file);
        const pkgFile=join(dirname(row.file),'package.json');
        if(existsSync(pkgFile))watched.add(pkgFile);
      }
    }
    for(const row of preset.instructions??[])if(row.path){watched.add(row.path);watched.add(dirname(row.path));}
    for(const row of [...(preset.skills??[]),...(preset.disabledSkills??[])])if(row.path){
      const skillDir=dirname(row.path);
      watched.add(row.path);watched.add(skillDir);watched.add(dirname(skillDir));
    }
  }
  return [...watched].sort();
}

function snapshotCacheKey({home,profileRoot,anchor,profile,configurationScope,cwd,overlayPaths}){
  return JSON.stringify([home,profileRoot,anchor,profile,configurationScope,cwd??null,overlayPaths.map(p=>resolve(p))]);
}

export function __contributionMemoStats(){
  return {entries:contributionMemo.size,bytes:contributionMemoBytes,statEntries:contributionStatMemo.size,maxEntries:CONTRIBUTION_MEMO_MAX_ENTRIES,maxBytes:CONTRIBUTION_MEMO_MAX_BYTES};
}

export async function collectCurrentPreset({cwd=process.cwd(),history=null,...options}={}) {
  const overlays=options.overlays??[],overlayPaths=options.overlayPaths??[];
  const configurationScope=options.configurationScope??'workspace';
  const isGlobal=configurationScope==='global';
  const home=resolve(options.home??join(homedir(),'.dsh'));
  const profileRoot=resolve(options.profileRoot??join(home,'profiles','web'));
  const anchor=options.anchor??resolveDefaultAnchor();
  const profile=options.profile??'web';
  const effectiveCwd=isGlobal?undefined:resolve(cwd);
  const canCache=overlays.length===0&&history==null;
  const cacheKey=canCache?snapshotCacheKey({home,profileRoot,anchor,profile,configurationScope,cwd:effectiveCwd,overlayPaths}):null;
  if(cacheKey){
    const hit=snapshotCache.get(cacheKey);
    if(hit&&statFingerprint(hit.watchedPaths,Date.now())===hit.fingerprint){
      snapshotCache.delete(cacheKey);snapshotCache.set(cacheKey,hit);
      const copy=structuredClone(hit.data);
      copy.capturedAt=Date.now();
      return copy;
    }
  }
  const extraDirs=new Set();
  const collect=await createPresetCollector({...options,home,profileRoot,anchor,overlays,overlayPaths,profile,configurationScope,extraDirs});
  const data=await collect(effectiveCwd,history);
  if(cacheKey){
    const watchedPaths=collectSnapshotWatchPaths({home,profileRoot,anchor,cwd:effectiveCwd,isGlobal,overlayPaths,data,extraDirs});
    const fingerprint=statFingerprint(watchedPaths,Date.now());
    snapshotCache.delete(cacheKey);
    snapshotCache.set(cacheKey,{watchedPaths,fingerprint,data:structuredClone(data)});
    while(snapshotCache.size>SNAPSHOT_CACHE_MAX)snapshotCache.delete(snapshotCache.keys().next().value);
  }
  return data;
}
export async function collectCurrentWorkspaces({workspaces=[],...options}) {
  // "All workspaces" widens historical usage, not the initial configuration.
  // No project cwd means the native Skill provider skips project roots and can
  // resolve a user-global winner even when projects override that Skill name.
  const snapshot=await collectCurrentPreset({...options,configurationScope:'global'});
  return {...snapshot,workspaces};
}
async function createPresetCollector({home=join(homedir(),'.dsh'),profileRoot=join(home,'profiles','web'),anchor,overlays=[],overlayPaths=[],profile='web',configurationScope='workspace',extraDirs}={}){
home=resolve(home);profileRoot=resolve(profileRoot);
anchor ??= resolveDefaultAnchor();
const sdk=createRequire(anchor);
const load=name=>import(pathToFileURL(sdk.resolve(name)).href);
const [boot,instructions,filesystem,meter,toolSchema,pluginManager]=await Promise.all([load('@deepseek-ai/dsh-app-boot'),load('@deepseek-ai/dsh-agent-instructions'),load('@deepseek-ai/dsh-skill-filesystem'),load('@deepseek-ai/dsh-token-meter/estimate'),load('@deepseek-ai/dsh-tools'),load('@deepseek-ai/dsh-plugin-manager')]);
const bundleInventory=readDshBundles(pluginManager.PluginManager,{profileRoot,installAnchor:anchor});
const {parse}=sdk('acorn'),profileManifest=JSON.parse(readFileSync(join(profileRoot,'package.json'),'utf8')),layers=[],issues=[],files=[];
for(const name of profileManifest.dsh?.profile?.bundles??[]){
  try { const root=boot.resolveBundleDir('context-preview',name,anchor,profileRoot),manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
    const paths=boot.bundlePatchPaths(root,manifest.dsh.bundle);files.push(...paths);layers.push(paths.flatMap(file=>boot.loadOverlayPatches('context-preview',file)));
  } catch(error){issues.push({package:name,message:error.message});}
}
for(const file of [join(profileRoot,'cordis.patch.yml'),join(home,'cordis.patch.yml')])if(existsSync(file)){files.push(file);layers.push(boot.loadOverlayPatches('context-preview',file));}
if(overlayPaths.length){
  for(const file of overlayPaths){
    files.push(file);
    layers.push(boot.loadOverlayPatches('context-preview',file));
  }
}else if(overlays.length)layers.push(overlays);
const entries=boot.composeEntries(layers,message=>issues.push({kind:'patch-diagnostic',message})),declarations=configuredPresets(entries);
const env={platform:process.platform,profile:true},hostRows=flattenConfiguredRows(entries,'host',env).filter(row=>row.status!=='disabled');
const defaultRow=hostRows.find(row=>row.name==='@deepseek-ai/dsh-agent-preset-registry'),requestedDefault=defaultRow?.config?.selectedDefault??defaultRow?.config?.default;
const defaultPreset=declarations.some(row=>row.config.id===requestedDefault)?requestedDefault:declarations[0]?.config.id??null;
const profileRequire=createRequire(join(profileRoot,'package.json')),packageCache=new Map(),registryCache=new Map();
function resolveModule(specifier){
  if(packageCache.has(specifier))return packageCache.get(specifier);
  let file;for(const require of [profileRequire,sdk]){try{file=require.resolve(specifier);break;}catch{}}
  if(!file){packageCache.set(specifier,null);return null;}
  let root=dirname(file);while(!existsSync(join(root,'package.json'))&&dirname(root)!==root)root=dirname(root);
  const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));const result={file,root,package:manifest.name,version:manifest.version};packageCache.set(specifier,result);return result;
}
function registrations(row){
  const module=resolveModule(row.name);if(!module)return [];
  const config=row.config??{},configHash=contentHash(config);
  const key=module.file+':'+configHash;
  if(!registryCache.has(key)){registryCache.set(key,{rows:contributionRowsForModule(module,parse,config,configHash)});}
  return registryCache.get(key).rows.filter(item=>configuredContribution(item,row)).map(item=>({...item,entry:row.id,scope:row.scope,status:row.status,provenance:sourceForModule(row.name,bundleInventory,row.presetEntryId)}));
}
const estimate=text=>meter.estimateContent([{type:'text',text}]);
const statFile=file=>{const stat=statSync(file);return {modifiedAt:stat.mtimeMs,bytes:stat.size};};
return async(cwd,history=null)=>{
const isGlobal=configurationScope==='global';cwd=isGlobal?undefined:resolve(cwd);
const presets=[],instructionRunCache=new Map(),skillDiscoveryCache=new Map();
let lastYield=performance.now();
for(const declaration of declarations.sort((a,b)=>(a.config.order??0)-(b.config.order??0))){
  const config=declaration.config,ownRows=flattenConfiguredRows(config.plugins??[],'preset',env).filter(row=>row.status!=='disabled').map(row=>({...row,presetEntryId:declaration.id})),rows=[...hostRows,...ownRows];
  const ownPackages=new Set(ownRows.map(row=>row.name));
  const effective=rows.filter(row=>row.scope==='preset'||!ownPackages.has(row.name));
  const collected=[];
  for(const row of effective){
    // Time-sliced background yield keeps the Web server responsive without
    // incurring thousands of empty setImmediate round-trips.
    if(performance.now()-lastYield>=16){
      await new Promise(resolve=>setImmediate(resolve));
      lastYield=performance.now();
    }
    collected.push(...registrations(row));
  }
  const persona=ownRows.find(row=>row.name==='@deepseek-ai/dsh-persona')?.config??{};
  const nativeAllow=effective.find(row=>row.name==='@deepseek-ai/dsh-tool-registry-native')?.config?.allow;
  const allowedTools=Array.isArray(nativeAllow)?new Set(nativeAllow):null;
  const filteredOutTools=new Set();
  const toolMap=new Map();
  for(const item of collected.filter(row=>row.kind==='tool')){
    if(allowedTools&&!allowedTools.has(item.name)){filteredOutTools.add(item.name);continue;}
    const prior=toolMap.get(item.name);if(prior?.scope==='preset'&&item.scope==='host')continue;
    const configured=effective.find(row=>row.id===item.entry&&row.scope===item.scope);
    toolMap.set(item.name,{...item,description:typeof configured?.config?.description==='string'?configured.config.description:item.description});
  }
  let currentInstructions=[],instructionText=null,instructionWarnings=[];
  const instructionRow=ownRows.find(row=>row.name==='@deepseek-ai/dsh-agent-instructions');
  if(instructionRow){
    // Native discovery has fixed user-global candidates. Empty project candidate
    // lists keep their ordering and budgets without walking a fabricated project.
    const options={...instructionRow.config,cwd:cwd??home,dshHome:home,maxBytes:instructionRow.config?.maxBytes??65536,
      ...(isGlobal?{projectRoot:home,instructionFileCandidates:[],localInstructionFileCandidates:[]}:{})};
    if(typeof instructionRow.config?.agentsHome==='string')extraDirs?.add(instructionRow.config.agentsHome);
    const optKey=JSON.stringify(options);
    let instrResult=instructionRunCache.get(optKey);
    if(!instrResult){
      const discovered=await instructions.discoverBaselineInstructionFiles(options),rendered=await instructions.loadBaselineInstructions(options);
      const list=[],warnings=[];
      for(const file of discovered){try{const body=readFileSync(file.absolutePath,'utf8'),truncated=rendered?.truncated.find(row=>row.displayPath===file.displayPath),omitted=rendered?.omitted.some(row=>row.displayPath===file.displayPath);
        list.push({name:basename(file.absolutePath),path:file.absolutePath,displayPath:file.displayPath,body,tokens:estimate(body),hash:contentHash(body),...statFile(file.absolutePath),scope:file.displayPath.startsWith('~/')?'个人指令':'项目指令',truncated:truncated??null,omitted:Boolean(omitted),package:'@deepseek-ai/dsh-agent-instructions'});
      }catch(error){warnings.push({path:file.absolutePath,message:error.message});}}
      instrResult={currentInstructions:list,instructionText:rendered?.text??'',instructionWarnings:warnings};
      instructionRunCache.set(optKey,instrResult);
    }
    currentInstructions=structuredClone(instrResult.currentInstructions);
    instructionText=instrResult.instructionText;
    instructionWarnings=[...instrResult.instructionWarnings];
  }
  const {skills,disabledSkills,skillIssues,skillsEnabled}=await readConfiguredSkills(effective,ownRows,{filesystem,sdk,profileRequire,home,cwd,estimate,discoveryCache:skillDiscoveryCache,watchedDirs:extraDirs});
  const system=[];
  if(typeof persona.prefix==='string'&&persona.prefix)system.push({name:persona.complete?'完整系统提示':'预设身份前缀',body:persona.prefix,package:'@deepseek-ai/dsh-persona',kind:'persona',scope:'preset',tokens:estimate(persona.prefix),template:persona.prefix.includes('{{'),provenance:sourceForModule('@deepseek-ai/dsh-agent-preset',bundleInventory)});
  if(!persona.complete){
    const unique=new Set(typeof persona.prefix==='string'?['deployment:persona-prefix','deployment:persona-suffix']:[]);for(const item of collected.filter(row=>row.kind==='section')){if(unique.has(item.name)||item.staticText===''||(item.name.startsWith('tool:')&&filteredOutTools.has(item.name.slice(5))))continue;unique.add(item.name);system.push({...item,body:item.staticText??item.fragments.join('\n\n'),template:true,tokens:null});}
  }
  if(typeof persona.suffix==='string'&&persona.suffix)system.push({name:'预设后置说明',body:persona.suffix,package:'@deepseek-ai/dsh-persona',kind:'persona',scope:'preset',tokens:estimate(persona.suffix),template:persona.suffix.includes('{{')});
  const injectionMap=new Map();for(const item of collected.filter(row=>(row.kind==='context'||row.kind==='producer'&&row.modelFacing)&&!['plugin','skill-catalog','skill-invocation','agent-instructions'].includes(row.name))){
    if(persona.includeRuntimeContext===false&&item.kind==='context')continue;
    const key=item.package+':'+item.kind+':'+item.name;if(!injectionMap.has(key))injectionMap.set(key,{...item,body:item.staticText??item.fragments.join('\n\n')});
  }
  const modules=effective.map(row=>{const module=resolveModule(row.name);return {id:row.id,name:row.name,scope:row.scope,status:row.status,package:module?.package??row.name,version:module?.version??null,file:module?.file??null};});
  presets.push({id:config.id,name:config.name??config.id,description:config.description??'',order:config.order,configurationScope,isDefault:config.id===defaultPreset,toolMode:ownRows.some(row=>['@deepseek-ai/dsh-tool-executor-ptc','@deepseek-ai/dsh-tool-registry-ptc'].includes(row.name))?'PTC':'直接工具',
    instructions:currentInstructions,instructionText,instructionWarnings,skills,disabledSkills,skillIssues,tools:[...toolMap.values()].sort((a,b)=>a.name.localeCompare(b.name)),system,injections:[...injectionMap.values()],modules,
    instructionBudget:instructionRow?.config?.maxBytes??null,instructionsEnabled:Boolean(instructionRow),skillsEnabled,completePrompt:Boolean(persona.complete)});
  const preset=presets.at(-1);
  for(const row of preset.instructions)row.provenance={origin:'personal',basis:'current-instruction-file',scope:row.scope};
  for(const row of [...preset.skills,...preset.disabledSkills])row.provenance=row.package?sourceForModule(row.package,bundleInventory):{origin:'personal',basis:'filesystem-skill-provider',scope:row.sourceLabel};
  preset.statistics=summarizeCurrentPreset(preset,history,{estimate,estimateTool:definition=>meter.estimateToolsTokens({tools:[definition]}),parametersToSchema:toolSchema.parameterSchemaSpecToJsonSchema});
  preset.skillManagement=buildSkillManagement(preset);
}
const data={schema:'preset-current/1',capturedAt:Date.now(),profile,workspace:isGlobal?{id:'all',name:'全部工作区',path:'',scope:'all'}:{name:basename(cwd),path:cwd},defaultPreset,dshVersion:JSON.parse(readFileSync(anchor,'utf8')).version,presets,bundleInventory,
  coverage:{basis:'当前磁盘内容计量；同模式历史只作为当前能力的使用背景',configurationScope,runtimeObserved:false,historyAsOf:history?.generatedAt??null,configFiles:files,issues,conditionalRows:hostRows.filter(row=>row.status==='conditional').map(row=>row.name)}};
return data;
};
}
