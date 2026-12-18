/**
 * Breaks in cells and lists, live (DECISIONS §87): `<br><br>` makes a
 * real paragraph in the cell with 6pt above it; a paragraph someone made
 * in Docs fetches back as `<br><br>` and survives an edit elsewhere in
 * its cell; list hard breaks and nested numbered lists round-trip.
 * (Bullets nested under a numbered item read back numbered: a Docs list
 * has one preset for all levels. Pre-existing, not part of §87.)
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { client, token, trackDoc } from './harness.ts';

const norm = (s: string) => s.replace(/^---[\s\S]*?---\n+/, '').trim();

const md = `| Case | Notes |
| --- | --- |
| paragraphs | First paragraph.<br><br>Second paragraph. |
| mixed | a<br>b<br><br>c<br><br><br>d |

1. step one  
   continued line
   1. detail a
   2. detail b
2. step two
`;

async function cellParagraphs(documentId: string, row: number) {
  const doc = await client!.getDocument(documentId);
  const table = (doc.body?.content ?? []).find((el) => el.table)!;
  return (table.table!.tableRows![row]!.tableCells![1]!.content ?? []).map((p: any) => ({
    text: (p.paragraph?.elements ?? []).map((e: any) => e.textRun?.content ?? '').join(''),
    spaceAbove: p.paragraph?.paragraphStyle?.spaceAbove?.magnitude ?? 0,
  }));
}

describe.skipIf(!token)('breaks in cells and lists (§87)', () => {
  it('<br><br> is a real cell paragraph with 6pt above; everything round-trips', async () => {
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync cellbreaks ${Date.now()}`, md);
    trackDoc(documentId);
    expect(await cellParagraphs(documentId, 1)).toEqual([
      { text: 'First paragraph.\n', spaceAbove: 0 },
      { text: 'Second paragraph.\n', spaceAbove: 6 },
    ]);
    // a↵b ¶ c ¶ ↵d: three paragraphs, the last starting with a line break.
    const mixed = await cellParagraphs(documentId, 2);
    expect(mixed.map((p) => p.text)).toEqual(['a\u000bb\n', 'c\n', '\u000bd\n']);
    expect(norm(await fetchAsMarkdown(client!, documentId))).toBe(norm(md));
    expect((await updateFromMarkdown(client!, documentId, md)).requestsSent).toBe(0);
  });

  it('a paragraph made in Docs fetches as <br><br> and survives an edit in its cell', async () => {
    const plain = `| Case | Notes |\n| --- | --- |\n| docs | One two |\n`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync cellbreaks-docs ${Date.now()}`, plain);
    trackDoc(documentId);
    // Press Enter between the words, the way a collaborator would.
    const doc = await client!.getDocument(documentId);
    const cell = (doc.body?.content ?? []).find((el) => el.table)!.table!.tableRows![1]!.tableCells![1]!;
    const at = cell.content![0]!.startIndex! + 'One'.length;
    await client!.batchUpdate(documentId, [{ deleteContentRange: { range: { startIndex: at, endIndex: at + 1 } } }]);
    await client!.batchUpdate(documentId, [{ insertText: { location: { index: at }, text: '\n' } }]);

    const fetched = await fetchAsMarkdown(client!, documentId);
    expect(fetched).toContain('| docs | One<br><br>two |');
    // The first push only re-fits the column (its longest line is now
    // "two", §81/§87): no text is rewritten. The next push is a noop.
    expect((await updateFromMarkdown(client!, documentId, fetched)).regions).toBe(0);
    expect((await updateFromMarkdown(client!, documentId, fetched)).requestsSent).toBe(0);

    // Edit elsewhere in the same cell: the Docs-made paragraph break stays.
    const edited = fetched.replace('two |', 'two, edited |');
    await updateFromMarkdown(client!, documentId, edited);
    const paras = await cellParagraphs(documentId, 1);
    expect(paras.map((p) => p.text)).toEqual(['One\n', 'two, edited\n']);
    expect((await updateFromMarkdown(client!, documentId, edited)).requestsSent).toBe(0);
  });
});
