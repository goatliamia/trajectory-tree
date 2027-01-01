import {ui as __ttUi} from "./ui-locale.js";
export const diagnosisDirections = [
  {id:'repair',name:__ttUi('修复实现'),long:__ttUi('修复环境与实现'),description:__ttUi('核对代码、参数、依赖与配置'),color:'#3485ed'},
  {id:'recover',name:__ttUi('恢复观察'),long:__ttUi('恢复与观察'),description:__ttUi('核对保护、中断和后续处理'),color:'#1aaa91'},
  {id:'capability',name:__ttUi('补齐能力'),long:__ttUi('补齐能力'),description:__ttUi('核对缺失、加载状态与可调用性'),color:'#f59a36'},
  {id:'knowledge',name:__ttUi('保留方法'),long:__ttUi('保留可复用方法'),description:__ttUi('核对已验证方法的复用价值'),color:'#9561dd'},
];

export function directionReason(group,id) {
  const signal=group.signals?.find(signal=>signal.direction===id);
  if(signal)return signal.summary;
  if(id==='overall')return __ttUi('先核对任务目的、反馈含义与后续结果，判断是否值得继续复盘，再决定处理方向。');
  if(id==='knowledge')return __ttUi('核对已有指导、实际处理结果和复用条件，判断应更新原说明，还是提炼新的方法。');
  if(id==='capability')return __ttUi('从任务需要的动作出发，核对已有能力、加载状态、调用入口与权限，判断缺少的是能力还是使用条件。');
  if(id==='recover')return __ttUi('核对停止原因、已产生的效果和后续进展，判断是否需要恢复。');
  return __ttUi('沿原始输入和执行链定位问题，在对应的代码、配置或调用方式上验证改法。');
}

export function reviewFactors(group,id) {
  const signal=group.signals?.find(signal=>signal.direction===id);
  if(signal)return signal.factors;
  const factors = {
    repair: [__ttUi('原始参数、实际执行器与失败阶段'), __ttUi('相关配置、依赖、接口契约及版本（不动宿主官方工具语义）'), __ttUi('原执行链中的后续处理与复跑验证命令')],
    recover: [__ttUi('用户选择、中断来源与原操作的实际效果'), __ttUi('已有后续是否完成任务、是否还需要继续'), __ttUi('符合保护契约或工作区边界的下一步安全调用')],
    capability: [__ttUi('任务需要完成的具体动作与验收条件'), __ttUi('当时已安装、已加载、可发现、可调用的能力与权限'), __ttUi('阐述工具职责与低频兜底用途，明确用户需求后给出预设级关闭或启用意见（严禁修改官方工具语义）')],
    knowledge: [__ttUi('当时已经收到的说明及是否过期、冲突或难以使用'), __ttUi('实际奏效的处理步骤、成功对照与验证结果'), __ttUi('落盘位置路由：短事实改写/合并进 AGENTS.md，多步专项流程沉淀到按需 Skill')],
  };
  return factors[id] ?? [__ttUi('任务要求与实际结果'), __ttUi('原始反馈、执行条件及后续处理'), __ttUi('当时已有的能力和上下文供给')];
}

