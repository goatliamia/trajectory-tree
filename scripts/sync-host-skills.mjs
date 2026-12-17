import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {DIAGNOSIS_SKILLS,QUERY_SKILL} from '../skill/catalog.mjs';
const check=process.argv.includes('--check');let changed=false;
function emit(path,wanted){
 const file=new URL('../'+path,import.meta.url);let actual;try{actual=readFileSync(file,'utf8');}catch{}
 const expected=wanted.replaceAll('\r\n','\n');
 if(actual?.replaceAll('\r\n','\n')===expected)return;changed=true;
 if(check)console.error('Skill resource differs: '+path);else{mkdirSync(new URL('./',file),{recursive:true});writeFileSync(file,expected);}
}
function files(path){return readdirSync(new URL('../'+path,import.meta.url),{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(path+'/'+entry.name):[path+'/'+entry.name]);}
function dshFrontmatter(text, skill) {
 const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;
 if (!frontmatter.test(text)) throw new Error('Missing skill frontmatter: ' + skill.name);
 return text.replace(frontmatter, () => [
  '---',
  'name: ' + skill.name,
  'description: ' + JSON.stringify(skill.description),
  'whenToUse: ' + JSON.stringify(skill.whenToUse),
  '---',
  '',
 ].join('\n'));
}
const hosts={
 project:{base:'.agents/skills',prefix:'../../../'},
 codex:{base:'plugin/codex/skills',prefix:'../../../../'},
 pi:{base:'plugin/portable-tools/skills',prefix:'../../../../'},
 claude:{base:'plugin/claude/skills',prefix:'../../../../'},
 antigravity:{base:'plugin/antigravity/skills',prefix:'../../../../'},
 dsh:{base:'plugin/trajectory-tools/skills',prefix:'../../',dsh:true},
 'dsh-project':{base:'.dsh/skills',prefix:'../../../',dsh:true},
};
const hostLabels={codex:'Codex',pi:'Pi',claude:'Claude Code',antigravity:'Antigravity'};
for(const [host,{base,prefix,dsh}]of Object.entries(hosts))for(const skill of dsh?[...DIAGNOSIS_SKILLS,QUERY_SKILL]:DIAGNOSIS_SKILLS){
 for(const path of files('skill/'+skill.name)){
  let text=readFileSync(new URL('../'+path,import.meta.url),'utf8')
    .replace(/<!-- host:dsh -->\r?\n([\s\S]*?)<!-- \/host:dsh -->\r?\n?/g,(_block,body)=>dsh?body:'');
  if(path.endsWith('/SKILL.md')){
   if(dsh)text=dshFrontmatter(text,skill);
   if(hostLabels[host])text=text.replace(/^description: /m,'description: '+hostLabels[host]+'：');
   text=text.replaceAll('../../report/',prefix+'report/');
   if (['codex', 'claude', 'antigravity'].includes(host)) {
    if (host === 'antigravity') {
     text += '\n通过 CLI 取证：优先从 `<user_information>` 读取当前 `Conversation ID`（或先用 `trajectory_search` 的 `view: "sessions"` 检索本地会话），将查询参数写入 `args.json`（或 `--args`），用 Node 运行本技能目录相对路径 `' +
      prefix + 'bin/trajectory-tree.mjs query --host antigravity --session <conversation-id> --tool <工具名> --request <args.json>`。工具声明用 `--tool schema` 获取。\n';
     if (skill.name === 'context-profile') {
      text += '\n扫描 Antigravity 静态上下文、64 字符连续重合片段、同名技能冲突与近 30 天真实调用率：运行本技能目录相对路径 `' +
       prefix + 'bin/trajectory-tree.mjs context-profile --workspace "<工作区路径>" --json`。涉及插件启停时，严禁直接读写 `~/.gemini/config/config.json`，统一向用户提供 `[<插件名>](customization://<dir>)` 链接在插件页切换；短约束沉淀到 `GEMINI.md` 或 `AGENTS.md`，多步规程下沉到 `.agents/skills/`。\n';
     } else if (skill.name === 'trace-analysis') {
      text += '\n在 Antigravity 中沉淀可复用知识时：短约束合并入 `GEMINI.md` 或 `AGENTS.md`，多步流程沉淀入 `.agents/skills/`；涉及插件启停时提供 `[<插件名>](customization://<dir>)` 链接，严禁手改 `~/.gemini/config/config.json`。\n';
     }
    } else {
     const source = host === 'claude' ? ' --file "<transcript_path>"' : '';
     const binding = host === 'claude' ? '优先使用草稿中的 transcript 路径，其次使用会话绑定提供的路径。' : '默认当前会话，指定会话加 `--thread ID`。';
     text += '\n通过 CLI 取证：将查询参数写入 `args.json`，用 Node 运行本目录相对路径 `' +
       prefix + 'scripts/trajectory-query.mjs --host ' + host + source + ' --tool <工具名> --request <args.json>`。' +
       binding + '工具声明用 `--tool schema` 获取。\n';
    }
   }
   if(!dsh)text+='\n需要 HTML 报告时读[组件用法]('+prefix+'report/AUTHORING.md)；其中报告 CLI 位于本目录相对路径 `'+prefix+'scripts/trajectory-report.mjs`。\n';
   if(!dsh)text+='\n草稿带有取证快照时，查询 CLI 使用 `--host '+(host==='project'?'codex|pi|claude|antigravity':host)+' --evidence "<快照路径>"`，保留草稿参数。快照固定了图中记录，不改用正在增长的会话文件。\n';
  }
  emit(base+'/'+skill.name+path.slice(('skill/'+skill.name).length),text);
 }
}
const antigravityCtxSkill = [
 '---',
 'name: ctx',
 'description: Antigravity：查看当前会话的实时上下文窗口占用、7 类提示构成、缓存命中率与订阅配额余量，并提供一键打开轨迹树侧栏面板的胶囊入口。当用户输入 /ctx 或询问当前对话用了多少 Token、配额还剩多少、上下文里装了什么时使用。',
 '---',
 '',
 '# 当前上下文与订阅配额快照（/ctx）',
 '',
 '1. 从 `<user_information>` 读取当前 `Conversation ID` 与工作区路径，用 Node 运行本技能目录相对路径 `../../../../bin/trajectory-tree.mjs ctx --session <conversation-id> --workspace "<工作区路径>" --json`。',
 '2. 用精炼的结构化要点汇报实测结果（缺失字段保持未记录，不编造零值）：',
 '   - **窗口水位与吞吐**：当前窗口占用（`used / capacity` 及百分比）、缓存命中率、轮次数与流式吐字速度（tok/s）；',
 '   - **最近请求 7 类构成**：按体积排序指出主要占用来源（如工具输出、模型输出、技能内容、工具定义、系统提示、运行时注入）及体积最大的前 3 个条目；',
 '   - **订阅配额余量**（当 `quota.available` 为 `true` 时）：列出各模型组的剩余百分比与重置时间。',
 '3. 在回复末尾附上侧栏面板胶囊链接，方便用户在右侧辅助栏打开完整可视化看板（树图、执行路径与单对话 Eval）：',
 '   - `[轨迹树](sidecar://trajectory-tree/context_board/)`',
 '',
].join('\n');
emit('plugin/antigravity/skills/ctx/SKILL.md', antigravityCtxSkill);
emit('plugin/trajectory-tools/skills/catalog.json',JSON.stringify({query:QUERY_SKILL,diagnostics:DIAGNOSIS_SKILLS},null,2)+'\n');
emit('plugin/trajectory-tools/report/WRITING.md',readFileSync(new URL('../report/WRITING.md',import.meta.url),'utf8'));
if(check&&changed)process.exitCode=1;
