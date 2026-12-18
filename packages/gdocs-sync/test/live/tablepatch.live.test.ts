/**
 * Tables patch in place (#26, DECISIONS §84). This tier checks the
 * outcome text and convergence; anchor survival is UI-only (splice-
 * findings Finding 0) and was verified by hand, recorded in §84.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { client, token, trackDoc } from './harness.ts';

const doc = (table: string) => `Intro.

${table}
After.
`;
const base = `| # | Item | Owner |
| --- | --- | --- |
| 1 | Login gating | Drew |
| 2 | Session shape for **members** with [spec](https://example.com/s) | Identity |
| 3 | Kill switch | TODO |
`;
const edit = (f: (rows: string[]) => string[]) => f(base.trimEnd().split('\n')).join('\n') + '\n';

const cases: [string, string][] = [
  ['text added before a word in a cell', edit((r) => (r[3] = r[3]!.replace('Session', 'The session'), r))],
  ['text added after', edit((r) => (r[3] = r[3]!.replace('| Identity |', '| Identity team |'), r))],
  ['text added inside a styled span', edit((r) => (r[3] = r[3]!.replace('**members**', '**all members**'), r))],
  ['a word replaced next to a link', edit((r) => (r[3] = r[3]!.replace('shape', 'format'), r))],
  ['multi-line cell', edit((r) => (r[4] = r[4]!.replace('Kill switch', 'Kill switch<br>tested in prod'), r))],
  ['row inserted before', edit((r) => (r.splice(3, 0, '| 1b | New row | Ops |'), r))],
  ['row inserted after', edit((r) => (r.splice(4, 0, '| 2b | After row | Ops |'), r))],
  ['row removed before', edit((r) => (r.splice(2, 1), r))],
  ['row removed after', edit((r) => (r.splice(4, 1), r))],
  ['column added before', edit((r) => r.map((l, i) => (i === 1 ? '| --- ' : i === 0 ? '| Phase ' : '| P0 ') + l))],
  ['column added after', edit((r) => r.map((l, i) => l + (i === 1 ? ' --- |' : i === 0 ? ' Notes |' : ' n |')))],
  ['column removed before', edit((r) => r.map((l) => '|' + l.split('|').slice(2).join('|')))],
  ['column removed after', edit((r) => r.map((l) => l.split('|').slice(0, -2).join('|') + '|'))],
  ['cell edit plus a paragraph edit above', edit((r) => (r[3] = r[3]!.replace('Identity', 'Identity eng'), r)).replace(/^/, '') ],
];

describe.skipIf(!token)('tables patch in place (§84)', () => {
  for (const [label, next] of cases) {
    it(label, async () => {
      const { documentId } = await createFromMarkdown(client!, `gdocs-sync patch ${Date.now()}`, doc(base));
      trackDoc(documentId);
      const target = label.includes('paragraph edit') ? doc(next).replace('Intro.', 'Intro, edited.') : doc(next);
      const plan = await updateFromMarkdown(client!, documentId, target);
      expect(plan.tablePatches).toBe(1);
      expect((await updateFromMarkdown(client!, documentId, target)).requestsSent).toBe(0);
      const back = await fetchAsMarkdown(client!, documentId);
      const norm = (md: string) => md.replace(/^---[\s\S]*?---\n+/, '').replace(/[ \t]+/g, ' ').replace(/\| ?-+ ?/g, '|-').trim();
      expect(norm(back)).toBe(norm(target));
    });
  }
});