export function classificationNote(group) {
  const codes = {
    APPROVAL_REJECTED:__ttUi('宿主记录用户明确拒绝，不提供重新执行的授权。'),
    APPROVAL_CANCELLED:__ttUi('宿主记录审批取消；工具主体是否开始需沿记录核对。'),
    APPROVAL_UNAVAILABLE:__ttUi('宿主未取得可用审批服务或通道。'),
    TOOL_CONTEXT_UNAVAILABLE:__ttUi('工具需要的 Agent、服务或 turn 上下文不可用。'),
    UNKNOWN_TOOL:__ttUi('工具没有注册到当前调用入口，或不允许直接调用。'),
    TOOL_ACTIVATION_FAILED:__ttUi('宿主判断工具可用性时失败；不能据此认定工具未安装。'),
    INVALID_TOOL_OUTPUT:__ttUi('返回值没有满足工具的输出契约。'),
    UNSUPPORTED_SCHEMA:__ttUi('工具声明使用了当前适配器不支持的 Schema。'),
    ATTACHMENT_PROJECTION_UNSUPPORTED:__ttUi('当前投递路径不支持这类附件格式。'),
    ATTACHMENT_FILES_UNSUPPORTED:__ttUi('当前模型或投递路径不支持文件附件。'),
    FS_SANDBOX_DENIED:__ttUi('文件操作超出当前沙箱允许边界，被宿主拦截。'),
    SANDBOX_DENIED:__ttUi('命令或操作超出当前沙箱边界，被宿主拦截。'),
    SANDBOX_UNAVAILABLE:__ttUi('当前环境没有可用的沙箱执行器。'),
    SANDBOX_PREPARATION_FAILED:__ttUi('宿主准备沙箱运行环境时失败，目标操作未执行。'),
    SANDBOX_ESCALATION_REJECTED:__ttUi('宿主记录沙箱提权申请被拒绝，不提供越界执行授权。'),
    SANDBOX_ESCALATION_CANCELLED:__ttUi('宿主记录沙箱提权审批被取消。'),
    SANDBOX_ESCALATION_UNAVAILABLE:__ttUi('宿主当前无法提供沙箱提权审批通道。'),
    AUTO_REVIEW_DENIED:__ttUi('自动审核策略拒绝了本次调用，需核对策略规则与调用目标。'),
    HOST_NOT_ALLOWED:__ttUi('当前策略不允许在该执行宿主上运行此操作。'),
    HOST_UNAVAILABLE:__ttUi('目标执行宿主当前不可用，需核对连接与运行状态。'),
    HOST_UNSUPPORTED:__ttUi('目标执行宿主不支持当前工具能力。'),
    TOOL_REGISTRY_UNAVAILABLE:__ttUi('当前作用域未挂载可用的工具注册表。'),
    INVALID_TOOL_COMPOSITION:__ttUi('工具组合或注册方式违反宿主契约。'),
    CODE_RUN_UNAVAILABLE:__ttUi('程序执行模式当前不可用，需核对 PTC 运行时与配置。'),
    CODE_RESET_FAILED:__ttUi('程序运行环境重置失败，状态可能未清空。'),
    PTC_RUNTIME_UNAVAILABLE:__ttUi('PTC 运行时未挂载或当前不可用。'),
    PATCH_SYNTAX:__ttUi('补丁文本不符合 apply_patch 语法格式，未修改任何文件。'),
    FS_PATCH_MISMATCH:__ttUi('补丁上下文与当前文件内容不匹配，需先读取最新内容。'),
    PATCH_SYMLINK_SOURCE:__ttUi('补丁拒绝通过符号链接直接修改目标文件。'),
    PLAN_NOT_ACTIVE:__ttUi('当前会话未处于计划模式，不能退出计划模式。'),
    MODEL_DOES_NOT_SUPPORT_IMAGES:__ttUi('当前模型声明不支持图像输入。'),
    APP_ACCESS_DENIED:__ttUi('宿主策略拒绝访问目标桌面应用。'),
    SYSTEM_INPUT_DENIED:__ttUi('宿主策略拒绝发送系统级输入事件。'),
    STALE_SNAPSHOT:__ttUi('桌面快照已过期，需重新捕获后再操作。'),
    SKILL_NOT_FOUND:__ttUi('请求的 Skill 不存在、已不可用或被当前预设排除。'),
    SKILL_NOT_MODEL_INVOCABLE:__ttUi('该 Skill 声明为禁止模型自动调用。'),
    LSP_UNAVAILABLE:__ttUi('当前工作区未就绪可用的语言服务器。'),
  };
  return codes[group.code] ?? (group.focus==='input'?__ttUi('返回指向附件内容、类型或容量限制。'):group.focus==='lookup'?__ttUi('脚本与退出状态提示探测可能未命中，需核对搜索目的。'):group.interpretation ?? __ttUi('按原始反馈核对具体原因。'));
}

export function syntaxLabel(syntax) {
  return ({parsed:__ttUi('解析通过'),recovered:__ttUi('发现语法问题'),'not-configured':__ttUi('未配置解析器'),'not-selected':__ttUi('本次未解析'),
    'no-source':__ttUi('缺少原始脚本'),'time-budget':__ttUi('解析超时'),'input-budget':__ttUi('脚本超出解析范围'),
    'provider-unavailable':__ttUi('解析器不可用'),'pwsh-unavailable':__ttUi('未找到 PowerShell'),'provider-failed':__ttUi('解析未完成'),
    'protocol-mismatch':__ttUi('解析协议不匹配'),pending:__ttUi('解析结果不完整')})[syntax?.state] ?? __ttUi('未解析');
}

