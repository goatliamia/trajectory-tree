// Minimal reader for the recorded CortexStepGeneratorMetadata / ChatModelMetadata
// wire format. Field numbers were checked against the installed host descriptors.
// No signatures, reasoning bodies, response headers or credentials are projected.
const decoder = new TextDecoder('utf-8', { fatal: true });

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_DURATION_SEC = 315576000000n;
const MAX_DURATION_NANOS = 1000000000n;
const MAX_TIMESTAMP_SEC = 253402300800;

let cachedDatabaseSync = null;
async function loadDatabaseSync() {
  if (!cachedDatabaseSync) cachedDatabaseSync = (await import('node:sqlite')).DatabaseSync;
  return cachedDatabaseSync;
}

function uint(bytes, cursor) {
  let value = 0n;
  for (let shift = 0n; shift < 70n && cursor.pos < bytes.length; shift += 7n) {
    const byte = bytes[cursor.pos++];
    value |= BigInt(byte & 127) << shift;
    if (byte < 128) return value;
  }
  throw new Error('Invalid protobuf varint');
}

// Fast 32-bit varint decoder for <= 4-byte varints (0..268435455), falling back
// to BigInt for >= 5-byte varints (timestamps, negative int32 sign-extended to 64 bits).
function readVarint(bytes, end, st) {
  let pos = st.pos;
  if (pos >= end) throw new Error('Invalid protobuf varint');
  let b = bytes[pos++];
  if (b < 128) { st.pos = pos; return b; }
  let val = b & 127;
  if (pos >= end) throw new Error('Invalid protobuf varint');
  b = bytes[pos++];
  val |= (b & 127) << 7;
  if (b < 128) { st.pos = pos; return val; }
  if (pos >= end) throw new Error('Invalid protobuf varint');
  b = bytes[pos++];
  val |= (b & 127) << 14;
  if (b < 128) { st.pos = pos; return val; }
  if (pos >= end) throw new Error('Invalid protobuf varint');
  b = bytes[pos++];
  val |= (b & 127) << 21;
  if (b < 128) { st.pos = pos; return val; }
  let big = BigInt(val);
  for (let shift = 28n; shift < 70n && pos < end; shift += 7n) {
    b = bytes[pos++];
    big |= BigInt(b & 127) << shift;
    if (b < 128) { st.pos = pos; return big; }
  }
  throw new Error('Invalid protobuf varint');
}

function toSafeNum(v) {
  if (typeof v === 'number') return v;
  if (v > MAX_SAFE_BIG) throw new Error('Oversized protobuf integer');
  return Number(v);
}

function toNonNegInt32(v) {
  if (typeof v === 'number') return v;
  const n = Number(BigInt.asIntN(32, v));
  return n < 0 ? null : n;
}

function skipField(bytes, end, wire, st) {
  if (wire === 0) {
    readVarint(bytes, end, st);
  } else if (wire === 1) {
    if (8 > end - st.pos) throw new Error('Truncated protobuf');
    st.pos += 8;
  } else if (wire === 2) {
    const rawLen = readVarint(bytes, end, st);
    const size = typeof rawLen === 'number' ? rawLen : Number(rawLen);
    if (!Number.isSafeInteger(size) || size > end - st.pos) throw new Error('Truncated protobuf');
    st.pos += size;
  } else if (wire === 5) {
    if (4 > end - st.pos) throw new Error('Truncated protobuf');
    st.pos += 4;
  } else {
    throw new Error('Unsupported protobuf wire type');
  }
}

function readLength(bytes, end, st) {
  const rawLen = readVarint(bytes, end, st);
  const size = typeof rawLen === 'number' ? rawLen : Number(rawLen);
  if (!Number.isSafeInteger(size) || size > end - st.pos) throw new Error('Truncated protobuf');
  return size;
}

export function fields(bytes) {
  const result = new Map(), cursor = { pos: 0 };
  while (cursor.pos < bytes.length) {
    const tag = Number(uint(bytes, cursor)), number = tag >>> 3, wire = tag & 7;
    if (!number) throw new Error('Invalid protobuf field');
    let value;
    if (wire === 0) value = uint(bytes, cursor);
    else if (wire === 1 || wire === 2 || wire === 5) {
      const size = wire === 2 ? Number(uint(bytes, cursor)) : wire === 1 ? 8 : 4;
      if (!Number.isSafeInteger(size) || size > bytes.length - cursor.pos) throw new Error('Truncated protobuf');
      value = bytes.subarray(cursor.pos, cursor.pos += size);
    } else throw new Error('Unsupported protobuf wire type');
    if (!result.has(number)) result.set(number, []);
    result.get(number).push({ wire, value });
  }
  return result;
}

