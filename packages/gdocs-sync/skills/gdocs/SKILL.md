---
name: gdocs
description: Sync markdown with Google Docs using the gdocs CLI — push creates or updates a doc in place (preserving collaborator comments and suggestions), fetch pulls it back as markdown with comments, plus multi-tab docs, sharing, and pageless mode. Use when the user wants to push, publish, update, or fetch a Google Doc from markdown.
---

# gdocs — markdown ↔ Google Docs sync

Use the `gdocs` CLI to push markdown to Google Docs and pull docs back down as markdown. Unlike upload tools that pave the document, `gdocs push` computes a diff and edits the doc in place, so collaborators' comments survive updates (see "What a push keeps and changes" for the exceptions).

For Google **Slides**, **Sheets**, or native docx/pptx/xlsx uploads, use `gpush`/`gfetch` instead; for SharePoint or Confluence, use `docfetch`.

## Commands

### Push (create or update)

```bash
gdocs push notes.md                      # create; title from # heading → frontmatter title: → filename
gdocs push notes.md --write-url          # also record the new doc's URL in frontmatter (url:)
gdocs push notes.md --doc <url|docId>    # explicit target
gdocs push notes.md --share              # share with the configured domain (commenter by default)
gdocs push notes.md --no-pageless        # create in paged mode (default is pageless)
```

Target resolution: `--doc`, else a bare url/docId argument, else the file's frontmatter `url:`. The recommended loop is `--write-url` on the first push, then plain `gdocs push file.md` for every update after — the frontmatter URL makes it update in place.

Sharing options: `--share-domain <d>` (implies `--share`), `--share-role viewer|commenter|editor` (default commenter), `--no-searchable`.

### Multi-tab docs

```bash
gdocs push "Overview=overview.md" "Details=details.md" --doc <url|docId>
```

One markdown file per tab, `Title=path` specs, argument order = tab order. Tabs are created, renamed, reordered, and deleted to match the spec. `--doc` is required for multi-tab push. Tab names must be 50 characters or fewer (Docs API limit) — shorten long names intentionally rather than letting them truncate.

### Fetch

```bash
gdocs fetch <url|docId> out.md           # doc → markdown file
gdocs fetch <url|docId>                  # → stdout (when you need the content in memory)
gdocs fetch <url|docId> out/ --tabs      # multi-tab doc: one file per tab + a push-back spec
gdocs fetch <url|docId> out.md --no-comments
```

Fetching over an existing file preserves its unknown frontmatter keys. Collaborator comments append as a `## Comments` section wrapped in `<!-- gpush:comments-start -->` / `<!-- gpush:comments-end -->` markers; push strips that section again, so the round trip is safe.

### Comments only

```bash
gdocs comments <url|docId>                    # all comment threads → stdout
gdocs comments <url|docId> --unresolved-only  # only open threads
gdocs comments <url|docId> out.md             # write to a file
```

Works on any Drive file (Docs, Slides, Sheets).

### Auth

```bash
gdocs auth                    # OAuth flow; scope from the client JSON's "scopes", else drive.file
gdocs auth --scope drive      # full Drive access (needed to fetch docs this tool didn't create)
```

Credentials live in `~/.config/gdocs-sync/google-oauth.json` (Google's downloaded Desktop-client JSON; it may also carry a `"scopes"` array and a `"share-domain"`), with the cached token alongside it.

## Expected refusals (not errors)

`gdocs push` refuses to run while the doc has pending suggested edits:

> Document has pending suggested edits — resolve them in Google Docs (or pull first) before pushing.

This is a guardrail, not a failure: pushing would either write against wrong indices or silently destroy collaborators' suggestions, so the tool declines. Do not retry, work around it, or report it as a tool error. Instead:

1. Tell the user the doc has open suggestions that must be accepted or rejected in the Google Docs UI first (the Docs API cannot resolve suggestions programmatically).
2. Offer `gdocs fetch` to review the doc's current state and `gdocs comments --unresolved-only` for the open discussion.
3. Re-run the push once the user confirms the suggestions are resolved.

## What a push keeps and changes

Edits to paragraphs, headings, quotes and table cells are made in place: only the changed words are rewritten, so a comment on text that didn't change stays anchored, and text added inside a commented span extends the comment. Rows and columns added or removed elsewhere in a table leave other cells' comments alone.

A comment is still lost when:

- the whole of its text is deleted, or it sat on a single character that was replaced;
- it was inside a list or code block that changed (those are still rebuilt);
- its paragraph contains a smart chip or an inline image and was edited;
- its table row or column was removed.

Every push also tidies tables, even ones whose text didn't change: blank lines above tables are removed, and column widths are reset to the planned widths, so a column someone resized by hand in Docs goes back. Warn the user before pushing to a doc whose tables were hand-tuned.

## Markdown conventions

- A leading `# H1` becomes the document **Title** (same as frontmatter `title:`; the heading wins when both exist). Frontmatter `subtitle:`, `author:`, and `date:` render as a subtitle and byline; fetch writes them back as frontmatter.
- Use `##` for Heading 1, `###` for Heading 2, and so on.
- `==text==` becomes highlighted text (light yellow, #FFE599) and fetches back as `==text==`. It can wrap bold, italics and links; `a == b` stays plain text.
- A hard line break in prose or a list item is two trailing spaces (or a trailing backslash); it becomes a line break within the paragraph (Shift+Enter).
- Inside a table cell, `<br>` is a line break and `<br><br>` a paragraph break. A run of 2n `<br>` is n paragraph breaks, 2n+1 adds a line break. Fetch writes cell breaks back the same way.

## Working on a doc over time

Once a doc is shared, the Google Doc is the source of truth. The local markdown is a working copy, not something to keep in sync: the user and reviewers edit the live doc, so a local file left alone goes stale, and pushing it reverts their changes.

- **Fetch before every editing round.** Start each round with `gdocs fetch <doc> file.md` over the local file, edit, then push. Never push a file that wasn't fetched in the same round. If the round ran long, or someone may have edited the doc meanwhile, fetch again before pushing.
- **Show the diff before pushing.** Compare against the fresh fetch so the user can see whether the push would undo anything.
- **Share as commenter while drafting** (the `--share` default). Reviewers' changes then arrive as suggestions, and pending suggestions block a push until they're resolved. Direct edits by anyone with editor access are the gap that fetch-first covers.
- **Late stage: stop pushing.** Once others edit the text directly, or the doc is down to line edits and comment resolution, don't push again. Fetch with comments, draft replies and replacement paragraphs, and hand them to the user to apply in the Docs UI (the Docs API can't create suggestions, so there's no way to propose an edit in place). If the doc belongs to a project, note in the project's instructions that pushing has stopped.
- **Snapshots are deliberate.** When a particular version matters (an approved version, a doc that may lose access), fetch it to a dated file with the source URL at the top. Otherwise the local file is just the last fetch.

## Guidelines

- Prefer `gdocs` for anything markdown ↔ Google Docs — it is a true sync, not an upload. Re-pushing unchanged markdown plans zero writes, so pushing repeatedly is safe. (The first push to a doc made by an older version may send a few style-only requests to tidy its tables; the next one sends none.)
- If fetch fails for a doc that opens fine in the browser, the token's scope is probably `drive.file` (which only sees docs this tool created or opened) — re-auth with `gdocs auth --scope drive`.
- If auth fails or the token is stale, run `gdocs auth`.
