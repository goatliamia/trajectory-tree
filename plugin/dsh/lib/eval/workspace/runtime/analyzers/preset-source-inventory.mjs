import { readFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { staticReader, STATIC_UNKNOWN } from './static-declaration.mjs';

function visit(node, fn, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  fn(node, parent);
  // Acorn child nodes carry a type. Skip metadata without allocating an entries
  // array for every node on each of the source analysis passes.
  for (const key in node) {
    const value=node[key];
    if (Array.isArray(value)) { for(const child of value)if(child&&typeof child.type==='string')visit(child,fn,node); }
    else if (value&&typeof value==='object'&&typeof value.type==='string') visit(value,fn,node);
  }
}
const property = (object, key) => object?.type === 'ObjectExpression' ? object.properties.find(p => p.type === 'Property' && (p.key.name ?? p.key.value) === key)?.value : undefined;
const string = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : null;
function literalStrings(node) {
  const values=[];
  visit(node, n => {
    const value=string(n);
    if(value && value.length>=35 && value.length<20000)values.push(value);
    else if(n.type==='TemplateLiteral'&&n.expressions.length){
      for(const quasi of n.quasis){const part=quasi.value?.cooked;if(part&&part.length>=35&&part.length<20000)values.push(part);}
    }
  });
  return [...new Set(values)];
}

const CONTRIBUTION_SYNTAX_RE = /\bsystemPrompt\s*\.\s*(?:section|context)\b|\btools\s*\.\s*register\b|\bdefineTool\b|\bPtcToolRegistry\b|(?:['"]source['"]\s*\]?\s*:|\bsource\s*[:},])/;
const SYSTEM_PROMPT_SELF_RE = /\bthis\s*\.\s*(?:section|context)\b/;

export function hasContributionSyntax(code, packageName = '') {
  if (typeof code !== 'string' || !code) return false;
  if (CONTRIBUTION_SYNTAX_RE.test(code)) return true;
  return packageName === '@deepseek-ai/dsh-system-prompt' && SYSTEM_PROMPT_SELF_RE.test(code);
}

// Read source syntax only. Do not activate plugins or evaluate their providers.
export function scanContributions(code, metadata, parse, options = {}) {
  if (!hasContributionSyntax(code, metadata?.package)) return { rows: [], parsed: true };
  let ast; try { ast = parse(code, { ecmaVersion:'latest', sourceType:'module', locations:true }); } catch { return { rows: [], parsed:false }; }
  const constants = new Map(),parents=new WeakMap();
  visit(ast,(node,parent)=>{
    if(parent)parents.set(node,parent);
    if(node.type==='VariableDeclarator'&&node.id.type==='Identifier') {if(constants.has(node.id.name))constants.set(node.id.name,null);else constants.set(node.id.name,node.init);}
  });
  const resolve = node => node?.type === 'Identifier' ? constants.get(node.name) : node;
  const readStatic=staticReader(ast,parents,visit,options);
  const modelFacing=node=>{for(let i=0;i<5&&node;i++,node=parents.get(node)){
    if(node.type==='ObjectExpression'&&['user','system','developer'].includes(string(property(node,'role'))))return true;
    if(node.type==='CallExpression'){
      const name=node.callee.type==='Identifier'?node.callee.name:node.callee.type==='MemberExpression'?node.callee.property.name:'';
      if(['createUserMessage','createSystemMessage','createDeveloperMessage','inject','steer','followup','send'].includes(name))return true;
      if(name==='append'&&['user/message','system/message','developer/message'].includes(string(node.arguments[0])))return true;
    }
  }return false;};
  const enclosingFunctionName=node=>{
    for(let cur=parents.get(node);cur;cur=parents.get(cur)){
      if(cur.type==='FunctionDeclaration'&&cur.id?.name)return cur.id.name;
      if(cur.type==='VariableDeclarator'&&cur.id?.type==='Identifier'&&['FunctionExpression','ArrowFunctionExpression'].includes(cur.init?.type))return cur.id.name;
      if(cur.type==='MethodDefinition'&&(cur.key?.name??cur.key?.value))return cur.key.name??cur.key.value;
    }
    return '';
  };
  const readName=node=>{const value=readStatic(node);return typeof value==='string'?value:string(resolve(node));};
  const rows=[],askCandidates=[];
  visit(ast,node=>{
    if(node.type==='Property'&&(node.key.name??node.key.value)==='source'){
      const object=resolve(node.value), id=string(resolve(property(object,'kind')));
      if(id&&!['user','model','tool','system-prompt'].includes(id))rows.push({...metadata,kind:'producer',name:id,line:node.loc.start.line,fragments:[],modelFacing:modelFacing(node),code:code.slice(node.start,Math.min(node.end,node.start+900)),basis:'installed-source-producer'});
    }
    if(node.type==='NewExpression'){
      const callee=node.callee, calleeName=callee.type==='Identifier'?callee.name:callee.type==='MemberExpression'?callee.property.name:null;
      if(calleeName==='PtcToolRegistry'){
        const opts=resolve(node.arguments[1]), nameNode=property(opts,'name');
        const resolvedName=readName(nameNode);
        const toolName=resolvedName??(nameNode?.type==='Identifier'&&nameNode.name==='RUN_CODE_NAME'?'run_code':null);
        if(toolName){
          const description=readStatic(property(opts,'description'));
          rows.push({...metadata,kind:'tool',name:toolName,line:node.loc.start.line,description:typeof description==='string'?description:null,
            staticParameters:null,parametersKind:'spec',staticComplete:false,fragments:[],
            code:code.slice(node.start,Math.min(node.end,node.start+1200)),basis:'installed-source-registration'});
        }
      }
      return;
    }
    if(node.type!=='CallExpression')return;
    const callee=node.callee, member=callee.type==='MemberExpression'?callee.property.name:null;
    const receiver=callee.type==='MemberExpression'?code.slice(callee.object.start,callee.object.end):'';
    const isDefineTool=callee.type==='Identifier'&&callee.name==='defineTool';
    let kind;
    if(isDefineTool)kind='tool';
    else if(member==='register'&&/(?:^|\.)tools$/.test(receiver))kind='tool';
    else if(['section','context'].includes(member)&&(/(?:^|\.)systemPrompt$/.test(receiver)||receiver==='this'&&metadata.package==='@deepseek-ai/dsh-system-prompt'))kind=member;
    if(!kind)return;
    let object=resolve(node.arguments[0]);
    if(!isDefineTool&&kind==='tool'&&object?.type==='CallExpression'&&object.callee.type==='Identifier'&&object.callee.name==='defineTool')return;
    const name=readName(property(object,'name'));if(!name)return;
    const description=readStatic(property(object,'description')),parameters=readStatic(property(object,'parameters')),text=readStatic(property(object,'text'));
    const entry={...metadata,kind,name,line:node.loc.start.line,description:typeof description==='string'?description:null,
      ...(kind==='tool'?{staticParameters:parameters===STATIC_UNKNOWN?null:parameters,parametersKind:isDefineTool?'spec':'schema',staticComplete:typeof description==='string'&&parameters!==STATIC_UNKNOWN}:{}),
      ...(kind!=='tool'?{staticText:typeof text==='string'?text:null}:{}),
      fragments:kind==='tool'?[]:literalStrings(property(object,'text')),
      code:code.slice(node.start,Math.min(node.end,node.start+1200)),basis:'installed-source-registration'};
    if(kind==='tool'&&name==='ask_user_question'){
      const timed=/timed/i.test(enclosingFunctionName(node))||/\bTIMED_WAIT_PARAMETER\b/.test(code.slice(node.start,node.end));
      askCandidates.push({entry,timed});
    }
    rows.push(entry);
    if(isDefineTool){
      const guidance=resolve(property(object,'guidance'));
      if(guidance?.type==='ObjectExpression'){
        const sectionName=readName(property(guidance,'section'))??`tool:${name}`;
        const textNode=property(guidance,'text'), guidanceText=readStatic(textNode);
        rows.push({...metadata,kind:'section',name:sectionName,line:guidance.loc?.start.line??node.loc.start.line,description:null,
          staticText:typeof guidanceText==='string'?guidanceText:null,fragments:literalStrings(textNode),
          code:code.slice(guidance.start,Math.min(guidance.end,guidance.start+1200)),basis:'installed-source-registration'});
      }
    }
  });
  if(askCandidates.length>1){
    const wantTimed=options.config?.mode==='timed';
    const preferred=askCandidates.filter(c=>c.timed===wantTimed);
    const keep=new Set((preferred.length?preferred:[askCandidates[0]]).map(c=>c.entry));
    const drop=new Set(askCandidates.filter(c=>!keep.has(c.entry)).map(c=>c.entry));
    return {rows:rows.filter(r=>!drop.has(r)),parsed:true};
  }
  return {rows,parsed:true};
}

export function buildSourceInventory({ dshRoot, profileRoot }) {
  const require = createRequire(join(dshRoot,'package.json')), {parse}=require('acorn');
  const roots = new Set(), failures=[];
  const official=join(dshRoot,'node_modules','@deepseek-ai');
  for(const item of readdirSync(official,{withFileTypes:true}))if(item.isDirectory()||item.isSymbolicLink())roots.add(join(official,item.name));
  const profile=JSON.parse(readFileSync(join(profileRoot,'package.json'),'utf8'));
  for(const name of Object.keys(profile.dependencies??{}))roots.add(join(profileRoot,'node_modules',name));
  const packages=[],seen=new Set(),contributions=[];
  for(const entry of roots){
    let root,manifest;
    try{root=realpathSync(entry);if(seen.has(root))continue;seen.add(root);manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));}catch{continue;}
    const candidates=[manifest.main,'lib/index.js','index.js'].filter(Boolean).map(file=>join(root,file));
    const file=candidates.find(existsSync);if(!file)continue;
    const code=readFileSync(file,'utf8');if(!hasContributionSyntax(code,manifest.name))continue;
    const meta={package:manifest.name,version:manifest.version,file,relativeFile:relative(root,file)};
    const found=scanContributions(code,meta,parse);
    if(!found.parsed)failures.push({package:manifest.name,reason:'Source syntax not supported'});
    if(found.rows.length){packages.push({...meta,contributions:found.rows.length});contributions.push(...found.rows);}
  }
  return { packages, contributions, failures, basis:'Current installed source only; no runtime plugin activation and no historical version claim.' };
}

export function associateSource(item, inventory, fullText='') {
  const candidates=inventory.contributions;
  if(item.category==='tools'||item.kind==='tool'){
    const owners=candidates.filter(row=>row.kind==='tool'&&row.name===item.name);
    const matching=owners.filter(row=>row.description&&row.description===item.description);
    const chosen=matching.length?matching:owners;
    return { basis:matching.length?'name-and-description-match':'registered-name-match', historicalOwnerConfirmed:false, candidates:chosen.map(row=>({package:row.package,version:row.version,file:row.file,line:row.line,name:row.name,kind:row.kind})), ambiguous:new Set(chosen.map(row=>row.package)).size>1 };
  }
  const names=new Set((item.sections??[]).map(section=>section.name));
  const matched=candidates.filter(row=>row.kind==='context'&&names.has(row.name)||row.kind==='section'&&row.fragments.some(text=>fullText.includes(text))||row.kind==='producer'&&item.producer!=='plugin'&&row.name===item.producer);
  return {basis:names.size?'recorded-section-name-match':'exact-source-fragment-match',historicalOwnerConfirmed:false,recordedPublisher:item.recordedPlugin??null,
    candidates:matched.map(row=>({package:row.package,version:row.version,file:row.file,line:row.line,name:row.name,kind:row.kind}))};
}
