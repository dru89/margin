/**
 * Canonical blocks → markdown text: the missing half of the fetch path
 * (reader produces blocks; this renders them back to the file).
 *
 * The contract is the round-trip property: for any block list this can
 * emit, `markdownToBlocks(serialize(blocks))` is identity-equal. That
 * is what keeps fetch → local edit → push from churning (RT-1's twin
 * on the markdown side). UREAD-5's hygiene rules live here: emphasis
 * markers never wrap leading/trailing whitespace, adjacent lists of
 * different types get separating blank lines (UREAD-8).
 */
import type { CanonicalBlock, InlineSpan, ListItem } from './blocks.ts';

function escapeText(text: string): string {
  // Minimal, round-trip-safe escaping: markers that would change the
  // parse when they lead a line, and inline markers mid-text.
  // A literal `==` is written `\==` so it can't read back as a
  // highlight delimiter (§86).
  // Only a pair that could act as a delimiter needs it: `a == b` and
  // `===` can't, so they stay readable. A span edge counts as a
  // non-space (unknown neighbour), which errs toward escaping.
  return text.replace(/([\\`*_[\]])/g, '\\$1').replace(/(?<!=)==(?!=)/g, (m, off: number, str: string) => {
    const prev = str[off - 1];
    const next = str[off + 2];
    const touches = (c: string | undefined) => c === undefined || /\S/.test(c);
    return touches(prev) || touches(next) ? '\\==' : m;
  });
}

function serializeSpan(span: InlineSpan): string {
  if (span.image) return `![${span.image.alt}](${span.image.src})`;
  if (span.code) return `\`${span.text}\``; // code suppresses other marks (UREAD-4)
  // Push whitespace outside emphasis markers (UREAD-5: `** bold **` is invalid).
  const lead = /^\s*/.exec(span.text)![0];
  const trail = /\s*$/.exec(span.text.slice(lead.length))![0];
  const core = span.text.slice(lead.length, span.text.length - trail.length);
  if (core === '') return span.text;
  let out = escapeText(core);
  if (span.bold) out = `**${out}**`;
  if (span.italic) out = `*${out}*`;
  if (span.strike) out = `~~${out}~~`;
  if (span.link) out = `[${out}](${span.link})`;
  return lead + out + trail;
}

/**
 * Spans → inline markdown. Consecutive highlighted spans share one pair
 * of `==` (outermost, so a highlight can wrap bold, italic and links),
 * with whitespace pushed outside the markers (§86).
 */
function inlineMarkdown(spans: InlineSpan[]): string {
  let out = '';
  for (let i = 0; i < spans.length; ) {
    if (!spans[i]!.highlight) {
      out += serializeSpan(spans[i++]!);
      continue;
    }
    let j = i;
    while (j < spans.length && spans[j]!.highlight) j++;
    const inner = spans.slice(i, j).map((sp) => serializeSpan({ ...sp, highlight: undefined })).join('');
    const lead = /^\s*/.exec(inner)![0];
    const trail = /\s*$/.exec(inner.slice(lead.length))![0];
    const core = inner.slice(lead.length, inner.length - trail.length);
    out += core === '' ? inner : `${lead}==${core}==${trail}`;
    i = j;
  }
  return out;
}

export function serializeSpans(spans: InlineSpan[]): string {
  // Vertical tabs (in-paragraph line breaks) serialize as markdown
  // hard breaks: two trailing spaces before the newline.
  return inlineMarkdown(spans).replace(/\u000b/g, '  \n');
}

function serializeListItem(item: ListItem, ordinal: number, indentWidth: number): string {
  const indent = ' '.repeat(indentWidth);
  const marker = item.ordered ? `${ordinal}.` : '-';
  const box = item.checked === undefined ? '' : item.checked ? '[x] ' : '[ ] ';
  // Lines after a hard break are indented to the item's content column,
  // so they read as part of the item rather than as lazy continuations
  // (§87; both parse the same).
  const cont = ' '.repeat(indentWidth + marker.length + 1);
  return `${indent}${marker} ${box}${serializeSpans(item.spans).replace(/\n/g, `\n${cont}`)}`;
}

/**
 * A nested item is indented to its parent's content column, not a fixed
 * two spaces per level (§87): under `1.` that is three spaces, under
 * `10.` four. With two, a bullet under a numbered item parsed as a new
 * top-level list, so a fetch-then-push split nested numbered lists apart.
 */
function serializeList(items: ListItem[]): string {
  const lines: string[] = [];
  const counters = new Map<number, number>();
  // Content column of the most recent item at each depth.
  const contentCol = new Map<number, number>();
  for (const item of items) {
    const count = (counters.get(item.depth) ?? 0) + 1;
    counters.set(item.depth, count);
    // Reset deeper counters and columns when we come back up.
    for (const depth of [...counters.keys()]) if (depth > item.depth) counters.delete(depth);
    for (const depth of [...contentCol.keys()]) if (depth >= item.depth) contentCol.delete(depth);
    const indent = item.depth === 0 ? 0 : (contentCol.get(item.depth - 1) ?? 2 * item.depth);
    lines.push(serializeListItem(item, count, indent));
    const marker = item.ordered ? `${count}.` : '-';
    contentCol.set(item.depth, indent + marker.length + 1);
  }
  return lines.join('\n');
}

function serializeTable(rows: InlineSpan[][][]): string {
  // A table row is one line: a line break inside a cell goes out as
  // `<br>` and a paragraph break as `<br><br>`, which the parser reads
  // back as the same breaks (§84, §87).
  const cell = (spans: InlineSpan[]): string =>
    inlineMarkdown(spans).replace(/\n/g, '<br><br>').replace(/\u000b/g, '<br>').trim().replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const header = rows[0] ?? [];
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const line = (cells: InlineSpan[][]): string =>
    `| ${Array.from({ length: cols }, (_, i) => cell(cells[i] ?? [])).join(' | ')} |`;
  const delim = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  return [line(header), delim, ...rows.slice(1).map(line)].join('\n');
}

export function serializeBlocks(blocks: CanonicalBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
        parts.push(`${'#'.repeat(block.level)} ${serializeSpans(block.spans)}`);
        break;
      case 'paragraph':
        parts.push(serializeSpans(block.spans));
        break;
      case 'code':
        parts.push(`\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``);
        break;
      case 'list': {
        // UREAD-8: adjacent lists of different types would merge on
        // re-parse without separation; the blank line between parts
        // handles it, but a same-type adjacent list needs an HTML
        // comment fence to stay two lists. Keep it simple: blank-line
        // separation (the common case); same-type adjacency merges,
        // which is canonical-equal anyway once merged.
        parts.push(serializeList(block.items));
        break;
      }
      case 'table':
        parts.push(serializeTable(block.rows));
        break;
      case 'blockquote': {
        // Lines ending in the hard-break marker ('  ') stay in the
        // same quote paragraph; a bare newline is a paragraph join and
        // gets a '>' spacer so it re-parses as two paragraphs.
        const lines = serializeSpans(block.spans).split('\n');
        const out: string[] = [];
        for (const [i, l] of lines.entries()) {
          out.push(`> ${l}`);
          if (i < lines.length - 1 && !l.endsWith('  ')) out.push('>');
        }
        parts.push(out.join('\n'));
        break;
      }
      case 'callout': {
        const head = `> [!${block.type}]${block.title.length > 0 ? ` ${serializeSpans(block.title)}` : ''}`;
        const bodyMd = block.body.length > 0 ? serializeBlocks(block.body).trimEnd() : '';
        const quoted = bodyMd
          ? '\n' + bodyMd.split('\n').map((l) => (l === '' ? '>' : `> ${l}`)).join('\n')
          : '';
        parts.push(head + quoted);
        break;
      }
      case 'hr':
        parts.push('---');
        break;
      case 'image':
        parts.push(`![${block.alt}](${block.src})`);
        break;
    }
  }
  return parts.join('\n\n') + '\n';
}
