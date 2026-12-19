/**
 * Edited paragraphs, headings and quotes are spliced in place (§85),
 * not deleted and rebuilt. This tier checks outcome text, convergence
 * and that no region was rebuilt; anchor survival is UI-only
 * (splice-findings Finding 0) and is recorded in Finding 5.
 *
 * The cases share one doc, a section each, edited in one push
 * (DECISIONS §88). Each section's table has its own first header so
 * width pooling (§44) never couples two of them.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { client, sharedDoc, token, trackDoc } from './harness.ts';

const base = (i: number) => `## Rollout plan

Members sign in as **themselves** on a profile that sits on [someone else's account](https://example.com/a).

> The owner keeps every right they have today.

Second paragraph stays as it is.

| Key ${i} | Value |
| --- | --- |
| a | 1 |

Closing line.
`;
const norm = (md: string) => md.replace(/[ \t]+$/gm, '').trim();

// [label, edit, regions the edit rebuilds]. The shared doc's region
// total has to be attributable to cases, so it holds the splices (0
// each) and exactly one case whose count is fixed by construction: an
// inserted paragraph is always a region. That case goes last so its
// insert still lands at the end of the doc, and the heading case goes
// first so its heading is still the doc's first block.
const cases: [string, (md: string) => string, number][] = [
  ['heading edited', (m) => m.replace('## Rollout plan', '## Rollout plan, M1'), 0],
  ['words added before', (m) => m.replace('Members sign', 'Today, members sign'), 0],
  ['words added after', (m) => m.replace("account](https://example.com/a).", "account](https://example.com/a), for now."), 0],
  ['words inside bold', (m) => m.replace('**themselves**', '**exactly themselves**'), 0],
  ['a word replaced next to a link', (m) => m.replace('sits on', 'lives on'), 0],
  ['link text edited', (m) => m.replace("someone else's account", "another person's account"), 0],
  ['quote edited', (m) => m.replace('every right', 'almost every right'), 0],
  ['paragraph above a table edited', (m) => m.replace('stays as it is', 'stays almost as it is'), 0],
  ['edit plus an inserted paragraph', (m) => m.replace('Closing line.', 'Closing line, edited.\n\nA new last line.'), 1],
];

const before = cases.map((_, i) => base(i + 1));
const after = cases.map(([, edit], i) => edit(before[i]!));
const join = (sections: string[]) => sections.join('\n');
/** The fetched doc cut back into its cases, at each section's heading. */
const sectionsOf = (md: string) =>
  md.replace(/^---[\s\S]*?---\n+/, '').split(/^(?=## Rollout plan)/m).filter((s) => s.trim());

describe.skipIf(!token)('prose edits are spliced in place (§85)', () => {
  const shared = sharedDoc(cases.map(([label]) => label), async () => {
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync prose ${Date.now()}`, join(before));
    trackDoc(documentId);
    const plan = await updateFromMarkdown(client!, documentId, join(after));
    const repush = await updateFromMarkdown(client!, documentId, join(after));
    const back = sectionsOf(await fetchAsMarkdown(client!, documentId));
    return { plan, repush, back };
  });

  // Every splice case contributes 0 and the insert case at least 1, so
  // a total equal to the expected sum pins each case's own count.
  const expectedRegions = cases.reduce((n, [, , r]) => n + r, 0);
  it(`rebuilds ${expectedRegions} region(s) across all ${cases.length} cases in one push`, { timeout: 600_000 }, async () => {
    const { plan, back } = await shared.setup();
    expect(plan.regions).toBe(expectedRegions);
    expect(back).toHaveLength(cases.length);
  });

  it('re-push is a noop', async (ctx) => {
    expect((await shared.result(ctx)).repush.requestsSent).toBe(0);
  });

  it.for(cases.map(([label], i) => [label, i] as const))('%s', async ([, i], ctx) => {
    expect(after[i]).not.toBe(before[i]);
    const { back } = await shared.result(ctx);
    expect(norm(back[i] ?? '')).toBe(norm(after[i]!));
  });

  // A rebuild count can't be attributed to one case in a shared doc
  // unless it is fixed by construction, and this one isn't: so it keeps
  // a doc of its own.
  it('quote gains a paragraph (rebuilds)', async () => {
    const md = base(0);
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync prose ${Date.now()}`, md);
    trackDoc(documentId);
    const target = md.replace(
      '> The owner keeps every right they have today.',
      '> The owner keeps every right they have today.\n>\n> A second quote paragraph.',
    );
    expect(target).not.toBe(md);
    const plan = await updateFromMarkdown(client!, documentId, target);
    expect(plan.regions).toBe(1);
    expect((await updateFromMarkdown(client!, documentId, target)).requestsSent).toBe(0);
    expect(norm((await fetchAsMarkdown(client!, documentId)).replace(/^---[\s\S]*?---\n+/, ''))).toBe(norm(target));
  });
});