const blobs = (map, key) => (map.get(key) || []).filter(v => v.wire === 2).map(v => v.value);
const nested = (map, key) => blobs(map, key).map(fields);
const first = (map, key) => nested(map, key)[0] || new Map();
const text = (map, key) => { const v = blobs(map, key)[0]; return v ? decoder.decode(v) : ''; };
const number = (map, key, fallback = 0) => {
  const v = map.get(key)?.find(v => v.wire === 0)?.value;
  if (v == null) return fallback;
  if (v > MAX_SAFE_BIG) throw new Error('Oversized protobuf integer');
  return Number(v);
};
const nonnegativeInt32 = (map, key) => {
  const v = map.get(key)?.find(v => v.wire === 0)?.value;
  if (v == null) return null;
  const value = Number(BigInt.asIntN(32, v));
  return value < 0 ? null : value;
};
function integers(map, key) {
  return (map.get(key) || []).flatMap(v => {
    if (v.wire === 0) return [Number(v.value)];
    if (v.wire !== 2) return [];
    const cursor = { pos: 0 }, values = [];
    while (cursor.pos < v.value.length) values.push(Number(uint(v.value, cursor)));
    return values;
  });
}

function tokenCounts(usage) {
  // A usage message can contain just the model and provider after a cancelled request.
  const inputReported = [2, 4, 5].some(key => usage.has(key));
  return {
    inputTokens: inputReported ? number(usage, 2) : null,
    cacheWriteTokens: inputReported ? number(usage, 4) : null,
    cacheReadTokens: inputReported ? number(usage, 5) : null,
    outputTokens: number(usage, 3, null),
  };
}

function durationSeconds(model, key) {
  const bytes = blobs(model, key)[0];
  if (bytes == null) return null;
  const duration = fields(bytes);
  const seconds = duration.get(1)?.[0]?.value ?? 0n;
  const nanos = duration.get(2)?.[0]?.value ?? 0n;
  if (typeof seconds !== 'bigint' || typeof nanos !== 'bigint' ||
      seconds > MAX_DURATION_SEC || nanos >= MAX_DURATION_NANOS) return null;
  return Number(seconds) + Number(nanos) / 1e9;
}

function requestMetrics(model, usage) {
  const mode = text(model, 21) || null;
  const responseModel = text(model, 22) || text(model, 19) || null;
  const modelId = number(usage, 1) || number(model, 3);
  return { ...tokenCounts(usage), mode, responseModel,
    model: mode || responseModel || (modelId ? '模型 #' + modelId : '未记录模型'),
    firstTokenSeconds: durationSeconds(model, 11), streamSeconds: durationSeconds(model, 12) };
}

function parseTimestamp(bytes, start, end) {
  let hasSec = false, sec = null;
  let hasNanos = false, nanos = 0;
  const st = { pos: start };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      const v = readVarint(bytes, end, st);
      if (num === 1 && !hasSec) { hasSec = true; sec = toSafeNum(v); }
      else if (num === 2 && !hasNanos) { hasNanos = true; nanos = toSafeNum(v); }
    } else {
      skipField(bytes, end, wire, st);
    }
  }
  return { sec, nanos };
}

function parseTimestampMs(bytes, start, end) {
  const { sec, nanos } = parseTimestamp(bytes, start, end);
  return sec > 0 && sec < MAX_TIMESTAMP_SEC ? sec * 1000 + nanos / 1e6 : null;
}

function parseDuration(bytes, start, end) {
  let hasSec = false, secNum = 0, bad = false;
  let hasNanos = false, nanosNum = 0;
  const st = { pos: start };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      const v = readVarint(bytes, end, st);
      if (num === 1 && !hasSec) {
        hasSec = true;
        if (typeof v === 'number') secNum = v;
        else if (v > MAX_DURATION_SEC) bad = true;
        else secNum = Number(v);
      } else if (num === 2 && !hasNanos) {
        hasNanos = true;
        if (typeof v === 'number') nanosNum = v;
        else if (v >= MAX_DURATION_NANOS) bad = true;
        else nanosNum = Number(v);
      }
    } else {
      if (num === 1 && !hasSec) { hasSec = true; bad = true; }
      else if (num === 2 && !hasNanos) { hasNanos = true; bad = true; }
      skipField(bytes, end, wire, st);
    }
  }
  return bad ? null : secNum + nanosNum / 1e9;
}

