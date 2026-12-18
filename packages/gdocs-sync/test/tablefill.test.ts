/**
 * The table fill (create, and every region rebuild) must write the same
 * inline styles as the in-place restyle. It kept its own copy that knew
 * bold/italic/code but not links or strikethrough, so a push dropped
 * every link in the cells it wrote and the NEXT push put them back as
 * style-only restyles — push took two runs to converge (§79).
 *
 * The fake client returns a fixed doc, so it is handed one that already
 * holds the table the push is about to insert; the fill then reads its
 * cell indices from it like it would from a live read-back.
 */
import { describe, expect, it } from 'vitest';
import { FakeDocsClient, type GDocDocument } from '../src/gdoc.ts';
import { createFromMarkdown } from '../src/sync.ts';

/** A 2×2 table at [1, 14) with empty cells, then the final paragraph. */
function docWithEmptyTable(): GDocDocument {
  const cell = (at: number) => ({
    content: [
      {
        startIndex: at,
        endIndex: at + 1,
        paragraph: { elements: [{ textRun: { content: '\n' } }], paragraphStyle: {} },
      },
    ],
  });
  return {
    documentId: 'fake-doc',
    revisionId: 'rev-1',
    body: {
      content: [
        {
          startIndex: 1,
          endIndex: 14,
          table: {
            rows: 2,
            columns: 2,
            tableRows: [
              { tableCells: [cell(4), cell(6)] },
              { tableCells: [cell(9), cell(11)] },
            ],
          },
        } as never,
        {
          startIndex: 14,
          endIndex: 15,
          paragraph: { elements: [{ textRun: { content: '\n' } }], paragraphStyle: {} },
        },
      ],
    },
  };
}

describe('table fill writes the same inline styles as restyle (§79)', () => {
  it('links and strikethrough in cells land on the first push', async () => {
    const client = new FakeDocsClient(docWithEmptyTable());
    const md = `| Thread | Status |
| --- | --- |
| [XF WG thread](https://example.com/a) | ~~open~~ [jump](#known-gaps) |
`;
    await createFromMarkdown(client, 'links', md, { pageless: false });
    const styles = (client.batches.flat() as Record<string, any>[])
      .map((r) => r.updateTextStyle)
      .filter(Boolean);
    const linked = styles.filter((s) => s.textStyle.link?.url).map((s) => s.textStyle.link.url);
    expect(linked.sort()).toEqual(['#known-gaps', 'https://example.com/a']);
    // Ranges: cell (1,0) starts at 9, "XF WG thread" is 12 units.
    const xf = styles.find((s) => s.textStyle.link?.url === 'https://example.com/a');
    expect(xf.range).toEqual({ startIndex: 9, endIndex: 21 });
    expect(xf.fields).toContain('underline');
    expect(styles.some((s) => s.textStyle.strikethrough === true)).toBe(true);
  });
});
