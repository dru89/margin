/**
 * Breaks inside table cells and list items (DECISIONS §87). In a cell, a
 * run of 2n `<br>` is n paragraph breaks and 2n+1 adds a line break;
 * Docs-made paragraphs in a cell read back as `<br><br>` instead of being
 * glued together. List items indent lines after a hard break.
 */
import { describe, expect, it } from 'vitest';
import type { InlineSpan } from '../src/blocks.ts';
import { mdToCanonical } from '../src/sync.ts';
import { serializeBlocks } from '../src/serialize.ts';
import { docToBlocks } from '../src/reader.ts';
import { planColumnWidths } from '../src/widths.ts';

const cellText = (md: string): string => {
  const t = mdToCanonical(`| A |\n| --- |\n| ${md} |\n`)[0] as { rows: InlineSpan[][][] };
  return t.rows[1]![0]!.map((s) => s.text).join('');
};
const show = (s: string) => s.replace(/\n/g, '¶').replace(/\u000b/g, '↵');

describe('<br> runs in a table cell (§87)', () => {
  const cases: [number, string][] = [
    [1, 'a↵b'],
    [2, 'a¶b'],
    [3, 'a¶↵b'],
    [4, 'a¶¶b'],
    [5, 'a¶¶↵b'],
  ];
  for (const [n, want] of cases) {
    it(`${n} × <br> → ${want}`, () => expect(show(cellText(`a${'<br>'.repeat(n)}b`))).toBe(want));
  }

  it('round-trips through the serializer for every run length', () => {
    for (let n = 1; n <= 5; n++) {
      const md = `| A |\n| --- |\n| a${'<br>'.repeat(n)}b |`;
      expect(serializeBlocks(mdToCanonical(md)).trim()).toBe(md);
    }
  });

  it('a paragraph break is plain even inside bold (no restyle loop)', () => {
    const t = mdToCanonical('| A |\n| --- |\n| **a<br><br>b** |\n')[0] as { rows: InlineSpan[][][] };
    expect(t.rows[1]![0]).toEqual([{ text: 'a', bold: true }, { text: '\n' }, { text: 'b', bold: true }]);
  });

  it('outside tables, <br><br> stays two line breaks', () => {
    const p = mdToCanonical('a<br><br>b\n')[0] as { spans: InlineSpan[] };
    expect(show(p.spans.map((s) => s.text).join(''))).toBe('a↵↵b');
  });
});

describe('Docs-made paragraphs in a cell read back (§87)', () => {
  const para = (s: number, t: string) => ({
    startIndex: s,
    endIndex: s + t.length,
    paragraph: { elements: [{ textRun: { content: t } }], paragraphStyle: { namedStyleType: 'NORMAL_TEXT' } },
  });
  const doc: any = {
    body: {
      content: [
        {
          startIndex: 1,
          endIndex: 60,
          table: {
            rows: 2,
            columns: 1,
            tableRows: [
              { tableCells: [{ content: [para(3, 'Head\n')] }] },
              { tableCells: [{ content: [para(10, 'First.\n'), para(17, 'Second.\n'), para(25, 'soft\u000bbreak\n')] }] },
            ],
          },
        },
      ],
    },
  };

  it('paragraphs are separated, not glued (was: "First.Second.soft<br>break")', () => {
    const blocks = docToBlocks(doc).map((r) => r.block);
    expect(serializeBlocks(blocks).trim().split('\n')[2]).toBe('| First.<br><br>Second.<br><br>soft<br>break |');
  });
});

describe('list items indent lines after a hard break (§87)', () => {
  it('continuation lines sit under the item and parse back the same', () => {
    const blocks: any = [
      {
        kind: 'list',
        loose: false,
        items: [
          { depth: 0, ordered: true, spans: [{ text: 'first line\u000bsecond line' }] },
          { depth: 1, ordered: false, spans: [{ text: 'nested\u000bcontinued' }] },
        ],
      },
    ];
    const md = serializeBlocks(blocks).trim();
    expect(md).toBe('1. first line  \n   second line\n   - nested  \n     continued');
    const back = mdToCanonical(md)[0] as any;
    expect(back.items.map((i: any) => [i.depth, show(i.spans.map((s: any) => s.text).join(''))])).toEqual([
      [0, 'first line↵second line'],
      [1, 'nested↵continued'],
    ]);
  });
});

describe('cell width counts the longest line (§87)', () => {
  it('a broken cell is sized like its longest line, not its whole text', () => {
    const one = (t: string) => [[{ text: 'H' }], [{ text: t }]].map((c) => [c]) as InlineSpan[][][];
    const broken = planColumnWidths(one('short line\nanother short\nthird bit'))[0]!;
    const joined = planColumnWidths(one('short line another short third bit'))[0]!;
    expect(broken).toBeLessThan(joined);
  });
});

describe('nested items indent to the parent content column (§87)', () => {
  it('bullets under a numbered item stay nested through fetch → push', () => {
    // Two spaces under `1.` parsed as a new top-level list, so the
    // round trip split one list into three.
    const md = '1. step one\n   - detail a\n   - detail b\n2. step two';
    const blocks = mdToCanonical(md);
    expect(blocks).toHaveLength(1);
    expect(serializeBlocks(blocks).trim()).toBe(md);
  });

  it('two-digit ordinals push the nested column out by one', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ depth: 0, ordered: true, spans: [{ text: `s${i + 1}` }] }));
    const blocks: any = [{ kind: 'list', loose: false, items: [...items, { depth: 1, ordered: false, spans: [{ text: 'under ten' }] }] }];
    const md = serializeBlocks(blocks).trim();
    expect(md.split('\n').at(-1)).toBe('    - under ten');
    expect((mdToCanonical(md)[0] as any).items.at(-1).depth).toBe(1);
  });
});