function parseUsageSlice(bytes, start, end) {
  let hasInputField = false;
  let modelId = 0, hasModelId = false;
  let inputTokens = 0, hasInput = false;
  let outputTokens = null, hasOutput = false;
  let cacheWriteTokens = 0, hasWrite = false;
  let cacheReadTokens = 0, hasRead = false;
  let provider = 0, hasProvider = false;
  let r7Start = -1, r7End = -1;
  let r11Start = -1, r11End = -1;
  const st = { pos: start };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (num === 2 || num === 4 || num === 5) hasInputField = true;
    if (wire === 0) {
      const v = readVarint(bytes, end, st);
      if (num === 1 && !hasModelId) { modelId = toSafeNum(v); hasModelId = true; }
      else if (num === 2 && !hasInput) { inputTokens = toSafeNum(v); hasInput = true; }
      else if (num === 3 && !hasOutput) { outputTokens = toSafeNum(v); hasOutput = true; }
      else if (num === 4 && !hasWrite) { cacheWriteTokens = toSafeNum(v); hasWrite = true; }
      else if (num === 5 && !hasRead) { cacheReadTokens = toSafeNum(v); hasRead = true; }
      else if (num === 6 && !hasProvider) { provider = toSafeNum(v); hasProvider = true; }
    } else if (wire === 2) {
      const size = readLength(bytes, end, st);
      const s = st.pos;
      st.pos += size;
      if (num === 11 && r11Start < 0) { r11Start = s; r11End = st.pos; }
      else if (num === 7 && r7Start < 0) { r7Start = s; r7End = st.pos; }
    } else {
      skipField(bytes, end, wire, st);
    }
  }
  const resp11 = r11Start >= 0 ? decoder.decode(bytes.subarray(r11Start, r11End)) : '';
  const responseId = resp11 || (r7Start >= 0 ? decoder.decode(bytes.subarray(r7Start, r7End)) : '');
  return {
    modelId,
    inputTokens: hasInputField ? inputTokens : null,
    cacheWriteTokens: hasInputField ? cacheWriteTokens : null,
    cacheReadTokens: hasInputField ? cacheReadTokens : null,
    outputTokens,
    requestId: responseId ? provider + '/' + responseId : null,
  };
}

function parseWindowSlice(bytes, start, end) {
  let estimatedTokensUsed = null, hasEst = false;
  let contextWindow = null, hasCap = false;
  const st = { pos: start };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      const v = readVarint(bytes, end, st);
      if (num === 1 && !hasEst) { hasEst = true; estimatedTokensUsed = toNonNegInt32(v); }
      else if (num === 4 && !hasCap) { hasCap = true; contextWindow = toNonNegInt32(v); }
    } else {
      skipField(bytes, end, wire, st);
    }
  }
  return { contextWindow, estimatedTokensUsed };
}

function parseStartSlice(bytes, start, end, forRequest) {
  let hasSeq = false, seq = null;
  let hasCheckpoint = false, checkpoint = null;
  let timeStart = -1, timeEnd = -1;
  let winStart = -1, winEnd = -1;
  const st = { pos: start };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      const v = readVarint(bytes, end, st);
      if (num === 1 && !hasSeq) { hasSeq = true; seq = forRequest ? toSafeNum(v) : toNonNegInt32(v); }
      else if (forRequest && num === 2 && !hasCheckpoint) { hasCheckpoint = true; checkpoint = toNonNegInt32(v); }
    } else if (wire === 2) {
      const size = readLength(bytes, end, st);
      const s = st.pos;
      st.pos += size;
      if (num === 4 && timeStart < 0) { timeStart = s; timeEnd = st.pos; }
      else if (forRequest && num === 10 && winStart < 0) { winStart = s; winEnd = st.pos; }
    } else {
      skipField(bytes, end, wire, st);
    }
  }
  let at = null;
  let atIso = '';
  if (timeStart >= 0) {
    if (forRequest) {
      const { sec } = parseTimestamp(bytes, timeStart, timeEnd);
      if (sec > 0) atIso = new Date(sec * 1000).toISOString();
    } else {
      at = parseTimestampMs(bytes, timeStart, timeEnd);
    }
  }
  const win = forRequest && winStart >= 0
    ? parseWindowSlice(bytes, winStart, winEnd)
    : { contextWindow: null, estimatedTokensUsed: null };
  return { seq, checkpoint, at, atIso, ...win };
}

