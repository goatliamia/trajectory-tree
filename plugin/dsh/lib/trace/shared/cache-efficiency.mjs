const tokenCount = value => Number.isFinite(value) && value >= 0;

export function cacheEfficiency(cacheRead, input) {
  if (!tokenCount(cacheRead) || !tokenCount(input)) return null;
  const total = cacheRead + input;
  return Number.isFinite(total) && total > 0 ? cacheRead / total : null;
}

export function summarizeCacheEfficiency(rows) {
  let records = 0;
  let input = 0;
  let cacheRead = 0;
  for (const row of rows) {
    if (!tokenCount(row.input) || !tokenCount(row.cacheRead)) continue;
    records++;
    input += row.input;
    cacheRead += row.cacheRead;
  }
  return {
    cacheEfficiency: cacheEfficiency(cacheRead, input),
    cacheEfficiencySample: { records, input: records ? input : null, cacheRead: records ? cacheRead : null },
  };
}

const numeric = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;

export function requestUsageEvidence(usage) {
  const input = numeric(usage?.inputTokens) ? usage.inputTokens : null;
  const read = numeric(usage?.cacheReadTokens) ? usage.cacheReadTokens : null;
  const write = numeric(usage?.cacheWriteTokens) ? usage.cacheWriteTokens : null;
  const output = numeric(usage?.outputTokens) ? usage.outputTokens : null;
  const aggregate = numeric(usage?.totalTokens) && output !== null && usage.totalTokens >= output ? usage.totalTokens - output : null;
  const full = input !== null && read !== null && write !== null ? input + read + write : null;
  const knownInput = [input, read, write].filter(n => n !== null).reduce((a, b) => a + b, 0);
  const inconsistent = aggregate !== null && (full !== null ? aggregate !== full : knownInput > aggregate);
  const prompt = inconsistent ? null : aggregate ?? full;
  return {
    uncachedInputTokens: input, cacheReadTokens: read, cacheWriteTokens: write, outputTokens: output,
    promptTokens: prompt, cacheRate: prompt > 0 && read !== null && read <= prompt ? read / prompt : null,
    available: usage != null, consistent: !inconsistent,
    denominator: inconsistent ? 'inconsistent' : aggregate !== null ? 'reported-total-minus-output' : full !== null ? 'disjoint-input-buckets' : 'unavailable',
    raw: usage || null,
  };
}
