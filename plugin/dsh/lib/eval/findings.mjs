import { callDurationMs } from '../trace/shared/tool-intervals.mjs';
import { dshPowerShellEvidence } from './dsh-command-evidence.mjs';
import { diagnosticSignals, diagnosticLayer } from './diagnostic-rules.mjs';

// Compact observations from the same calls used by Eval. These are investigation
// entries, never model diagnoses, completed repairs or persistent-knowledge items.
export function projectFindingCalls(session, { host = 'dsh', attributions, turns, events } = {}) {
  const records = host === 'dsh' && events ? new Map(events.map(event => [event.seq, event])) : null;
  const returned = new Map((session.overview?.episodes ?? []).flatMap(episode => episode.pairs.map(pair => [pair.failedSeq, pair.successSeq])));
  const allowed = turns && new Set(turns);
  const reloadSeqs = [];
  const compactionSeqs = [];
  if (host === 'dsh' && Array.isArray(events)) {
    let seenAssistant = false;
    for (const ev of events) {
      if (ev?.type === 'assistant/message' && !(ev.surfaceOp && typeof ev.surfaceOp === 'object')) seenAssistant = true;
      else if (ev?.type === 'session/end-seed' && seenAssistant) reloadSeqs.push(ev.seq);
      else if (ev?.type === 'compaction/summary' && Number.isSafeInteger(ev.seq)) compactionSeqs.push(ev.seq);
    }
  }
  const reads = new Map();
  for (const turn of session.turns) for (const step of turn.steps) for (const call of step.calls) {
    const isFileRead = ['read','read_file','read_text_file'].includes(call.name)
      || (call.name === 'str_replace_editor' && /"command"\s*:\s*"view"/.test(call.args?.text ?? ''));
    if (call.status !== 'returned' || !call.target || !isFileRead || !Number.isSafeInteger(call.resultSeq)) continue;
    if (!reads.has(call.target)) reads.set(call.target, []);
    reads.get(call.target).push({ seq: call.seq, result: call.resultSeq, turn: turn.number });
  }
  for (const values of reads.values()) values.sort((a,b)=>a.result-b.result);
  const rows = [];
  for (const turn of session.turns) {
    if (allowed && !allowed.has(turn.number)) continue;
    for (const step of turn.steps) for (const call of step.calls) {
      const start = host === 'dsh' ? call.inner ? call.startSeq : call.seq
        : call.startSeq === null || ['ordinal-only', 'unrecorded-start'].includes(call.timingSource) ? null : call.startSeq ?? call.seq;
      const paired = callDurationMs({ startSeq: start, resultSeq: call.resultSeq, start: call.start, end: call.end });
      const durationMs = paired ?? (host !== 'dsh' && Number.isFinite(call.durationMs) && call.durationMs >= 0 ? call.durationMs : null);
      const shell = records && dshPowerShellEvidence(call, records.get(call.seq), records.get(call.resultSeq));
      if (call.status !== 'error' && call.status !== 'unknown' && !shell?.command.feedback && !(durationMs >= 30_000)) continue;
      const attribution = attributions?.get(call.seq) ?? call.attribution ?? shell?.attribution;
      rows.push({ seq: call.seq, result: call.resultSeq ?? null, turn: turn.number, step: step.number,
        tool: (host === 'dsh' ? call.name : call.nativeName || call.name) ?? '', status: call.status,
        code: attribution?.code ?? 'UNCLASSIFIED_OUTPUT', label: attribution?.label ?? '', certainty: attribution?.certainty ?? 'unknown',
        program: attribution?.program ?? '', exception: attribution?.exception ?? '', runtimeKind: attribution?.runtimeKind ?? '',
        pattern: attribution?.pattern ?? null, layer: diagnosticLayer(attribution), diagnosticIds: attribution?.diagnosticIds ?? [],
        powerShell: Boolean(call.powerShellEdition || attribution?.program === 'PowerShell' || /^(pwsh|powershell)$/i.test(call.name)),
        evidence: attribution?.evidence?.slice(0, 240) ?? '', site: attribution?.site,
        attributionBasis: attribution?.basis ?? 'unknown', reportedCode: call.error?.code ?? null,
        reportedName: call.error?.name ?? null, exitCode: attribution?.exitCode ?? shell?.command.feedback?.exitCode ?? null,
        ...(shell ? { command: shell.command } : {}),
        reportedMessage: call.result?.text?.slice(0, 600) ?? '', target: call.target ?? null,
        measure:call.measure??null,codeFrames:attribution?.codeFrames??call.codeFrames??[],
        ...(call.controls?.length ? { controls: call.controls } : {}),
        ...(attribution?.code === 'FS_NOT_OBSERVED' ? { priorRead: (() => {
          const prior = reads.get(call.target)?.findLast(read => read.result < (start ?? call.seq)) ?? null;
          if (!prior) return null;
          const callBoundary = start ?? call.seq;
          const reloadedAfter = reloadSeqs.find(seq => seq > prior.result && seq < callBoundary) ?? null;
          const compactedAfter = compactionSeqs.find(seq => seq > prior.result && seq < callBoundary) ?? null;
          return { ...prior, ...(reloadedAfter != null ? { reloadedAfter } : {}), ...(compactedAfter != null ? { compactedAfter } : {}) };
        })() } : {}),
        returned: returned.get(call.seq) ?? null, root: call.rootSeq ?? null, durationMs });
    }
  }
  return rows;
}

