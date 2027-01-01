import {ui as __ttUi} from "./ui-locale.js";
import { renderSkillLandscape, skillModifiedAfterRead } from './skill-visuals.js';
import { skillPresetControls } from './capability-management.js';
import { renderOverlapExamples } from './overlap-preview.js';
import { originInfo } from './variants.js';
const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=value=>{if(value==null||!Number.isFinite(value))return '—';const abs=Math.abs(value),unit=(div,suffix)=>{const v=value/div;return v.toFixed(Math.abs(v)>=10?1:2).replace(/\.?0+$/,'')+suffix;};if(abs>=1e12)return unit(1e12,'T');if(abs>=1e9)return unit(1e9,'B');if(abs>=1e6)return unit(1e6,'M');if(abs>=1e3)return unit(1e3,'K');return Math.round(value).toLocaleString('zh-CN');};
const DAY=86400000,ZONE=8*3600000;
const day=ts=>new Date(ts+ZONE).toISOString().slice(0,10);
const short=ts=>ts==null?__ttUi('未观测'):day(ts).slice(5).replace('-','/');
const full=ts=>ts==null?__ttUi('未观测'):new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(ts);
const badge=s=>`<span class="origin-badge ${s.provenance?.origin??'unknown'}">${originInfo[s.provenance?.origin??'unknown'].short}</span>`;
const kinds={skill:__ttUi('Skill 调用'),read:__ttUi('正文读取'),manual:__ttUi('手动唤起')};

