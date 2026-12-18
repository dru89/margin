/**
 * `==highlight==` ↔ #FFE599 background, live (DECISIONS §86): the
 * background lands, fetch writes `==…==` back, adding or removing a
 * highlight is an in-place restyle, and every state re-pushes as a noop.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import type { GDocDocument } from '../../src/gdoc.ts';
import { client, token, trackDoc } from './harness.ts';

const md = `## A ==highlighted== heading

Plain ==marked text== and ==**bold** with [a link](https://example.com/h)== here.

- item with ==mark==

| A | B |
| --- | --- |
| ==cell== | x |

Literal c\\==d stays text.
`;

/** Text of every run whose background is exactly #FFE599. */
function highlighted(doc: GDocDocument): string[] {
  const out: string[] = [];
  const walk = (els: any[] | undefined) => {
    for (const el of els ?? []) {
      for (const run of el.paragraph?.elements ?? []) {
        const c = run.textRun?.textStyle?.backgroundColor?.color?.rgbColor;
        if (c && Math.abs((c.red ?? 0) - 1) < 0.004 && Math.abs((c.green ?? 0) - 0.898) < 0.004) out.push(run.textRun.content.replace(/\n$/, "")); // Docs styles a fully styled paragraph's newline too
      }
      for (const row of el.table?.tableRows ?? []) for (const cell of row.tableCells ?? []) walk(cell.content);
    }
  };
  walk(doc.body?.content);
  return out;
}

const norm = (s: string) => s.replace(/^---[\s\S]*?---\n+/, '').trim();

describe.skipIf(!token)('==highlight== round trip (§86)', () => {
  it('pushes as #FFE599, fetches back as ==…==, and toggles in place', async () => {
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync highlight ${Date.now()}`, md);
    trackDoc(documentId);
    expect(highlighted(await client!.getDocument(documentId)).join('|')).toBe(
      'highlighted|marked text|bold| with |a link|mark|cell',
    );
    expect(norm(await fetchAsMarkdown(client!, documentId))).toBe(norm(md));
    expect((await updateFromMarkdown(client!, documentId, md)).requestsSent).toBe(0);

    // Remove one highlight and add another: styling-only, so restyled in
    // place (no region rebuilt), and the removed background is cleared.
    const toggled = md.replace('Plain ==marked text==', 'Plain marked text').replace('Literal', '==Literal==');
    const plan = await updateFromMarkdown(client!, documentId, toggled);
    expect(plan.regions).toBe(0);
    const hl = highlighted(await client!.getDocument(documentId));
    expect(hl).not.toContain('marked text');
    expect(hl).toContain('Literal');
    expect(norm(await fetchAsMarkdown(client!, documentId))).toBe(norm(toggled));
    expect((await updateFromMarkdown(client!, documentId, toggled)).requestsSent).toBe(0);
  });
});
