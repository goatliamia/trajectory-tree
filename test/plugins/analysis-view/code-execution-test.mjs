import assert from 'node:assert/strict';
import {test} from 'node:test';
import {attributeToolFailure,commandScript} from '../../../plugin/trajectory-tools/lib/tool-attribution.js';
import {applyBashSyntax} from '../../../plugin/analysis-view/lib/trace/shared/bash-observer.mjs';
import {buildTracePayload} from '../../../plugin/analysis-view/lib/trace-build.js';
import {codeExecutionData} from '../../../plugin/analysis-view/lib/eval/code-data.mjs';
import {dshCommandEvidence} from '../../../plugin/analysis-view/lib/eval/dsh-command-evidence.mjs';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {datasetFromNative} from '../../../plugin/portable-tools/sources.mjs';
import {createPiSample} from '../../../analyzers/pi-sample.mjs';
import {writeHostEvalPage} from '../../../view/eval.mjs';
import {collectToolResults} from '../../../view/trace/tool-result-model.mjs';

test('incident branches retain calls from their own session when sequences collide', () => {
  const incident = { id: 'incident', turn: 1, steps: [1], firstError: 10, failureSeqs: [3], readSeqs: [], pairs: [] };
  const parentCall = { seq: 3, status: 'error', controls: [{ kind: 'policy', state: 'blocked' }] };
  const childCall = { seq: 3, status: 'error', controls: [] };
  const project = call => collectToolResults({ overview: { episodes: [incident] }, turns: [{ number: 1, steps: [{ calls: [call] }] }] }, {}, [])[0];
  assert.equal(project(parentCall).calls[0], parentCall);
  assert.equal(project(childCall).calls[0], childCall);
  assert.deepEqual(project(childCall).calls[0].controls, []);
});

test('Bash parsing uses the command operand and stops before script arguments', () => {
  assert.equal(commandScript(['bash', '--noprofile', '-lc', 'printf hello'])?.text, 'printf hello');
  assert.equal(commandScript(['bash', '-o', 'noclobber', '-c', 'printf hello'])?.text, 'printf hello');
  assert.equal(commandScript(['bash', 'script.sh', '-c', 'unrelated argument']), null);
  assert.equal(commandScript(['bash', '--', '-c', 'unrelated argument']), null);
  assert.equal(commandScript(['sh', '-c', 'printf hello']), null);
});

test('current Bash noexec findings preserve the recorded outcome and exit cause', () => {
  const file = { path: 'call-1.sh' }, source = { language: 'bash', text: 'echo )' };
  const observed = diagnostics => ({ state: 'observed', runtime: '5.2', files: new Map([[file.path, { check: { exit_code: 2 }, diagnostics }]]) });
  const error = { line: 1, severity: 'error', message: 'syntax error near unexpected token' };
  const row = { status: 'error', exitCode: null, syntax: {}, attribution: { code: 'UNCLASSIFIED_OUTPUT', certainty: 'unknown' } };
  applyBashSyntax({ row, source }, observed([error]), file, String);
  assert.equal(row.status, 'error'); assert.equal(row.exitCode, null);
  assert.equal(row.attribution.certainty, 'candidate'); assert.equal(row.attribution.exitCode, undefined);
  assert.equal(row.syntax.exitCode, 2); assert.equal(row.syntax.state, 'recovered');
  const confirmed = { status: 'error', syntax: {}, attribution: { code: 'COMMAND_PERMISSION', certainty: 'confirmed' } };
  applyBashSyntax({ row: confirmed, source }, observed([error]), file, String);
  assert.equal(confirmed.attribution.code, 'COMMAND_PERMISSION');
  const warning = { status: 'returned', syntax: {}, attribution: null };
  applyBashSyntax({ row: warning, source }, observed([{ ...error, severity: 'warning' }]), file, String);
  assert.equal(warning.status, 'returned'); assert.equal(warning.attribution, null); assert.equal(warning.syntax.state, 'warning');
});

