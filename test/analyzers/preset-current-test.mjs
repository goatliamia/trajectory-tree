import test from 'node:test';
import assert from 'node:assert/strict';
import { configuredEnablement, flattenConfiguredRows, winningSkillCandidates, configuredContribution } from '../../analyzers/preset-current.mjs';
import { scanContributions } from '../../analyzers/preset-source-inventory.mjs';
import { createRequire } from 'node:module';
const local=createRequire(import.meta.url),sdk=createRequire(local.resolve('@deepseek-ai/dsh/package.json')),{parse}=sdk('acorn');

test('current platform is resolved, arbitrary configuration expressions are not executed',()=>{
  assert.equal(configuredEnablement({__jsExpr:"process.platform === 'win32'"},{platform:'win32'}),'disabled');
  assert.equal(configuredEnablement({__jsExpr:"process.platform !== 'win32'"},{platform:'win32'}),'enabled');
  assert.equal(configuredEnablement({__jsExpr:'process.exit(9)'}),'conditional');
});
test('disabled ancestor remains disabled and other presets are not flattened into the selected one',()=>{
  const rows=flattenConfiguredRows([{name:'group',group:true,disabled:true,config:[{name:'child'}]},{name:'@deepseek-ai/dsh-agent-preset',config:{plugins:[{name:'unrelated'}]}}],'host',{});
  assert.equal(rows.length,1);assert.equal(rows[0].status,'disabled');
});
test('current Skill precedence produces one entry and does not resurrect a disabled winning name',()=>{
  const rows=winningSkillCandidates([{name:'a',rank:600},{name:'a',rank:100,path:'project'},{name:'b',rank:100,invocation:{modelInvocable:false}},{name:'b',rank:600}]);
  assert.deepEqual(rows.map(row=>[row.name,row.path]),[['a','project']]);
});
test('current file-tool flags follow DSH 0.4 defaults including apply_patch defaulting to edit',()=>{
  const row={name:'@deepseek-ai/dsh-tool-fs',status:'enabled',config:{read:false,readImage:true}};
  assert.equal(configuredContribution({kind:'tool',name:'read'},row),false);
  assert.equal(configuredContribution({kind:'section',name:'tool:read'},row),false);
  assert.equal(configuredContribution({kind:'tool',name:'read_image'},row),true);
  assert.equal(configuredContribution({kind:'tool',name:'apply_patch'},row),true);
  assert.equal(configuredContribution({kind:'tool',name:'apply_patch'},{...row,config:{edit:false}}),false);
  assert.equal(configuredContribution({kind:'tool',name:'apply_patch'},{...row,config:{edit:false,applyPatch:true}}),true);
  assert.equal(configuredContribution({kind:'tool',name:'apply_patch'},{...row,config:{applyPatch:false}}),false);
  const web={name:'@deepseek-ai/dsh-tool-web',status:'enabled',config:{search:false,fetch:true}};
  assert.equal(configuredContribution({kind:'tool',name:'web_search'},web),false);
  assert.equal(configuredContribution({kind:'tool',name:'web_fetch'},web),true);
  assert.equal(configuredContribution({kind:'tool',name:'interrupt_agent'},{name:'@deepseek-ai/dsh-tool-subagent-control',status:'enabled',config:{}}),true);
  assert.equal(configuredContribution({kind:'tool',name:'interrupt_agent'},{name:'@deepseek-ai/dsh-tool-subagent-control',status:'enabled',config:{interrupt:false}}),false);
  assert.equal(configuredContribution({kind:'tool',name:'list_subagent_models'},{name:'@deepseek-ai/dsh-tool-subagent',status:'enabled',config:{}}),false);
  assert.equal(configuredContribution({kind:'tool',name:'list_subagent_models'},{name:'@deepseek-ai/dsh-tool-subagent',status:'enabled',config:{modelDiscovery:true}}),true);
  assert.equal(configuredContribution({kind:'tool',name:'user_terminal_list'},{name:'@deepseek-ai/dsh-terminal-panel',status:'enabled',config:{}}),true);
  assert.equal(configuredContribution({kind:'tool',name:'user_terminal_read'},{name:'@deepseek-ai/dsh-terminal-panel',status:'enabled',config:{readUserTerminals:false}}),false);
});
test('scanContributions recovers defineTool factories, guidance sections, PtcToolRegistry and ask_user_question mode',()=>{
  const factoryCode=`
    const Config = z.object({ toolName: z.string().default('subagent') });
    const TOOL_NAME = config.toolName ?? 'subagent';
    const SECTION = 'tool:subagent';
    function makeTool() {
      return defineTool({
        name: TOOL_NAME,
        description: 'Delegate work.',
        guidance: { section: SECTION, text: 'Always delegate independent work carefully in parallel.' },
        parameters: { prompt: { type: 'string', required: true } },
      });
    }
    ctx.tools.register(makeTool());
  `;
  const subDefault=scanContributions(factoryCode,{package:'@deepseek-ai/dsh-tool-subagent'},parse,{config:{}}).rows;
  assert.ok(subDefault.some(r=>r.kind==='tool'&&r.name==='subagent'));
  assert.ok(subDefault.some(r=>r.kind==='section'&&r.name==='tool:subagent'&&r.staticText?.includes('delegate independent work')));
  const subFork=scanContributions(factoryCode,{package:'@deepseek-ai/dsh-tool-subagent'},parse,{config:{toolName:'subagent_fork'}}).rows;
  assert.ok(subFork.some(r=>r.kind==='tool'&&r.name==='subagent_fork'));

  const ptcCode=`
    new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, config }).mountRoot();
    new PtcToolRegistry(ctx, { name: 'cua_run_code', description: 'Run desktop code.' });
  `;
  const ptcRows=scanContributions(ptcCode,{package:'@deepseek-ai/dsh-tool-registry-ptc'},parse).rows;
  assert.deepEqual(ptcRows.map(r=>r.name),['run_code','cua_run_code']);
  assert.equal(ptcRows[1].description,'Run desktop code.');

  const askCode=`
    function registerTimedAskUser(ctx) {
      ctx.tools.register(defineTool({ name: 'ask_user_question', description: 'Timed question mode.', parameters: { ...TIMED_WAIT_PARAMETER } }));
    }
    function apply(ctx, config = {}) {
      if (config.mode === 'timed') { registerTimedAskUser(ctx); return; }
      ctx.tools.register(defineTool({ name: 'ask_user_question', description: 'Legacy question mode.', parameters: {} }));
    }
  `;
  const askLegacy=scanContributions(askCode,{package:'@deepseek-ai/dsh-tool-ask-user'},parse,{config:{}}).rows;
  assert.equal(askLegacy.length,1);assert.equal(askLegacy[0].description,'Legacy question mode.');
  const askTimed=scanContributions(askCode,{package:'@deepseek-ai/dsh-tool-ask-user'},parse,{config:{mode:'timed'}}).rows;
  assert.equal(askTimed.length,1);assert.equal(askTimed[0].description,'Timed question mode.');
});
test('non-message source metadata is not a context injection',()=>{
  const code='const metadata = {source:{kind:"provider"}}; createUserMessage({content:[],source:{kind:"actual-context"}});';
  const rows=scanContributions(code,{package:'example'},parse).rows;
  assert.equal(rows.find(row=>row.name==='provider').modelFacing,false);
  assert.equal(rows.find(row=>row.name==='actual-context').modelFacing,true);
});
