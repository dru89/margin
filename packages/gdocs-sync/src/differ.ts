/**
 * Block diff planner (UDIFF-*): LCS over block identity (content, not
 * styling), with adjacent DELETE+INSERT pairs of the same kind fused
 * into MODIFY so a changed paragraph reads as one edit.
 */
import { identity, type CanonicalBlock } from './blocks.ts';
import { align, tokenize } from './tablepatch.ts';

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
function spanSignature(spans: { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; link?: string; highlight?: boolean }[]): string {
  const merged: { text: string; key: string }[] = [];
  for (const s of spans) {
    const key = `${+!!s.bold}${+!!s.italic}${+!!s.strike}${+!!s.code}${+!!s.highlight}|${s.link ?? ''}`;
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

  // Within each run of changes (between keeps), pair deleted blocks with
  // inserted blocks of the same kind into modifies. The LCS emits a run
  // of edited blocks as all deletes then all inserts, so pairing only an
  // adjacent delete+insert caught one block per run and rebuilt the rest,
  // orphaning their comments. Alignment keeps order and prefers similar
  // text (§84 tables, §85 prose).
  const ops = pairRuns(raw);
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

/** Same kind, and for headings the same level: the pairable condition. */
function sameShape(a: CanonicalBlock, b: CanonicalBlock): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== 'heading' || b.kind !== 'heading' || a.level === b.level;
}

/** Shared-token ratio of two blocks' identities, 0..1. */
function similarity(a: CanonicalBlock, b: CanonicalBlock): number {
  const ta = tokenize(identity(a));
  const tb = new Set(tokenize(identity(b)));
  if (ta.length === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.max(ta.length, tb.size);
}

/** See diffBlocks: pair deletes and inserts within each run of changes. */
function pairRuns(raw: DiffOp[]): DiffOp[] {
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
  const dels = run.filter((op): op is Extract<DiffOp, { op: 'delete' }> => op.op === 'delete');
  const ins = run.filter((op): op is Extract<DiffOp, { op: 'insert' }> => op.op === 'insert');
  const pairs = align(dels.length, ins.length, (i, j) =>
    sameShape(dels[i]!.block, ins[j]!.block) ? 1 + similarity(dels[i]!.block, ins[j]!.block) : -1,
  );
  const out: DiffOp[] = [];
  let di = 0;
  let ii = 0;
  for (const [d, n] of pairs) {
    while (di < d) out.push(dels[di++]!);
    while (ii < n) out.push(ins[ii++]!);
    const del = dels[di++]!;
    const add = ins[ii++]!;
    out.push({ op: 'modify', oldIndex: del.oldIndex, newIndex: add.newIndex, oldBlock: del.block, newBlock: add.block });
  }
  while (di < dels.length) out.push(dels[di++]!);
  while (ii < ins.length) out.push(ins[ii++]!);
  return out;
}
