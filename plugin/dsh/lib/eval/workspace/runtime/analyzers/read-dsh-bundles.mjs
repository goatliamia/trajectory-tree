import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const RACY_WINDOW_MS = 50;
const BUNDLE_CACHE_MAX = 16;
const bundleCache = new Map();

function hashBytes(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function statToken(filePath, now = Date.now()) {
  let st;
  try { st = statSync(filePath, { bigint: true }); } catch { return 'missing'; }
  const mtimeMs = Number(st.mtimeNs / 1_000_000n);
  if (now - mtimeMs <= RACY_WINDOW_MS) {
    try {
      if (st.isFile()) return `rf:${st.size}:${hashBytes(readFileSync(filePath))}`;
      if (st.isDirectory()) return `rd:${hashBytes(readdirSync(filePath).sort().join('\0'))}`;
    } catch { return 'missing'; }
  }
  return `s:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

export function statFingerprint(paths, now = Date.now()) {
  const parts = [];
  for (const filePath of paths) parts.push(`${filePath}=${statToken(filePath, now)}`);
  return parts.join('\n');
}

function collectScopedDirs(nodeModulesDir, watched) {
  watched.add(nodeModulesDir);
  let entries;
  try { entries = readdirSync(nodeModulesDir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name.startsWith('@') && (entry.isDirectory() || entry.isSymbolicLink())) {
      watched.add(join(nodeModulesDir, entry.name));
    }
  }
}

function collectBundleWatchPaths(profileRoot, installAnchor, bundles) {
  const watched = new Set([
    profileRoot,
    join(profileRoot, 'package.json'),
    join(profileRoot, 'cordis.patch.yml'),
    join(profileRoot, 'compatibility.json'),
    installAnchor,
  ]);
  const profileNm = join(profileRoot, 'node_modules');
  const installNm = join(dirname(installAnchor), 'node_modules');
  collectScopedDirs(profileNm, watched);
  watched.add(installNm);
  for (const bundle of bundles) {
    if (bundle.availability === 'missing') continue;
    for (const root of [join(profileNm, bundle.name), join(installNm, bundle.name)]) {
      const pkgPath = join(root, 'package.json');
      if (!existsSync(pkgPath)) continue;
      watched.add(root);
      watched.add(pkgPath);
      const defaultPatch = join(root, 'cordis.patch.yml');
      if (existsSync(defaultPatch)) watched.add(defaultPatch);
      try {
        const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
        const patchSpec = manifest.dsh?.bundle?.patch;
        if (typeof patchSpec === 'string') watched.add(join(root, patchSpec));
        for (const p of manifest.dsh?.bundle?.patches ?? []) {
          if (typeof p === 'string') watched.add(join(root, p));
        }
      } catch {}
      break;
    }
  }
  return [...watched].sort();
}

// Reuse the installed manager's read-only inventory logic without constructing a
// service, starting a Loader, or running package-management operations. An empty
// Loader intentionally supplies no live activation IDs.
export function readDshBundles(PluginManager, {profileRoot, installAnchor}) {
  const cacheKey = `${profileRoot}\0${installAnchor}`;
  const now = Date.now();
  const cached = bundleCache.get(cacheKey);
  if (cached && cached.PluginManager === PluginManager) {
    if (statFingerprint(cached.watchedPaths, now) === cached.fingerprint) {
      bundleCache.delete(cacheKey);
      bundleCache.set(cacheKey, cached);
      return structuredClone(cached.bundles);
    }
  }
  const prototype=PluginManager.prototype;
  const reader=Object.assign(Object.create(prototype),{
    profile:{dir:profileRoot,installAnchor},managementBundles:new Set(),ownerEntryId:undefined,
    metas:new Map(),metasResolution:undefined,
    ctx:{loader:{entries:()=>[]},get:()=>undefined},
  });
  const bundles = prototype.readBundles.call(reader).map(bundle=>({
    name:bundle.name,official:bundle.official,availability:bundle.availability,
    installed:bundle.installed,enabled:bundle.enabled,optional:bundle.optional,
    version:bundle.version,description:bundle.description,meta:bundle.meta,
    rows:bundle.rows,overrides:bundle.overrides,error:bundle.error,
    removable:bundle.removable,readOnlyReason:bundle.readOnlyReason,
  }));
  const watchedPaths = collectBundleWatchPaths(profileRoot, installAnchor, bundles);
  const fingerprint = statFingerprint(watchedPaths, Date.now());
  bundleCache.delete(cacheKey);
  bundleCache.set(cacheKey, { PluginManager, watchedPaths, fingerprint, bundles: structuredClone(bundles) });
  while (bundleCache.size > BUNDLE_CACHE_MAX) bundleCache.delete(bundleCache.keys().next().value);
  return bundles;
}

export function sourceForModule(name, bundles, presetEntryId) {
  const matches=bundles.filter(bundle=>bundle.enabled&&(bundle.name===name||bundle.rows.some(row=>row.moduleName===name)));
  const direct=matches.find(bundle=>bundle.name===name),bundle=direct??matches[0]??(presetEntryId?bundles.find(bundle=>bundle.enabled&&bundle.rows.some(row=>row.rowId===presetEntryId&&row.moduleName==='@deepseek-ai/dsh-agent-preset')):undefined);
  if(!bundle)return {origin:'unknown',basis:'not-in-native-bundle-inventory'};
  return {origin:bundle.official||bundle.availability==='installation'?'official':'plugin',
    bundle:bundle.name,official:bundle.official,availability:bundle.availability,
    basis:'dsh-plugin-manager.readBundles',...presetEntryId&&matches.length===0?{presetEntryId}:{} };
}
