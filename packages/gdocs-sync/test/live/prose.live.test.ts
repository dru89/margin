/**
 * Edited paragraphs, headings and quotes are spliced in place (§85),
 * not deleted and rebuilt. This tier checks outcome text, convergence
 * and that no region was rebuilt; anchor survival is UI-only
 * (splice-findings Finding 0) and is recorded in Finding 5.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { client, token, trackDoc } from './harness.ts';

const base = `## Rollout plan

Members sign in as **themselves** on a profile that sits on [someone else's account](https://example.com/a).

> The owner keeps every right they have today.

Second paragraph stays as it is.

| Key | Value |
| --- | --- |
| a | 1 |

Closing line.
`;

const cases: [string, (md: string) => string, number][] = [
  ['words added before', (m) => m.replace('Members sign', 'Today, members sign'), 0],
  ['words added after', (m) => m.replace("account](https://example.com/a).", "account](https://example.com/a), for now."), 0],
  ['words inside bold', (m) => m.replace('**themselves**', '**exactly themselves**'), 0],
  ['a word replaced next to a link', (m) => m.replace('sits on', 'lives on'), 0],
  ['link text edited', (m) => m.replace("someone else's account", "another person's account"), 0],
  ['heading edited', (m) => m.replace('## Rollout plan', '## Rollout plan, M1'), 0],
  ['quote edited', (m) => m.replace('every right', 'almost every right'), 0],
  ['paragraph above a table edited', (m) => m.replace('stays as it is', 'stays almost as it is'), 0],
  ['edit plus an inserted paragraph', (m) => m.replace('Closing line.', 'Closing line, edited.\n\nA new last line.'), 1],
  ['quote gains a paragraph (rebuilds)', (m) => m.replace('> The owner keeps every right they have today.', '> The owner keeps every right they have today.\n>\n> A second quote paragraph.'), 1],
];

describe.skipIf(!token)('prose edits are spliced in place (§85)', () => {
  for (const [label, edit, regions] of cases) {
    it(label, async () => {
      const { documentId } = await createFromMarkdown(client!, `gdocs-sync prose ${Date.now()}`, base);
      trackDoc(documentId);
      const target = edit(base);
      expect(target).not.toBe(base);
      const plan = await updateFromMarkdown(client!, documentId, target);
      expect(plan.regions).toBe(regions);
      expect((await updateFromMarkdown(client!, documentId, target)).requestsSent).toBe(0);
      const back = await fetchAsMarkdown(client!, documentId);
      const norm = (md: string) => md.replace(/^---[\s\S]*?---\n+/, '').replace(/[ \t]+$/gm, '').trim();
      expect(norm(back)).toBe(norm(target));
    });
  }
});
