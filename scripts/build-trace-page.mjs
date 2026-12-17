#!/usr/bin/env node
// Deterministically compile view/trace/ into plugin/analysis-view/lib/trace/{page.html,page.js,models/,fonts/}.
// Zero dependency on local .dsh/ session snapshots. Pass --check in CI to detect drift.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { visualTokenCss } from '../design/tokens.mjs';
import { toolColorRuntime, toolColorCss } from '../lib/tool-colors.mjs';
import { toolFeedbackRuntime, toolFeedbackCss } from '../lib/tool-feedback.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const traceSrc = join(root, 'view/trace');
const baseSrc = join(traceSrc, 'base');
const outDir = join(root, 'plugin/analysis-view/lib/trace');
const check = process.argv.includes('--check');

const read = (dir, name) => readFileSync(resolve(dir, name), 'utf8').replace(/\r\n/g, '\n');

let branch = read(baseSrc, 'branches.js');
function between(start, end, replacement) {
  const a = branch.indexOf(start), b = branch.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error('Renderer seam changed: ' + start);
  branch = branch.slice(0, a) + replacement + branch.slice(b);
}
between(
  '    if(!detail&&showErrors){',
  '    const nodeSpecs=[];',
  '    if(showInterrupt)html+=reviewRetries(mapTime,base,visible);\n    if(showErrors){const result=reviewBranches(mapTime,base,visible,left,right,w);html+=result.html;bottom=Math.max(bottom,result.bottom);}else reviewBranchesNow=[];\n    html+=reviewActivities(layout,mapTime,base,visible,left,right);\n'
);
between('        for(const s of t.steps){\n          for(const r of s.retries){', '        if(stopLabel', '');
branch = branch.replace("let html='';let bottom=base+42;", "reviewRetriesNow=[];let html='';let bottom=base+42;");
branch = branch.replace('gutter=29', 'gutter=54');
branch = branch.replace('base=142', 'base=232');
branch = branch.replace("classList.remove('lane-mode','spine-scene')", "classList.remove('lane-mode','spine-scene','review-action-mode')");
branch = branch.replace(
  'const h=Math.max(332,bottom+73+goalPad),axisY=h-35;',
  `const mainH=Math.max(420,bottom+72+goalPad),h=mainH,axisY=mainH-24;html=reviewTimeLayer(layout,visible,left,right,mainH,mapTime)+'<g id="trace-context-layer">'+reviewContextLayer(layout,base,left,right,visible)+'</g>'+reviewCompactionLayer(mapTime,left,right,mainH)+html+reviewOverviewFiles(layout,mapTime,base,left,right,mainH);`
);
if (!branch.includes('trace-context-layer')) throw new Error('Overview layer seam changed');
const oldCompactionMarker = branch.split('\n').find(line => line.includes("for(const m of t.markers.filter(m=>m.type==='compaction/start'))"));
if (!oldCompactionMarker) throw new Error('Compaction marker seam changed');
branch = branch.replace(oldCompactionMarker, '');
branch = branch.replace('text=showTime?', 'text=false?');
branch = branch.replace('if(!detail){if(b-a>', 'if(!detail&&overviewScale<8){if(b-a>');
branch = branch.replaceAll('tlRoundReadout(', 'reviewRoundReadout(');
branch = branch.replace('bindOverviewViewport();tlBindScroll();', 'bindOverviewViewport();tlBindScroll();reviewBind();');
branch = branch.replaceAll('请求重试', '自动再试').replaceAll('上下文压缩开始', '把较早的内容整理成摘要');
branch = branch.replaceAll('中断与重试', '停顿与再试');
branch = branch.replaceAll('上下文压缩', '压缩上下文').replaceAll('结果未确认', '结果还不清楚');
branch = branch.replace('>≋</text>', '>✂</text>');
branch = branch.replace("ui('累计执行时间')", 'timelineAxisLabel(active,showTime)');
branch = branch.replace("const mode=detail?", "const mode=overviewScale>1?'放大查看 · 点选细节':detail?");
branch = branch.replace("'全览 · 事件折叠'", 'reviewOverviewSummary()');
branch = branch.replace(/<span class="br-key-item">(?:(?!<\/span>)[\s\S])*?<\/svg>自动再试<\/span>/, '<button class="review-retry-summary" id="review-all-retries"><i></i><span id="review-retry-total">自动再试</span></button>');
branch = branch.replace('所有轮次按执行时间排列。点击错误枝条，展开失败、补充动作与再次尝试。', '细分叉标出受阻与后续结果；放大主线可以看到当时在做什么。');

