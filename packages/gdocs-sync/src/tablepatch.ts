/**
 * In-place table patching (issue #26, DECISIONS §84): turn the table
 * that is in the doc into the table the markdown wants without deleting
 * text that didn't change, so comments anchored in untouched cells — and
 * in untouched words of edited cells — survive.
 *
 * Pure planning only; `sync.ts` applies the plan. Three layers:
 * - columns pair by header text first, then by shared body content (a
 *   renamed header still pairs with its column);
 * - rows pair by how many (paired-column) cells they share;
 * - each surviving cell gets a word-level text diff, emitted as the
 *   anchor-preserving splice from splice-findings.md: replacement text
 *   goes in strictly inside the old range, then the old text is deleted
 *   around it, so the range never reaches zero width.
 *
 * Offsets are UTF-16 code units, like every Docs index.
 */

/** One edit at `at` in the OLD text: remove `del` units, put `ins` there. */
export interface TextEdit {
  at: number;
  del: number;
  ins: string;
}

/** Words, runs of whitespace, and single other characters. */
export function tokenize(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

/**
 * Minimal token-level edits from `oldText` to `newText`, in ascending
 * order of `at`, adjacent changes merged. Common prefix/suffix are
 * trimmed first so a long cell with a small edit stays cheap.
 */
export function textEdits(oldText: string, newText: string): TextEdit[] {
  if (oldText === newText) return [];
  const a = tokenize(oldText);
  const b = tokenize(newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const n = am.length;
  const m = bm.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = am[i] === bm[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const edits: TextEdit[] = [];
  let at = a.slice(0, pre).join('').length;
  let cur: TextEdit | null = null;
  const flush = (): void => {
    if (cur && (cur.del > 0 || cur.ins.length > 0)) edits.push(cur);
    cur = null;
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) {
      flush();
      at += am[i]!.length;
      i++;
      j++;
    } else if (j >= m || (i < n && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      cur ??= { at, del: 0, ins: '' };
      cur.del += am[i]!.length;
      at += am[i]!.length;
      i++;
    } else {
      cur ??= { at, del: 0, ins: '' };
      cur.ins += bm[j]!;
      j++;
    }
  }
  flush();
  return edits;
}

/**
 * Docs requests for one edit at absolute index `base` (= cell start +
 * edit.at). Replacements use the splice: insert strictly inside the old
 * range (`base + 1`), delete its first character, then the rest. A
 * comment on exactly the replaced text survives and highlights the new
 * text; one on neighbouring text is never touched. Pure inserts land at
 * `base` — on a comment's boundary they stay outside it, inside a
 * comment they extend it (splice-findings Finding 3).
 */
export function spliceRequests(base: number, edit: TextEdit): Record<string, unknown>[] {
  const del = (startIndex: number, endIndex: number) => ({
    deleteContentRange: { range: { startIndex, endIndex } },
  });
  if (edit.del === 0) return [{ insertText: { location: { index: base }, text: edit.ins } }];
  if (edit.ins.length === 0) return [del(base, base + edit.del)];
  const out: Record<string, unknown>[] = [
    { insertText: { location: { index: base + 1 }, text: edit.ins } },
    del(base, base + 1),
  ];
  if (edit.del > 1) out.push(del(base + edit.ins.length, base + edit.ins.length + edit.del - 1));
  return out;
}

/**
 * Global alignment of two sequences (Needleman–Wunsch, gap score 0):
 * returns pairs [oldIndex, newIndex] in order, maximizing the summed
 * `score` of paired items. A negative score forbids the pairing.
 */
export function align(n: number, m: number, score: (i: number, j: number) => number): [number, number][] {
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = score(i, j);
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, s < 0 ? -Infinity : s + best[i + 1]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const s = score(i, j);
    if (s >= 0 && best[i]![j] === s + best[i + 1]![j + 1]!) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (best[i]![j] === best[i + 1]![j]) i++;
    else j++;
  }
  return pairs;
}

export interface TablePatchPlan {
  /** Old column indices to delete (any order; apply descending). */
  deleteCols: number[];
  /** Old row indices to delete (apply descending). */
  deleteRows: number[];
  /** New row indices that don't exist yet (apply ascending). */
  insertRows: number[];
  /** New column indices that don't exist yet (apply ascending). */
  insertCols: number[];
  /** For each new cell: the old cell it continues, or null when new. */
  source: ({ row: number; col: number } | null)[][];
}

/**
 * Pair the doc's table (cell texts) with the markdown's (cell texts),
 * row 0 being the header on both sides. Header rows always pair.
 */
export function planTablePatch(oldCells: string[][], newCells: string[][]): TablePatchPlan {
  const oldCols = Math.max(0, ...oldCells.map((r) => r.length));
  const newCols = Math.max(0, ...newCells.map((r) => r.length));
  const cell = (rows: string[][], r: number, c: number) => rows[r]?.[c] ?? '';

  // Columns: identical header dominates; otherwise shared body cells.
  const colScore = (i: number, j: number): number => {
    const header = cell(oldCells, 0, i) === cell(newCells, 0, j) ? 1000 : 0;
    const oldBody = new Set(oldCells.slice(1).map((r) => r[i] ?? '').filter((t) => t !== ''));
    let shared = 0;
    for (const r of newCells.slice(1)) if (oldBody.has(r[j] ?? '')) shared++;
    return header + shared + 1; // +1: pairing beats delete-and-insert
  };
  const colPairs = align(oldCols, newCols, colScore);
  const newColFrom = new Array<number>(newCols).fill(-1);
  for (const [o, n] of colPairs) newColFrom[n] = o;
  const keptOldCols = new Set(colPairs.map(([o]) => o));

  // Rows: header pairs with header; body rows score by equal paired cells.
  const rowScore = (i: number, j: number): number => {
    if ((i === 0) !== (j === 0)) return -1;
    if (i === 0) return 1_000_000;
    let equal = 0;
    let total = 0;
    for (const [o, n] of colPairs) {
      total++;
      if (cell(oldCells, i, o) === cell(newCells, j, n)) equal++;
    }
    return (equal === total && total > 0 ? 1000 : 0) + equal + 1;
  };
  const rowPairs = align(oldCells.length, newCells.length, rowScore);
  const newRowFrom = new Array<number>(newCells.length).fill(-1);
  for (const [o, n] of rowPairs) newRowFrom[n] = o;
  const keptOldRows = new Set(rowPairs.map(([o]) => o));

  return {
    deleteCols: Array.from({ length: oldCols }, (_, c) => c).filter((c) => !keptOldCols.has(c)),
    deleteRows: oldCells.map((_, r) => r).filter((r) => !keptOldRows.has(r)),
    insertRows: newRowFrom.flatMap((o, n) => (o < 0 ? [n] : [])),
    insertCols: newColFrom.flatMap((o, n) => (o < 0 ? [n] : [])),
    source: newCells.map((row, r) =>
      Array.from({ length: newCols }, (_, c) =>
        newRowFrom[r]! >= 0 && newColFrom[c]! >= 0 ? { row: newRowFrom[r]!, col: newColFrom[c]! } : null,
      ),
    ),
  };
}

/**
 * Where each cell's content starts in a table that begins at
 * `tableStart`, given each cell's content length in index units (its
 * text plus the cell's final newline), and where the table ends.
 *
 * The layout, measured against the API (DECISIONS §89): the first row
 * starts one unit past the table, every row and every cell opens with
 * one marker unit, a cell's content follows its marker, and the table
 * ends one unit past its last cell. A freshly inserted row or column
 * holds empty cells (length 1). This is what lets a table patch plan
 * its text and style phases without reading the doc back in between.
 */
export function cellLayout(tableStart: number, lengths: number[][]): { starts: number[][]; end: number } {
  let at = tableStart + 1;
  const starts = lengths.map((row) => {
    at += 1;
    return row.map((len) => {
      const start = at + 1;
      at = start + len;
      return start;
    });
  });
  return { starts, end: at + 1 };
}