// Zero-allocation wire-skipping scanner for gen_metadata.data blobs.
// Skips prompt/message/tool/section/header payloads via pos += size.
function scanGenBlob(bytes, forRequest, index) {
  const end = bytes.length;
  const st = { pos: 0 };
  let modelStart = -1, modelEnd = -1;
  let hasOuterSeq = false, outerSeq = null;
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (num === 1 && wire === 2) {
      const size = readLength(bytes, end, st);
      if (modelStart < 0) { modelStart = st.pos; modelEnd = st.pos + size; }
      st.pos += size;
    } else if (num === 2 && !hasOuterSeq && (wire === 0 || wire === 2)) {
      if (wire === 0) {
        const v = readVarint(bytes, end, st);
        outerSeq = typeof v === 'number' ? v : Number(v);
        hasOuterSeq = true;
      } else {
        const size = readLength(bytes, end, st);
        const subEnd = st.pos + size;
        if (st.pos < subEnd) {
          const v = readVarint(bytes, subEnd, st);
          outerSeq = typeof v === 'number' ? v : Number(v);
          hasOuterSeq = true;
        }
        st.pos = subEnd;
      }
    } else {
      skipField(bytes, end, wire, st);
    }
  }
  if (modelStart < 0 || modelStart === modelEnd) return null;

  let modelField3 = 0, hasModelField3 = false;
  let usageStart = -1, usageEnd = -1;
  let startStart = -1, startEnd = -1;
  let dur11Start = -1, dur11End = -1;
  let dur12Start = -1, dur12End = -1;
  let f19Start = -1, f19End = -1;
  let f21Start = -1, f21End = -1;
  let f22Start = -1, f22End = -1;
  const mst = { pos: modelStart };
  while (mst.pos < modelEnd) {
    const rawTag = readVarint(bytes, modelEnd, mst);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      const v = readVarint(bytes, modelEnd, mst);
      if (num === 3 && !hasModelField3) { modelField3 = toSafeNum(v); hasModelField3 = true; }
    } else if (wire === 2) {
      const size = readLength(bytes, modelEnd, mst);
      const s = mst.pos;
      mst.pos += size;
      if (num === 4 && usageStart < 0) { usageStart = s; usageEnd = mst.pos; }
      else if (num === 9 && startStart < 0) { startStart = s; startEnd = mst.pos; }
      else if (num === 11 && dur11Start < 0) { dur11Start = s; dur11End = mst.pos; }
      else if (num === 12 && dur12Start < 0) { dur12Start = s; dur12End = mst.pos; }
      else if (num === 19 && f19Start < 0) { f19Start = s; f19End = mst.pos; }
      else if (num === 21 && f21Start < 0) { f21Start = s; f21End = mst.pos; }
      else if (num === 22 && f22Start < 0) { f22Start = s; f22End = mst.pos; }
    } else {
      skipField(bytes, modelEnd, wire, mst);
    }
  }

  const usage = usageStart >= 0
    ? parseUsageSlice(bytes, usageStart, usageEnd)
    : { modelId: 0, inputTokens: null, cacheWriteTokens: null, cacheReadTokens: null, outputTokens: null, requestId: null };
  const startInfo = startStart >= 0
    ? parseStartSlice(bytes, startStart, startEnd, forRequest)
    : { seq: null, checkpoint: null, at: null, atIso: '', contextWindow: null, estimatedTokensUsed: null };

  const mode = (f21Start >= 0 ? decoder.decode(bytes.subarray(f21Start, f21End)) : '') || null;
  const r22 = f22Start >= 0 ? decoder.decode(bytes.subarray(f22Start, f22End)) : '';
  const responseModel = (r22 || (f19Start >= 0 ? decoder.decode(bytes.subarray(f19Start, f19End)) : '')) || null;
  const modelId = usage.modelId || modelField3;
  const model = mode || responseModel || (modelId ? '模型 #' + modelId : '未记录模型');
  const firstTokenSeconds = dur11Start >= 0 ? parseDuration(bytes, dur11Start, dur11End) : null;
  const streamSeconds = dur12Start >= 0 ? parseDuration(bytes, dur12Start, dur12End) : null;
  const seq = hasOuterSeq ? outerSeq : startInfo.seq;

  if (!forRequest) {
    return {
      seq,
      at: startInfo.at,
      requestId: usage.requestId,
      inputTokens: usage.inputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      outputTokens: usage.outputTokens,
      mode,
      responseModel,
      model,
      firstTokenSeconds,
      streamSeconds,
    };
  }

  const windowTokens = usage.inputTokens == null ? null : usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return {
    index,
    seq,
    checkpoint: startInfo.checkpoint,
    at: startInfo.atIso,
    inputTokens: usage.inputTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    cacheReadTokens: usage.cacheReadTokens,
    outputTokens: usage.outputTokens,
    mode,
    responseModel,
    model,
    firstTokenSeconds,
    streamSeconds,
    contextWindow: startInfo.contextWindow,
    estimatedTokensUsed: startInfo.estimatedTokensUsed,
    system: '',
    sections: [],
    tools: [],
    messages: [],
    windowTokens,
    hasPrompt: false,
  };
}

