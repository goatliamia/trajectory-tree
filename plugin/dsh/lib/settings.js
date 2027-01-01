const defaults = {
  conversationSearch: true,
  traceContext: true,
  traceFiles: true,
  evalToolSort: "time",
  historyAccess: "workspace",
  reconcile: true,
};
const sortOptions = ["time", "errors", "calls"];
const historyAccessOptions = ["current", "workspace", "all"];

export function defineSettings(schema) {
  return schema.object({
    conversationSearch: schema.boolean().default(defaults.conversationSearch).volatile(),
    traceContext: schema.boolean().default(defaults.traceContext).volatile(),
    traceFiles: schema.boolean().default(defaults.traceFiles).volatile(),
    evalToolSort: schema.union(sortOptions).default(defaults.evalToolSort).volatile(),
    historyAccess: schema.union(historyAccessOptions).default(defaults.historyAccess).volatile(),
    reconcile: schema.boolean().default(defaults.reconcile).volatile(),
  });
}

export function viewSettings(config) {
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const field = config?.[key];
    const value = typeof field?.get === "function" ? field.get() : field;
    if (key === "evalToolSort") return [key, sortOptions.includes(value) ? value : fallback];
    if (key === "historyAccess") return [key, historyAccessOptions.includes(value) ? value : fallback];
    if (key === "reconcile" && value !== null && typeof value === "object") {
      return [key, value.enabled !== false];
    }
    return [key, typeof value === "boolean" ? value : fallback];
  }));
}