test('PTC native runtime kinds stay separate and captured logs cannot impersonate a failure', () => {
  const kinds={exception:'CODE_EXCEPTION',timeout:'CODE_TIMEOUT',abort:'CODE_ABORTED','worker-exit':'CODE_WORKER_EXIT',
    'invalid-output':'CODE_INVALID_OUTPUT','output-limit':'CODE_OUTPUT_LIMIT',protocol:'CODE_PROTOCOL','sandbox-unavailable':'CODE_SANDBOX_UNAVAILABLE'};
  for(const [kind,code] of Object.entries(kinds)){
    const row=attributeToolFailure({status:'error',tool:'run_code',error:{code:'CODE_RUN_FAILED',message:`code run failed (${kind}): something happened`},output:'Captured output:\nParserError: unrelated log'});
    assert.equal(row.code,code);assert.equal(row.runtimeKind,kind);assert.equal(row.certainty,'confirmed');
  }
  const syntax=attributeToolFailure({status:'error',tool:'run_code',error:{code:'CODE_RUN_FAILED',message:'code run failed (exception): SyntaxError: unexpected token'}});
  assert.equal(syntax.code,'CODE_SYNTAX');assert.equal(syntax.exception,'SyntaxError');
  const nativeText=attributeToolFailure({status:'error',tool:'run_code',error:{code:'CODE_RUN_FAILED'},output:'Error: code run failed (exception): ToolCallError: old_string was not found\nCaptured output:\nhello'});
  assert.equal(nativeText.code,'CODE_EXCEPTION');assert.equal(nativeText.exception,'ToolCallError');
  const generic=attributeToolFailure({status:'error',tool:'run_code',error:{code:'CODE_RUN_FAILED'},output:'Some output\ncode run failed (timeout): copied text'});
  assert.equal(generic.certainty,'unknown');
  const located=attributeToolFailure({status:'error',tool:'run_code',error:{code:'CODE_RUN_FAILED'},output:'Error: code run failed (exception): TypeError: expected string\n    at helper (file:///work/helper.ts:19:7)'});
  assert.deepEqual(located.site,{file:'file:///work/helper.ts',line:19,column:7,source:'runtime-stack'});
});

test('PTC wrapper and dispatched PowerShell retain original counts, code and explicit relations', () => {
  const events=[],add=(type,data)=>events.push({type,data,seq:events.length,time:events.length*10});
  add('turn/start',{turn:1});add('step/start',{turn:1,step:1});
  add('tool/call',{turn:1,step:1,callId:'root',name:'run_code',arguments:{code:'await tools.pwsh({command: "rg n x/{a,b}"})'}});
  add('tool/ptc-dispatch-start',{turn:1,step:1,rootCallId:'root',subCallId:'child',name:'pwsh',arguments:{command:'rg n x/{a,b}'}});
  add('tool/ptc-dispatch',{turn:1,step:1,rootCallId:'root',subCallId:'child',name:'pwsh',arguments:{command:'rg n x/{a,b}'},isError:true,content:[{type:'text',text:'ParserError:\nLine |\n 1 | rg n x/{a,b}\n | Missing argument in parameter list.'}]});
  add('tool/result',{turn:1,step:1,error:{code:'CODE_RUN_FAILED',message:'code run failed (exception): ToolCallError: pwsh failed'},message:{toolCallId:'root',isError:true,content:[{type:'text',text:'code run failed (exception): ToolCallError: pwsh failed'}]}});
  add('step/end',{turn:1,step:1});add('turn/end',{turn:1,reason:{kind:'completed'}});
  const session=buildTracePayload(events,'code-fixture').sessions[0],before=JSON.stringify(session);
  const data=codeExecutionData(session);
  assert.equal(data.rows.length,2);assert.equal(data.counts.reduce((n,row)=>n+row.errors,0),2);
  const child=data.rows.find(row=>row.executor==='PowerShell'),root=data.rows.find(row=>row.executor==='PTC');
  assert.equal(child.phase,'syntax');assert.equal(child.root.seq,root.seq);assert.equal(child.root.resultSeq,root.resultSeq);
  assert.equal(child.startSeq,3);assert.equal(child.seq,4);assert.equal(child.attribution.site.line,1);
  assert.equal(root.attribution.exception,'ToolCallError');assert.equal(root.phase,'program');
  assert.equal(root.source.text,'await tools.pwsh({command: "rg n x/{a,b}"})');
  assert.equal(JSON.stringify(session),before,'Analysis does not change native calls or outcomes');
});

test('a verified Codex script stays distinct from the rendered command and is bounded', () => {
  const script='rg n ' + 'x'.repeat(4000),call={id:'c1',seq:2,resultSeq:3,name:'commandExecution',nativeName:'commandExecution',status:'error',
    args:{text:JSON.stringify({command:'"pwsh.exe" -Command "rendered text"'})},result:{text:'ParserError:',omitted:0},
    attribution:{code:'COMMAND_SYNTAX',label:'脚本语法错误',certainty:'confirmed',program:'PowerShell'}};
  const session={id:'codex-fixture',lastSeq:5,turns:[{number:1,steps:[{number:1,calls:[call]}]}]};
  const plain=codeExecutionData(session,{host:'codex'});assert.equal(plain.rows[0].source.exact,false);
  const verified=codeExecutionData(session,{host:'codex',commandScripts:{c1:{text:script,edition:'Core'}}});
  assert.equal(verified.rows[0].source.exact,true);assert.equal(verified.rows[0].source.text.length,2800);
  assert.equal(verified.rows[0].source.omitted,script.length-2800);assert.equal(verified.rows[0].executor,'PowerShell');
  assert.equal(verified.counts[0].executor,'PowerShell');
});

