import { parentPort, workerData } from 'node:worker_threads';
import { loadLegacyFormatCatalog, loadOverviewSdk, loadPresetRuntime, projectOverviewFromFile } from './fast-projector.mjs';

const installAnchor = workerData?.installAnchor ?? '';
const defaultIncludePreset = Boolean(workerData?.includePresetContext);
const defaultCr = workerData && 'cr' in workerData ? workerData.cr : null;

let sdkPromise = null;
let presetRuntimePromise = null;
let legacyCatalogPromise = null;

function getSdk() {
  return sdkPromise ??= loadOverviewSdk(installAnchor);
}

function getPresetRuntime() {
  return presetRuntimePromise ??= loadPresetRuntime(installAnchor);
}

function getLegacyCatalog() {
  return legacyCatalogPromise ??= loadLegacyFormatCatalog(installAnchor);
}

parentPort.on('message', async msg => {
  const { jobId, filePath, id, cwd, inherited, hasChildren, includePresetContext } = msg;
  try {
    const wantPreset = includePresetContext ?? defaultIncludePreset;
    const needLegacy = typeof filePath === 'string' && !filePath.endsWith('.v4.jsonl.zstd') && !hasChildren;
    const [sdk, presetRuntime, legacyCatalog] = await Promise.all([
      getSdk(),
      wantPreset ? getPresetRuntime() : Promise.resolve(null),
      needLegacy ? getLegacyCatalog() : Promise.resolve(null),
    ]);
    const result = await projectOverviewFromFile(filePath, {
      id,
      cwd,
      inherited,
      hasChildren: Boolean(hasChildren),
      sdk,
      presetRuntime,
      legacyCatalog,
      includePresetContext: wantPreset,
      installAnchor,
      cr: defaultCr,
    });
    parentPort.postMessage({ jobId, ok: true, result });
  } catch (error) {
    parentPort.postMessage({
      jobId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
