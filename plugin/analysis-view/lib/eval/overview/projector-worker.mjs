import { parentPort, workerData } from 'node:worker_threads';
import { loadOverviewSdk, loadPresetRuntime, projectOverviewFromFile } from './fast-projector.mjs';

const installAnchor = workerData?.installAnchor ?? '';
const defaultIncludePreset = Boolean(workerData?.includePresetContext);
const defaultCr = workerData && 'cr' in workerData ? workerData.cr : null;

let sdkPromise = null;
let presetRuntimePromise = null;

function getSdk() {
  return sdkPromise ??= loadOverviewSdk(installAnchor);
}

function getPresetRuntime() {
  return presetRuntimePromise ??= loadPresetRuntime(installAnchor);
}

parentPort.on('message', async msg => {
  const { jobId, filePath, id, cwd, inherited, includePresetContext } = msg;
  try {
    const wantPreset = includePresetContext ?? defaultIncludePreset;
    const [sdk, presetRuntime] = await Promise.all([
      getSdk(),
      wantPreset ? getPresetRuntime() : Promise.resolve(null),
    ]);
    const result = await projectOverviewFromFile(filePath, {
      id,
      cwd,
      inherited,
      sdk,
      presetRuntime,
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