function buildSkillWindowFromEvents(source,period,asOf){
  const end=Math.floor((asOf+ZONE)/DAY)*DAY-ZONE+DAY;
  let minTime=asOf;
  if(period==='all'){
    for(const row of source)if(row.time<minTime)minTime=row.time;
  }
  const start=period==='all'?Math.floor((minTime+ZONE)/DAY)*DAY-ZONE:end-Number(period)*DAY;
  const span=Math.max(1,Math.ceil((end-start)/DAY)),step=Math.max(1,Math.ceil(span/30));
  const bucket=Number(period)===1?3600000:step*DAY;
  const bins=Array.from({length:Math.ceil((end-start)/bucket)},(_,i)=>({start:start+i*bucket,end:Math.min(end,start+(i+1)*bucket),skill:0,read:0,manual:0,total:0}));
  const events=[],totals={skill:0,read:0,manual:0};
  for(const event of source){
    if(event.time<start||event.time>=end)continue;
    events.push(event);
    const bin=bins[Math.floor((event.time-start)/bucket)];
    if(bin){bin[event.kind]=(bin[event.kind]??0)+1;bin.total++;}
    if(Object.hasOwn(totals,event.kind))totals[event.kind]++;
  }
  return {events,bins,start,end,asOf,hourly:bucket<DAY,totals};
}
export function skillWindow(preset,period=preset.statistics.usage.period??7,names=null){
  const asOf=preset.statistics.usage.asOf??preset.skillManagement?.capturedAt??Date.now();
  // Usage is refreshed independently of the static description analysis.
  const source=[];
  if(Array.isArray(preset.skills)){
    for(const skill of preset.skills){
      if(names&&!names.has(skill.name))continue;
      for(const event of skill.usage?.events??[])if(event.time!=null&&event.time<=asOf)source.push({...event,name:skill.name});
    }
    for(const skill of preset.disabledSkills??[]){
      if(names&&!names.has(skill.name))continue;
      for(const event of skill.usage?.events??[])if(event.time!=null&&event.time<=asOf)source.push({...event,name:skill.name});
    }
  }else{
    for(const event of preset.skillManagement?.events??[]){
      if(event.time!=null&&event.time<=asOf&&(!names||names.has(event.name)))source.push(event);
    }
  }
  return buildSkillWindowFromEvents(source,period,asOf);
}
export function selectSkillEvents(window,{skillRange=null,skillKind='all'}={}){
  return window.events.filter(event=>(!skillRange||event.time>=skillRange.start&&event.time<skillRange.end)&&(skillKind==='all'||event.kind===skillKind));
}
function chart(window,{mini=false,selection=null,kind='all',idPrefix='overview',widthOverride=null}={}){
  if(!mini){
    const width=widthOverride??(globalThis.matchMedia?.('(max-width:560px)')?.matches?320:idPrefix==='overview'?820:620),height=176,left=30,right=12,top=22,bottom=30,plot=height-top-bottom,step=(width-left-right)/Math.max(1,window.bins.length-1);
    const count=bin=>kind==='all'?bin.total:bin[kind]??0,max=Math.max(1,...window.bins.map(count)),y=value=>height-bottom-value/max*plot;
    const points=window.bins.map((bin,i)=>[left+i*step,y(count(bin))]);
    return __ttUi`<svg class="skill-chart-svg skill-trend" data-skill-action="clear-chart" viewBox="0 0 ${width} ${height}" role="group" aria-label="读取次数趋势"><line class="chart-grid" x1="${left}" x2="${width-right}" y1="${top}" y2="${top}"/><line class="chart-grid" x1="${left}" x2="${width-right}" y1="${height-bottom}" y2="${height-bottom}"/><text x="0" y="${top+4}">${max}</text><text x="0" y="${height-bottom+3}">0</text><path class="skill-trend-area" d="M ${left} ${height-bottom} L ${points.map(p=>p.join(' ')).join(' L ')} L ${points.at(-1)?.[0]??left} ${height-bottom} Z"/><polyline class="skill-trend-line" points="${points.map(p=>p.join(',')).join(' ')}"/>
    ${window.bins.map((bin,i)=>{const [x,py]=points[i],active=selection?.start===bin.start,label=__ttUi`${window.hourly?new Date(bin.start+ZONE).toISOString().slice(11,16):day(bin.start)}${bin.end-bin.start>DAY?__ttUi(' 至 ')+day(bin.end-DAY):''} · ${count(bin)} 次`;return __ttUi`<g id="skill-${e(idPrefix)}-bin-${bin.start}" class="skill-chart-bin" role="button" tabindex="${selection?active?0:-1:i===0?0:-1}" aria-pressed="${active}" aria-label="${label}，筛选日期" data-skill-action="date" data-start="${bin.start}" data-end="${bin.end}" data-chart-label="${label}｜调用 ${bin.skill} · 读取 ${bin.read} · 手动 ${bin.manual}"><rect class="chart-hit" x="${Math.max(left-8,x-step/2)}" y="${top-10}" width="${i===0||i===window.bins.length-1?step/2+8:step}" height="${plot+22}"/>${active?`<line class="skill-date-guide" x1="${x}" x2="${x}" y1="${top-6}" y2="${height-bottom+9}"/>`:''}<circle class="skill-trend-point" cx="${x}" cy="${py}" r="${active?5:count(bin)?2.5:0}"/><circle class="skill-keyboard-point" cx="${x}" cy="${py}" r="7"/></g>`;}).join('')}<text x="${left}" y="${height-4}">${window.hourly?'00:00':short(window.start)}</text><text x="${width/2}" y="${height-4}" text-anchor="middle">${window.hourly?'12:00':short((window.start+window.end)/2)}</text><text x="${width-right}" y="${height-4}" text-anchor="end">${window.hourly?'23:00':short(window.end-DAY)}</text></svg>`;
  }
  const width=mini?100:650,height=mini?30:132,left=mini?0:26,top=mini?1:8,bottom=mini?0:26,plot=height-top-bottom,max=Math.max(1,...window.bins.map(bin=>bin.total));
  const bar=(width-left)/Math.max(1,window.bins.length),y=count=>height-bottom-count/max*plot;
  const columns=window.bins.map((bin,i)=>{let below=0;const rects=Object.keys(kinds).map(type=>{const count=bin[type]??0;if(!count)return '';const result=`<rect x="${left+i*bar+bar*.15}" y="${y(below+count)}" width="${bar*.7}" height="${count/max*plot}" class="load-${type}${kind!=='all'&&kind!==type?' chart-muted':''}" rx="1"/>`;below+=count;return result;}).join('');const label=__ttUi`${window.hourly?new Date(bin.start+ZONE).toISOString().slice(11,16):day(bin.start)}${bin.end-bin.start>DAY?__ttUi(' 至 ')+day(bin.end-DAY):''} · ${bin.total} 次｜调用 ${bin.skill} · 读取 ${bin.read} · 手动 ${bin.manual}`;return `<g ${mini?'':__ttUi`id="skill-${e(idPrefix)}-bin-${bin.start}" tabindex="${selection?selection.start===bin.start?0:-1:i===0?0:-1}" role="button" aria-pressed="${selection?.start===bin.start}" aria-label="${label}，点选筛选记录" data-skill-action="date" data-start="${bin.start}" data-end="${bin.end}" data-chart-label="${label}" class="skill-chart-bin ${selection&&selection.start!==bin.start?'chart-unselected':''}"`}>
    ${mini?`<title>${label}</title>`:`<rect class="chart-hit" x="${left+i*bar}" y="${top-4}" width="${bar}" height="${plot+8}" rx="3"/>`}${rects||`<rect x="${left+i*bar+bar*.15}" y="${height-bottom-1}" width="${bar*.7}" height="1" class="load-empty"/>`}</g>`;}).join('');
  return `<svg class="${mini?'skill-spark':'skill-chart-svg'}" viewBox="0 0 ${width} ${height}" ${mini?'aria-hidden="true"':__ttUi('role="group" aria-label="按实际发生时间统计的调用与读取次数"')}>${mini?'':`<line x1="${left}" x2="${width}" y1="${top}" y2="${top}" class="chart-grid"/><line x1="${left}" x2="${width}" y1="${height-bottom}" y2="${height-bottom}" class="chart-grid"/><text x="0" y="${top+4}">${max}</text><text x="0" y="${height-bottom+3}">0</text>`}${columns}${mini?'':`<text x="${left}" y="${height-5}">${window.hourly?'00:00':short(window.start)}</text><text x="${left+(width-left)/2}" y="${height-5}" text-anchor="middle">${window.hourly?'12:00':short((window.start+window.end)/2)}</text><text x="${width}" y="${height-5}" text-anchor="end">${window.hourly?'23:00':short(window.end-DAY)}</text>`}</svg>`;
}
function chartPanel(preset,window,ui={},name=''){
  const selected=selectSkillEvents(window,ui),range=ui.skillRange,kind=ui.skillKind??'all';
  return __ttUi`<section class="skill-chart-panel" data-chart-skill="${e(name)}"><div class="skill-chart-heading"><div><span>读取趋势</span><strong>${selected.length}<small>次${range?' · '+short(range.start):''}</small></strong></div><div class="skill-chart-legend" role="group" aria-label="按读取类型筛选">${Object.entries(kinds).map(([type,label])=>`<button type="button" data-skill-action="kind" data-kind="${type}" aria-pressed="${kind==='all'||kind===type}"><i class="load-${type}"></i>${label} <b>${window.totals[type]}</b></button>`).join('')}</div></div>
    ${chart(window,{selection:range,kind,idPrefix:name||'overview',widthOverride:ui.skillChartWidth})}<div class="skill-chart-tooltip" role="status" hidden></div>
    <div class="skill-chart-selection" aria-live="polite"><span>${range?__ttUi`${short(range.start)}${range.end-range.start>DAY?' – '+short(range.end-DAY):''} · ${selected.length} 次读取${kind!=='all'?' · '+kinds[kind]:''}`:kind!=='all'?__ttUi`仅看${kinds[kind]}`:__ttUi`${new Set(window.events.map(r=>r.name)).size} 项 Skill 有读取记录`}</span><div><button type="button" data-skill-action="clear-chart" ${range||kind!=='all'?'':'disabled'}>全部日期与类型</button><button type="button" data-skill-action="events">查看记录 ↗</button></div></div></section>`;
}
export function renderSkillEvents(preset,ui,name){const names=name?new Set([name]):new Set(preset.skills.filter(s=>!ui.skillOrigin||ui.skillOrigin==='all'||s.provenance?.origin===ui.skillOrigin).map(s=>s.name)),window=skillWindow(preset,ui.skillPeriod??7,names);return __ttUi`<div class="skill-detail-title"><h2>${e(name||__ttUi('Skill 读取记录'))}</h2><p>${preset.scopeAll?__ttUi("全部预设共"):__ttUi("同预设最近")} ${preset.statistics.usage.sessions} 个已读会话。</p></div>${eventRecords(selectSkillEvents(window,ui),{open:true})}`;}
function pairButton(pair,from){return `<button type="button" class="skill-pair-button" data-skill-action="compare" data-left="${e(pair.left)}" data-right="${e(pair.right)}" ${from?`data-from="${e(from)}"`:''}><span><strong>${e(from?(pair.left===from?pair.right:pair.left):pair.left+' ↔ '+pair.right)}</strong><small>${e(pair.reason)}${pair.shared.length?' · '+e(pair.shared.slice(0,2).join('、')):''}</small></span><b>↗</b></button>`;}
function eventRecords(events,{open=false,links=true}={}){
  return __ttUi`<details class="skill-event-details selected-records" ${open?'open':''}><summary>所选范围的读取记录 <span>${events.length}</span></summary>${events.slice().reverse().map(row=>`<div><span>${full(row.time)}</span><strong>${kinds[row.kind]??e(row.kind)}</strong>${links?`<button data-skill-action="open" data-name="${e(row.name)}">${e(row.name)} ↗</button>`:''}<small>${e(row.sessionTitle??row.session)} · #${row.seq}</small></div>`).join('')||__ttUi('<p>这个范围没有观测到读取记录。</p>')}</details>`;
}
export function renderSkills(preset,data,ui,{onMapModel}={}){
  const analysis=preset.skillManagement,period=ui.skillPeriod??7,search=(ui.skillQuery??'').toLowerCase(),origin=ui.skillOrigin??'all';
  const current=preset.skills.filter(s=>(origin==='all'||s.provenance?.origin===origin));
  const asOf=preset.statistics.usage.asOf??preset.skillManagement?.capturedAt??Date.now();
  const currentNames=new Set(current.map(s=>s.name)),eventsBySkill=new Map(),currentSource=[];
  const pushEvent=(name,event)=>{
    if(event.time==null||event.time>asOf)return;
    let list=eventsBySkill.get(name);
    if(!list){list=[];eventsBySkill.set(name,list);}
    list.push(event);
    if(currentNames.has(name))currentSource.push(event);
  };
  if(Array.isArray(preset.skills)){
    for(const skill of preset.skills)for(const event of skill.usage?.events??[])pushEvent(skill.name,{...event,name:skill.name});
    for(const skill of preset.disabledSkills??[])for(const event of skill.usage?.events??[])pushEvent(skill.name,{...event,name:skill.name});
  }else{
    for(const event of preset.skillManagement?.events??[])pushEvent(event.name,event);
  }
  const window=buildSkillWindowFromEvents(currentSource,period,asOf),selected=selectSkillEvents(window,ui),counts=new Map();for(const event of selected)counts.set(event.name,(counts.get(event.name)??0)+1);
  const chartFiltered=ui.skillRange||ui.skillKind&&ui.skillKind!=='all';
  const rows=current.filter(s=>(!chartFiltered||counts.has(s.name))&&(!ui.skillActivity||ui.skillActivity==='all'||ui.skillActivity==='read'&&counts.has(s.name)||ui.skillActivity==='unread'&&!counts.has(s.name))&&(!ui.skillChanged||skillModifiedAfterRead(s))&&(!ui.skillUnused||s.usage.unusedCandidate)&&(!search||[s.name,s.description,s.sourceLabel].join(' ').toLowerCase().includes(search))).sort((a,b)=>ui.skillSort==='size'?b.bodyTokens-a.bodyTokens:ui.skillSort==='updated'?b.modifiedAt-a.modifiedAt:ui.skillSort==='last'?(b.usage.lastLoadedAt??0)-(a.usage.lastLoadedAt??0):(counts.get(b.name)??0)-(counts.get(a.name)??0)||a.name.localeCompare(b.name));
  const pairs=analysis?.pairs??[],relatedBySkill=new Map();
  for(const pair of pairs){
    for(const side of pair.left===pair.right?[pair.left]:[pair.left,pair.right]){
      let list=relatedBySkill.get(side);
      if(!list){list=[];relatedBySkill.set(side,list);}
      list.push(pair);
    }
  }
  return __ttUi`<div class="skills-heading"><div><h2>Skill 管理</h2><p>使用记录、内容大小与维护情况。</p></div><span>${preset.skills.length} 项当前 Skill</span></div><div class="skill-overview-strip"><span><b>${preset.skills.length}</b> 项当前 Skill</span><span>${preset.scopeAllWorkspaces?__ttUi('正文按来源去重'):__ttUi('正文合计')} <b>≈ ${n(preset.statistics.skillBodies)}</b> tokens</span><span>${preset.statistics.usage.sessions} 个同预设会话</span></div>
  <div class="skill-controls"><select id="skill-origin" aria-label="Skill 来源">${[['all',__ttUi('全部来源')],['official',__ttUi('DSH 官方')],['personal',__ttUi('我的内容')],['plugin',__ttUi('我的插件')]].map(([v,label])=>`<option value="${v}" ${v===origin?'selected':''}>${label}</option>`).join('')}</select></div>
  ${current.length?renderSkillLandscape(preset,current,counts,ui,chartPanel(preset,window,{...ui,skillChartWidth:globalThis.document?.getElementById('skill-management-panel')?.clientWidth||820}),data.demoExamples,onMapModel):`<div class="empty-state"><strong>${preset.skills.length?__ttUi('所选来源没有 Skill'):__ttUi('这个预设未配置 Skill 目录')}</strong></div>`}
  <div class="skill-findings-strip"><span>当前 Skill · ${preset.skills.length} 项</span><span>目录 ≈ ${n(preset.statistics.categories.find(c=>c.id==='skills').tokens)} tokens · 正文按需加载</span></div>
  ${ui.skillActivity&&ui.skillActivity!=='all'||ui.skillChanged?__ttUi`<div class="skill-list-selection"><span>列表筛选：${ui.skillChanged?__ttUi('最近读取后有修改'):ui.skillActivity==='read'?__ttUi('有读取记录'):__ttUi('无读取记录')}</span><button data-skill-action="clear-activity">清除 ×</button></div>`:''}<div class="skill-list-heading"><label class="skill-search"><span aria-hidden="true">⌕</span><input type="search" id="skill-query" aria-label="查找 Skill" placeholder="查找名称、用途或来源" value="${e(ui.skillQuery??'')}"></label><h3><span>${rows.length} 项</span></h3><label><input type="checkbox" id="skill-unused" title="样本中至少 3 个会话可见，且没有读取记录" ${ui.skillUnused?'checked':''}>未见使用</label><select id="skill-sort" aria-label="Skill 排序">${[['usage',__ttUi('按读取次数')],['last',__ttUi('按最近读取')],['updated',__ttUi('按文件修改时间')],['size',__ttUi('按正文大小')]].map(([v,label])=>`<option value="${v}" ${v===(ui.skillSort??'usage')?'selected':''}>${label}</option>`).join('')}</select></div>
  <div class="skill-manager-list">${rows.map(s=>{const related=relatedBySkill.get(s.name)??[],own=buildSkillWindowFromEvents(eventsBySkill.get(s.name)??[],period,asOf);return __ttUi`<article class="managed-skill"><button class="managed-skill-main" data-skill-action="open" data-name="${e(s.name)}"><span class="managed-skill-label"><strong>${e(s.name)}</strong><span class="managed-skill-description">${e(s.description)}</span><span class="skill-time-line">${badge(s)}<span>文件修改 ${short(s.modifiedAt)}</span><span>最近读取 ${short(s.usage.lastLoadedAt)}</span></span></span><span class="managed-skill-use">${chart(own,{mini:true})}<strong>${counts.get(s.name)??0}<small>次</small></strong></span><span class="managed-skill-size"><strong>${n(s.bodyTokens)}</strong><small>正文 tokens</small><span>目录 ${n(s.catalogTokens)}</span></span><span class="managed-arrow">›</span></button>${related.length?__ttUi`<button class="skill-related-link" data-skill-action="open" data-name="${e(s.name)}">${related.length} 项职责或约束线索${related.some(pair=>pair.references.length)?__ttUi(' · 含明确引用关系'):''} →</button>`:''}</article>`;}).join('')||__ttUi('<p class="skill-list-empty">没有符合当前筛选的 Skill。</p>')}</div>
  <p class="quiet-note">使用记录更新于 ${full(window.asOf)}。${preset.skills.some(s=>s.usage.untimed)?__ttUi('部分历史读取缺少发生时间，未画入图中。'):''}</p>`;
}
export function globalSkillPreset(data,preset,skill){
  if(!data?.presets)return preset;
  const parts=data.presets.flatMap(p=>[...p.skills,...p.disabledSkills??[]].filter(s=>s.name===skill.name).map(s=>({p,s})));
  const unique=rows=>[...new Map(rows.map(r=>[JSON.stringify([r.session,r.seq,r.time,r.kind]),r])).values()];
  const events=unique(parts.flatMap(({s})=>(s.usage?.events??[]).map(e=>({...e,name:skill.name}))));
  const samples=[...new Map(parts.flatMap(({s})=>s.usage?.samples??[]).map(s=>[s.session,s])).values()];
  const aggregate={...skill,usage:{...skill.usage,events,count:samples.reduce((sum,s)=>sum+s.count,0),visibleSessions:samples.filter(s=>s.visible).length,usedSessions:samples.filter(s=>s.count>0).length,lastLoadedAt:events.reduce((last,e)=>e.time==null?last:Math.max(last??0,e.time),null)}};
  return {...preset,name:__ttUi('全部预设'),scopeAll:true,skills:[aggregate],statistics:{...preset.statistics,usage:{...preset.statistics.usage,sessions:parts.reduce((n,{p})=>n+p.statistics.usage.sessions,0),asOf:Math.max(...parts.map(({p})=>p.statistics.usage.asOf??0))}},skillManagement:{...preset.skillManagement,events}};
}
export function renderSkillDetail(preset,skill,ui,documentBody,data){
  const global=globalSkillPreset(data,preset,skill),summary=global.skills.find(s=>s.name===skill.name)??skill;
  const variants=skill.variants??[],bodySkill=variants[ui.skillVariant??0]??skill;
  const window=skillWindow(global,ui.skillPeriod??7,new Set([skill.name]));
  return __ttUi`<div class="skill-detail-title">${badge(skill)}<h2>${e(skill.name)}</h2><p>${e(bodySkill.description)}</p></div>
  <div class="skill-global-summary"><strong>${summary.usage?.count??0}</strong><span>次读取</span><span class="skill-global-scope">全部预设</span></div>
  ${variants.length>1?__ttUi`<label class="skill-variant-picker">来源文件<select data-skill-variant="${e(skill.name)}">${variants.map((v,i)=>`<option value="${i}" ${i===(ui.skillVariant??0)?'selected':''}>${e(v.workspaceNames.join('、'))} · ${e(v.path)}</option>`).join('')}</select></label>`:''}
  <dl class="skill-facts"><div><dt>当前文件修改</dt><dd>${full(bodySkill.modifiedAt)}</dd></div><div><dt>此文件最近读取</dt><dd>${full(bodySkill.freshness?.lastLoadedAt??(variants.length>1?null:summary.usage?.lastLoadedAt))}</dd></div><div><dt>目录 / 正文</dt><dd>${n(bodySkill.catalogTokens)} / ${n(bodySkill.bodyTokens)} tokens</dd></div><div><dt>有读取的会话</dt><dd>${summary.usage?.usedSessions??0} 个</dd></div></dl>
  ${skillPresetControls(skill,data)}${chartPanel(global,window,ui,skill.name)}<section class="co-skill-entry"><div><h3>上下文重合</h3><p>与当前预设中的指令、工具说明及其他 Skill 一起对照。</p></div><button class="text-action" data-skill-action="context-overlap">查看相同片段与来源 ↗</button></section>
  <details class="skill-current-body"><summary>当前正文 <span>${n(bodySkill.bodyTokens)} tokens</span></summary><div class="document">${documentBody(bodySkill.body)}</div><div class="skill-file-path">${e(bodySkill.path)}</div></details>
  ${eventRecords(selectSkillEvents(window,ui),{open:Boolean(ui.skillRange),links:false})}`;
}
export function renderSkillComparison(preset,left,right,from){
  const pair=preset.skillManagement.pairs.find(p=>p.left===left&&p.right===right),a=preset.skills.find(s=>s.name===left),b=preset.skills.find(s=>s.name===right);
  if(!pair||!a||!b)return __ttUi('<p>当前比较项已变化，请重新选择。</p>');
  const evidence=pair.evidence;
  return __ttUi`${from?__ttUi`<button class="skill-back" data-skill-action="open" data-name="${e(from)}">← 返回 Skill</button>`:''}<div class="skill-detail-title"><span class="eyebrow">Description 对照</span><h2>${e(pair.reason)}</h2><p>这是待核对的候选，尚未判定两个 Skill 功能重复。</p></div><div class="description-pair">${[a,b].map(s=>__ttUi`<section>${badge(s)}<h3>${e(s.name)}</h3><p>${e(s.description)}</p><button data-skill-action="open" data-name="${e(s.name)}">查看正文与使用情况 ↗</button></section>`).join('')}</div>
  <section class="candidate-evidence"><h3>为什么列出这一对</h3><p>${e(pair.reason)}。${evidence.actions.length?__ttUi('共同任务：')+e(evidence.actions.join('、'))+'。':''}${evidence.objects.length?__ttUi('具体对象：')+e(evidence.objects.join('、'))+'。':''}${evidence.conflicts.length?__ttUi('需核对的相反约束：')+e(evidence.conflicts.join('、'))+'。':''}</p><blockquote>${e(evidence.left)}</blockquote><blockquote>${e(evidence.right)}</blockquote></section>
  <p class="quiet-note">仅比较当前描述；正文只用于识别明确引用。没有模型推理，不把分数当成语义相似百分比，也不自动合并或停用。</p>`;
}
export function renderSkillChecks(preset,examples,selected){
  const a=preset.skillManagement,r=a.repetitions,d=a.descriptions;
  return __ttUi`<div class="skill-detail-title"><span class="eyebrow">描述检查</span><h2>描述检查</h2><p>比较当前描述中的任务与约束，排除官方 Skill 之间的比较。</p></div>
  <section class="skill-review-section"><h3>职责或约束待核对 · ${a.pairs.length} 对</h3>${a.pairs.map(pair=>pairButton(pair)).join('')||__ttUi('<p class="skill-review-empty">当前没有待核对的描述候选。</p>')}
  <p>已比较 ${d?.compared??0} 对；跳过 ${d?.excluded.official??0} 对官方 Skill、${d?.excluded.reference??0} 对明确引用关系${d?.excluded.phase?'、'+d.excluded.phase+__ttUi(' 对不同触发阶段'):''}。</p>
  <details class="skill-method"><summary>检查依据与边界</summary><p>先统一词形和常见缩写，用稀疏词与短语特征检索；再同时核对具体对象、任务动作、覆盖程度、否定约束和触发阶段。仅共享 prompt、description 等通用词不会触发提示。</p><p>这是本地程序的保守筛选。改写较多、隐含意图和跨语言关系仍可能漏检；没有调用模型或下载模型。</p></details></section>
  <section class="skill-review-section"><h3>工具说明复述</h3><p>在 ${r.comparedTools}/${r.totalTools} 个工具的可读说明中比较长句原文。其余动态说明待运行时确认。</p>${r.checks.filter(c=>c.matches.length).map(c=>__ttUi`<button class="skill-pair-button" data-skill-action="open" data-name="${e(c.name)}"><span><strong>${e(c.name)}</strong><small>${c.matches.length} 段重复原文待核对</small></span><b>↗</b></button>`).join('')||__ttUi('<p class="skill-review-empty">当前未发现长句原文复述。</p>')}<div class="skill-comparison-note">遵循 Agent Experience：用途与发现入口要清楚，每项事实说明一次；关键约束保留在相关操作之前。工具名称引用、必要流程和补充材料不自动视为赘述。</div></section>${renderOverlapExamples(examples,selected)}`;
}
