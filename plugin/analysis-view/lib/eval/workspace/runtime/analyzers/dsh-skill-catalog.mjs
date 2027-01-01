import {statSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {configuredPresets,flattenConfiguredRows,winningSkillCandidates} from './preset-current.mjs';
import {disabledSkillNames} from '../lib/skill-policy-core.mjs';

const sourceNames={'project-dsh':'项目 Skill','project-agents':'项目 Skill','user-dsh':'个人 Skill','user-agents':'个人 Skill',custom:'预设提供',bundled:'宿主提供',runtime:'插件提供'};

// Statically resolve standard Cordis !!js package-relative skill directory
// expressions without executing code; unknown expressions are skipped safely.
function resolveSkillDir(value,{sdk,profileRequire}){
  if(typeof value==='string')return {dir:value,pkg:null};
  const expr=value&&typeof value==='object'&&typeof value.__jsExpr==='string'?value.__jsExpr:null;
  if(!expr)return {dir:null,pkg:null};
  const match=expr.match(/\.resolve\(\s*['"]([^'"\n]+\/package\.json)['"]\s*\)\s*\)\s*,\s*['"]([^'"\n]+)['"]/);
  if(!match)return {dir:null,pkg:null};
  const [,spec,sub]=match;
  if(!sub||sub.includes('..')||sub.startsWith('/')||sub.startsWith('\\'))return {dir:null,pkg:null};
  for(const req of [profileRequire,sdk]){
    if(!req)continue;
    try{return {dir:join(dirname(req.resolve(spec)),sub),pkg:spec.slice(0,-'/package.json'.length)};}catch{}
  }
  return {dir:null,pkg:null};
}