function parseStepCreatedAt(bytes) {
  if (!bytes || !bytes.length) return null;
  const end = bytes.length;
  // Fast path: field 1 (created_at, tag 0x0a) at offset 0 with 1-byte length
  if (end >= 2 && bytes[0] === 0x0a) {
    const subLen = bytes[1];
    if (subLen < 128 && 2 + subLen <= end) return parseTimestampMs(bytes, 2, 2 + subLen);
  }
  const st = { pos: 0 };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (num === 1 && wire === 2) {
      const size = readLength(bytes, end, st);
      return parseTimestampMs(bytes, st.pos, st.pos + size);
    }
    skipField(bytes, end, wire, st);
  }
  return null;
}

function parseStepToolName(bytes, start, end) {
  const st = { pos: start };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (num === 2 && wire === 2) {
      const size = readLength(bytes, end, st);
      return decoder.decode(bytes.subarray(st.pos, st.pos + size));
    }
    skipField(bytes, end, wire, st);
  }
  return '';
}

function parseStepMeta(bytes) {
  let at = null, hasAt = false;
  let toolName = '', hasTool = false;
  let start = null, hasStart = false;
  let endTime = null, hasEnd = false;
  if (!bytes || !bytes.length) return { at, toolName, start, endTime };
  const end = bytes.length;
  const st = { pos: 0 };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (wire === 2) {
      const size = readLength(bytes, end, st);
      const s = st.pos;
      st.pos += size;
      if (num === 1 && !hasAt) { hasAt = true; at = parseTimestampMs(bytes, s, st.pos); }
      else if (num === 4 && !hasTool) { hasTool = true; toolName = parseStepToolName(bytes, s, st.pos); }
      else if (num === 8 && !hasEnd) { hasEnd = true; endTime = parseTimestampMs(bytes, s, st.pos); }
      else if (num === 32 && !hasStart) { hasStart = true; start = parseTimestampMs(bytes, s, st.pos); }
    } else {
      skipField(bytes, end, wire, st);
    }
  }
  return { at, toolName, start, endTime };
}

function parseParentRefId(bytes) {
  if (!bytes || !bytes.length) return '';
  const end = bytes.length;
  const st = { pos: 0 };
  while (st.pos < end) {
    const rawTag = readVarint(bytes, end, st);
    const tag = typeof rawTag === 'number' ? rawTag : Number(rawTag);
    const num = tag >>> 3, wire = tag & 7;
    if (!num) throw new Error('Invalid protobuf field');
    if (num === 6 && wire === 2) {
      const size = readLength(bytes, end, st);
      return decoder.decode(bytes.subarray(st.pos, st.pos + size));
    }
    skipField(bytes, end, wire, st);
  }
  return '';
}

export function outputRate(tokens, seconds) {
  return Number.isFinite(tokens) && tokens >= 0 && Number.isFinite(seconds) && seconds > 0 ? tokens / seconds : null;
}

const intensities = new Map([
  ['xhigh', '超高强度'],
  ['extra high', '超高强度'],
  ['max', '超高强度'],
  ['high', '高强度'],
  ['medium', '中强度'],
  ['low', '低强度'],
  ['minimal', '极低强度'],
]);

const KNOWN_MODEL_FAMILIES = [
  [/^gemini(?:[-_\s]+4)?[-_\s]+neon(?:\b|[-_])/i, 'Gemini 4 Neon'],
  [/^gemini(?:[-_\s]+4)?[-_\s]+hydrogen(?:\b|[-_])/i, 'Gemini 4 Hydrogen'],
  [/^gemini(?:[-_\s]+4)?[-_\s]+helium(?:\b|[-_])/i, 'Gemini 4 Helium'],
  [/^gemini(?:[-_\s]+4)?[-_\s]+carbon(?:\b|[-_])/i, 'Gemini 4 Carbon'],
  [/^gemini(?:[-_\s]+4)?[-_\s]+argon(?:\b|[-_])/i, 'Gemini 4 Argon'],
  [/^claude[-_\s]+opus[-_\s]+5(?:[.-_\s]+5)?(?:\b|[-_])/i, 'Claude Opus 5.5'],
  [/^claude[-_\s]+sonnet[-_\s]+5(?:[.-_\s]+5)?(?:\b|[-_])/i, 'Claude Sonnet 5.5'],
  [/^claude[-_\s]+opus[-_\s]+4(?:[.-_\s]+6)?(?:\b|[-_])/i, 'Claude Opus 4.6'],
  [/^claude[-_\s]+sonnet[-_\s]+4(?:[.-_\s]+6)?(?:\b|[-_])/i, 'Claude Sonnet 4.6'],
];