// Used on both server and browser so session/project/time filtering has exactly
// the same grouping rules. A group is a common signal, not a shared root cause.
export function summarizeFindings(entries) {
  const policies = {
    control: ['APPROVAL_REJECTED','APPROVAL_CANCELLED','ASK_CANCELLED','SANDBOX_ESCALATION_REJECTED',
      'SANDBOX_ESCALATION_CANCELLED','AUTO_REVIEW_DENIED','PLAN_REVIEW_INTERRUPTED','PLAN_REVISION_REQUESTED',
      'APP_ACCESS_DENIED','APP_ACCESS_REVOKED','SYSTEM_INPUT_DENIED','SYSTEM_INPUT_APPROVAL_CANCELLED','USER_ACTIVE'],
    guard: ['FS_NOT_OBSERVED','FS_STALE_VERSION','HOST_WORKTREE_GUARD','FS_SANDBOX_DENIED','SANDBOX_DENIED',
      'FS_PATCH_MISMATCH','PATCH_SYMLINK_SOURCE','HOST_NOT_ALLOWED','PLAN_NOT_ACTIVE','OFFICE_SOURCE_CHANGED',
      'STALE_SNAPSHOT','WINDOW_OBSCURED','WORKTREE_LOCKED','WORKTREE_NOT_ENTERED','WORKTREE_SESSION_BUSY',
      'WORKTREE_SESSION_STARTED','TEAM_TASK_STALE_REVISION','TEAM_TASK_ALREADY_CLAIMED','TEAM_TASK_BLOCKED',
      'TEAM_TASK_INVALID_TRANSITION','TEAM_TASK_HAS_DEPENDENTS','TEAM_TASK_DEPENDENCY_CYCLE','TEAM_TASK_DELETED',
      'GOAL_STALE_REVISION','GOAL_INVALID_TRANSITION','SESSION_MESSAGE_ARCHIVED','SESSION_MESSAGE_SELF','SESSION_MESSAGE_SUBAGENT_OWNED'],
    arguments: ['COMMAND_SYNTAX','CODE_SYNTAX','COMMAND_ARGUMENT','COMMAND_PATTERN','FS_EDIT_NOT_FOUND',
      'INVALID_IMAGE_BASE64','INVALID_IMAGE','IMAGE_TYPE_MISMATCH','INVALID_FILE_BASE64','INVALID_ATTACHMENT_REF',
      'INVALID_ARGS','SEARCH_INVALID_PATTERN','FS_AMBIGUOUS_EDIT','PATCH_SYNTAX','FS_ALREADY_EXISTS',
      'FS_NOT_DIRECTORY','FS_SAME_TARGET','SANDBOX_ESCALATION_INVALID_ARGUMENT','PTC_RUNTIME_INVALID_ARGUMENT',
      'WEB_INVALID_URL','DUPLICATE_AGENT_NAME','INVALID_AGENT_NAME','WAIT_INVALID_TIMEOUT','TEAM_INVALID_ARGUMENT',
      'TEAM_INVALID_CONFIG','TEAM_INVALID_WRITE_SCOPE','GOAL_INVALID_BLOCK_REASON','GOAL_INVALID_EDIT',
      'GOAL_INVALID_MAX_ROUNDS','GOAL_INVALID_OBJECTIVE','GOAL_TOOL_INVALID_UPDATE','WORKTREE_INVALID_ARGUMENT',
      'OFFICE_INVALID_DOCUMENT','OFFICE_INVALID_REQUEST','EXEC_HOST_ALIAS_CONFLICT','EXEC_HOST_SELECTION_INVALID',
      'SKILL_INVALID_DEFINITION'],
    availability: ['COMMAND_NOT_FOUND','COMMAND_OFFLINE_DEPENDENCY','CODE_SANDBOX_UNAVAILABLE',
      'APPROVAL_UNAVAILABLE','TOOL_CONTEXT_UNAVAILABLE','UNKNOWN_TOOL','TOOL_ACTIVATION_FAILED',
      'ATTACHMENT_PROJECTION_UNSUPPORTED','ATTACHMENT_FILES_UNSUPPORTED','HOST_SANDBOX_SETUP_FAILED','browser-unavailable',
      'SANDBOX_UNAVAILABLE','SANDBOX_PREPARATION_FAILED','SANDBOX_ESCALATION_UNAVAILABLE','AUTO_REVIEW_FAILED',
      'TOOL_REGISTRY_UNAVAILABLE','HOST_UNSUPPORTED','HOST_UNAVAILABLE','REMOTE_SHELL_UNSUPPORTED',
      'CODE_RUN_UNAVAILABLE','PTC_RUNTIME_UNAVAILABLE','PTC_RUNTIME_CONFLICT','MODEL_DOES_NOT_SUPPORT_IMAGES',
      'MODEL_UNAVAILABLE','MODEL_SELECTION_DISABLED','PRESET_UNAVAILABLE','PRESET_SELECTION_DISABLED',
      'NO_PROVIDER','DELEGATED_CALLER','PLAN_STATE_UNAVAILABLE','NOT_CONTINUABLE','NOT_RESUMABLE',
      'CONTINUATION_UNAVAILABLE','WAIT_UNAVAILABLE','TEAM_DISABLED','GOAL_AGENT_NOT_LIVE',
      'GOAL_TOOL_AGENT_REQUIRED','GOAL_TOOL_DRIVER_REQUIRED','OFFICE_UNAVAILABLE','OFFICE_UNSUPPORTED_FORMAT',
      'OFFICE_UNSUPPORTED_REMOTE_WORKSPACE','WORKTREE_UNAVAILABLE','WORKTREE_HOST_UNSUPPORTED',
      'WORKTREE_NOT_A_CHECKOUT','WORKTREE_NO_SESSION_WORKTREE','JOB_CONTROLLER_UNAVAILABLE',
      'JOB_OWNER_NOT_LIVE','JOB_OWNER_REGISTRY_UNAVAILABLE','SKILL_NOT_FOUND','SKILL_NOT_MODEL_INVOCABLE',
      'LSP_UNAVAILABLE','APP_ACCESS_REQUIRED','SYSTEM_INPUT_UNAVAILABLE','SYSTEM_INPUT_APPROVAL_UNAVAILABLE',
      'WEB_PROVIDER_UNAVAILABLE','WEB_PROVIDER_AMBIGUOUS','WEB_PROVIDER_CONFIGURED_MISSING',
      'WEB_PROVIDER_CONFIGURED_UNAVAILABLE','WEB_PROVIDER_CREDENTIAL_MISSING','WEB_PROVIDER_MISCONFIGURED',
      'WEB_DUPLICATE_PROVIDER','EXEC_HOST_UNREACHABLE','EXEC_HOST_DISPOSED','EXEC_HOST_PROTOCOL_UNSUPPORTED',
      'EXEC_HOST_DAEMON_UPGRADE_REQUIRED','EXEC_HOST_SSH_BOOTSTRAP_FAILED','EXEC_HOST_SSH_DAEMON_INCOMPATIBLE',
      'EXEC_HOST_SSH_DEPENDENCY_MISSING','EXEC_HOST_SSH_HOST_KEY_UNTRUSTED','EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED',
      'EXEC_HOST_SSH_NODE_NOT_FOUND','EXEC_HOST_SSH_NODE_UNSUPPORTED','EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE',
      'EXEC_HOST_WORKSPACE_UNKNOWN','EXEC_HOST_CWD_UNSUPPORTED'],
    access: ['COMMAND_PERMISSION','TOOL_PERMISSION','COMMAND_CONNECTION_DENIED','COMMAND_FILE_BUSY','COMMAND_CIM_UNAVAILABLE','FS_NOT_FOUND','FS_NOT_TEXT',
      'ATTACHMENT_NOT_FOUND','ATTACHMENT_READ_FAILED','ATTACHMENT_WRITE_FAILED','FS_NOT_REGULAR_FILE','FS_REPLACE_FAILED',
      'FS_PERMISSION_DENIED','FS_IO_ERROR','WEB_BLOCKED_URL','WEB_REDIRECT_BLOCKED','MODEL_ROUTE_NOT_ALLOWED',
      'PRESET_NOT_ALLOWED','AGENT_NAME_NOT_FOUND','TEAM_LEAD_REQUIRED','TEAM_TASK_UNAUTHORIZED',
      'TEAM_MEMBER_NOT_FOUND','TEAM_TASK_NOT_FOUND','GOAL_NOT_FOUND','GOAL_ALREADY_EXISTS',
      'GOAL_TOOL_AUTHORITY_REQUIRED','WORKTREE_NOT_FOUND','WORKTREE_ALREADY_EXISTS','WORKTREE_NOT_WAITING',
      'JOB_FOREIGN_SESSION','SKILL_READ_FAILED','EXEC_HOST_REQUEST_REFUSED'],
    contract: ['INVALID_TOOL_OUTPUT','UNSUPPORTED_SCHEMA','INVALID_TOOL_COMPOSITION','EXEC_HOST_INVALID_RESULT',
      'OFFICE_INVALID_OUTPUT','TEAM_STATE_CORRUPT','GOAL_STATE_CORRUPT'],
    input: ['TOO_MANY_IMAGES','IMAGES_TOO_LARGE','UNSUPPORTED_IMAGE_TYPE','IMAGE_TOO_LARGE','IMAGE_TOO_MANY_PIXELS',
      'IMAGE_DIMENSION_TOO_LARGE','ATTACHMENT_CORRUPT','SEARCH_RAW_OUTPUT_OVERFLOW','FS_TOO_LARGE',
      'IMAGE_UNSUPPORTED_FORMAT','IMAGE_REQUEST_TOO_LARGE','WEB_FETCH_TOO_LARGE','WEB_UNSUPPORTED_CONTENT_TYPE',
      'OFFICE_INPUT_TOO_LARGE','OFFICE_OUTPUT_TOO_LARGE','WORKTREE_OUTPUT_TOO_LARGE','DEPTH_EXCEEDED',
      'ACTIVATION_LIMIT_REACHED','JOB_LIMIT_REACHED','TEAM_TASK_LIMIT','GOAL_TOOL_BLOCK_THRESHOLD'],
    recovery: ['TOOL_TIMEOUT','COMMAND_TIMEOUT','CODE_TIMEOUT','COMMAND_CONNECTION_FAILED','WEB_PROVIDER_ERROR',
      'CODE_RESET_FAILED','WEB_FETCH_TIMEOUT','WEB_FETCH_CONNECTION_TIMEOUT','WEB_FETCH_CONNECTION_INTERRUPTED',
      'WEB_FETCH_CONNECTION_REFUSED','WEB_FETCH_DNS_FAILED','WEB_FETCH_NETWORK_ERROR','WEB_FETCH_NETWORK_UNREACHABLE',
      'WEB_FETCH_CERTIFICATE_INVALID','ASK_TIMED_OUT','OFFICE_TIMEOUT','OFFICE_BUSY','OFFICE_CONVERSION_FAILED',
      'WORKTREE_TIMEOUT','WORKTREE_COMMAND_FAILED','PERSISTENT_BASH_TIMEOUT','PERSISTENT_PWSH_TIMEOUT',
      'APP_ACCESS_TIMED_OUT','SYSTEM_INPUT_APPROVAL_TIMED_OUT','EXEC_HOST_COPY_FAILED','EXEC_HOST_SSH_COPY_FAILED',
      'EXEC_HOST_RUN_FAILED','GOAL_TOOL_RESUME_PAUSED'],
    outcome: ['TOOL_OUTCOME_UNKNOWN','JOB_NOT_FOUND','EXEC_HOST_OUTCOME_UNKNOWN','TEAM_TASK_PERSISTENCE_UNCONFIRMED'],
    external: ['COMMAND_EXTERNAL_FEEDBACK','COMMAND_EXIT_UNEXPLAINED'],
    cancellation: ['ABORTED','ABORTED_BEFORE_DISPATCH','CODE_ABORTED','WEB_ABORTED','JOB_WAIT_ABORTED',
      'FS_ABORTED','SEARCH_ABORTED','ASK_ABORTED','EXEC_HOST_RUN_STOPPED'],
    lookup: ['LOOKUP_NO_MATCH','LOOKUP_COMMAND'],
    validation: ['COMMAND_TEST_FAILED'],
  };
  const policyMap = new Map();
  for (const [focus, codes] of Object.entries(policies)) {
    for (const code of codes) if (!policyMap.has(code)) policyMap.set(code, focus);
  }
  const policyFor = code => policyMap.get(code) ?? 'implementation';
  const groups = new Map(), unclassified = [], pending = [];
  let observedErrors = 0, commandFeedback = 0;
  for (const row of entries) {
    if (row.status === 'error') observedErrors++;
    else if (row.command?.feedback) commandFeedback++;
    if (!Number.isSafeInteger(row.seq) || !Number.isSafeInteger(row.turn)) continue;
    const session = row.source?.session ?? row.session ?? '';
    const add = (kind, code, focus) => {
      const key = JSON.stringify(kind==='wait'?[kind,row.tool]:[kind, code, row.tool, row.program || '', row.exception || row.runtimeKind || '', row.pattern || '',row.certainty]);
      if (!groups.has(key)) groups.set(key, { key, kind, code, focus, tool: row.tool, label: kind==='wait'?'':row.label, certainty: kind==='wait'?'observation':row.certainty,
        program: kind==='wait'?'':row.program || '', exception: kind==='wait'?'':row.exception || row.runtimeKind || '', pattern:kind==='wait'?null:row.pattern, layer:row.layer??null, entries: [], sessions: new Set(), turns: new Set() });
      const group = groups.get(key);group.entries.push(row);group.sessions.add(session);group.turns.add(JSON.stringify([session,row.turn]));
    };
    if (row.status === 'error' || row.command?.feedback) {
      if (row.certainty === 'unknown' && row.code!=='TOOL_OUTCOME_UNKNOWN') unclassified.push(row);
      else add(row.status === 'error' ? 'error' : 'command', row.code, policyFor(row.code));
    } else if (row.status === 'unknown') pending.push(row);
    if (Number.isFinite(row.durationMs) && row.durationMs >= 30_000) add('wait','LONG_CALL','latency');
  }
  const result = [...groups.values()].map(group => {
    const repeated = group.turns.size > 1;
    const signals=diagnosticSignals({...group,turns:group.turns.size});
    const directions=signals.map(signal=>signal.direction);
    // Repetition and a recognized error establish an observation, not a root
    // cause or a need to repair implementation / add persistent instructions.
    return { ...group, entries: group.entries.sort((a,b) => b.turn-a.turn || b.seq-a.seq), sessions: group.sessions.size,
      turns: group.turns.size, count: group.entries.length, repeated, directions, signals,
      paired: group.entries.filter(row => Number.isSafeInteger(row.returned)).length,
      durationMs: group.entries.reduce((sum,row) => sum + (row.durationMs ?? 0), 0),
      causeConfirmed: false, needsAction: null,
      observationOnly: ['control','lookup'].includes(group.focus),
      method: group.kind === 'wait' ? 'latency' : 'disposition' };
  }).sort((a,b) => Number(b.repeated)-Number(a.repeated) || (a.kind==='error'?0:1)-(b.kind==='error'?0:1) || b.count-a.count || a.key.localeCompare(b.key));
  return { groups: result, unclassified, pending, observedErrors, commandFeedback };
}

export const findingsRuntime = () => '(()=>{const diagnosticSignals='+diagnosticSignals.toString()+';globalThis.__trajectorySummarizeFindings = ' + summarizeFindings.toString() + ';})();';