// One provider path for configuration analysis and live management. Management
// omits token measurements and comparisons, but resolves current file winners.
export async function readConfiguredSkills(rows,ownRows,{filesystem,sdk,profileRequire,home,cwd,estimate,name,discoveryCache,watchedDirs}){
  const skillRows=rows.filter(row=>row.name==='@deepseek-ai/dsh-skill-filesystem');
  const skills=[],disabledSkills=[],policy=disabledSkillNames(ownRows);
  const excludedSkills=new Set(rows.filter(row=>row.name==='@deepseek-ai/dsh-tool-skill').flatMap(row=>Array.isArray(row.config?.excludedSkills)?row.config.excludedSkills:[]).filter(v=>typeof v==='string'));
  const cacheKey=discoveryCache&&name==null?JSON.stringify({home,cwd:cwd??null,hasEstimate:Boolean(estimate),skillRows:skillRows.map(row=>row.config??null)}):null;
  let scanned=cacheKey?discoveryCache.get(cacheKey):null;
  if(!scanned){
    const candidates=[],providers=[],skillIssues=[],resolved=[],dirs=[];
    try{
      for(const [index,row]of skillRows.entries()){
        const custom=[],packageOwners=[];
        for(const value of row.config?.customSkillDirs??[]){
          const resolvedDir=resolveSkillDir(value,{sdk,profileRequire});
          if(resolvedDir.dir){custom.push(resolvedDir.dir);dirs.push(resolvedDir.dir);if(resolvedDir.pkg)packageOwners.push([resolvedDir.dir,resolvedDir.pkg]);}
          else skillIssues.push('一个动态 Skill 目录尚未解析');
        }
        let bundledSkillDir;
        if(row.config?.bundledSkillDir!==undefined){
          const resolvedDir=resolveSkillDir(row.config.bundledSkillDir,{sdk,profileRequire});
          if(resolvedDir.dir){bundledSkillDir=resolvedDir.dir;dirs.push(resolvedDir.dir);if(resolvedDir.pkg)packageOwners.push([resolvedDir.dir,resolvedDir.pkg]);}
          else skillIssues.push('一个动态内置 Skill 目录尚未解析');
        }
        if(typeof row.config?.agentsHome==='string')dirs.push(join(row.config.agentsHome,'skills'));
        const config={...row.config,customSkillDirs:custom,dshHome:home,watch:false};
        if(row.config?.bundledSkillDir!==undefined){
          if(bundledSkillDir!==undefined)config.bundledSkillDir=bundledSkillDir;
          else delete config.bundledSkillDir;
        }
        if(config.agentsHome!==undefined&&typeof config.agentsHome!=='string')delete config.agentsHome;
        const provider=new filesystem.FileSystemSkillProvider({get:()=>undefined,inject:()=>()=>{},logger:{warn:message=>skillIssues.push(message)}},
          {signal:new AbortController().signal,invalidate:()=>{}},config);
        providers.push(provider);
        const observed=await provider.list({cwd}),list=Array.isArray(observed)?observed:observed.candidates;
        if(!Array.isArray(observed)&&!observed.complete)skillIssues.push('部分目录尚未读取');
        candidates.push(...list.map(candidate=>({...candidate,providerIndex:index,_packageOwners:packageOwners})));
      }
      for(const candidate of winningSkillCandidates(candidates,{includeDisabled:true})){
        if(name!=null&&candidate.name!==name)continue;
        const loaded=await providers[candidate.providerIndex].get(candidate,{cwd});if(!loaded)continue;
        const matchedOwner=(candidate._packageOwners??[]).find(([dir])=>loaded.path?.startsWith(dir))?.[1]??null;
        const owner=matchedOwner??(candidate.path?.includes('dsh-agent-preset')?'@deepseek-ai/dsh-agent-preset':null);
        const stat=statSync(loaded.path);
        resolved.push({
          name:candidate.name,description:candidate.description,whenToUse:candidate.whenToUse??null,path:loaded.path,
          source:candidate.source,sourceLabel:sourceNames[candidate.source]??candidate.source,package:owner,
          nativeInvocation:candidate.invocation,modifiedAt:stat.mtimeMs,bytes:stat.size,
          ...(estimate?{body:loaded.content,
            catalogTokens:estimate(candidate.name+'\n'+candidate.description+(candidate.whenToUse?'\n'+candidate.whenToUse:'')),bodyTokens:estimate(loaded.content)}:{})
        });
      }
    }finally{await Promise.all(providers.map(provider=>provider.dispose()));}
    scanned={resolved,skillIssues,dirs};
    if(cacheKey)discoveryCache.set(cacheKey,scanned);
  }
  if(watchedDirs)for(const dir of scanned.dirs)watchedDirs.add(dir);
  for(const item of scanned.resolved){
    const policyDisabled=policy.has(item.name),excluded=excludedSkills.has(item.name);
    const invocation=policyDisabled||excluded?{modelInvocable:false,userInvocable:false}:item.nativeInvocation;
    const destination=invocation?.modelInvocable===false?disabledSkills:skills;
    destination.push({...item,invocation:invocation?{...invocation}:invocation,policyDisabled,excluded,
      nativeInvocation:item.nativeInvocation?{...item.nativeInvocation}:item.nativeInvocation});
  }
  return {skills,disabledSkills,skillIssues:[...scanned.skillIssues],skillsEnabled:skillRows.length>0};
}

export async function readManagementSkills({entries,sdk,profileRoot,home,cwd,preset,name}){
  const environment={platform:process.platform,profile:true};
  const profileRequire=profileRoot?createRequire(join(profileRoot,'package.json')):null;
  const filesystem=await import(pathToFileURL(sdk.resolve('@deepseek-ai/dsh-skill-filesystem')).href);
  const host=flattenConfiguredRows(entries,'host',environment).filter(row=>row.status!=='disabled'),presets=[];
  for(const declaration of configuredPresets(entries,environment)){
    if(preset!=null&&declaration.config.id!==preset)continue;
    const own=flattenConfiguredRows(declaration.config.plugins??[],'preset',environment).filter(row=>row.status!=='disabled');
    const names=new Set(own.map(row=>row.name)),rows=[...host.filter(row=>!names.has(row.name)),...own];
    const found=new Map(),skillIssues=[];
    for(const directory of Array.isArray(cwd)?cwd:[cwd]){
      const catalog=await readConfiguredSkills(rows,own,{filesystem,sdk,profileRequire,home,cwd:directory,name});
      skillIssues.push(...catalog.skillIssues);
      for(const skill of [...catalog.skills,...catalog.disabledSkills])if(!found.has(skill.name))found.set(skill.name,skill);
      if(name!=null&&found.has(name))break;
    }
    const available=[...found.values()];
    presets.push({id:declaration.config.id,name:declaration.config.name??declaration.config.id,skillIssues,
      skills:available.filter(s=>s.invocation?.modelInvocable!==false),disabledSkills:available.filter(s=>s.invocation?.modelInvocable===false)});
  }
  return {presets};
}
