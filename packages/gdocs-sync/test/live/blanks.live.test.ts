/**
 * No blank line above a table, whatever precedes it (DECISIONS §56,
 * §78). `insertTable` always inserts a newline first and the API
 * refuses to delete it, so the table has to absorb the preceding
 * paragraph's newline at insert time — and the paragraph that newline
 * used to end, now left after the table in that block's style, has to
 * go. Both halves only show on a live doc: the fake client doesn't
 * model insertTable.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import type { GDocDocument, GDocStructuralElement } from '../../src/gdoc.ts';
import { client, token, trackDoc } from './harness.ts';

const textOf = (el: GDocStructuralElement | undefined): string =>
  el?.paragraph?.elements?.map((e) => e.textRun?.content ?? '').join('') ?? '';

/** What sits directly before each table: its text, or 'TABLE'. */
function beforeTables(doc: GDocDocument): string[] {
  const content = doc.body?.content ?? [];
  return content.flatMap((el, i) =>
    el.table ? [content[i - 1]?.table ? 'TABLE' : textOf(content[i - 1])] : [],
  );
}

/** Empty paragraphs anywhere except the final one (the segment newline). */
function strayBlanks(doc: GDocDocument): { style?: string; at: number }[] {
  const content = doc.body?.content ?? [];
  return content
    .slice(0, -1)
    .filter((el) => el.paragraph && textOf(el) === '\n')
    .map((el) => ({ style: el.paragraph?.paragraphStyle?.namedStyleType, at: el.startIndex ?? -1 }));
}

const table = (v: string) => `| Key | Value |
| --- | --- |
| a | ${v} |
`;

describe.skipIf(!token)('no blank line above tables (§78)', () => {
  it('create: a table after a heading, a list and a quote sits flush; re-push is a noop', async () => {
    const md = `## Phases

${table('1')}
- one
- two

${table('2')}
> quoted

${table('3')}
Closing paragraph.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-1 ${Date.now()}`, md);
    trackDoc(documentId);
    const doc = await client!.getDocument(documentId);
    expect(beforeTables(doc)).toEqual(['Phases\n', 'two\n', 'quoted\n']);
    expect(strayBlanks(doc)).toEqual([]);
    // The preceding blocks kept their own style through the absorb.
    const content = doc.body?.content ?? [];
    const phases = content.find((el) => textOf(el) === 'Phases\n');
    expect(phases?.paragraph?.paragraphStyle?.namedStyleType).toBe('HEADING_1');
    const plan = await updateFromMarkdown(client!, documentId, md);
    expect(plan.requestsSent).toBe(0);
  });

  it('update: a table rebuilt between a paragraph and a heading leaves no heading-styled blank', async () => {
    // The original report: a table under "Known gaps" re-pushed with a
    // cell change came back with an empty HEADING_2 above it — the
    // insertion point was the start of the NEXT heading, whose style
    // the auto-newline took.
    const md = (v: string) => `Starting list, to verify:

${table(v)}
## Family members

Body.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-2 ${Date.now()}`, md('x'));
    trackDoc(documentId);
    await updateFromMarkdown(client!, documentId, md('y'));
    const doc = await client!.getDocument(documentId);
    expect(beforeTables(doc)).toEqual(['Starting list, to verify:\n']);
    expect(strayBlanks(doc)).toEqual([]);
    const content = doc.body?.content ?? [];
    const t = content.findIndex((el) => el.table);
    expect(textOf(content[t + 1])).toBe('Family members\n');
    expect(content[t + 1]?.paragraph?.paragraphStyle?.namedStyleType).toBe('HEADING_1');
    const plan = await updateFromMarkdown(client!, documentId, md('y'));
    expect(plan.requestsSent).toBe(0);
  });

  it('stacked tables keep their mandatory separator', async () => {
    const md = `## Two tables

${table('1')}
${table('2')}
After.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-3 ${Date.now()}`, md);
    trackDoc(documentId);
    const doc = await client!.getDocument(documentId);
    // Docs requires a paragraph between two tables; it stays, shrunk.
    expect(beforeTables(doc)).toEqual(['Two tables\n', '\n']);
    const plan = await updateFromMarkdown(client!, documentId, md);
    expect(plan.requestsSent).toBe(0);
  });
});
