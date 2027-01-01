export function changedLines(before, after) {
  const lines = text => text === '' ? [] : String(text).replace(/\r\n/g, '\n').split('\n');
  const a = lines(before), b = lines(after), rows = [];
  const add = (kind, i, j) => rows.push({ kind, before: kind === 'add' ? null : i + 1,
    after: kind === 'remove' ? null : j + 1, text: kind === 'add' ? b[j] : a[i] });
  if ((a.length + 1) * (b.length + 1) > 400000) {
    let left = 0, endA = a.length, endB = b.length;
    while (left < Math.min(a.length, b.length) && a[left] === b[left]) { add('same', left, left); left++; }
    while (endA > left && endB > left && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    for (let i = left; i < endA; i++) add('remove', i, left);
    for (let j = left; j < endB; j++) add('add', endA, j);
    for (let i = endA, j = endB; i < a.length; i++, j++) add('same', i, j);
    return rows;
  }
  const stride = b.length + 1, lcs = new Uint16Array((a.length + 1) * stride);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    lcs[i * stride + j] = a[i] === b[j] ? lcs[(i + 1) * stride + j + 1] + 1 : Math.max(lcs[(i + 1) * stride + j], lcs[i * stride + j + 1]);
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { add('same', i, j); i++; j++; }
    else if (i < a.length && (j === b.length || lcs[(i + 1) * stride + j] >= lcs[i * stride + j + 1])) { add('remove', i, j); i++; }
    else { add('add', i, j); j++; }
  }
  return rows;
}
export function compactDiff(rows, context = 3) {
  const visible = new Set();
  rows.forEach((row, i) => { if (row.kind !== 'same') for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++) visible.add(j); });
  const result = [];
  let hidden = 0;
  for (let i = 0; i < rows.length; i++) {
    if (!visible.has(i)) { hidden++; continue; }
    if (hidden) { result.push({ kind: 'fold', count: hidden }); hidden = 0; }
    result.push(rows[i]);
  }
  if (hidden) result.push({ kind: 'fold', count: hidden });
  return result;
}

const patchHunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function metaDiffRows(diffs) {
  if (!Array.isArray(diffs) || !diffs.length) return null;
  const rows = [];
  const multiple = diffs.length > 1;
  for (const item of diffs) {
    if (!item || typeof item !== 'object') continue;
    const hasOld = typeof item.oldText === 'string';
    const hasNew = typeof item.newText === 'string';
    if (!hasOld && !hasNew) continue;
    const before = hasOld ? item.oldText : '';
    const after = hasNew ? item.newText : '';
    if (before === '' && after === '') continue;
    const chunk = changedLines(before, after);
    if (!chunk.some(r => r.kind === 'add' || r.kind === 'remove')) continue;
    if (multiple && typeof item.path === 'string' && item.path) rows.push({ kind: 'hunk', text: item.path });
    rows.push(...(multiple ? compactDiff(chunk) : chunk));
  }
  return rows.some(row => row.kind === 'add' || row.kind === 'remove') ? rows : null;
}

export function applyPatchDiffRows(text) {
  if (typeof text !== 'string') return null;
  let lines = text.trim().split(/\r?\n/);
  if (lines.length >= 4 && /^<<['"]?EOF['"]?$/.test(lines[0].trim()) && lines.at(-1).trim().endsWith('EOF')) {
    lines = lines.slice(1, -1);
  }
  if (!lines.length || lines[0].trim() !== '*** Begin Patch') return null;
  const rows = [];
  let mode = null, after = 1;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i], trimmed = line.trim();
    if (trimmed === '*** End Patch') break;
    if (trimmed === '*** End of File') { rows.push({ kind: 'meta', text: trimmed }); continue; }
    if (line.startsWith('*** Add File: ')) {
      mode = 'add'; after = 1; rows.push({ kind: 'meta', text: line }); continue;
    }
    if (line.startsWith('*** Update File: ')) {
      mode = 'update'; rows.push({ kind: 'meta', text: line }); continue;
    }
    if (line.startsWith('*** Move to: ')) {
      rows.push({ kind: 'meta', text: line }); continue;
    }
    if (line.startsWith('*** Delete File: ')) {
      mode = 'delete'; rows.push({ kind: 'meta', text: line }); continue;
    }
    if (mode === 'add' && line.startsWith('+')) {
      rows.push({ kind: 'add', before: null, after: after++, text: line.slice(1) });
    } else if (mode === 'update') {
      if (line.startsWith('@@')) { rows.push({ kind: 'hunk', text: line }); continue; }
      const kind = ({ ' ': 'same', '+': 'add', '-': 'remove' })[line[0]];
      if (kind) rows.push({ kind, before: null, after: null, text: line.slice(1) });
    }
  }
  return rows.some(row => row.kind === 'add' || row.kind === 'remove' || (row.kind === 'meta' && row.text.startsWith('*** Delete File:'))) ? rows : null;
}

export function recordedDiffRows(change) {
  if (!change || typeof change !== 'object') return null;
  if (Array.isArray(change.meta?.diffs)) return metaDiffRows(change.meta.diffs);
  if (Array.isArray(change.diffs)) return metaDiffRows(change.diffs);
  if (typeof change.oldText === 'string' || typeof change.newText === 'string') return metaDiffRows([change]);
  if (!change.diff?.text) return null;
  const applyPatch = applyPatchDiffRows(change.diff.text);
  if (applyPatch) return applyPatch;
  const lines = change.diff.text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const type = change.kind?.type;
  if (type === 'add' || type === 'delete') {
    // Codex records the file contents for additions and deletions.
    const added = type === 'add';
    return lines.map((text, i) => ({ kind: added ? 'add' : 'remove', before: added ? null : i + 1, after: added ? i + 1 : null, text }));
  }

  const firstHunk = lines.findIndex(line => patchHunk.test(line));
  const rows = [], signs = { ' ': 'same', '+': 'add', '-': 'remove' };
  let before = null, after = null;
  for (const line of lines.slice(Math.max(0, firstHunk))) {
    const hunk = patchHunk.exec(line);
    if (hunk) {
      before = Number(hunk[1]); after = Number(hunk[2]);
      rows.push({ kind: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('\\ ')) {
      rows.push({ kind: 'meta', text: line });
      continue;
    }
    const kind = signs[line[0]];
    if (!kind || firstHunk < 0 && /^(?:---|\+\+\+) /.test(line)) return null;
    rows.push({ kind, before: before != null && kind !== 'add' ? before++ : null,
      after: after != null && kind !== 'remove' ? after++ : null, text: line.slice(1) });
  }
  return rows.some(row => row.kind === 'add' || row.kind === 'remove') ? rows : null;
}