const stripModuleSyntax = text => text
  .replace(/^import .* from [^\n]+\n/gm, '')
  .replace(/^export \{[^\n]+\};?\n/gm, '')
  .replaceAll('export function ', 'function ')
  .replaceAll('export const ', 'const ');

const pureFiles = [
  '../../lib/cost-rates.mjs',
  '../../lib/context-categories.mjs',
  '../../lib/step-insight.mjs',
  '../../lib/tool-control.mjs',
  'branch-layout.mjs',
  'meaning.mjs',
  'context-model.mjs',
  'context-cost-model.mjs',
  'navigation-model.mjs',
  'diff-model.mjs',
  'file-model.mjs',
];
const pure = pureFiles
  .filter(f => { try { readFileSync(resolve(traceSrc, f)); return true; } catch { return !f.endsWith('cost-rates.mjs'); } })
  .map(f => stripModuleSyntax(read(traceSrc, f)))
  .join('\n');

let graph = read(baseSrc, 'graph.js');
const actionStart = graph.indexOf('  function renderActionPath() {');
const actionEnd = graph.indexOf('  function renderPath(){', actionStart);
if (actionStart < 0 || actionEnd < 0) throw new Error('Action view seam changed');
graph = graph.slice(0, actionStart) + read(traceSrc, 'action-view.js') + '\n' + graph.slice(actionEnd);

const scripts = [
  graph,
  read(baseSrc, 'panorama.js'),
  read(baseSrc, 'scene.js'),
  pure,
  read(traceSrc, 'trace-symbols.js'),
  read(traceSrc, 'tool-control.js'),
  read(traceSrc, 'preserved.js'),
  read(traceSrc, 'context-layer.js'),
  read(traceSrc, 'goal-layer.js'),
  read(traceSrc, 'review-navigation.js'),
  read(traceSrc, 'step-detail.js'),
  read(traceSrc, 'file-layer.js'),
  branch,
].join('\n');

let page = read(baseSrc, 'template.html');
page = page.replace('/*__TRACE_RENDERER__*/', () => scripts).replace('/*__TRACE_DATA__*/', () => '{"probe":true}');
page = page.replace('</head>', () => '<style>' + toolColorCss() + toolFeedbackCss() + '</style><script>' + toolColorRuntime() + toolFeedbackRuntime() + '</script></head>');
page = page.replace('</style>', () => read(baseSrc, 'branches.css') + '\n' + read(traceSrc, 'preserved.css') + '\n' + read(traceSrc, 'context-layer.css') + '\n' + read(traceSrc, 'visual-unity.css') + '\n' + read(traceSrc, 'step-detail.css') + '\n' + read(traceSrc, 'file-layer.css') + '\n</style>');
page = page.replace('role="img" aria-label="从左到右推进的执行路径"', 'role="group" aria-label="从左到右推进的执行路径"');
const observer = "  let resizeTimer;new ResizeObserver(()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(view==='path')renderPath();else renderOverview()},80)}).observe($('graph-wrap'));";
if (!page.includes(observer)) throw new Error('Resize observer seam changed');
page = page.replace(observer, "  let resizeTimer,reviewLastWidth=-1;new ResizeObserver(entries=>{const width=entries[0].contentRect.width;if(Math.abs(width-reviewLastWidth)<1)return;reviewLastWidth=width;clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(view==='path')renderPath();else renderOverview()},80)}).observe($('graph-wrap'));");
const bar = '<div class="review-toolbar"><strong>执行路径</strong><small id="review-state">105 轮真实记录</small><span class="review-spacer"></span><a href="/baseline" target="_blank">安装版原图 ↗</a><button id="review-rounds">每轮耗时</button><button id="review-path">行动路径 ↗</button><button id="review-stress" aria-pressed="false">密集样本</button><div class="review-controls" id="review-overview-controls"><button id="review-out" aria-label="缩小">−</button><button id="review-fit">全览</button><button id="review-in" aria-label="放大">＋</button></div></div>';
page = page.replace('<div class="app">', () => bar + '<div class="app">');
page = page.replace("  render();$('turn-list')", "  if(!$('review-return')){const stub=document.createElement('button');stub.id='review-return';stub.hidden=true;stub.style.display='none';(document.querySelector('.review-toolbar')||document.body).appendChild(stub);}  $('review-return').onclick=reviewReturnOverview;$('review-path').onclick=()=>reviewEnterPath(turn().number);$('review-rounds').onclick=()=>reviewOpenDurations();$('review-stress').onclick=reviewToggleStress;$('review-fit').onclick=reviewFitAll;$('review-in').onclick=()=>setOverviewScale(overviewScale*2);$('review-out').onclick=reviewZoomOut;reviewBindPathZoom();\n  render();$('turn-list')");
page = page.replace(/<style>\.js-error[\s\S]*?(?=<\/body>)/, '');

