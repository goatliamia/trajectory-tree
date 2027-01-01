// Small, deterministic projections of recorded calls. No runtime execution or
// dependency on the optional statistics UI. Line measures follow rc.2 stats-fold.
export function feedbackArgs(value){if(typeof value==='string'){try{return JSON.parse(value);}catch{return {};}}return value&&typeof value==='object'?value:{};}
export function feedbackLineCount(text){if(!text)return 0;let count=1;for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10)count++;return text.endsWith('\n')?count-1:count;}
export function feedbackLineDelta(before,after){
  const a=before===''?[]:before.split('\n'),b=after===''?[]:after.split('\n');
  if(!a.length||!b.length)return {added:b.length,removed:a.length};
  if(a.length>400||b.length>400)return {added:Math.max(0,b.length-a.length),removed:Math.max(0,a.length-b.length),approximate:true};
  let previous=new Uint16Array(b.length+1),current=new Uint16Array(b.length+1);
  for(let i=1;i<=a.length;i++){for(let j=1;j<=b.length;j++)current[j]=a[i-1]===b[j-1]?previous[j-1]+1:Math.max(previous[j],current[j-1]);[previous,current]=[current,previous];current.fill(0);}
  return {added:b.length-previous[b.length],removed:a.length-previous[b.length]};
}
export function parseApplyPatchInput(text){
  if(typeof text!=='string')return null;
  let lines=text.trim().split(/\r?\n/);
  if(lines.length>=4&&/^<<['"]?EOF['"]?$/.test(lines[0].trim())&&lines.at(-1).trim().endsWith('EOF'))lines=lines.slice(1,-1);
  if(!lines.length||lines[0].trim()!=='*** Begin Patch')return null;
  const operations=[];let current=null,added=0,removed=0;
  for(let i=1;i<lines.length;i++){
    const line=lines[i],trimmed=line.trim();
    if(trimmed==='*** End Patch')break;
    if(trimmed==='*** End of File')continue;
    if(line.startsWith('*** Add File: ')){current={kind:'add',path:line.slice(14).trim(),added:0,removed:0};operations.push(current);}
    else if(line.startsWith('*** Update File: ')){current={kind:'update',path:line.slice(17).trim(),moveTo:null,added:0,removed:0};operations.push(current);}
    else if(line.startsWith('*** Move to: ')){if(current&&current.kind==='update')current.moveTo=line.slice(13).trim();}
    else if(line.startsWith('*** Delete File: ')){current={kind:'delete',path:line.slice(17).trim(),added:0,removed:0};operations.push(current);}
    else if(current){
      if(current.kind==='add'){if(line.startsWith('+')){current.added++;added++;}}
      else if(current.kind==='update'&&!line.startsWith('@@')){
        if(line.startsWith('+')){current.added++;added++;}
        else if(line.startsWith('-')){current.removed++;removed++;}
      }
    }
  }
  return operations.length?{operations,added,removed}:null;
}
export function inputToolMeasure(name,raw){
  const args=feedbackArgs(raw),pick=(...keys)=>keys.map(k=>args[k]).find(v=>typeof v==='string');
  if(name==='write'){const content=pick('content','text','file_text');return content==null?null:{kind:'change',added:feedbackLineCount(content),removed:0,basis:'write-input',state:'pending'};}
  if(name==='str_replace_editor'){
    if(args.command==='create'){const content=pick('file_text','content');return content==null?null:{kind:'change',added:feedbackLineCount(content),removed:0,basis:'write-input',state:'pending'};}
    if(args.command==='insert'){const inserted=pick('new_str','new_string');return inserted==null?null:{kind:'change',added:feedbackLineCount(inserted),removed:0,basis:'replacement-input',state:'pending'};}
    if(args.command==='str_replace'){
      const before=pick('old_str','old_string'),after=pick('new_str','new_string')??'';
      if(before==null)return null;
      const delta=feedbackLineDelta(before,after);
      return {kind:'change',added:delta.added,removed:delta.removed,...(delta.approximate?{approximate:true}:{}),basis:'replacement-input',state:'pending'};
    }
    return null;
  }
  if(name==='apply_patch'){
    const patch=parseApplyPatchInput(args.input);
    if(patch)return patch.added||patch.removed?{kind:'change',added:patch.added,removed:patch.removed,basis:'patch-input',state:'pending'}:null;
  }
  if(name==='edit'||name==='apply_patch'){
    const pairs=Array.isArray(args.edits)?args.edits:[args];let added=0,removed=0,known=0,approximate=false;
    for(const row of pairs){
      const value=(...keys)=>keys.map(key=>row?.[key]).find(v=>typeof v==='string');
      const before=value('old_string','old_str','old','oldText'),after=value('new_string','new_str','new','newText');
      if(before==null&&after==null)continue;
      const delta=known++<64?feedbackLineDelta(before??'',after??''):{added:Math.max(0,feedbackLineCount(after??'')-feedbackLineCount(before??'')),removed:Math.max(0,feedbackLineCount(before??'')-feedbackLineCount(after??'')),approximate:true};
      added+=delta.added;removed+=delta.removed;approximate ||= delta.approximate===true;
    }
    return known?{kind:'change',added,removed,...(approximate?{approximate:true}:{}),basis:'replacement-input',state:'pending'}:null;
  }
  return null;
}
export function settleToolMeasure(name,measure,output,status){
  if(measure?.kind==='change')return {...measure,state:status==='error'?'attempted':'returned'};
  if(typeof output!=='string')return null;
  return name==='read'?{kind:'read',lines:feedbackLineCount(output),basis:'recorded-result',state:status}:
    {kind:'output',chars:output.length,basis:'recorded-result',state:status};
}
export function safeFeedbackText(value){
  return String(value??'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
    .replace(/((?:[?&]|\b)(?:token|access_token|refresh_token|api[_-]?key|password|secret)["']?\s*[=:]\s*["']?)([^\s"'&#<>]+)/gi,(_m,key,secret)=>key+'•'.repeat(Math.min(secret.length,512)))
    .replace(/(\bBearer\s+|\bsk-)([a-z0-9._~+/=-]+)/gi,(_m,key,secret)=>key+'•'.repeat(Math.min(secret.length,512)));
}
export function diagnosticFrame(source,diagnostic){
  const line=Number(diagnostic.line),column=Number(diagnostic.column);
  const result={kind:diagnostic.kind??'syntax',origin:diagnostic.origin??'recorded-output',message:safeFeedbackText(diagnostic.message).slice(0,500),
    id:String(diagnostic.id??'').slice(0,100),file:safeFeedbackText(diagnostic.file??'').slice(0,240),
    line:Number.isSafeInteger(line)&&line>0?line:null,column:Number.isSafeInteger(column)&&column>0?column:null,lines:[]};
  if(typeof source!=='string'||!result.line||source.length>65536)return result;
  const lines=source.split(/\r?\n/);if(result.line>lines.length)return result;
  // If native output names a different file/wrapper, the caller passes no source.
  for(let number=Math.max(1,line-2);number<=Math.min(lines.length,line+2);number++){
    const raw=lines[number-1],start=number===line&&column>170?Math.max(0,column-90):0;
    const safe=safeFeedbackText(raw),text=safe.slice(start,start+220);
    result.lines.push({number,text,left:start>0,right:safe.length>start+220,error:number===line,
      column:number===line&&result.column&&safe.length===raw.length&&column<=raw.length+1?Math.max(1,column-start):null});
  }
  return result;
}
export function recordedDiagnostics({name,output,source,program=false}={}){
  const text=String(output??'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').slice(0,96000),rows=[];
  if(!text)return rows;
  const ptc=/code run failed \(([^)]+)\):\s*([^\n]*)/i.exec(text);
  if(program||/^(?:cua_)?run_?code$/i.test(name??'')){
    if(!ptc)return [];
    const failure=text.slice(ptc.index).split(/\n(?:Captured output:|File sandbox:)/)[0];
    const errorType=/^(?:Error:\s*)?([A-Za-z][A-Za-z0-9]*(?:Error|Exception))\b/.exec(ptc[2])?.[1];
    const kind=errorType==='ToolCallError'?'ptc-tool':/^(?:SyntaxError|IndentationError|TabError|TransformError)$/.test(errorType??'')?'ptc-syntax':'ptc-runtime';
    const sourceLine=/(?:^|\n)([^\n]*(?:ptc-program|\.ptc-repl-\d+)\.js):(\d+)(?::(\d+))?\r?\n([^\n]*)\r?\n([ \t]*\^+)/.exec(failure);
    const stack=/(?:\bat\s+(?:[^()\n]*\()?)([^()\n]+?):(\d+):(\d+)\)?(?:\n|$)/.exec(failure);
    const python=/File "([^"\n]+)", line (\d+)/.exec(failure);
    const site=sourceLine?{file:sourceLine[1],line:+sourceLine[2],column:sourceLine[3]?+sourceLine[3]:sourceLine[5].indexOf('^')+1}:stack?{file:stack[1],line:+stack[2],column:+stack[3]}:python?{file:python[1],line:+python[2]}:{};
    // V8 wrappers/transpilation can shift coordinates. Highlight submitted code
    // only when the runtime printed the same line at the reported position.
    const aligned=sourceLine&&typeof source==='string'&&source.split(/\r?\n/)[site.line-1]?.trim()===sourceLine[4].trim();
    rows.push(diagnosticFrame(aligned?source:null,{...site,kind,message:ptc[2],origin:'dsh-ptc'}));
    return rows;
  }
  const core=/^\s*(\d+)\s*\|\s?(.*)$/m.exec(text);
  const legacy=/(?:At line:|所在位置 行:)\s*(\d+)\s+(?:char:|字符:)\s*(\d+)/i.exec(text);
  if((core||legacy)&&/(?:^ParserError:|CategoryInfo\s*:\s*ParserError:)/m.test(text)){
    const id=/FullyQualifiedErrorId\s*:\s*([\w.]+)/.exec(text)?.[1]??/^([\w.]+Error):/m.exec(text)?.[1]??'PowerShell';
    const line=core?+core[1]:+legacy[1];
    const tail=core?text.slice(core.index+core[0].length).split(/\r?\n/):[];
    const pointer=tail.find(s=>/^\s*\|\s*[~^]/.test(s));
    const column=legacy?+legacy[2]:pointer?pointer.slice(pointer.indexOf('|')+2).search(/[~^]/)+1:null;
    const legacyLines=legacy?text.slice(legacy.index).split(/\r?\n/).filter(s=>s.trim()&&!/^\s*(?:At line:|所在位置|\+|\[exit code:)/.test(s)):[];
    const message=tail.filter(s=>/^\s*\|\s*[^~^\s]/.test(s)).map(s=>s.replace(/^\s*\|\s*/,''))
      .join(' ').slice(0,500)||legacyLines.join(' ').slice(0,500)||id;
    const file=/^\w+Error:\s+([^\r\n]+\.ps1):\d+/m.exec(text)?.[1];
    const aligned=!file&&typeof source==='string'&&(legacy||source.split(/\r?\n/)[line-1]?.trim()===core[2].trim());
    rows.push(diagnosticFrame(aligned?source:null,{file,line,column,message,id,kind:/ParserError/.test(text)?'syntax':'runtime',origin:'powershell-output'}));
  }
  const remote=/^(?:ssh\s*:\s*)?bash:\s*(?:-c:\s*)?line (\d+):\s*(.*(?:syntax error|unexpected end|unexpected EOF).*)$/m.exec(text);
  if(remote)rows.push(diagnosticFrame(null,{line:+remote[1],message:remote[2],kind:'remote-syntax',origin:'remote-shell-output'}));
  for(const m of text.matchAll(/^([^\r\n]+?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/gm)){
    rows.push(diagnosticFrame(null,{file:m[1],line:+m[2],column:+m[3],id:m[4],message:m[5],kind:'compiler',origin:'typescript-output'}));if(rows.length>=3)break;
  }
  return rows.slice(0,3);
}
export function feedbackEscape(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
export function feedbackNumber(n){return n>=1000?(n/1000).toFixed(n>=10000?0:1)+'k':String(n);}
export function toolMeasureParts(measure){
  if(!measure)return [];
  if(measure.kind==='change'){
    const planned=measure.state==='attempted'||measure.state==='pending',parts=[];
    if(planned)parts.push({text:measure.state==='attempted'?'计划':'待返回',tone:'muted'});
    if(measure.added>0)parts.push({text:(measure.approximate?'≈ ':'')+'+'+feedbackNumber(measure.added),tone:planned?'muted':'added'});
    if(measure.removed>0)parts.push({text:'−'+feedbackNumber(measure.removed),tone:planned?'muted':'removed'});
    if(parts.some(p=>p.tone!=='muted')||measure.added>0||measure.removed>0)parts.push({text:'行',tone:'muted'});
    return measure.added||measure.removed?parts:[];
  }
  const value=measure.kind==='read'?measure.lines:measure.chars;return value>0?[{text:feedbackNumber(value)+(measure.kind==='read'?' 行':' 字符'),tone:'muted'}]:[];
}
export function renderToolMeasure(measure){
  const parts=toolMeasureParts(measure);if(!parts.length)return '';
  const title=measure.kind==='change'?(measure.basis==='write-input'?'写入内容行数':measure.basis==='patch-input'?'补丁增删行数':'替换片段增删行数')+(measure.approximate?' · 大片段净变化近似':''):'工具返回的文本量';
  return '<span class="tt-tool-measure" title="'+feedbackEscape(title)+'">'+parts.map(p=>'<span class="tt-measure-'+p.tone+'">'+feedbackEscape(p.text)+'</span>').join(' ')+'</span>';
}
export function renderDiagnosticFrames(frames){
  return (frames??[]).slice(0,3).map(frame=>{
    const scope=({'ptc-syntax':'PTC 代码语法','ptc-runtime':'PTC 运行反馈','ptc-tool':'PTC 内部工具反馈','remote-syntax':'远端脚本语法',syntax:frame.origin==='powershell-parser'?'静态语法检查':'语法反馈',runtime:'运行反馈',compiler:'编译反馈'})[frame.kind]??'错误位置';
    const site=[frame.file,frame.line?'第 '+frame.line+' 行'+(frame.column?' · 第 '+frame.column+' 列':''):''].filter(Boolean).join(' · ');
    return '<section class="tt-code-feedback"><header><span>'+scope+'</span>'+(site?'<strong>'+feedbackEscape(site)+'</strong>':'')+'</header>'+
      (frame.lines?.length?'<div class="tt-code-lines" role="region" aria-label="报错附近代码">'+frame.lines.map(row=>{
        const text=(row.left?'…':'')+row.text+(row.right?'…':'');
        const at=row.error&&row.column?Math.min(text.length,row.column-1+(row.left?1:0)):null;
        const width=at!=null&&text.codePointAt(at)>65535?2:1;
        const code=at==null?feedbackEscape(text):feedbackEscape(text.slice(0,at))+'<mark class="tt-code-hit">'+feedbackEscape(text.slice(at,at+width)||' ')+'</mark>'+feedbackEscape(text.slice(at+width));
        return '<div class="tt-code-line'+(row.error?' is-error':'')+'"><span class="tt-line-number">'+row.number+'</span><code>'+code+'</code></div>';
      }).join('')+'</div>':'')+'<p class="tt-code-reason">'+feedbackEscape(frame.message||frame.id)+(frame.id&&frame.id!==frame.message?'<small>'+feedbackEscape(frame.id)+'</small>':'')+'</p></section>';
  }).join('');
}
export function renderDiagnosticSummary(frames){
  const frame=(frames??[]).find(f=>f.line)??frames?.[0];if(!frame)return '';
  const scope=frame.kind==='remote-syntax'?'远端 ':frame.kind?.startsWith('ptc-')?'PTC ':frame.origin==='powershell-parser'?'解析 ':'';
  const file=frame.file?String(frame.file).split(/[\\/]/).at(-1):'';
  const at=frame.line?scope+(file?file+':':'L')+frame.line+(frame.column?':'+frame.column:''):scope;
  return '<span class="tt-feedback-peek"><b'+(frame.file?' title="'+feedbackEscape(frame.file)+'"':'')+'>'+feedbackEscape(at)+'</b> '+feedbackEscape(String(frame.message||frame.id).slice(0,120))+'</span>';
}
export function toolFeedbackCss(){return `.tt-tool-measure{display:inline-flex;gap:4px;font:11px var(--font-mono,monospace);white-space:nowrap}.tt-measure-added{color:var(--dsw-alias-state-success-primary,#22c55e)}.tt-measure-removed{color:var(--dsw-alias-state-error-primary,#ec1313)}.tt-measure-muted{color:var(--muted,#777)}.tt-feedback-peek{display:block;font-size:12px;line-height:1.5;color:var(--muted,#777);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:6px}.tt-feedback-peek b{color:#b84b50;font:11px var(--font-mono,monospace);font-weight:500}.tt-code-feedback{margin:15px 0;font-size:12px;min-width:0}.tt-code-feedback header{display:flex;gap:12px;flex-wrap:wrap;align-items:baseline;margin-bottom:9px}.tt-code-feedback header>span{color:#a2464b}.tt-code-feedback header>strong{font-weight:500;overflow-wrap:anywhere}.tt-code-lines{overflow:auto;background:var(--surface,#fafafa);padding:9px 0;border-radius:5px}.tt-code-line,.tt-code-caret{display:grid;grid-template-columns:38px minmax(max-content,1fr);line-height:1.7;font:12px/1.7 var(--font-mono,monospace);min-width:100%;width:max-content}.tt-code-line code,.tt-code-caret code{white-space:pre;padding:0 12px 0 8px;background:transparent;color:inherit;font:inherit}.tt-line-number{text-align:right;padding-right:8px;color:#999;user-select:none}.tt-code-line.is-error{background:#e5484d10;box-shadow:inset 2px 0 #e5484d}.tt-code-line.is-error .tt-line-number,.tt-code-caret{color:#c72b31}.tt-code-hit{background:transparent;color:inherit;text-decoration:underline wavy #c72b31;text-underline-offset:3px;display:inline-block;min-width:.65ch}.tt-code-reason{font-size:12px!important;line-height:1.65!important;color:#a2333a!important;margin:8px 0!important;overflow-wrap:anywhere}.tt-code-reason small{display:block;font:11px var(--font-mono,monospace);color:#888;margin-top:3px}`;}
export function toolFeedbackRuntime(){return [feedbackEscape,feedbackNumber,toolMeasureParts,renderToolMeasure,renderDiagnosticFrames,renderDiagnosticSummary].map(fn=>fn.toString()).join('\n')+'\nglobalThis.__trajectoryToolMeasure=renderToolMeasure;globalThis.__trajectoryMeasureParts=toolMeasureParts;globalThis.__trajectoryDiagnosticFrames=renderDiagnosticFrames;globalThis.__trajectoryDiagnosticSummary=renderDiagnosticSummary;';}
