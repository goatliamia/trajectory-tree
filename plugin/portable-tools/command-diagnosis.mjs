import { Type } from 'typebox';
import { Compile } from 'typebox/compile';
import { commandBatchLimit } from '../../lib/pwsh-observer.mjs';
import { datasetAtCut } from '../../analyzers/portable-sources.mjs';
import { commandPageCut, commandReport, commandAttributionDetails } from '../../analyzers/command-diagnosis.mjs';
export { commandPageCut, commandReport, commandAttributionDetails };

const seqSchema = { type: 'integer', minimum: 0 };
const identity = { type: 'string', minLength: 1 };
export const COMMAND_TOOL = {
  name: 'trajectory_command_diagnose',
  description: '核对指定命令调用的退出原因。原始 PowerShell 或 Bash 脚本可通过 CR 补查语法；PowerShell 另可提供命令位置。',
  inputSchema: { type: 'object', required: ['seqs'], additionalProperties: false, properties: {
    session: identity, snapshot: identity, logId: identity, cut: seqSchema,
    seqs: { type: 'array', minItems: 1, maxItems: commandBatchLimit, items: seqSchema,
      description: '轨迹中的命令调用序号，最多 12 项。' },
  } },
};
const validator = Compile(Type.Unsafe(COMMAND_TOOL.inputSchema));

export async function executeCommandTool(service, args, cr, signal) {
  if (!validator.Check(args)) throw Error('Provide 1–12 command call numbers in seqs and a valid session/cut');
  const item = await service.prepare(args.snapshot, args.session, signal, args.cut);
  const data = item.data.cut === undefined ? datasetAtCut(item.data, item.data.payload.sessions[0].lastSeq) : item.data;
  if (args.logId && args.logId !== data.logId) throw Error('Log identity does not match this cut');
  const report = await commandReport(data, { seqs: args.seqs, cr, signal });
  for (const row of report.rows) {
    row.read = { tool: 'trajectory_read', session: data.session, cut: data.cut, logId: data.logId, seq: row.seq, linked: true };
  }
  return report;
}