// Geist visual & progressive interaction layer
if (!page.includes('right=scroll+vw-gutter,base=232;') || !page.includes('const mainH=Math.max(420,bottom+72+goalPad)')) throw new Error('Overview geometry seam changed');
page = page.replace('right=scroll+vw-gutter,base=232;', 'right=scroll+vw-gutter,base=(geistOverviewFrame=geistOverviewGeometry()).base;');
page = page.replace('const mainH=Math.max(420,bottom+72+goalPad)', 'const mainH=Math.max(geistOverviewFrame.height,bottom+72+goalPad)');
const gestureStart = page.indexOf('  function bindOverviewViewport(){');
const gestureEnd = page.indexOf('  const preciseTime=', gestureStart);
if (gestureStart < 0 || gestureEnd < 0) throw new Error('Frozen gesture seam changed');
page = page.slice(0, gestureStart) + read(traceSrc, 'geist-navigation.js') + '\n' + page.slice(gestureEnd);
const seam = "  $('review-return').onclick=reviewReturnOverview;";
if (!page.includes(seam)) throw new Error('Frozen renderer boot seam changed');
page = page.replace(/<title>[^<]*<\/title>/, '<title>执行路径</title>');
page = page.replace('<body>', '<body class="geist-review">');
page = page.replace('</head>', '<link rel="preload" href="/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/GeistMono-Variable.woff2" as="font" type="font/woff2" crossorigin><style>' + read(traceSrc, 'geist.css') + read(traceSrc, 'actors.css') + read(traceSrc, 'geist-progressive.css') + '</style></head>');
page = page.replace(
  seam,
  () =>
    ['tool-result-model.mjs', 'context-overview-model.mjs', 'actor-model.mjs']
      .map(name => stripModuleSyntax(read(traceSrc, name)))
      .join('\n') +
    '\n' +
    ['geist-tool-record.js', 'geist-step.js', 'geist-selection.js', 'geist-file-history.js', 'geist-context-overview.js', 'geist-layout.js', 'geist.js', 'geist-tools.js', 'geist-actors.js', 'geist-materials.js', 'geist-skill-evidence.js', 'geist-persist.js', 'geist-progressive.js', 'geist-updates.js']
      .map(name => read(traceSrc, name))
      .join('\n') +
    '\n' +
    seam
);
page = page.replace('<strong>执行路径</strong><small id="review-state">', '<strong>执行路径</strong><span class="geist-edition">02</span><small id="review-state">');
page = page.replace('<a href="/baseline" target="_blank">安装版原图 ↗</a>', '');
page = page.replace("overviewLayers.add('context');", "overviewLayers.add('context'); overviewLayers.add('files');");
for (const script of page.matchAll(/<script(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(script[1]);
page = page.replace('</head>', '<style>' + visualTokenCss({ legacyAliases: true }) + '</style></head>');

// Split into runtime template (page.html) and bootable renderer (page.js)
const DATA_OPEN = '<script id="trace-data" type="application/json">';
const at = page.indexOf(DATA_OPEN);
const dataClose = page.indexOf('</script>', at);
if (at < 0 || dataClose < 0) throw new Error('Geist page has no trace-data payload');
const head = page.slice(0, at);
const afterData = dataClose + '</script>'.length;
const scriptOpen = page.indexOf('>', page.indexOf('<script>', afterData)) + 1;
const scriptClose = page.lastIndexOf('</script>');
if (scriptOpen < 0 || scriptClose < scriptOpen) throw new Error('Geist page has no renderer script');
const original = page.slice(scriptOpen, scriptClose);
const renderer = original.replace(/^\r?\n/, '');
const WRAP_HEAD = "(() => {\n  'use strict';\n  const data = JSON.parse(document.getElementById('trace-data').textContent);";
if (!renderer.startsWith(WRAP_HEAD)) throw new Error('Renderer boot seam changed');
const WRAP_TAIL = '})();';
if (!renderer.trimEnd().endsWith(WRAP_TAIL)) throw new Error('Renderer close seam changed');
const body = renderer.trimEnd().slice(0, renderer.trimEnd().length - WRAP_TAIL.length);
const START_RENDER = "  $('review-return').onclick=reviewReturnOverview;";
if (body.split(START_RENDER).length !== 2) throw new Error('Renderer extension seam changed');
const boot = body
  .replace(WRAP_HEAD, "window.__geistBoot = () => {\n  'use strict';\n  const data = window.__geistPayload;")
  .replace(START_RENDER, '/*__TRACE_EXTENSIONS__*/\n' + START_RENDER) + '};\n';

const GENERATED = '/* Generated by scripts/build-trace-page.mjs from view/trace/. Do not edit this file directly. */\n';
const shell = head.replaceAll('/fonts/', '/analysis-view/trace/fonts/');
const BOOT = '<script>/*__TRACE_BOOT__*/</script>\n';
const template = shell + DATA_OPEN + '/*__TRACE_DATA__*/</script>\n<script>/*__TRACE_RENDERER__*/</script>\n' + BOOT + '</body>\n</html>\n';

const MODELS = [
  'step-insight.mjs', 'tool-operation-model.mjs', 'tool-result-model.mjs',
  'context-model.mjs', 'context-overview-model.mjs', 'context-cost-model.mjs',
  'actor-model.mjs', 'branch-layout.mjs', 'meaning.mjs',
  'file-model.mjs', 'diff-model.mjs', 'navigation-model.mjs',
];
const FONTS = ['Geist-Variable.woff2', 'GeistMono-Variable.woff2', 'LICENSE.txt'];

const outputs = new Map([
  ['page.html', Buffer.from(template, 'utf8')],
  ['page.js', Buffer.from(GENERATED + boot, 'utf8')],
]);
const libModels = new Set(['step-insight.mjs', 'tool-operation-model.mjs']);
for (const name of MODELS) {
  let modelSrc = read(libModels.has(name) ? join(root, 'lib') : traceSrc, name).replace(/import \{ ui \} from [^\n]+/, 'import { ui } from "../shared/i18n.mjs";');
  modelSrc = modelSrc.replace(/from ['"]\.\.\/\.\.\/lib\/cost-rates\.mjs['"]/, 'from "../shared/cost-rates.mjs"').replace(/from ['"]\.\.\/\.\.\/lib\/context-categories\.mjs['"]/, 'from "../shared/context-categories.mjs"');
  outputs.set('models/' + name, Buffer.from(GENERATED + modelSrc, 'utf8'));
}
for (const name of FONTS) {
  outputs.set('fonts/' + name, readFileSync(join(traceSrc, 'fonts', name)));
}

const drifted = [];
for (const [rel, expected] of outputs) {
  const target = join(outDir, rel);
  let actual;
  try { actual = readFileSync(target); } catch {}
  if (actual && !rel.startsWith('fonts/')) {
    actual = Buffer.from(actual.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  }
  if (actual?.equals(expected)) continue;
  drifted.push(rel);
  if (!check) {
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, expected);
  }
}

if (check && drifted.length) {
  console.error('Trace page assets out of sync:', drifted.join(', '));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ ok: true, check, updated: drifted }));
}
