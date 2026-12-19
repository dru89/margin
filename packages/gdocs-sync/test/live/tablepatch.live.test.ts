/**
 * Tables patch in place (#26, DECISIONS §84). This tier checks the
 * outcome text and convergence; anchor survival is UI-only (splice-
 * findings Finding 0) and was verified by hand, recorded in §84.
 *
 * Every case is a section of one shared doc, edited in one push
 * (DECISIONS §88). Each table's first header is unique to its case, so
 * width pooling (§44: keyed on the leading-header prefix) never couples two cases.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { client, sharedDoc, token, trackDoc } from './harness.ts';

const base = (i: number) => `| #${i} | Item | Owner |
| --- | --- | --- |
| 1 | Login gating | Drew |
| 2 | Session shape for **members** with [spec](https://example.com/s) | Identity |
| 3 | Kill switch | TODO |
`;
type Rows = string[];

// [label, edit to the table's rows, whether the paragraph above changes too]
// The paragraph case comes first so its paragraph is still the doc's
// first block, as it was when each case had a doc of its own.
const cases: [string, (r: Rows) => Rows, boolean][] = [
  ['cell edit plus a paragraph edit above', (r) => (r[3] = r[3]!.replace('Identity', 'Identity eng'), r), true],
  ['text added before a word in a cell', (r) => (r[3] = r[3]!.replace('Session', 'The session'), r), false],
  ['text added after', (r) => (r[3] = r[3]!.replace('| Identity |', '| Identity team |'), r), false],
  ['text added inside a styled span', (r) => (r[3] = r[3]!.replace('**members**', '**all members**'), r), false],
  ['a word replaced next to a link', (r) => (r[3] = r[3]!.replace('shape', 'format'), r), false],
  ['multi-line cell', (r) => (r[4] = r[4]!.replace('Kill switch', 'Kill switch<br>tested in prod'), r), false],
  ['row inserted before', (r) => (r.splice(3, 0, '| 1b | New row | Ops |'), r), false],
  ['row inserted after', (r) => (r.splice(4, 0, '| 2b | After row | Ops |'), r), false],
  ['row removed before', (r) => (r.splice(2, 1), r), false],
  ['row removed after', (r) => (r.splice(4, 1), r), false],
  ['column added before', (r) => r.map((l, i) => (i === 1 ? '| --- ' : i === 0 ? '| Phase ' : '| P0 ') + l), false],
  ['column added after', (r) => r.map((l, i) => l + (i === 1 ? ' --- |' : i === 0 ? ' Notes |' : ' n |')), false],
  ['column removed before', (r) => r.map((l) => '|' + l.split('|').slice(2).join('|')), false],
  ['column removed after', (r) => r.map((l) => l.split('|').slice(0, -2).join('|') + '|'), false],
];

const section = (i: number, table: string, introEdited: boolean) =>
  `${introEdited ? `Intro ${i}, edited.` : `Intro ${i}.`}

${table}
After ${i}.
`;
const before = cases.map((_, i) => section(i + 1, base(i + 1), false));
const after = cases.map(([, edit, introEdited], i) => {
  const rows = edit(base(i + 1).trimEnd().split('\n'));
  return section(i + 1, rows.join('\n') + '\n', introEdited);
});
const join = (sections: string[]) => sections.join('\n');
const norm = (md: string) => md.replace(/[ \t]+/g, ' ').replace(/\| ?-+ ?/g, '|-').trim();
/** The fetched doc cut back into its cases, at each "Intro N" paragraph. */
const sectionsOf = (md: string) =>
  md.replace(/^---[\s\S]*?---\n+/, '').split(/^(?=Intro \d+[.,])/m).filter((s) => s.trim());

describe.skipIf(!token)('tables patch in place (§84)', () => {
  const shared = sharedDoc(cases.map(([label]) => label), async () => {
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync patch ${Date.now()}`, join(before));
    trackDoc(documentId);
    const plan = await updateFromMarkdown(client!, documentId, join(after));
    const repush = await updateFromMarkdown(client!, documentId, join(after));
    const back = sectionsOf(await fetchAsMarkdown(client!, documentId));
    return { plan, repush, back };
  });

  // One patch per table at most, so a total of one per case means every
  // case was patched and none rebuilt.
  it(`patches all ${cases.length} tables in place in one push`, { timeout: 600_000 }, async () => {
    const { plan, back } = await shared.setup();
    expect(plan.tablePatches).toBe(cases.length);
    expect(back).toHaveLength(cases.length);
  });

  it('re-push is a noop', async (ctx) => {
    expect((await shared.result(ctx)).repush.requestsSent).toBe(0);
  });

  it.for(cases.map(([label], i) => [label, i] as const))('%s', async ([, i], ctx) => {
    const { back } = await shared.result(ctx);
    expect(norm(back[i] ?? '')).toBe(norm(after[i]!));
  });
});
