/**
 * `==highlight==` ↔ a #FFE599 text background (DECISIONS §86). Not GFM:
 * found after parsing, across a block's spans. The serializer is the
 * other half; every case here must re-parse to the same spans.
 */
import { describe, expect, it } from 'vitest';
import type { InlineSpan } from '../src/blocks.ts';
import { mdToCanonical } from '../src/sync.ts';
import { serializeBlocks } from '../src/serialize.ts';
import { restyleRequests } from '../src/builder.ts';

const spansOf = (md: string): InlineSpan[] => (mdToCanonical(md)[0] as { spans: InlineSpan[] }).spans;
const roundTrip = (md: string) => serializeBlocks(mdToCanonical(md)).trim();

describe('==highlight== parses (§86)', () => {
  it('plain highlight', () => {
    expect(spansOf('Plain ==marked text== here.')).toEqual([
      { text: 'Plain ' },
      { text: 'marked text', highlight: true },
      { text: ' here.' },
    ]);
  });

  it('a highlight wraps bold and links', () => {
    const spans = spansOf('==a **b** [c](https://x.y)== d');
    expect(spans.filter((s) => s.highlight).map((s) => s.text).join('')).toBe('a b c');
    expect(spans.find((s) => s.text === 'b')).toMatchObject({ bold: true, highlight: true });
    expect(spans.find((s) => s.text === 'c')).toMatchObject({ link: 'https://x.y', highlight: true });
  });

  it('works in list items and table cells', () => {
    const list = mdToCanonical('- ==mark==\n') as { items: { spans: InlineSpan[] }[] }[];
    expect(list[0]!.items[0]!.spans).toEqual([{ text: 'mark', highlight: true }]);
    const table = mdToCanonical('| A |\n| --- |\n| ==cell== |\n') as { rows: InlineSpan[][][] }[];
    expect(table[0]!.rows[1]![0]).toEqual([{ text: 'cell', highlight: true }]);
  });

  it('things that are not highlights stay text', () => {
    for (const md of ['a == b', 'x === y === z', 'unpaired ==open', '== spaced ==', 'empty ==== here']) {
      expect(spansOf(md).some((s) => s.highlight)).toBe(false);
    }
  });

  it('inline code and escapes are never delimiters', () => {
    const spans = spansOf('`code ==x==` and \\==lit\\==');
    expect(spans.some((s) => s.highlight)).toBe(false);
    expect(spans.map((s) => s.text).join('')).toBe('code ==x== and ==lit==');
    // A code block keeps its backslash: it is literal there.
    const code = mdToCanonical('```\na \\== b\n```\n')[0] as { text: string };
    expect(code.text).toBe('a \\== b');
  });
});

describe('==highlight== serializes and round-trips (§86)', () => {
  const stable = [
    'Plain ==marked text== here.',
    '==a **b** and [c](https://x.y)== d',
    '- item ==mark==',
    '| A | B |\n| --- | --- |\n| ==cell== | x |',
    'a == b and x === y', // readable: not escaped
  ];
  for (const md of stable) {
    it(`stable: ${md.split('\n')[0]}`, () => expect(roundTrip(md)).toBe(md));
  }

  it('a literal == that could act as a delimiter is escaped, and stays literal', () => {
    const blocks = [{ kind: 'paragraph' as const, spans: [{ text: 'c==d and x==y' }] }];
    const md = serializeBlocks(blocks).trim();
    expect(md).toBe('c\\==d and x\\==y');
    expect(spansOf(md)).toEqual([{ text: 'c==d and x==y' }]);
  });
});

describe('==highlight== pushes as a background and clears when removed (§86)', () => {
  it('a highlighted span gets #FFE599; the base reset clears backgrounds', () => {
    const reqs = restyleRequests({ kind: 'paragraph', spans: spansOf('x ==y== z') }, 1) as any[];
    expect(reqs[0].updateTextStyle.fields).toContain('backgroundColor');
    const bg = reqs.find((r) => r.updateTextStyle.textStyle.backgroundColor);
    expect(bg.updateTextStyle.range).toEqual({ startIndex: 3, endIndex: 4 });
    expect(bg.updateTextStyle.textStyle.backgroundColor.color.rgbColor).toMatchObject({ red: 1 });
  });
});