function sampleRecords(entries) {
  const chosen=[],seen=new Set();
  // Give each session a representative before adding adjacent records.
  for(const r of entries){if(!seen.has(r.session)){chosen.push(r);seen.add(r.session);}if(chosen.length===12)break;}
  for(const r of entries){if(chosen.length===12)break;if(!chosen.includes(r))chosen.push(r);}
  return chosen;
}
const ranges = values => [...new Set(values)].sort((a,b)=>a-b).reduce((out,no)=>{
  if(out.at(-1)?.to===no-1)out.at(-1).to=no;else out.push({from:no,to:no});return out;
},[]);

export function buildDiagnosisDraft({group,direction='overall',question='',preset='',sources=[]}) {
  const entries=group.entries??[],chosen=sampleRecords(entries),label=diagnosisDirections.find(d=>d.id===direction)?.long ?? __ttUi('综合核对');
  const selection=group.contextSelection;
  const measured=value=>value==null?__ttUi('未记录'):String(Math.round(value*10)/10)+(selection?.unit??'');
  const powershell=entries.some(r=>r.powerShell),execution=powershell||entries.some(r=>/^(?:cua_)?run_?code$/i.test(r.tool));
  const lines=[__ttUi`请诊断 ${preset} 预设下的「${group.label||group.tool||__ttUi('所选会话范围')}」。`,
    __ttUi`关注方向：${label}。`,
    __ttUi('若属正常探测、同轮已低成本自愈或遵从用户取消/拒绝，说明依据后直接结案；需调整时落到具体出口（宿主官方工具只评估预设级启停，严禁修改官方工具语义）。'),
    ...(question.trim()?[__ttUi`用户补充：${question.trim()}`]:[]),
    ...(selection?[__ttUi`所选 ${selection.records} 条记录；${selection.metric==='window'?__ttUi('窗口有效读数'):(selection.subject==='model'?__ttUi('请求'):__ttUi('调用'))+__ttUi('指标有效样本')} ${selection.samples} 条；观察 ${selection.metricLabel}。`,
      __ttUi`${selection.windowBasis??__ttUi('窗口')}范围：${selection.range?selection.range.from+'–'+selection.range.to+'%':__ttUi('全部已记录范围，缺失读数单列')}；模型：${selection.modelLabel}；工具：${selection.tool==='all'?__ttUi('全部工具'):selection.tool}。`]:[]),
    ...(selection?.comparisonBasis?[__ttUi`对照范围：${selection.comparisonBasis}。`,...(selection.comparisonRows??[]).map(row=>__ttUi`对照读数：${[row.tool,row.modelLabel].filter(Boolean).join(' · ')}；选区 ${measured(row.selected.value)}，n=${row.selected.n}；对照 ${measured(row.baseline.value)}，n=${row.baseline.n}。`)]:[]),
    __ttUi('使用 trace-analysis 分析此选区；处置方法见该 Skill 的 references/disposition.md。'),
    ...(execution?[__ttUi('相关专项方法：references/code-execution.md。')]:[]),
    ...(powershell?[__ttUi('相关专项方法：references/powershell.md。')]:[]),
    ...(['capability','knowledge'].includes(direction)?[__ttUi('供给核对入口：context-profile；结合选区当时的材料与能力。')]:[]),
    ...(group.signals?.find(signal=>signal.direction===direction)?.factors??[]).slice(0,3).map(factor=>__ttUi('程序线索的核对因素：')+factor),
    ...(group.code?[__ttUi`程序线索：${group.code}；${classificationNote(group)}`]:[]),
    ...(entries.length?[__ttUi`所选 ${group.recordCount??entries.length} 条记录，草稿带入 ${chosen.length} 条代表记录：`]:[__ttUi('按当前时间和项目筛选取证，也检查成功过程。')]),
  ];
  const bySource=new Map();
  for(const r of chosen){
    const key=JSON.stringify([r.session,r.cut]);if(!bySource.has(key))bySource.set(key,{session:r.session,cut:r.cut,rows:[]});bySource.get(key).rows.push(r);
    if(r.recordType==='request')lines.push(__ttUi`- ${r.session}，第 ${r.turn} 轮，请求 #${r.seq}；模型 ${r.modelLabel??__ttUi('未记录')}；输入 ${r.input??__ttUi('未记录')} tokens；首 token ${r.ttft??__ttUi('未记录')} ms；输出 ${r.output??__ttUi('未记录')} tokens。`);
    else lines.push(__ttUi`- ${r.session}，第 ${r.turn} 轮，调用 #${r.seq} → ${r.result==null?__ttUi('返回未记录'):'#'+r.result}；工具状态 ${r.status}；识别 ${r.code||__ttUi('未分类')}${r.reportedCode?__ttUi('；宿主码 ')+r.reportedCode:''}${r.exitCode!=null?__ttUi('；进程退出标记 ')+r.exitCode:''}${r.returned!=null?__ttUi('；同参后续 #')+r.returned:''}`);
    if(r.contextWindow)lines.push(__ttUi`  对应窗口：${r.contextWindow.ratio==null?__ttUi('未记录'):Number(r.contextWindow.ratio).toFixed(1)+'%'}；${r.contextWindow.basis}；已用 / 容量 ${r.contextWindow.used??__ttUi('未记录')} / ${r.contextWindow.capacity??__ttUi('未记录')}${r.contextWindow.request!=null?__ttUi('；关联请求 #')+r.contextWindow.request:''}${r.contextWindow.state==='outside-capacity'?__ttUi('；超出记录容量，待核对'):''}。`);
    if(selection?.subject==='model'&&r.requestRecord)lines.push(__ttUi`  请求 #${r.requestRecord.seq}：首 token ${r.requestRecord.ttft??__ttUi('未记录')} ms；输入 ${r.requestRecord.input??__ttUi('未记录')} tokens；输出 ${r.requestRecord.output??__ttUi('未记录')} tokens。`);
    if(r.command?.source)lines.push(__ttUi('  命令摘录：')+r.command.source.excerpt);
    if(r.evidence)lines.push(__ttUi('  反馈依据：')+(r.attributionBasis??__ttUi('记录'))+' · '+r.evidence);
    if(r.syntax)lines.push(__ttUi`  静态解析：${syntaxLabel(r.syntax)}${r.syntax.runtime?__ttUi('；解析器 ')+r.syntax.edition+' '+r.syntax.runtime:''}${r.syntax.sha256?__ttUi('；脚本 SHA-256 ')+r.syntax.sha256:''}`);
    for(const d of r.syntax?.diagnostics??[])lines.push(`  ${d.id} L${d.line??'?'}:${d.column??'?'} ${d.message}`);
  }
  lines.push(__ttUi('从以下实际查询开始，沿 snapshot 继续读取原文与关联记录：'));
  for(const {session,cut,rows} of bySource.values()){
    const tools=rows.filter(row=>row.recordType!=='request'),requests=[...new Map([...rows.filter(row=>row.recordType==='request'),...(selection?.subject==='model'?rows.map(row=>row.requestRecord).filter(Boolean):[])].map(row=>[row.seq,row])).values()];
    if(tools.length)lines.push(`trajectory_inspect(${JSON.stringify({session,cut,view:'io',seqs:tools.map(r=>r.seq),groupBy:'tool',limit:12,samples:false,format:'data'})})`);
    for(const turns of ranges(requests.map(row=>row.turn)))lines.push(`trajectory_inspect(${JSON.stringify({session,cut,view:'context',turns,format:'data'})})`);
    for(const request of requests.slice(0,3))lines.push(`trajectory_read(${JSON.stringify({session,cut,seq:request.seq,format:'linked'})})`);
    lines.push(`trajectory_read(${JSON.stringify({session,cut,seq:rows[0].seq,format:'linked'})})`);
    if(['capability','knowledge'].includes(direction)&&!requests.length)lines.push(`trajectory_inspect(${JSON.stringify({session,cut,view:'context',turns:{from:rows[0].turn,to:rows[0].turn},format:'data'})})`);
  }
  if(!entries.length)for(const source of sources.slice(0,8))for(const turns of ranges(source.turns).slice(0,3)){
    lines.push(`trajectory_inspect(${JSON.stringify({session:source.session,cut:source.cut,view:'overview',turns,groupBy:'turn',limit:12,samples:false,format:'data'})})`);
  }
  if(!entries.length&&sources.length)lines.push(__ttUi`完整选区共 ${sources.length} 个会话；以上为开始查询的位置，按问题扩展取证。`);
  lines.push(__ttUi('引用关键记录给出结论、具体出口（无需处置 / 修代码或配置 / 恢复调用 / 阐述职责后建议预设级启停工具 / 更新 AGENTS.md 或 Skill 具体位置）及原执行链验证方式。'));
  return lines.join('\n');
}