test('portable code views hydrate bounded native feedback after query excerpts are compacted', () => {
  const directory=mkdtempSync(join(tmpdir(),'trajectory-code-feedback-'));
  const timestamp='2026-01-01T00:00:00Z',time=Date.parse(timestamp)/1000;
  const codexOutput='ParserError: '+ 'x'.repeat(2400);
  const claudeOutput='Command not found: sample';
  const base={sessionId:'feedback-claude',timestamp,cwd:directory};
  const cases=[
    {host:'codex',native:{capturedAt:timestamp,thread:{id:'feedback-codex',createdAt:time,turns:[{id:'t1',startedAt:time,completedAt:time+1,status:'completed',items:[
      {type:'commandExecution',id:'c1',command:'pwsh.exe -Command sample',status:'failed',exitCode:1,aggregatedOutput:codexOutput},
    ]}]}},output:codexOutput},
    {host:'pi',native:createPiSample({revision:'code-feedback'}),output:'FAIL format amount'},
    {host:'claude',native:{sessionId:base.sessionId,source:{sha256:'code-feedback'},rows:[
      {...base,type:'user',message:{content:'Run a check'}},
      {...base,type:'assistant',uuid:'a1',message:{id:'m1',content:[{type:'tool_use',id:'c1',name:'Bash',input:{command:'sample'}}]}},
      {...base,type:'user',message:{content:[{type:'tool_result',tool_use_id:'c1',is_error:true,content:[{type:'text',text:claudeOutput},{type:'image',data:'unused-image-data'}]}]}},
    ]},output:claudeOutput},
  ];
  try {
    for (const sample of cases) {
      const dataset=datasetFromNative(sample.host,sample.native);
      const before=JSON.stringify(dataset.payload);
      const page=writeHostEvalPage(dataset,join(directory,sample.host+'.html'),{locale:'en'});
      const html=readFileSync(page.output,'utf8');
      const data=JSON.parse(html.match(/id="eval-data">([^<]*)<\/script>/)[1]);
      const row=data.codeExecution.rows.find(row=>row.output?.text.startsWith(sample.output.slice(0,40)));
      assert.ok(row,sample.host+' keeps native failure feedback in the code view');
      assert.ok(row.output.text.length<=2200);
      if(sample.host==='codex')assert.equal(row.output.omitted,codexOutput.length-2200);
      assert.ok(!JSON.stringify(data.codeExecution).includes('unused-image-data'));
      assert.equal(JSON.stringify(dataset.payload),before,'Preview hydration preserves source calls and counts');
    }
  } finally {
    if(resolve(directory).startsWith(resolve(tmpdir(),'trajectory-code-feedback-')))rmSync(directory,{recursive:true,force:true});
  }
});

test('DSH 0.4 cua_run_code, phaseOf sandbox/runtime codes and bash shell markers work end-to-end', () => {
  const session = {
    id: 'dsh04-code', lastSeq: 20,
    turns: [{ number: 1, steps: [{ number: 1, calls: [
      { id: 'c1', seq: 2, resultSeq: 3, name: 'cua_run_code', status: 'error', args: { text: JSON.stringify({ code: 'await click()' }) },
        result: { text: 'sandbox denied', omitted: 0 }, attribution: { code: 'SANDBOX_DENIED', certainty: 'confirmed' } },
      { id: 'c2', seq: 4, resultSeq: 5, name: 'run_code', status: 'error', args: { text: JSON.stringify({ code: '1+1' }) },
        result: { text: 'unavailable', omitted: 0 }, attribution: { code: 'CODE_RUN_UNAVAILABLE', certainty: 'confirmed' } },
    ] }] }],
  };
  const data = codeExecutionData(session);
  assert.equal(data.rows.length, 2);
  assert.equal(data.rows[0].executor, 'PTC'); assert.equal(data.rows[0].phase, 'access');
  assert.equal(data.rows[1].phase, 'runtime');

  const bashBg = dshCommandEvidence(
    { name: 'bash', status: 'returned' },
    { data: { arguments: JSON.stringify({ command: 'npm run dev' }) } },
    { data: { message: { content: [{ type: 'text', text: 'listening\n[some output was dropped from memory; full output: /tmp/out.log]\n[still running after 30000ms; moved to background job job-42]' }] } } },
  );
  assert.equal(bashBg.source.language, 'bash');
  assert.equal(bashBg.command.backgroundJobId, 'job-42');
  assert.equal(bashBg.command.feedback, undefined, 'background promotion alone is not a failure');

  const bashFail = dshCommandEvidence(
    { name: 'bash', status: 'returned' },
    { data: { arguments: JSON.stringify({ command: 'false' }) } },
    { data: { message: { content: [{ type: 'text', text: '[some output was dropped from memory; full output: /tmp/out.log]\n[exit code: 2]' }] } } },
  );
  assert.equal(bashFail.command.feedback.exitCode, 2);
  assert.equal(bashFail.command.feedback.outputDropped, true);
  assert.equal(bashFail.command.feedback.outputTruncated, true);
  assert.equal(bashFail.command.feedback.basis, 'dsh-bash-render');
});
