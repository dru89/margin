/**
 * In-place table patching (#26, DECISIONS §83): the planner decides
 * what survives. Anchor survival itself is only observable in the Docs
 * UI (splice-findings Finding 0); these cases pin the edits that make it
 * possible: untouched text is never deleted, replacements are spliced.
 */
import { describe, expect, it } from 'vitest';
import { planTablePatch, spliceRequests, textEdits, type TextEdit } from '../src/tablepatch.ts';

/** Apply edits (descending) to a string the way the doc would. */
function apply(text: string, edits: TextEdit[]): string {
  let out = text;
  for (const e of [...edits].reverse()) out = out.slice(0, e.at) + e.ins + out.slice(e.at + e.del);
  return out;
}

describe('cell text edits keep untouched text (§83)', () => {
  const cases: [string, string, string][] = [
    ['text added before the commented words', 'owner signs in', 'the owner signs in'],
    ['text added after', 'owner signs in', 'owner signs in today'],
    ['text added inside', 'owner signs in', 'owner quietly signs in'],
    ['a word replaced', 'owner signs in', 'member signs in'],
    ['multi-line cell (soft breaks)', 'line one\u000bline two', 'line one\u000bline two, edited'],
    ['punctuation only', 'Done', 'Done.'],
    ['emoji and wide chars', 'ok 👍🏽 go', 'ok 👍🏽 go now'],
  ];
  for (const [label, before, after] of cases) {
    it(label, () => {
      const edits = textEdits(before, after);
      expect(apply(before, edits)).toBe(after);
      // Only changed tokens are touched: the deleted total is small.
      const deleted = edits.reduce((n, e) => n + e.del, 0);
      expect(deleted).toBeLessThan(before.length);
    });
  }

  it('adding text before/after a word never deletes it', () => {
    const edits = textEdits('alpha beta gamma', 'alpha NEW beta gamma');
    expect(edits).toEqual([{ at: 6, del: 0, ins: 'NEW ' }]);
  });

  it('identical text: no edits', () => {
    expect(textEdits('same', 'same')).toEqual([]);
  });
});

describe('the splice holds a replaced range open (splice-findings Finding 1)', () => {
  it('replacement: insert strictly inside, then delete the flanks', () => {
    // "bar" at 10..13 replaced by "qux": insert at 11, delete [10,11), delete [13,15).
    expect(spliceRequests(10, { at: 0, del: 3, ins: 'qux' })).toEqual([
      { insertText: { location: { index: 11 }, text: 'qux' } },
      { deleteContentRange: { range: { startIndex: 10, endIndex: 11 } } },
      { deleteContentRange: { range: { startIndex: 13, endIndex: 15 } } },
    ]);
  });
  it('single-character replacement still inserts after the first char', () => {
    expect(spliceRequests(5, { at: 0, del: 1, ins: 'xy' })).toEqual([
      { insertText: { location: { index: 6 }, text: 'xy' } },
      { deleteContentRange: { range: { startIndex: 5, endIndex: 6 } } },
    ]);
  });
  it('pure insert and pure delete are single requests', () => {
    expect(spliceRequests(3, { at: 0, del: 0, ins: 'a' })).toHaveLength(1);
    expect(spliceRequests(3, { at: 0, del: 4, ins: '' })).toHaveLength(1);
  });
});

describe('rows and columns pair with what they were (§83)', () => {
  const base = [
    ['#', 'Item', 'Owner'],
    ['1', 'Login gating', 'Drew'],
    ['2', 'Session shape', 'Identity'], // the commented row
    ['3', 'Kill switch', 'TODO'],
  ];
  const sourceOf = (plan: ReturnType<typeof planTablePatch>, r: number, c: number) => plan.source[r]![c];

  it('a row inserted before the commented row: only an insert', () => {
    const next = [base[0]!, base[1]!, ['1b', 'New row', 'Ops'], base[2]!, base[3]!];
    const plan = planTablePatch(base, next);
    expect(plan).toMatchObject({ deleteRows: [], insertRows: [2], deleteCols: [], insertCols: [] });
    expect(sourceOf(plan, 3, 1)).toEqual({ row: 2, col: 1 });
  });

  it('a row inserted after it, and one removed elsewhere', () => {
    const next = [base[0]!, base[2]!, ['2b', 'After', 'Ops'], base[3]!];
    const plan = planTablePatch(base, next);
    expect(plan.deleteRows).toEqual([1]);
    expect(plan.insertRows).toEqual([2]);
    expect(sourceOf(plan, 1, 1)).toEqual({ row: 2, col: 1 });
  });

  it('a column added before and one after the commented column', () => {
    const next = base.map((r, i) => [i === 0 ? 'Phase' : 'P0', ...r, i === 0 ? 'Notes' : ''] as string[]);
    const plan = planTablePatch(base, next);
    expect(plan).toMatchObject({ insertCols: [0, 4], deleteCols: [], insertRows: [], deleteRows: [] });
    expect(sourceOf(plan, 2, 2)).toEqual({ row: 2, col: 1 });
  });

  it('a column removed before the commented column', () => {
    const next = base.map((r) => r.slice(1));
    const plan = planTablePatch(base, next);
    expect(plan.deleteCols).toEqual([0]);
    expect(sourceOf(plan, 2, 0)).toEqual({ row: 2, col: 1 });
  });

  it('a renamed header still pairs its column by content', () => {
    const next = base.map((r, i) => (i === 0 ? ['#', 'Task', 'Owner'] : r));
    const plan = planTablePatch(base, next);
    expect(plan).toMatchObject({ insertCols: [], deleteCols: [] });
  });

  it('an edited cell keeps its row paired (not delete + insert)', () => {
    const next = base.map((r, i) => (i === 2 ? ['2', 'Session shape, edited', 'Identity'] : r));
    const plan = planTablePatch(base, next);
    expect(plan).toMatchObject({ insertRows: [], deleteRows: [] });
    expect(sourceOf(plan, 2, 1)).toEqual({ row: 2, col: 1 });
  });
});
