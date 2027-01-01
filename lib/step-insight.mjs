import { ui } from "./i18n.mjs";
const insightText = (value, limit = 120) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
};
const insightFile = value => String(value || '').replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/');
// 结果摘要:先读已知的计数字段,读不到再取返回正文的第一行。这里不猜语义,只把已有内容说清楚。
function insightDigest(value, text) {
  if (value && typeof value === 'object') {
    const labels = [['turns', ui('轮')], ['steps', ui('步')], ['calls', ui('次调用')], ['returned', ui('条结果')],
      ['hitCount', ui('条命中')], ['total', ui('条记录')], ['totalEntries', ui('条记录')], ['events', ui('条事件')],
      ['sessions', ui('个会话')], ['nodes', ui('个节点')], ['edges', ui('条关系')]];
    const source = value.summary && typeof value.summary === 'object' ? { ...value, ...value.summary } : value;
    const parts = [];
    for (const [key, label] of labels) {
      const count = source?.[key];
      if (Number.isFinite(count) && count > 0 && parts.length < 3) parts.push(count + ' ' + label);
    }
    if (parts.length) return ui('返回 ') + parts.join(' · ');
  }
  const line = String(text || '').split(/\r?\n/).map(row => row.trim()).find(Boolean) || '';
  return line ? insightText(line, 110) : '';
}
function insightJSON(excerpt) {
  if (!excerpt || excerpt.omitted > 0) return null;
  try { const value = JSON.parse(excerpt.text); return value && typeof value === 'object' ? value : null; } catch { return null; }
}
function commandArgument(command, key) {
  const match = String(command).match(new RegExp('(?:^|\\s)-' + key + '\\s+(?:"([^"]+)"|\\x27([^\\x27]+)\\x27|([^\\s;|]+))', 'i'));
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
}
function commandSubject(command, verb) {
  const match = String(command).match(new RegExp('\\b' + verb + '\\s+(?:(?:-Path|-LiteralPath)\\s+)?(?:"([^"]+)"|\\x27([^\\x27]+)\\x27|([^\\s;|]+))', 'i'));
  const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
  return value.startsWith('-') ? '' : value;
}
function editPreview(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string' || before === after) return null;
  const bounded = text => text.split(/\r?\n/).slice(0, 600).join('\n').slice(0, 48000);
  const a = bounded(before), b = bounded(after);
  return { before: a, after: b, partial: a !== before.replace(/\r\n/g, '\n') || b !== after.replace(/\r\n/g, '\n') };
}
export function describeCall(call) {
  const args = insightJSON(call.args) || {}, result = insightJSON(call.result);
  const name = call.name || ui('工具');
  const patchPaths = name === 'apply_patch' && typeof args.input === 'string'
    ? [...args.input.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm)].map(m => m[1].trim()).filter(Boolean)
    : [];
  const target = call.target || args.file_path || args.path || args.filePath || patchPaths[0] || '';
  const file = insightFile(target), text = call.result?.text || '';
  let title = ui('调用 ') + name, outcome = '', detail = '', preview = null;
  if (['read', 'read_file', 'read_text_file', 'read_image'].includes(name) || (name === 'str_replace_editor' && args.command === 'view')) {
    title = (name === 'read_image' ? ui('查看图片 ') : ui('读取 ')) + (file || ui('文件'));
    const range = text.match(/Showing lines (\d+)-(\d+) of (\d+)/);
    if (range) outcome = ui('返回第 ') + range[1] + '–' + range[2] + ui(' 行，文件共 ') + range[3] + ui(' 行。');
    else if (/<type>file<\/type>/.test(text)) outcome = ui('返回了文件内容。');
    if (Number.isFinite(args.offset)) detail = ui('请求从第 ') + args.offset + ui(' 行开始') + (Number.isFinite(args.limit) ? ui('，最多 ') + args.limit + ui(' 行') : '');
  } else if (['edit', 'write', 'write_file', 'apply_patch', 'multi_edit', 'str_replace_editor'].includes(name)) {
    const isCreate = name === 'write' || name === 'write_file' || (name === 'str_replace_editor' && args.command === 'create');
    title = (isCreate ? ui('写入 ') : ui('修改 ')) + (file || ui('文件')) + (name === 'apply_patch' && patchPaths.length > 1 ? ui(' 等 ') + patchPaths.length + ui(' 个文件') : '');
    if (/\b(?:updated|written|created) successfully\b|Successfully (?:wrote|updated|applied)|^(?:Added|Updated|Deleted|Moved):/im.test(text)) outcome = ui('工具确认文件已更新。');
    if (name === 'edit') preview = editPreview(args.old_string, args.new_string);
    else if (name === 'str_replace_editor' && args.command === 'str_replace') preview = editPreview(args.old_str, args.new_str ?? '');
    if (preview) detail = args.replace_all ? ui('替换所有匹配片段') : ui('替换指定文本片段');
  } else if (name === 'trajectory_read' || name === 'session_event_read') {
    const range = result?.requested;
    title = range && Number.isFinite(range.from) && Number.isFinite(range.to)
      ? ui('读取会话记录 #') + range.from + '–' + range.to
      : Number.isFinite(args.seq) ? ui('读取会话记录 #') + args.seq + (name === 'trajectory_read' ? ui(' 附近') : '') : ui('读取会话记录');
    if (Number.isFinite(result?.returned)) outcome = ui('返回 ') + result.returned + ui(' 条事件记录。');
    const event = result?.events?.find(e => e.seq === args.seq);
    if (event) detail = ui('目标记录 #') + event.seq + '：' + ({ 'user/message': ui('用户消息'), 'assistant/message': ui('模型回复'), 'tool/call': ui('工具调用'), 'tool/result': ui('工具返回'), 'agent/inbox/spliced': ui('待处理消息队列变更') }[event.type] || event.type);
  } else if (['trajectory_search', 'session_search', 'session_event_search', 'web_search', 'grep', 'glob'].includes(name)) {
    const query = Array.isArray(args.queries)
      ? args.queries.filter(v => typeof v === 'string').join(' / ')
      : (args.query ?? args.pattern ?? args.q ?? '');
    title = (name.startsWith('trajectory') || name.startsWith('session') ? ui('搜索会话') : name === 'web_search' ? ui('搜索网页') : ui('查找文件内容')) +
      (query ? '“' + insightText(query, 55) + '”' : '');
    if (Number.isFinite(result?.hitCount)) outcome = ui('命中 ') + result.hitCount + ui(' 条') + (Number.isFinite(result.returned) ? ui('，本次返回 ') + result.returned + ui(' 条') : '') + '。';
    else if (Number.isFinite(result?.returned)) outcome = ui('本次返回 ') + result.returned + ui(' 条结果。');
    const hit = result?.items?.find(item => typeof item.text === 'string' && item.text.trim());
    if (hit) detail = ui('命中摘录：') + insightText(hit.text, 100);
  } else if (['pwsh', 'bash', 'run_code', 'cua_run_code'].includes(name)) {
    const command = args.command || args.code || '';
    const read = commandSubject(command, 'Get-Content'), path = commandArgument(command, 'Path'), pattern = commandArgument(command, 'Pattern');
    if (/\bSelect-String\b/i.test(command) && pattern) title = ui('查找“') + insightText(pattern, 45) + '”' + (path ? ' · ' + insightFile(path) : '');
    else if (read) title = ui('读取 ') + insightFile(read);
    else {
      const script = command.match(/\bnode\s+['"]?([^'"\s;|]+\.m?js)\b/i);
      title = script ? ui('运行 ') + insightFile(script[1]) : ui('运行命令');
      if (!script && args.description) detail = ui('调用方说明：') + insightText(args.description, 95);
    }
    const found = [...new Set([...text.matchAll(/^([^\r\n:<>]+\.(?:[cm]?js|tsx?|css|json)):\d+:/gm)].map(m => insightFile(m[1])))];
    if (found.length) outcome = ui('输出定位到 ') + found.slice(0, 3).join('、') + (found.length > 3 ? ui(' 等文件') : '') + '。';
    const reported = text.split(/\r?\n/).find(line => /^(?:PASS\b|FAIL\b|Tests?\s+(?:passed|failed)|Test Files\s)/i.test(line.trim()));
    if (reported) outcome = ui('命令输出报告：') + insightText(reported, 110);
    if (!outcome && text.trim()) outcome = ui('命令返回了输出。');
  } else if (name === 'web_fetch') {
    try { const url = new URL(args.url); title = ui('读取网页 ') + url.hostname + url.pathname; } catch { title = ui('读取网页'); }
  } else if (name === 'skill') {
    const skillName = (text.match(/name="([^"]+)"/) || [])[1];
    title = ui('读取 Skill') + (skillName ? ' · ' + insightText(skillName, 40) : '');
    if (text.trim()) {
      outcome = ui('返回了 Skill 正文。');
      detail = ui('正文 ') + text.trim().length + ui(' 字符');
    }
  } else if (name === 'trajectory_inspect') {
    const kind = String(args.view || 'overview');
    title = ({ overview: ui('查看执行统计'), latency: ui('查看耗时分布'), cost: ui('查看用量与缓存'), repeats: ui('查看反复尝试'), io: ui('查看工具与文件'), context: ui('查看上下文构成') })[kind] || ui('查看执行统计');
    const summary = result?.summary && typeof result.summary === 'object' ? result.summary : null;
    if (summary) {
      const parts = [];
      if (Number.isFinite(summary.turns)) parts.push(summary.turns + ui(' 轮'));
      if (Number.isFinite(summary.steps)) parts.push(summary.steps + ui(' 步'));
      if (Number.isFinite(summary.calls)) parts.push(summary.calls + ui(' 次调用'));
      if (parts.length) outcome = ui('覆盖 ') + parts.join(' · ');
    }
    if (!outcome && Number.isFinite(result?.totalEntries)) outcome = ui('返回 ') + result.totalEntries + ui(' 条记录。');
  } else if (name === 'trajectory_graph') {
    title = ui('查看记录关系');
    outcome = insightDigest(result, text);
  } else if (name === 'trajectory_trace') {
    title = ui('查看会话谱系');
    outcome = insightDigest(result, text);
  } else if (name === 'cordis_inspect') {
    title = args.query ? ui('查询运行时状态') : ui('查看可用查询');
    if (args.query) detail = ui('查询：') + insightText(typeof args.query === 'string' ? args.query : JSON.stringify(args.query), 100);
    outcome = insightDigest(result?.data ?? result, text);
  } else if (name === 'cordis_inspect_query') {
    title = ui('查询运行时状态');
    if (args.query) detail = ui('查询：') + insightText(typeof args.query === 'string' ? args.query : JSON.stringify(args.query), 100);
    outcome = insightDigest(result?.data ?? result, text);
  } else if (name === 'cordis_inspect_list') {
    title = ui('查看可用查询');
    outcome = insightDigest(result?.data ?? result, text);
  } else if (name === 'plugin_manager') {
    title = ui('管理插件') + (args.action ? ' · ' + insightText(args.action, 30) : '');
    outcome = insightDigest(result, text);
  } else if (args.description) detail = ui('调用方说明：') + insightText(args.description, 100);
  const code = call.error?.code || call.error?.info?.code;
  let tone = 'normal';
  if (call.status === 'error') {
    tone = 'bad';
    outcome = ({
      FS_NOT_OBSERVED: ui('修改被拦住：还没有读取过目标文件，需要先读再改。'),
      FS_STALE_VERSION: ui('修改被拦住：文件在上次读取后发生了变化，需要重新读取。'),
      FS_SANDBOX_DENIED: ui('沙箱边界拦截了本次文件访问。'),
      SANDBOX_DENIED: ui('沙箱边界拦截了本次操作。'),
      SANDBOX_ESCALATION_REJECTED: ui('沙箱提权申请未获批准。'),
      SANDBOX_ESCALATION_CANCELLED: ui('沙箱提权审批已取消。'),
      SANDBOX_ESCALATION_UNAVAILABLE: ui('当前无法发起沙箱提权审批。'),
      AUTO_REVIEW_DENIED: ui('自动审核策略拒绝了本次调用。'),
      TOOL_TIMEOUT: ui('操作等待超时，未取得正常返回。'),
      SESSION_QUERY_PERSISTENCE_FAILED: ui('历史存储服务报错，本次读取没有完成。'),
      ABORTED_BEFORE_DISPATCH: ui('执行前已被取消，工具没有实际启动。'),
      TOOL_ABORTED_BEFORE_DISPATCH: ui('执行前已被取消，工具没有实际启动。'),
    })[code] || (ui('工具报错：') + insightText(text.replace(/^Error:\s*/i, '') || call.error?.message || code || ui('没有错误说明'), 130));
    if (preview) detail = ui('原计划') + detail;
  } else if (call.status === 'unknown' || call.resultSeq == null) {
    tone = 'unknown'; outcome = ui('没有对应的返回记录，暂时不能判断结果。');
  } else if (result?.ok === false) {
    tone = 'bad'; outcome = ui('工具已返回，但结果报告未成功') + (typeof result.error?.message === 'string' ? '：' + insightText(result.error.message, 100) : '。');
  } else if (!outcome) {
    // 结果被截断时只说明"有返回、较长",不把半截 JSON 里的数字当成结论。
    if (!text.trim()) outcome = ui('工具已返回，没有文字内容。');
    else if ((call.result?.omitted || 0) > 0) outcome = ui('已收到工具返回，结果较长；展开看前 10 行，原文见原始记录。');
    else outcome = insightDigest(result, text);
  }
  return { seq: call.seq, title: insightText(title, 110), target: target ? String(target) : null,
    outcome, detail, preview, tone, resultSeq: call.resultSeq, resultExcerpted: (call.result?.omitted || 0) > 0 };
}
export function stepInsight(turn, step, episodes, facts = {}) {
  const calls = step.calls.map(c => presentCallFact(c, facts[c.seq])), index = turn.steps.indexOf(step);
  const previous = turn.steps[index - 1], next = turn.steps[index + 1];
  const stepFor = seq => turn.steps.find(s => s.calls.some(c => c.seq === seq));
  const links = [];
  for (const e of episodes.filter(e => e.turn === turn.number)) for (const pair of e.pairs) {
    if (step.calls.some(c => c.seq === pair.failedSeq)) {
      const success = stepFor(pair.successSeq);
      if (success) links.push({ step: success.number, text: ui('同样的操作在第 ') + success.number + ui(' 步返回成功'), kind: 'recovery' });
    }
    if (step.calls.some(c => c.seq === pair.successSeq)) {
      const failed = stepFor(pair.failedSeq);
      if (failed) links.push({ step: failed.number, text: ui('这次补上了第 ') + failed.number + ui(' 步未成功的同样操作'), kind: 'recovery' });
    }
  }
  const uniqueLinks = links.filter((l, i) => links.findIndex(other => other.step === l.step && other.text === l.text) === i);
  const before = previous?.calls.filter(c => c.resultSeq != null && c.end <= step.start);
  const input = index === 0 ? { label: ui('本轮问题'), text: insightText(turn.prompts?.[0]?.text || turn.title || ui('没有记录到用户原文'), 120) }
    : before?.length ? { label: ui('此前拿到'), text: (before.length > 1 ? before.length + ui(' 项工具返回，其中：') : '') + presentCallFact(before[0], facts[before[0].seq]).outcome }
    : { label: ui('承接'), text: ui('继续第 ') + previous.number + ui(' 步之后的执行。') };
  const following = next ? { step: next.number, text: next.calls.length
    ? presentCallFact(next.calls[0], facts[next.calls[0].seq]).title + (next.calls.length > 1 ? ui(' 等 ') + next.calls.length + ui(' 项操作') : '')
    : next.reply ? ui('整理并给出回复') : ui('继续执行') } : null;
  const prose = step.reply?.text?.split(/\u0060{3}/)[0].replace(/(^|\n)#{1,6}\s+/g, '$1').replace(/\*\*|__|\u0060/g, '');
  return { calls, input, links: uniqueLinks, following, reply: step.reply?.text ? insightText(prose || ui('本步回复包含代码，可查看原文。'), 220) : null };
}

// Stored annotations may have been produced in another locale. Rebuild only
// their presentation from structured calls; never translate paths or results.
export function presentCallFact(call, fact) {
  if (globalThis.__trajectoryLocale !== 'en') return fact || describeCall(call);
  const described = describeCall(call);
  return fact ? { ...fact, title: described.title, outcome: described.outcome, detail: described.detail } : described;
}