const MODE_ONLY_RE = /^(?:auto|automatic|orchestrator|xhigh|extra\s+high|max|high|medium|low|minimal|未记录模式|自动|协作|超高强度|高强度|中强度|低强度|极低强度)$/i;

export function canonicalModelFamily(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || MODE_ONLY_RE.test(trimmed)) return '';
  for (const [pattern, canonical] of KNOWN_MODEL_FAMILIES) {
    if (pattern.test(trimmed)) return canonical;
  }
  return trimmed;
}

const ROUTE_CACHE_MAX = 1024;
const routeCache = new Map();

function computeRequestRoute(displayName, responseModel) {
  const raw = displayName?.trim() || '';
  const parts = /^(.+?)\s+\(([^()]+)\)$/.exec(raw);
  const family = parts?.[1]?.trim(), variant = parts?.[2]?.trim();
  if (family === 'Orchestrator' || variant === 'Orchestrator') {
    const role = /(?:^|-)worker(?:-|$)/i.test(responseModel || '') ? '执行'
      : /(?:^|-)orchestrator(?:-|$)/i.test(responseModel || '') ? '调度' : '';
    const picked = family === 'Orchestrator' ? variant : family;
    const modelName = canonicalModelFamily(picked) || canonicalModelFamily(responseModel) || picked || '未记录模型';
    return { mode: '协作', role, modelName, label: [role || '角色未记录', modelName].filter(Boolean).join(' · ') };
  }
  const intensity = variant ? intensities.get(variant.toLowerCase()) : undefined;
  const rawIntensity = !parts && raw ? intensities.get(raw.toLowerCase()) : undefined;
  const fromDisplay = intensity ? canonicalModelFamily(family) : (!parts ? canonicalModelFamily(raw) : '');
  const fromResponse = canonicalModelFamily(responseModel);
  const modelName = fromDisplay || fromResponse || (intensity ? family : '') || '未记录模型';
  return {
    mode: intensity || rawIntensity || raw || '未记录模式',
    role: '',
    modelName,
    label: modelName,
  };
}

// Host display names can describe either a selected intensity or a role within one coordinated run.
export function requestRoute(displayName, responseModel) {
  const dKey = displayName == null ? '' : typeof displayName === 'string' ? displayName : null;
  const rKey = responseModel == null ? '' : typeof responseModel === 'string' ? responseModel : null;
  const cacheKey = dKey !== null && rKey !== null ? `${dKey}\0${rKey}` : null;
  if (cacheKey !== null) {
    const hit = routeCache.get(cacheKey);
    if (hit) return hit;
  }
  const route = computeRequestRoute(displayName, responseModel);
  if (cacheKey !== null) {
    if (routeCache.size >= ROUTE_CACHE_MAX) routeCache.clear();
    routeCache.set(cacheKey, Object.freeze(route));
  }
  return route;
}

function fetchStepTimesByIdxs(db, idxs, times) {
  const CHUNK = 400;
  for (let i = 0; i < idxs.length; i += CHUNK) {
    const slice = idxs.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(',');
    for (const row of db.prepare(`SELECT idx, metadata FROM steps WHERE idx IN (${placeholders})`).iterate(...slice)) {
      const at = parseStepCreatedAt(row.metadata);
      if (at != null) times.set(row.idx, at);
    }
  }
}

function stepEvidence(db, includeTools) {
  const times = new Map(), tools = [];
  const columns = new Set(db.prepare('PRAGMA table_info(steps)').all().map(row => row.name));
  if (!columns.has('idx') || !columns.has('metadata')) return { times, tools, hasStepType: false, hasSteps: false };
  const hasStepType = columns.has('step_type');
  if (!includeTools) {
    const fallbackIdxs = [];
    const sql = hasStepType
      ? 'SELECT idx, substr(metadata, 1, 24) AS head, length(metadata) AS len FROM steps WHERE step_type IN (15, 17, 23)'
      : 'SELECT idx, substr(metadata, 1, 24) AS head, length(metadata) AS len FROM steps';
    for (const step of db.prepare(sql).iterate()) {
      const head = step.head;
      if (!head || !head.length) continue;
      if (head.length >= 2 && head[0] === 0x0a && head[1] < 128 && 2 + head[1] <= head.length) {
        const at = parseTimestampMs(head, 2, 2 + head[1]);
        if (at != null) times.set(step.idx, at);
      } else if (step.len <= head.length) {
        const at = parseStepCreatedAt(head);
        if (at != null) times.set(step.idx, at);
      } else {
        fallbackIdxs.push(step.idx);
      }
    }
    if (fallbackIdxs.length) fetchStepTimesByIdxs(db, fallbackIdxs, times);
    return { times, tools, hasStepType, hasSteps: true };
  }
  const status = columns.has('status') ? 'status' : 'NULL AS status';
  for (const step of db.prepare('SELECT idx, metadata, ' + status + ' FROM steps').iterate()) {
    const meta = parseStepMeta(step.metadata);
    if (meta.at != null) times.set(step.idx, meta.at);
    if (!meta.toolName) continue;
    tools.push({
      seq: step.idx,
      name: meta.toolName,
      outcome: ({ 3: 'done', 6: 'stopped', 7: 'error', 12: 'stopped' })[step.status] || 'unknown',
      seconds: meta.start != null && meta.endTime != null && meta.endTime >= meta.start ? (meta.endTime - meta.start) / 1000 : null,
    });
  }
  return { times, tools, hasStepType, hasSteps: true };
}

