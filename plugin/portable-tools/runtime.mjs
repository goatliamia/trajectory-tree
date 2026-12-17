import { loadPortableSource } from './sources.mjs';
import { PortableService } from './service.mjs';
import { listCodexThreads } from '../../analyzers/codex-reader.mjs';
import { discoverAntigravitySessions } from '../../analyzers/host-discovery.mjs';

export function sourceOptions(args) {
  const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const host = option('--host'), file = option('--file'), evidenceFile = option('--evidence');
  const explicitThread = option('--thread') || option('--session');
  const thread = explicitThread
    || (!file && !evidenceFile && host === 'codex' ? process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID : undefined)
    || (!file && !evidenceFile && host === 'antigravity' ? process.env.ANTIGRAVITY_CONVERSATION_ID : undefined);
  if (args.includes('--evidence') && (!evidenceFile || evidenceFile.startsWith('--'))) throw Error('Missing exported evidence file');
  if (!['pi', 'codex', 'claude', 'antigravity'].includes(host) || ['pi', 'claude'].includes(host) && !file && !evidenceFile) {
    throw Error('Use --host pi|claude --file session.jsonl, --host codex [--file snapshot.json / --thread ID], or --host antigravity [--session ID / --file session.db]');
  }
  return { host, file, evidenceFile, thread, bindThread: !!explicitThread, leafId: option('--leaf'), captureFile: option('--capture'), rollout: option('--rollout'), apiOnly: args.includes('--api-only'), synthetic: args.includes('--synthetic') };
}
export function fileService(spec, options = {}) {
  let knownId;
  return new PortableService({ ...options,
    catalog: async (args, signal) => {
      if (spec.host === 'codex' && !spec.file && !spec.evidenceFile && !spec.bindThread) {
        return listCodexThreads({ cwd: args.cwd, query: args.query, cursor: args.cursor, limit: args.limit, signal });
      }
      if (spec.host === 'antigravity' && !spec.file && !spec.evidenceFile && !spec.bindThread) {
        const discovered = await discoverAntigravitySessions({
          env: spec.env,
          home: spec.home,
          antigravityDirs: spec.antigravityDirs,
          query: args.query,
          signal,
        });
        const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 25;
        let rows = discovered.sessions;
        if (args.cwd) {
          const needle = String(args.cwd).replaceAll('\\', '/').toLowerCase();
          rows = rows.filter(s => (s.cwd || '').replaceAll('\\', '/').toLowerCase().includes(needle) || (s.projectName || '').toLowerCase().includes(needle));
        }
        return {
          sessions: rows.slice(0, limit).map(s => ({
            session: s.id,
            host: 'antigravity',
            title: s.title,
            cwd: s.cwd,
            projectName: s.projectName,
            updatedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : null,
            ...(s.ftsExcerpt ? { excerpt: s.ftsExcerpt } : {}),
          })),
          total: rows.length,
          scope: 'Local Antigravity conversations (read-only)',
        };
      }
      return [{ session: knownId || spec.thread || 'current', host: spec.host, source: spec.evidenceFile || spec.file || 'official-app-server' }];
    },
    load: async (session, signal) => {
      const unbound = ['codex', 'antigravity'].includes(spec.host) && !spec.bindThread && !spec.file && !spec.evidenceFile;
      const thread = session && session !== 'current' ? session : spec.thread;
      if (unbound && !thread) throw Error(`Provide a ${spec.host} session ID in session, or start with --thread / --session / --file`);
      const data = await loadPortableSource(unbound ? { ...spec, thread, session: thread } : spec, signal);
      if (!unbound && session && !['current', data.session, spec.thread, spec.file].includes(session)) throw Error('Session is not bound to this server');
      knownId = data.session; return data;
    },
  });
}
