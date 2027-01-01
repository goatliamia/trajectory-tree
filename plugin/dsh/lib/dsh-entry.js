import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { mountAnalysisView } from "./index.js";
import { registerTrajectoryTools } from "./tools/index.js";
import { defineSettings, viewSettings } from "./settings.js";

export const name = "dsh-trajectory-tree";

function loadSchema() {
  const specifier = "@deepseek-ai/schemastery";
  try { return createRequire(import.meta.url)(specifier); }
  catch (error) {
    // A link: install resolves dependencies from its source directory. The
    // DSH CLI also carries this dependency for linked plugins without node_modules.
    if (error.code !== "MODULE_NOT_FOUND" || !isAbsolute(process.argv[1] ?? "")) throw error;
    return createRequire(process.argv[1])(specifier);
  }
}

export const Config = defineSettings(loadSchema());

export function apply(ctx, config = {}) {
  let sharedOverview = null;
  let webMounted = false;
  let toolsMounted = false;

  const mountWeb = targetCtx => {
    if (webMounted) return;
    const mounted = mountAnalysisView(targetCtx, config);
    if (mounted) {
      webMounted = true;
      sharedOverview = mounted.overview;
    }
  };

  const mountTools = targetCtx => {
    if (toolsMounted) return;
    if (targetCtx.get("tools") === undefined) return;
    toolsMounted = true;
    registerTrajectoryTools(targetCtx, config, {
      getSearchIndex: () => (typeof sharedOverview?.disk?.searchTurns === "function" ? sharedOverview.disk : null),
      getPool: () => (typeof sharedOverview?._getPool === "function" ? sharedOverview._getPool() : null),
      getHistoryAccess: () => viewSettings(config).historyAccess,
      isReconcileEnabled: () => viewSettings(config).reconcile,
    });
  };

  if (ctx.get("webServer") !== undefined) mountWeb(ctx);
  else if (typeof ctx.inject === "function") ctx.inject(["webServer"], mountWeb);

  if (ctx.get("tools") !== undefined) mountTools(ctx);
  else if (typeof ctx.inject === "function") ctx.inject(["tools"], mountTools);
}