// Incremental + full usage reader used by the persistent usage cache and workers.
// Returns pure usage records alongside parallel gen_metadata idx values and watermark stats.
export async function readUsageRecordsIncremental(path, options = {}) {
  const DatabaseSync = await loadDatabaseSync();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    try { db.exec('PRAGMA mmap_size=268435456'); } catch {}
    db.exec('BEGIN');
    const parents = new Set();
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='parent_references'").get()) {
      for (const row of db.prepare('SELECT data FROM parent_references').iterate()) {
        const parentId = parseParentRefId(row.data); // The recorded parent conversation (cascade) ID.
        if (parentId) parents.add(parentId);
      }
    }
    const stats = db.prepare('SELECT COUNT(*) AS cnt, MAX(idx) AS maxIdx FROM gen_metadata').get();
    const rowCount = Number(stats?.cnt ?? 0);
    const maxGenIdx = stats?.maxIdx == null ? null : Number(stats.maxIdx);
    const incremental = options.minIdx != null && options.expectedMinCount != null &&
      rowCount >= options.expectedMinCount && maxGenIdx != null && maxGenIdx >= options.minIdx;

    const records = [];
    const genIdxs = [];
    let times = options.existingStepTimes instanceof Map ? options.existingStepTimes : null;

    if (!incremental) {
      const missingSeqs = new Set();
      for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').iterate()) {
        const rec = scanGenBlob(row.data, false, row.idx);
        if (!rec) continue;
        if (rec.at == null && rec.seq != null) missingSeqs.add(rec.seq);
        records.push(rec);
        genIdxs.push(row.idx);
      }
      if (missingSeqs.size > 0) {
        const cols = new Set(db.prepare('PRAGMA table_info(steps)').all().map(r => r.name));
        if (cols.has('idx') && cols.has('metadata')) {
          times = new Map();
          const seqList = [...missingSeqs];
          const CHUNK = 400;
          const fallbackIdxs = [];
          for (let i = 0; i < seqList.length; i += CHUNK) {
            const slice = seqList.slice(i, i + CHUNK);
            const placeholders = slice.map(() => '?').join(',');
            for (const step of db.prepare(`SELECT idx, substr(metadata, 1, 24) AS head, length(metadata) AS len FROM steps WHERE idx IN (${placeholders})`).iterate(...slice)) {
              const head = step.head;
              if (!head || !head.length) continue;
              if (head.length >= 2 && head[0] === 0x0a && head[1] < 128 && 2 + head[1] <= head.length) {
                const at = parseTimestampMs(head, 2, 2 + head[1]);
                if (at != null) times.set(step.idx, at);
              } else if (step.len <= head.length) {
                const at = parseStepCreatedAt(head);
                if (at != null) times.set(step.idx, at);
              } else {
                fallbackIdxs.push(step.idx);
              }
            }
          }
          if (fallbackIdxs.length) fetchStepTimesByIdxs(db, fallbackIdxs, times);
          for (const rec of records) {
            if (rec.at == null && rec.seq != null) rec.at = times.get(rec.seq) ?? null;
          }
        }
      }
    } else {
      for (const row of db.prepare('SELECT idx, data FROM gen_metadata WHERE idx >= ? ORDER BY idx').iterate(options.minIdx)) {
        const rec = scanGenBlob(row.data, false, row.idx);
        if (!rec) continue;
        records.push(rec);
        genIdxs.push(row.idx);
      }
      const needSeqs = new Set();
      for (const rec of records) {
        if (rec.at == null && rec.seq != null) {
          if (times?.has(rec.seq)) rec.at = times.get(rec.seq);
          else needSeqs.add(rec.seq);
        }
      }
      if (needSeqs.size) {
        const cols = new Set(db.prepare('PRAGMA table_info(steps)').all().map(r => r.name));
        if (cols.has('idx') && cols.has('metadata')) {
          const stepMap = times || new Map();
          fetchStepTimesByIdxs(db, [...needSeqs], stepMap);
          for (const rec of records) {
            if (rec.at == null && rec.seq != null) rec.at = stepMap.get(rec.seq) ?? null;
          }
        }
      }
    }
    return {
      records,
      genIdxs,
      parents: [...parents],
      maxGenIdx,
      rowCount,
      fullScan: !incremental,
      minIdxRead: incremental ? options.minIdx : null,
    };
  } finally { db.close(); }
}

