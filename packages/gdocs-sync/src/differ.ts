/**
 * Block diff planner (UDIFF-*): LCS over block identity (content, not
 * styling), with adjacent DELETE+INSERT pairs of the same kind fused
 * into MODIFY so a changed paragraph reads as one edit.
 */
import { identity, type CanonicalBlock } from './blocks.ts';

export type DiffOp =
  | { op: 'keep'; oldIndex: number; newIndex: number; block: CanonicalBlock }
  | { op: 'delete'; oldIndex: number; block: CanonicalBlock }
  | { op: 'insert'; newIndex: number; block: CanonicalBlock }
  | { op: 'modify'; oldIndex: number; newIndex: number; oldBlock: CanonicalBlock; newBlock: CanonicalBlock }
  /**
   * Same text, different inline styling: patch styles in place — no
   * delete, no rebuild, so comments anchored in the block are safe.
   * Without this op, styling-only edits never push at all (identity
   * excludes styling by design).
   */
  | { op: 'restyle'; oldIndex: number; newIndex: number; block: CanonicalBlock };

/** Normalized span signature: adjacent same-format spans merge first. */
function spanSignature(spans: { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; link?: string }[]): string {
  const merged: { text: string; key: string }[] = [];
  for (const s of spans) {
    const key = `${+!!s.bold}${+!!s.italic}${+!!s.strike}${+!!s.code}|${s.link ?? ''}`;
    const prev = merged[merged.length - 1];
    if (prev && prev.key === key) prev.text += s.text;
    else merged.push({ text: s.text, key });
  }
  return merged.map((m) => `${m.key}:${m.text}`).join('§');
}

/** Styling signature for restyle-eligible kinds; null = not eligible (code has no user styling). */
function styleSignature(block: CanonicalBlock): string | null {
  switch (block.kind) {
    case 'paragraph':
    case 'heading':
    case 'blockquote':
      return spanSignature(block.spans);
    case 'list':
      return block.items.map((i) => spanSignature(i.spans)).join('‖');
    case 'table':
      return block.rows.map((r) => r.map((c) => spanSignature(c)).join('¦')).join('‖');
    default:
      return null;
  }
}

export function diffBlocks(oldBlocks: CanonicalBlock[], newBlocks: CanonicalBlock[]): DiffOp[] {
  const oldIds = oldBlocks.map(identity);
  const newIds = newBlocks.map(identity);
  const n = oldIds.length;
  const m = newIds.length;

  // LCS table (blocks per doc are hundreds at most; O(n·m) is fine).
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        oldIds[i] === newIds[j]
          ? lcs[i + 1]![j + 1]! + 1
          : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const raw: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldIds[i] === newIds[j]) {
      raw.push({ op: 'keep', oldIndex: i, newIndex: j, block: newBlocks[j]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      raw.push({ op: 'delete', oldIndex: i, block: oldBlocks[i]! });
      i++;
    } else {
      raw.push({ op: 'insert', newIndex: j, block: newBlocks[j]! });
      j++;
    }
  }
  while (i < n) raw.push({ op: 'delete', oldIndex: i, block: oldBlocks[i++]! });
  while (j < m) raw.push({ op: 'insert', newIndex: j, block: newBlocks[j++]! });

  // Tables pair across a whole run of changes, not just adjacent ones:
  // a changed table next to a changed paragraph would otherwise read as
  // delete + insert and be rebuilt, orphaning every comment in it. The
  // k-th deleted table in a run pairs with the k-th inserted one, and the
  // run is reordered around each pair so old/new order still holds
  // (§84). Table modifies are patched in place, never rebuilt.
  const paired = pairTablesInRuns(raw);

  // Fuse delete+insert of the same kind (and heading level) into modify.
  const ops: DiffOp[] = [];
  for (let k = 0; k < paired.length; k++) {
    const a = paired[k]!;
    if (a.op === 'modify') {
      ops.push(a);
      continue;
    }
    const b = paired[k + 1];
    if (
      a.op === 'delete' &&
      b?.op === 'insert' &&
      a.block.kind === b.block.kind &&
      (a.block.kind !== 'heading' || b.block.kind !== 'heading' || a.block.level === b.block.level)
    ) {
      ops.push({ op: 'modify', oldIndex: a.oldIndex, newIndex: b.newIndex, oldBlock: a.block, newBlock: b.block });
      k++;
    } else {
      ops.push(a);
    }
  }
  // Keeps whose inline styling differs become in-place restyles.
  return ops.map((op) => {
    if (op.op !== 'keep') return op;
    const oldSig = styleSignature(oldBlocks[op.oldIndex]!);
    const newSig = styleSignature(op.block);
    if (oldSig !== null && newSig !== null && oldSig !== newSig) {
      return { op: 'restyle', oldIndex: op.oldIndex, newIndex: op.newIndex, block: op.block } as DiffOp;
    }
    return op;
  });
}

/** See diffBlocks: pair deleted and inserted tables within each run of changes. */
function pairTablesInRuns(raw: DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  let k = 0;
  while (k < raw.length) {
    if (raw[k]!.op === 'keep') {
      out.push(raw[k++]!);
      continue;
    }
    const run: DiffOp[] = [];
    while (k < raw.length && raw[k]!.op !== 'keep') run.push(raw[k++]!);
    out.push(...pairRun(run));
  }
  return out;
}

function pairRun(run: DiffOp[]): DiffOp[] {
  const del = run.find((op) => op.op === 'delete' && op.block.kind === 'table');
  const ins = run.find((op) => op.op === 'insert' && op.block.kind === 'table');
  if (!del || !ins || del.op !== 'delete' || ins.op !== 'insert') return run;
  const before = run.filter(
    (op) =>
      (op.op === 'delete' && op.oldIndex < del.oldIndex) || (op.op === 'insert' && op.newIndex < ins.newIndex),
  );
  const after = run.filter(
    (op) =>
      (op.op === 'delete' && op.oldIndex > del.oldIndex) || (op.op === 'insert' && op.newIndex > ins.newIndex),
  );
  return [
    ...before,
    { op: 'modify', oldIndex: del.oldIndex, newIndex: ins.newIndex, oldBlock: del.block, newBlock: ins.block },
    ...pairRun(after),
  ];
}
