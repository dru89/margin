/**
 * Links in table cells survive the push that writes them (§79). The
 * report: create lost every cell link, an edit to one row lost the
 * links in every rebuilt row, and each time the NEXT push restored
 * them as style-only restyles — so "re-push is a noop" (RT-1) only held
 * on the third push. Assert convergence after each single push.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, fetchAsMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { client, token, trackDoc } from './harness.ts';

const md = (row2: string) => `## Sources

- See [the spec](https://example.com/spec) first.

| # | Thread | Notes |
| --- | --- | --- |
| 1 | [XF WG thread](https://example.com/a) | open |
| 2 | [Gap review](https://example.com/b) | ${row2} |
| 3 | [Back to top](#sources) | done |
`;

describe.skipIf(!token)('table-cell links (§79)', () => {
  it('land on create and on a row rebuild; one push converges', async () => {
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync tablelinks ${Date.now()}`, md('pending'));
    trackDoc(documentId);
    expect((await updateFromMarkdown(client!, documentId, md('pending'))).requestsSent).toBe(0);
    let out = await fetchAsMarkdown(client!, documentId);
    expect(out).toContain('[XF WG thread](https://example.com/a)');
    expect(out).toContain('[Gap review](https://example.com/b)');

    // Edit plain text in row 2 only; its link must survive the rebuild.
    const edited = await updateFromMarkdown(client!, documentId, md('in progress'));
    expect(edited.requestsSent).toBeGreaterThan(0);
    expect((await updateFromMarkdown(client!, documentId, md('in progress'))).requestsSent).toBe(0);
    out = await fetchAsMarkdown(client!, documentId);
    expect(out).toContain('[XF WG thread](https://example.com/a)');
    expect(out).toContain('[Gap review](https://example.com/b)');
    expect(out).toContain('in progress');
  });
});