// Only the recorded counters, timing and identity are needed for the overview.
// Skipping the nested prompt and response-header fields also keeps bodies out of its cache.
export async function readUsageRecords(path, options = {}) {
  const { records, parents } = await readUsageRecordsIncremental(path, options);
  return { records, parents };
}

export function decodeRequest(data, index) {
  const record = fields(data), model = first(record, 1);
  if (!model.size) return null;
  const usage = first(model, 4);
  const start = first(model, 9), window = first(start, 10), time = first(start, 4);
  const indices = integers(record, 2);
  const request = {
    index, seq: indices[0] ?? number(start, 1, null),
    checkpoint: nonnegativeInt32(start, 2),
    at: number(time, 1) > 0 ? new Date(number(time, 1) * 1000).toISOString() : '',
    ...requestMetrics(model, usage),
    contextWindow: nonnegativeInt32(window, 4),
    estimatedTokensUsed: nonnegativeInt32(window, 1),
    system: text(model, 1),
    sections: nested(model, 16).map(s => ({ title: text(s, 1), content: text(s, 2), tokenType: number(s, 6) })),
    tools: nested(model, 8).map(t => ({ name: text(t, 1), description: text(t, 2), schema: text(t, 3) })),
    messages: nested(model, 2).map(m => ({
      source: number(m, 2), content: text(m, 3), seq: nonnegativeInt32(m, 18),
      toolCallId: text(m, 7),
      calls: nested(m, 6).map(c => ({ id: text(c, 1), name: text(c, 2), args: text(c, 3) || text(c, 4) })),
    })),
  };
  request.windowTokens = request.inputTokens == null ? null : request.inputTokens + request.cacheReadTokens + request.cacheWriteTokens;
  // The host strips older prompts from gen_metadata. Never backfill a missing
  // latest prompt with an earlier request or a fabricated system/tool catalogue.
  request.hasPrompt = Boolean(request.system || request.messages.length || request.tools.length);
  return request;
}

export function readRequestRows(db, times, options = {}) {
  const requests = [];
  if (options?.onlyLatestPrompt) {
    let lastValidIdx = null;
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').iterate()) {
      const request = scanGenBlob(row.data, true, row.idx);
      if (request) {
        if (!request.at && times.has(request.seq)) request.at = new Date(times.get(request.seq)).toISOString();
        requests.push(request);
        lastValidIdx = row.idx;
      }
    }
    if (lastValidIdx != null) {
      const latestRow = db.prepare('SELECT data FROM gen_metadata WHERE idx = ?').get(lastValidIdx);
      if (latestRow) {
        const full = decodeRequest(latestRow.data, lastValidIdx);
        if (full) {
          if (!full.at && times.has(full.seq)) full.at = new Date(times.get(full.seq)).toISOString();
          requests[requests.length - 1] = full;
        }
      }
    }
    return requests;
  }
  for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').iterate()) {
    const request = decodeRequest(row.data, row.idx);
    if (request) {
      if (!request.at && times.has(request.seq)) request.at = new Date(times.get(request.seq)).toISOString();
      requests.push(request);
    }
  }
  return requests;
}

export async function readRequests(path, evidence, options = {}) {
  const DatabaseSync = await loadDatabaseSync();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    try { db.exec('PRAGMA mmap_size=268435456'); } catch {}
    db.exec('BEGIN');
    const { times, tools, hasSteps, hasStepType } = stepEvidence(db, Boolean(evidence));
    if (evidence) evidence.tools = tools;
    const requests = readRequestRows(db, times, options);
    if (!evidence && hasSteps && hasStepType) {
      const missingSeqs = new Set();
      for (const req of requests) {
        if (!req.at && req.seq != null && !times.has(req.seq)) missingSeqs.add(req.seq);
      }
      if (missingSeqs.size) {
        fetchStepTimesByIdxs(db, [...missingSeqs], times);
        for (const req of requests) {
          if (!req.at && times.has(req.seq)) req.at = new Date(times.get(req.seq)).toISOString();
        }
      }
    }
    return requests;
  } finally { db.close(); }
}
