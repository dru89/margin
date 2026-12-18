/**
 * SI — style-inheritance regressions, live. Each of these was a
 * production bug in the reference tool (lesson 4): the bug class only
 * manifests on INCREMENTAL update, when new content is inserted at
 * the boundary of kept, styled content — a green create path proves
 * nothing.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { parseDocMeta } from '../../src/meta.ts';
import { client, token, trackDoc } from './harness.ts';

describe.skipIf(!token)('SI — style-inheritance regressions', () => {
  it('SI-1: title/subtitle/chips do not duplicate across repeated updates', async () => {
    const md = (body: string) => `---
title: SI-1 Doc
subtitle: Chip stability
author: Drew Hays
author-email: drew@hays.fm
date: 2026-07-21
---
${body}`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync SI-1 ${Date.now()}`, md('First body.\n'));
    trackDoc(documentId);
    await updateFromMarkdown(client!, documentId, md('Second body.\n'));
    await updateFromMarkdown(client!, documentId, md('Third body.\n'));
    const doc = await client!.getDocument(documentId);
    const named = (doc.body?.content ?? [])
      .map((el) => el.paragraph?.paragraphStyle?.namedStyleType)
      .filter((n) => n === 'TITLE' || n === 'SUBTITLE');
    expect(named).toEqual(['TITLE', 'SUBTITLE']); // exactly one of each
    const meta = parseDocMeta(doc);
    expect(meta.meta.title).toBe('SI-1 Doc');
    expect(meta.meta.hasAuthorChip).toBe(true);
    expect(meta.meta.hasDateChip).toBe(true);
  });

  it('SI-2: table cells rebuilt next to a heading keep the body font', async () => {
    const md = (qty: string) => `## Inventory
| Name | Qty |
| --- | --- |
| apple | ${qty} |
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync SI-2 ${Date.now()}`, md('3'));
    trackDoc(documentId);
    await updateFromMarkdown(client!, documentId, md('9'));
    const doc = await client!.getDocument(documentId);
    const table = (doc.body?.content ?? []).find((el) => el.table);
    // The API omits a run's font when it equals the paragraph's named
    // style default (observed 2026-12: cell runs written with an
    // explicit Roboto read back as `{}`). Resolve the effective font —
    // run, else the paragraph's named style, else NORMAL_TEXT — so a
    // cell that caught the heading's Lato (explicitly, or by inheriting
    // HEADING_2) still fails. DECISIONS §83.
    const named = new Map<string, string | undefined>(
      ((doc as any).namedStyles?.styles ?? []).map((s: any) => [
        s.namedStyleType,
        s.textStyle?.weightedFontFamily?.fontFamily,
      ]),
    );
    const fonts: string[] = [];
    for (const row of table!.table!.tableRows ?? []) {
      for (const cell of row.tableCells ?? []) {
        for (const inner of cell.content ?? []) {
          const style = inner.paragraph?.paragraphStyle?.namedStyleType ?? 'NORMAL_TEXT';
          for (const pe of inner.paragraph?.elements ?? []) {
            if (!pe.textRun?.content?.trim()) continue;
            const f =
              pe.textRun.textStyle?.weightedFontFamily?.fontFamily ??
              named.get(style) ??
              named.get('NORMAL_TEXT');
            fonts.push(f ?? '(unresolved)');
          }
        }
      }
    }
    expect(fonts.length).toBeGreaterThan(0);
    for (const f of fonts) expect(f).toBe('Roboto'); // not the heading's Lato

    // Table chrome survives the rebuild (issue #17): header bold on
    // #F2F2F2, first body row banded #F9F9F9.
    let headerBold = false;
    const bg = (r: number) =>
      (table!.table!.tableRows![r]!.tableCells![0] as any).tableCellStyle?.backgroundColor
        ?.color?.rgbColor ?? null;
    for (const pe of table!.table!.tableRows![0]!.tableCells![0]!.content![0]!.paragraph!
      .elements ?? []) {
      if (pe.textRun?.content?.trim() && pe.textRun.textStyle?.bold) headerBold = true;
    }
    expect(headerBold).toBe(true);
    expect(Math.round((bg(0)?.red ?? 0) * 255)).toBe(0xf2);
    expect(Math.round((bg(1)?.red ?? 0) * 255)).toBe(0xf9);
  });

  it('SI-3: a code block rebuilt next to a bulleted list does not catch bullets', async () => {
    const md = (line: string) => `\`\`\`js
${line}
\`\`\`

- list item one
- list item two
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync SI-3 ${Date.now()}`, md('const a = 1;'));
    trackDoc(documentId);
    await updateFromMarkdown(client!, documentId, md('const b = 2;'));
    const doc = await client!.getDocument(documentId);
    let codeParas = 0;
    for (const el of doc.body?.content ?? []) {
      const para = el.paragraph;
      if (!para) continue;
      const text = (para.elements ?? []).map((e) => e.textRun?.content ?? '').join('');
      if (text.includes('const b = 2;')) {
        codeParas++;
        expect(para.bullet, 'rebuilt code line must not be bulleted').toBeUndefined();
      }
    }
    expect(codeParas).toBeGreaterThan(0);
  });
});
