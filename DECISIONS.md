# Decision Log

Decisions made while building v0, in roughly the order they came up. Flagging
these for review — none are load-bearing enough that they can't be reversed,
but some (data model, agent boundary) get more expensive to change later.

## 1. Name: "Margin"

The app needed a product name for menus, window titles, and the userData
directory. Comments live in the margin; the agent writes in the margin; you
keep the page. Rename is a find-and-replace across `package.json`,
`src/main/index.ts` (`app.setName`), and the welcome screen.

## 2. Electron over Tauri

The deciding factor is the agent integration: the Claude Agent SDK is a Node
library, so Electron's main process can host it directly — same process, no
sidecar. Tauri would need a bundled Node sidecar process just to run the SDK,
which erases most of Tauri's footprint advantage. Stack: Electron 33 +
electron-vite + React + TypeScript, CodeMirror 6 for the editor.

## 3. Agent attachment: headless Claude Code via the Agent SDK

This was your open question. The answer: `@anthropic-ai/claude-agent-sdk`
runs Claude Code headlessly from the main process. Each "Submit for review"
spawns one fresh agent turn (`query()`) with:

- **cwd = the document's directory**, so the agent can `Read`/`Grep`/`Glob`
  reference material (e.g. your `reference/` folders) for context.
- **An in-process MCP server** (`createSdkMcpServer`) exposing five tools:
  `read_document`, `list_review_state`, `reply_to_comment`, `add_comment`,
  `suggest_edit`. Tool handlers mutate the review sidecar directly and push
  updates to the window live, so comments appear as the agent works.
- **No write access.** `Write`/`Edit`/`Bash`/`WebFetch`/`WebSearch`/`Task` are
  disallowed; every change the agent wants goes through `suggest_edit` so you
  accept or reject each one. `permissionMode: 'dontAsk'` with an explicit
  allowlist means no permission prompts and anything unlisted is denied.
- **`settingSources: []`** — your global CLAUDE.md and project settings do NOT
  load into review turns. The review persona is fully defined by Margin's own
  system prompt. Debatable; flip it if you want your CLAUDE.md voice rules in
  scope (the system prompt already tells it to match your register).

**Auth:** the SDK uses your existing Claude Code login (`claude login` /
subscription); the app never touches API keys. Model is whatever your Claude
Code default is — a per-document or per-app model picker is future work.

**Turn boundaries:** each round is a fresh session (no conversation carryover).
Continuity lives in the artifact instead: the agent re-reads the document,
open threads, and — importantly — rejected suggestions with your rejection
comments, and is instructed not to re-propose things you've declined. This
matches the PR-review mental model and avoids unbounded context growth.

## 4. Documents stay plain markdown; review state in a sidecar

The `.md` file is never polluted with app metadata. Comments and suggestions
live in `<name>.md.review.json` next to the document. Rationale: the sidecar
commits to git alongside the doc (review history is versioned), survives
external editing, and is human-readable JSON. Trade-off: two files per doc.

## 5. Anchoring: offsets + quote + context, re-anchored on load

Anchors store character offsets plus the exact quoted text and 32 chars of
prefix/suffix context. While the app is open, anchors are remapped through
every CodeMirror change (Google-Docs-style position mapping). When a document
was edited outside the app, anchors re-locate by exact quote search,
disambiguated by context match then proximity. If the text is gone, the
thread survives as "orphaned" in the sidebar rather than being deleted.

The agent addresses text by **exact quote**, not offsets — much more reliable
for an LLM, and the same resolution machinery anchors it.

## 6. Review rounds are turn-based and lock the editor

Submitting a round: save → git checkpoint → agent turn → git checkpoint. The
editor is read-only while the agent works (single-writer model; avoids merge
conflicts between your edits and the agent's anchors). Cancel is available.
This is the "GitHub PR review" cadence you described, not real-time co-editing.

## 7. Git checkpoints, but no auto-init

Each round produces up to two commits scoped to the doc + sidecar:
`Review round N: submitted` and `Review round N: agent review`. If the doc
isn't in a repo, checkpoints are skipped and the toolbar shows a "no repo"
button that runs `git init` — the app never creates repos unasked (your
`newdoc` flow already makes one anyway). Manual saves don't commit; rounds do.

## 8. TK markers: fallback channel (revised twice — final)

History: v0 special-cased `(TK: ...)` as author notes → removed on 2026-07-10
morning feedback ("comments should live in the app") → **reinstated later the
same day**: TKs are a deliberate fallback for edits made outside Margin
(another editor, quick terminal edit) that later get pulled up here. Current
behavior: the agent treats TK markers as author notes — replies via an
anchored comment and proposes a `suggest_edit` replacing the marker — while
in-app comments remain the primary channel. No UI treats TK specially; it's
prompt-level only.

## 9. Editor: markdown source + preview toggle, not WYSIWYG

Write mode is CodeMirror 6 with styled markdown source (headings sized, bold
bolded — Newsreader serif, so it reads like a manuscript, but syntax stays
visible). Preview mode (Cmd/Ctrl+E) renders GFM via react-markdown. A full
Obsidian-style live-preview hybrid is a big lift and deferred; comment
highlights currently show in Write mode only.

## 10. User-authored suggestions deferred

The data model supports `author: 'user'` suggestions (you called this less
important), but there's no UI to create them yet. Comments + direct edits
cover the flow for now.

## 11. Window & OS integration follows the Netscope rules

Single app process (single-instance lock; second launches route into the
first), cascade positioning with center fallback (Wayland-safe), open-file
dedupe (focus the window that already has the file), welcome window, native
menu bar with Open Recent (own store + `app.addRecentDocument`), standard
shortcuts (Cmd/Ctrl+N/O/S/W, Cmd/Ctrl+Shift+Enter to submit). Not done yet:
icons, About window, auto-update, file-type association.

## 12. Visual design: "paper & ink" editorial theme

Newsreader (variable serif) for document text, Spline Sans for UI chrome,
Spline Sans Mono for code — all bundled locally via Fontsource (no network
fonts; CSP is `default-src 'self'`). Warm paper light theme and ink dark
theme, following the system setting. Your comments are ink blue, the agent's
are verdigris, comment anchors are amber — color = author, everywhere.

## 13. ESM/CJS bridge for the Agent SDK

The SDK (and nanoid) are ESM-only while Electron's main bundle is CJS. The
SDK is loaded via dynamic `import()` (preserved by Rollup); nanoid is inlined
into the bundle. If this gets annoying, the durable fix is migrating the main
process to ESM output.

## 14. Nested-session env scrubbing

The spawned CLI inherits Margin's environment. If Margin is launched from
inside a Claude Code session (`npm run dev` in an agent terminal), the
`CLAUDECODE`/`CLAUDE_CODE_*` markers make the CLI think it's a nested session
and refuse stored credentials. Margin strips those vars for the child process.

## 15. Testing: puppeteer-core over CDP

`puppeteer-core` is a devDependency used to drive the built app over
`--remote-debugging-port` for smoke tests (no browser download). The comment
flow and review-round plumbing were verified this way.

## 16. Catppuccin theme (author request, 2026-07-10)

Latte for light, Mocha for dark (the flagship dark flavor), replacing the
original paper/ink palette. Mapping: base = ground, mantle = insets/sidebar,
surface0/1 = raised cards + rules, text/subtext0/overlay1 = ink scale,
blue = author, teal = agent, yellow = comment anchors, red = danger.
Accent-filled buttons use `--on-accent` (white on Latte, crust on Mocha)
since Mocha accents are light. Typography unchanged (Newsreader/Spline Sans).
Window `backgroundColor` follows `nativeTheme` so pre-paint matches.

## 17. Fake agent mode (`MARGIN_FAKE_AGENT=1`)

A scripted review turn that runs the exact same code path as a real round —
status streaming, sidecar mutations via the same helpers, git checkpoints —
without spawning the CLI. Exists because (a) dev/demo shouldn't burn tokens
or require credentials, and (b) the round pipeline needs to be testable in CI
or sandboxed sessions. It replies to every open thread, adds one comment,
and files suggestions against the first paragraphs it finds.

## 18. Multi-document workspace (author request, 2026-07-10)

You often work multiple documents per repo with the same agent. Design:

- **Workspace root** = the document's git repo root when there is one,
  otherwise the file's own directory. Nested folders included; nothing
  outside the root is listed. (Matches the `newdoc` project shape.)
- **Explorer rail** on the left lists `.md` files (`.git`, `node_modules`
  excluded), with per-file badges: open-comment count (read from sidecars)
  and a modified-since-HEAD dot (git status).
- **Clicking switches the document in the same window** (the window's
  DocumentSession is replaced) rather than tabs or split panes — cheapest
  model that matches "one doc in focus, quick switching". Cmd/Ctrl+N still
  opens more windows for side-by-side.
- Review rounds remain **per-document** for now. A workspace-wide round
  ("review everything open") is a plausible follow-up but needs UX for
  cross-file suggestions first.

## 19. Roadmap order (author, 2026-07-10)

Multi-doc workspace, then: comments in preview mode → history browser →
model picker → about screen/auto-update/packaging → user-authored
suggestions. TK special-casing removed (see §8).

## 20. Preview-mode comment highlighting = quote search in rendered DOM

Rendered markdown loses source offsets, so preview anchors are re-located by
searching for the quote text in the rendered text nodes and wrapping it.
Limitation (documented in `Preview.tsx`): a quote that crosses inline
formatting boundaries (spans **bold**, a link, etc.) isn't highlighted in
preview — it stays fully functional in the sidebar. Accepted trade-off over
a source-map-preserving markdown pipeline, which is a much bigger build.

## 21. History browser is read-only v1; sidecar commits count

Toolbar ▸ History lists `git log` for the document **and its review
sidecar** (round commits often touch only the sidecar). No diff view or
restore yet — for those, the repo is right there and `git` does it better;
revisit if it earns UI.

## 22. Model picker = alias pass-through, per window

The submit popover offers Claude Code default / Opus / Sonnet / Haiku and
passes the alias to the agent turn's `model` option. No pinned model IDs to
go stale; anything the CLI accepts works. Choice is per-window session state,
not persisted — deliberate until real usage says otherwise.

## 23. Document discussion: batched with the round, not live chat

You asked for a place to have the sideband conversation — framing, audience,
"why this doc exists" — and left the shape to me. I chose the **GitHub-PR
model over a live chat**: a persistent discussion thread stored in the
sidecar; user messages queue ("pending") and are sent with the next review
round alongside inline comments; the agent's closing message each round is
posted back as its reply.

Why not immediate-turn chat: each round is already a fresh agent session
with the artifact as its memory — a live chat would need either a parallel
long-lived session (two sources of agent truth, context drift between chat
and rounds) or a hidden mini-round per message (surprising token spend,
and the agent would reply without doing the reading). Batching keeps one
writer model, one prompt assembly path, and full framing context visible in
every round. The whole discussion (last 30 messages) goes into each turn
prompt with this round's messages marked "new".

This replaced the per-round note field in the submit popover — two channels
for the same job was confusing. The popover now shows how many queued
messages ride along. Trade-off accepted: no instant answers; if a real
"ask the agent something right now" need shows up, a lightweight
question-only turn could be added later without touching the round model.

## 24. Icon, About, packaging (choices made solo, 2026-07-10 afternoon)

- **Icon**: hand-drawn SVG (`build/icon.svg`) — a manuscript page with a
  margin rule, comment dot, highlighted line, and dashed suggestion box, in
  Catppuccin colors. Rendered to PNGs with rsvg-convert; regenerate with the
  same tool if the SVG changes.
- **About**: `app.setAboutPanelOptions` + the `about` menu role (works on
  macOS and Linux). No custom About window yet — the native panel carries
  name/version/icon, which covers the Netscope requirement's intent.
- **Packaging**: electron-builder AppImage for Linux; mac config present but
  untested (no mac here). **`asar: false`** — the Agent SDK spawns its
  bundled `cli.js` with *system Node*, which cannot read inside an asar
  archive; disabling asar is the simple correct fix (~194MB AppImage).
  Revisit with `asarUnpack` + path rewriting if size matters later.
- AppImages need libfuse2, which Arch-family systems don't ship — on this
  machine run with `--appimage-extract-and-run`, or `pacman -S fuse2`.
  Verified the AppImage boots and renders. A pacman/tar.gz target may suit
  this box better; deferred.
- **Auto-update: deferred.** electron-updater wants a release channel
  (GitHub Releases) and the repo has no remote yet; wire it up when the
  repo is published.

## 25. User-authored suggestions ride the same rails

The selection composer gained a Comment | Suggest toggle: Suggest pre-fills
the selected text for editing, takes an optional "why", and files a pending
suggestion authored by "You" — same card, same accept/reject flow (you can
accept your own; the agent is prompted to weigh in via an anchored comment
when it has a substantive opinion). No new data model: `author: 'user'`
suggestions were designed in from v0.

## 26. Publish + auto-update mirror Netscope's pipeline

Same shape as Dru89/netscope: `make release` bumps the version, commits,
tags `vX.Y.Z`, and pushes; `.github/workflows/release.yml` runs checks,
builds per-platform (`--publish never`), and a single publish job attaches
everything (including the `latest*.yml` update feeds) to one GitHub Release;
`electron-updater` in the app checks that feed on launch with Netscope's
exact UX — ask before downloading, Install / Remind Me Later (per-day) /
Skip This Version (persisted in `updater.json`), taskbar progress, restart
prompt. Deliberate differences: no Windows target yet, no nightly channel,
and macOS signing is optional until the CSC secrets exist (unsigned mac
builds download fine but won't auto-update — same constraint Netscope
solves with its Developer ID cert).

Verified locally: the Linux build emits `latest-linux.yml` + AppImage +
pacman (pacman needed `homepage` in package.json — added). **Not verified:
the Actions run and an in-app update**, because github.com/Dru89/margin
doesn't exist yet — I didn't create a public repo and push the source
without you. Once you `gh rc` + push, the first `make release` exercises
the rest; the workflow is a line-for-line adaptation of Netscope's proven
one.

## 27. Marketing site: static, no build step

`site/` is plain HTML/CSS (Catppuccin Latte/Mocha via prefers-color-scheme,
Newsreader/Spline Sans from Google Fonts) — no framework, no build, and
`netlify.toml` just publishes the directory (Netscope's site is a Vite app;
a landing page doesn't need one). Screenshots are real app captures at 2×
against a staged demo document ("Deprecating the Legacy Auth Flow") with a
hand-crafted review state — hero swaps light/dark with the visitor's theme.
Regenerate by re-staging a demo folder and driving the app over CDP.
`make site-dev` serves it locally.

## 28. Skills come from the writing project, not the user account

Empirically (tested via `claude -p --setting-sources`): with `settingSources:
[]` only built-in skills load; user skills (`~/.claude/skills`, e.g. a
`deslop` install) need `'user'`. Margin now runs review turns with
`settingSources: ['project']` — a writing project can carry its own
`.claude/skills/` and a project `CLAUDE.md` with per-project review
instructions, without dragging in the global config. The agent triggers a
skill from its description like any Claude Code session, or when you name it
in the discussion ("run deslop before this round"). To use user-level skills
without copying them into the project, flip this to `['user', 'project']` in
`agent.ts` — the trade-off is your global CLAUDE.md entering review turns.

## 29. Discussion is project-scoped

Per your feedback: the discussion now lives at
`<workspaceRoot>/.margin/discussion.json`, shared by every document in the
workspace, surviving file switches. Legacy per-doc sidecar discussions are
migrated in on first open. Messages lose their round number (rounds are
per-document; the discussion isn't) — pending/queued semantics are unchanged
and the agent's per-round closing message still posts here. Review turns now
run with **cwd = workspace root**, the prompt names the document by relative
path, and `@path/to/file.md` in discussion messages is documented to the
agent as "read this file". Rounds themselves remain per-document ("Start
round 1" on a fresh file is honest: that file's first round) — a
project-wide round is a future step that needs cross-file suggestion UX.

## 30. Suggestions render inline (Google Docs style); track-changes mode deferred

Pending suggestions now display in the document itself: original struck
through (red wash), replacement inserted after it (teal, underlined),
clickable through to the sidebar card where Accept/Reject lives. This is
display-only decoration — the file content is untouched until accept.

The other half of your ask — a **suggesting-mode toggle where your own edits
are captured as suggestions** (replacing the composer's Suggest tab, which
you rightly don't love) — is deferred as the next significant editor work.
Design sketch: a CM6 transaction filter that, when the toggle is on, lets
insertions through but marks them as suggestion-insert ranges, cancels
deletions and marks the range struck instead, then packages contiguous
marked regions into `author: 'user'` suggestions on submit. The tricky parts
are undo, edits inside your own pending insertions, and re-anchoring — it
deserves a fresh session, not the tail of this one. The composer Suggest tab
stays as a stopgap until then.

## 31. Claude Design refresh implemented as specced (2026-07-12)

The "One desk, one queue, one identity per thread" spec is implemented
nearly verbatim: discussion dock (collapsed preview line, expand-in-place,
composer always visible, queued-count chip, dashed queued cards with ✕),
pair model for linked selection (shared hue, 3px card spine, rest/hot/active
wash steps on both members, Esc/click-away unpins, 96px scroll landing),
slim suggestion cards (¶-locator from the nearest heading, ellipsized
context line, no diff block — the document is the diff), in-situ accept
pill on the inline suggestion, the status-chip grammar (neutral round chip,
warn "No repo · Initialize", agent/danger chips in a 32px status strip),
48px identity/actions toolbar, submit-popover manifest ("Goes with this
round" + "Send round N →" + the nothing-sends-live hint), glyph empty
states, welcome tweaks. Not implemented from the spec: accept/collapse
animations (160/240ms transitions — polish later) and per-project dock
persistence is localStorage keyed by workspace root.

## 32. @file and /skill completions in composers

All prose-to-Claude textareas (dock composer, comment composer, replies,
reject notes) are a shared MentionTextarea: `@` completes workspace file
paths, `/` at start of message/line completes project skill names
(`<root>/.claude/skills/`). These are prompt conventions, not protocol —
the turn prompt tells the agent @path means "read this file" and /name
means "invoke this skill".

## 33. Rounds stay — as metadata, not identity

Questioned 2026-07-12: is the round number worth tracking? Kept, three
reasons: it names the submit contract ("Send round 3 →" is a clearer promise
than "Submit"), it labels the checkpoint pairs in git history, and it powers
"new this round" marking in the agent prompt. But it's demoted visually to a
neutral chip per the design spec — blue was wrong, it's metadata, not
authorship. Not added: per-file "last reviewed" timestamps (derivable from
git and the discussion dates; add UI only if the need shows up in use).

## 34. Git usage, stated plainly + restore

How Margin uses git today: **automatic commits happen only around review
rounds** — one before the agent runs ("Review round N (file.md): submitted",
now with the filename since discussion went project-wide) and one after
("… agent review"), both scoped to the document + its sidecar. Manual saves
never commit; edits between rounds ride along in the next round's
"submitted" checkpoint. Everything else (other files, pushes) is the
author's own git.

New: **Restore** in the History popover — checkpoints the current state
("Checkpoint before restoring <hash>"), then checks out the doc + sidecar
from the chosen commit and reloads the session, so every restore is
reversible from the same menu.

## 35. File watching + conflict handling (closes §34's known gap)

Sessions watch the document's directory (directory, not file — editors save
via atomic rename, which kills single-file watchers) and the workspace's
`.margin/discussion.json`. External change with a clean editor → silent
reload, anchors re-resolve. With unsaved edits → a warn banner: "Reload
theirs" (discard local) or "Keep mine" (save immediately, asserting our
version). Our own saves are distinguished by content comparison, not
timing. Discussion changes from another window are adopted last-writer-wins
so multi-window use converges. Found and fixed along the way: reloading the
same path didn't remount the editor (it was keyed on file path only — now a
`loadedAt` nonce).

## 36. Agent notes over session resume (issue #2)

The restart problem is real — the agent's working context (conclusions,
conventions, reasoning that never landed in a document) evaporated between
rounds. Chosen fix: a persistent notes file, `.margin/agent-notes.md`,
written via a dedicated `update_notes` tool — **the single deliberate
exception to "the agent never writes files," scoped to exactly that path.**
Notes are fed into every round's prompt, committed with round checkpoints
(checkpoints now include `.margin/`), readable and editable by the author
(quiet "§ Agent notes" row at the bottom of the explorer), and they travel
through git — which SDK session-resume cannot do, being machine-local. That
last property decided it: Drew works across machines. If notes prove
insufficient for genuine conversational texture, per-project session resume
can layer on later as an opt-in; revisit after the dogfooding week.

## 37. Table formatter: no soft wrap + explicit pad-cells command (issue #5)

Tables never soft-wrap (`white-space: pre` on `.cm-table-line`; wide tables
scroll the editor horizontally) — a wrapped table row is unreadable and
uneditable, which Drew knows painfully from Obsidian Live Preview. Alignment
is the user's explicit act, not an on-save side effect: a ghost pill
("⌁ Format table") appears on the table's first line when the caret is
inside a table **and formatting would change something** — so it disappears
after formatting, doubling as done-feedback — plus a Format Table item in
the native context menu (renderer reports caret-in-table over a
fire-and-forget IPC channel). The transform (`src/shared/tables.ts`, pure
and script-testable) pads cells to column width, honors delimiter alignment
colons (center/right justify content), preserves `\|` escapes and indent,
and is idempotent. It dispatches per-line **minimal-span** changes through
the CM view so anchors inside the table survive the reflow. Cell width is
code points; CJK double-width rendering is accepted slop. No format-on-save,
ever — reformatting the user's text without being asked is how editors lose
trust. A modal grid editor remains a possible later layer (would warrant a
Claude Design round); this closes the day-to-day gap.

## 38. File proposals: staged content + one explicit accept (issue #1, part A)

The agent can now propose new files (`propose_file`: path + complete
content + note), but a proposal is a question, not an act — content is
staged at `.margin/proposed/<path>` with an index in
`.margin/proposals.json`, and nothing exists at the real path until the
author clicks **Accept file** (Margin creates intermediate folders; the
agent never touches the real tree). This is Drew's refined model from the
day-one discussion: atomic create-with-content, decided in ONE explicit
action — and deliberately *not* the implicit accept-by-commenting he first
floated, because a comment on a proposal should be conversation, not
consent. Pending proposals appear in the explorer under "proposed by
Claude" (teal italic, `+` prefix — visible but unmistakably not-yet-real);
clicking one opens a read-only preview with Accept/Reject and an optional
"why not" the agent reads next round. Reject keeps the record and drops
the staged content (round checkpoints already committed it, so git
retains what was proposed). Guards: workspace-relative paths only, no
`..`, no hidden segments, never an existing path — new files only.
Proposals ride the existing `.margin` checkpoint pathspec and feed the
next round's prompt (pending + rejected with comments).

## 39. New-project flow: conversation → card → one confirm (issue #1, part B)

The welcome screen gains "Start a new project with Claude": a centered
conversation (fresh agent session per message, transcript in the prompt —
same statelessness as review rounds) where the agent's only tool is
`propose_project`. Its output is a card — title, description, target path,
seed files — and, matching the proposal model in §38, the card is a
question: nothing exists until the author clicks Create project, at which
point the **app** makes the folder, writes the seed files, git-inits and
makes the first commit, and opens the main draft. The setup transcript
seeds `.margin/discussion.json`, so the first review round already has the
framing that produced the project. Projects land under a `projectsDir`
from `settings.json` in userData (default `~/Documents/Margin`; the file
is written with defaults on first read so the knob is discoverable — no
settings UI yet). The setup agent runs with no settingSources, no file
tools, and maxTurns 6: it's a scoped intake conversation, not a general
chat. A failed initial commit (e.g. no git identity) does not fail project
creation — parity with non-fatal round checkpoints. MARGIN_FAKE_AGENT
scripts a one-message propose so the whole surface tests without
credentials.

## 40. Google Docs sync: spec'd, not built (docs/specs/gdocs-sync.md)

Full spec in `docs/specs/gdocs-sync.md`; this entry records the
invariants so future sessions don't relitigate them. Sync is explicit,
never live. Imported collaborator threads are read-down with a local
"shadow discussion" (author + Claude) that is structurally unable to
sync; the only upstream write is an explicit Reply-on-Doc composer
sending exactly the author's typed text as a reply to an existing
thread — which is also the API-safe boundary, since creating new
anchored comments programmatically isn't supported. **The agent has no
code path to the Doc** (the GitHub-byline lesson as architecture, not
etiquette). Comment preservation on push uses the anchor-preserving
splice (insert strictly inside the anchored range, then delete flanks —
the range never hits zero width); tables morph in place when commented,
replace atomically when not. OAuth is drive.file only, embedded public
client with an org-overridable custom client (rclone/gcloud pattern, no
fork). Conversion core: TypeScript port of Drew's internal Python tool
(mdast replaces pandoc), its integration-test corpus ported first as
the spec.

## 41. Google Docs sync spec, rev 2 (reference-behavior review)

The internal tool's code stays internal; `dru89/doc-tools` publishes
what it learned (API lessons + a scenario catalog with stable IDs), and
the TS conversion library is a fresh implementation whose test suite is
that catalog — RT-1 (noop re-push emits zero writes) is the first thing
built and stays green forever. Spec changes from the review: push diffs
**live doc read-back vs. markdown** (self-healing; base snapshot is for
conflict detection only); every push batchUpdate sets
`writeControl.requiredRevisionId`; images move into v0 (temp-doc
staging under drive.file, explicit objectSize); markdown dialect is
pinned (smart punctuation off) rather than inherited from remark
defaults. Comment preservation ships at **block-level reference parity
first** (edits to a commented block orphan its comment — CP-8, stated
in the UI); the anchor-preserving splice from §40 is re-classified as
new engineering gated behind live boundary tests, upgrade ladder list
items → code blocks → tables. §40's invariants (shadow discussions
never sync, Reply-on-Doc only, no agent path to the Doc) are unchanged.

## 42. gdocs-sync is a standalone library; Margin is a consumer

Drew's bar for the sync engine: good enough to *replace* his internal
gpush/gfetch CLI tools, not just power Margin. So `packages/gdocs-sync`
is a standalone package — own package.json/tsconfig/vitest suite,
unscoped name, **zero imports from Margin, ever** — whose public API is
shaped so a CLI can wrap it one-to-one (push/fetch/comments/tabs/
images; token in, fidelity out). It lives in this repo for iteration
speed and extracts to its own repo when stable. Tests are named by
doc-tools scenario ID; the README's coverage checklist is the
resumption point for any session continuing the work. Rule for future
sessions: if a change would make the library know about Margin types,
review sidecars, or Electron, it belongs in Margin's integration layer
instead.

## 43. Conventions chosen for gdocs-sync (Drew to course-correct)

Drew delegated convention decisions for the night (2026-07-16), keeping
two explicitly: the −1 heading shift (`#` → TITLE — implemented,
RT-1-pinned) and subtitle rendering into the doc. Decisions made:

- **Frontmatter keys stay** (`title`/`subtitle`/`author`/`author-email`/
  `date`/`url` are read — the interop contract). Subtitle will render
  as SUBTITLE and round-trip back to frontmatter, not `##` (the
  reference asymmetry we were told not to copy). Meta-block rendering
  (UCHIP) is still unbuilt.
- **The library never writes frontmatter by default.** `url:`
  write-back is a CLI-layer option; Margin's link store is
  `.margin/gdocs.json` (per spec). Rationale: the library should not
  have opinions about the user's file beyond what it was asked to
  convert.
- **gpush comment markers**: stripped on push (implemented, UMISC-1);
  never generated by Margin (comments live in the sidecar); fetch-side
  comment-section rendering will be an opt-in CLI flag, not core.
- **Checkboxes** round-trip in markdown (serializer emits `[x]`/`[ ]`);
  the doc-side write representation is undecided (BULLET_CHECKBOX
  preset planned; asked whether the reference used it or the
  strikethrough convention).
- **Column widths**: provisional algorithm in `widths.ts` (displayWidth
  × 6.5pt + padding, min 36pt/max 300pt, single-glyph columns narrow
  per SI-4, proportional page-fit at 468pt), UWIDTH-* scenarios are
  Margin-added. Wholesale replacement expected when the reference
  algorithm arrives (asked in margin#10).

Architecture added the same night: `serialize.ts` (blocks → markdown;
contract = re-parse is identity-equal — the fetch path's half of RT-1),
`tabs.ts` (UTAB-1..9 planner), the split live test tier
(`vitest.live.config.ts`, harness with skip-without-creds + scratch-doc
cleanup). Live probe result worth remembering: **programmatic comments
are unanchored** (comments.create with quotedFileContent returns no
anchor), so CP anchored-survival tests are blocked on the reference
harness technique — the pinnable subset (comments persist across
region rebuilds, CP-5 edit-lands, edit→noop stability) is live and
green.

## 44. Reference answers integrated: widths, styles, checkboxes

The doc-tools answers (conventions.md @ ad145b3) landed and replaced
the provisional work. **Column widths** now implement the reference
algorithm exactly: 80th-percentile typical (never below header),
one-line fit at typical×6.2+14 up to 150pt then the 26·√typical−20
wrap tier, a word floor (longest token capped at 20 glyphs; hyphens
don't split; header unbroken), clamp [26,350], pooling keyed on
(position, full leading-header prefix), water-fill page fit that pins
26pt floors and never stretches fitting tables, centering when ≤48pt
and all body cells ≤1 glyph. Pooling context is the whole document
(widths planned once from all md tables, regions get theirs by block
reference). **Styles** come from reference.docx (parsed locally from
doc-tools): Roboto 11 body, Lato title/subtitle/headings with the
extracted sizes/spacing/colors, Roboto Mono 11 #188038 code, 1.8pt
compact list spacing — layered explicitly per lesson 4; the builder's
base reset now sets the reference body look rather than clearing to
Google defaults. **Checkboxes** use conventions option (c):
BULLET_CHECKBOX preset + explicit strikethrough on checked items —
real checkboxes, and [x] state round-trips through the read heuristic
(strike is stripped on read; it encodes state, not formatting). Chosen
over (a) because silently degrading the author's [x] to [ ] on every
pull is worse for a review tool than the struck-text look; matches how
UI-checked items read back anyway. Checkbox read detection was probed
live: glyphType GLYPH_TYPE_UNSPECIFIED with no glyphSymbol. The CP
catalog amendment (thread-survival vs anchor-state split) matches what
the live tier already pins; anchor-state tests still need a UI-created
durable fixture doc.

## 45. gdocs-sync packaging: real build, standalone config path, user docs

The package now compiles to `dist/` via `tsc -p tsconfig.build.json`
with `rewriteRelativeImportExtensions` (the `.ts`-extension internal
imports become `.js` in output — no bundler needed, source stays
node-type-strippable for dev). `bin.gdocs` points at `dist/cli.js`
(shebang on the source survives compilation); `main`/`types`/`exports`
point at dist; `files: ["dist"]`; `prepublishOnly` runs typecheck +
offline tests + build. **`private: true` stays until Drew decides to
publish** — likely under a scoped name, which is his call.

Config moved to `~/.config/gdocs-sync/` with `~/.config/margin/` as a
read fallback (first candidate directory containing `google-oauth.json`
wins; new tokens are written beside whichever client was found). Drew's
existing margin-path setup keeps working untouched; new users never see
a Margin-branded path for a standalone tool.

`auth.ts` is now re-exported from the package index — library consumers
(Margin included) need `getAccessToken`/`authorize` without deep
imports. Its `import.meta.url` CLI guard is inert on import.

README.md rewrote as user docs (install, bring-your-own Desktop OAuth
client walkthrough, CLI + library usage); the scenario-coverage ledger
moved to `docs/COVERAGE.md`. A package-level MIT LICENSE was added
because npm requires one — the repo itself has no LICENSE file, so the
choice needs Drew's confirmation before any publish.

## 46. Settings screen + Google auth: bundle the library, ship a default-client slot

First Margin↔gdocs-sync integration (Settings only; no push/pull yet).
Choices:

**The library is bundled into the main bundle from source** via a vite
alias (`'gdocs-sync'` → `packages/gdocs-sync/src/index.ts`) plus a
matching `paths` entry in tsconfig.node.json (with
`allowImportingTsExtensions` for its `.ts`-extension imports). No npm
workspace, no `file:` dependency, no electron-builder changes — the
package stays a normal externalized-world citizen while its code ships
inside `out/main/index.js` like nanoid does. The standalone rule (§42)
is untouched: the dependency direction is Margin → library only, and
`src/main/gdocs.ts` is the integration layer. Rollup tree-shakes to the
auth surface for now; sync entry points ride along free when needed.

**Default OAuth client is a paste-slot, not a committed secret.**
`src/main/defaultOAuthClient.ts` exports `DEFAULT_OAUTH_CLIENT` (null
today) which is fed to the library's new `setFallbackClient()`. Drew
decided the app default should be his client, but this repo is public —
committing the client id/secret is his paste, not the agent's
(installed-app secrets are non-confidential per Google's model and
rclone ships one, but shared quota + a public credential is an owner's
call). Until pasted: users with a config file work; others must import
a client in Settings before Connect enables.

**Library auth grew an app-facing surface** (still CLI-first, still
standalone): dynamic config-dir resolution (`GDOCS_SYNC_CONFIG_DIR` env
override → `~/.config/gdocs-sync/` → legacy `~/.config/margin/`, chosen
per call, token written beside the client that was found), `authStatus`,
`saveClientConfig` (validate-then-write 0600), `signOut`, and
`authorize(scopes, { onUrl, signal })` — Margin opens the consent URL
via `shell.openExternal` and Cancel aborts the loopback server. The env
override made UAUTH-4 testable offline: the full loopback+PKCE flow now
runs against a fake token endpoint in `test/auth.test.ts` (state
mismatch rejects before code exchange; abort rejects cleanly).

**Menu placement:** macOS gets Settings… in the app menu below About;
Windows/Linux get it in File above Quit; both on CmdOrCtrl+, . The
renderer also handles the chord directly as an open-only fallback
(idempotent, so a menu-consumed accelerator can't double-toggle), which
is also what makes the overlay drivable over CDP.

## 47. Default OAuth client: build-time env injection, not a committed paste

GitHub push protection rejected the commit carrying the pasted client
(§46's paste-slot plan), and Drew chose the clean-repo route over
allowlisting: the credential now enters at build time via
`MARGIN_GOOGLE_OAUTH_CLIENT_ID` / `MARGIN_GOOGLE_OAUTH_CLIENT_SECRET` —
read from an untracked `.env` locally and from same-named repo secrets
in the release workflow (both build steps), injected through vite
`define` into `defaultOAuthClient.ts`. Empty/missing values compile to
a null default, so forks and secretless CI build fine; Settings then
requires an imported client. The point is scraper resistance, not
secrecy — the credential still ships in every binary, extractable by
anyone who downloads the app. The prod client was verified live before
this rework: consent → PKCE exchange → drive.file-only grant → doc
created and deleted through the library.

## 48. Scopes ride the client JSON; the package is npm-ready as @dru89/gdocs-sync

Issue #48 implemented Drew's shape: a top-level `"scopes"` array in the
OAuth client JSON becomes the default for `gdocs auth` (and Margin's
Connect), so an org-internal client approved for `/auth/drive` grants
full-drive fetch by copy-paste alone — no flags to teach. `gdocs auth
--scope drive|drive.file|<url>` overrides per-run. Scope satisfaction
is now superset-aware (`drive` covers a `drive.file` requirement) —
previously literal string matching meant a drive-scoped token read as
signed-out everywhere. The public app default stays drive.file (drive
is a restricted scope; verification + admin blocks — see #46/#48).

npm prep (issue #44): renamed to **@dru89/gdocs-sync** at 0.1.0,
`private` removed, `publishConfig.access: public` (scoped packages
default restricted), `repository.directory` set. Margin's alias/import
specifier updated to match the published name. Dry-run tarball: 41
files, dist+README+LICENSE only, no config/env leakage. Actual publish
is Drew's (`npm login` + `npm publish` from the package dir;
prepublishOnly gates on typecheck + offline tests + build).

## 49. The npm artifact ships no OAuth client (app does, CLI does not)

Considered embedding the shared client into the published package at
prepublish time (mirroring the app's build-time injection) and decided
against it: npm tarballs are the most aggressively crawled artifact
channel, and an automated leak report to Google could get the secret
flagged or reset — which would brick Connect in every shipped copy of
the *app*, not just the CLI. The blast radius asymmetry decides it.
CLI users skew technical and get a client via the shared-JSON paste
path (documented in the internal runbook gist) or bring their own;
the README states the split explicitly. Revisit only if a
non-technical CLI audience materializes (rclone-style obfuscated
embedding is the known escape hatch).

## 50. Parity pick-off: --share and pageless (issues #53/#54)

Pageless is settable after all: `documentStyle.documentFormat.
documentMode: PAGELESS` exists in the current API discovery document
(checked directly rather than trusting memory — long-standing "the API
can't do pageless" lore is stale). Created docs and pushTabs-created
tabs default to pageless (reference behavior); updates never touch the
mode — a user's deliberate flip must survive pushes. RT-1's corpus doc
is now pageless, and the noop re-push still plans zero writes.

Sharing deviates from the reference's `--share [domain]` optional-value
flag: a value-taking `--share-domain` plus boolean `--share` avoids the
domain-vs-filename ambiguity in argument parsing (domains and files
both contain dots). The default domain rides a top-level
`"share-domain"` key in the client config JSON, same paste-once pattern
as `"scopes"` (§48). Role names are user-facing (viewer/commenter/
editor) and map to Drive's reader/commenter/writer. Live-verified:
permission lands with correct role + allowFileDiscovery; probe doc
deleted.

## 51. Margin link + push v0: file↔Doc links, conflict-ask, push-created only

First in-app sync surface (spec §Product model). Choices within it:

**`.margin/gdocs.json`** follows the spec's shape with one deviation:
`baseRef` is a sha256 content hash, not a git blob — identical
detection power, and it works in workspaces without a repo (the git
checkpoint calls remain conditional on `inRepo` for the same reason).

**Linking is push-created only.** "Share to Google Docs" creates the
Doc from the saved file (title = frontmatter/# lift, pageless, images
staged). No link-by-URL in the app: under drive.file it only works for
docs this client already touched, which in practice means docs the app
created — the honest v0 is create-only, with the Picker (#46) as the
future path to existing docs. (The CLI keeps --doc URL targeting; its
users hold full-drive tokens more often.)

**The conflict ask fires whenever the Doc's revision moved since last
sync**, not only when both sides changed: push forces the Doc to match
local markdown, so a collaborator's text edit would be reverted even if
the local file is untouched — that always deserves a confirm. The
banner says what will happen; "Push anyway" re-invokes with force.
Pending-suggestion refusals surface the library's message plus an
"open in Docs" pointer.

**Push reads the saved file, not renderer state**: the chip's actions
save first, then main reads from disk — one content authority, no new
writer (the review-state ownership rule extends unchanged). Actions
disable while an agent round runs.

Verified in-app against the real API: share created+linked+
checkpointed; incremental push reported "1 section updated"; a
simulated collaborator edit (direct batchUpdate) tripped the conflict
banner; force push succeeded; link state survives app restarts.

## 52. Pull v0: through the external-change path, symmetric conflict ask

Pull fetches the Doc as markdown (frontmatter preserved from the local
file) and writes the file on disk; the session's existing watcher does
the rest — a clean editor reloads silently, exactly the spec's "write
through Margin's existing external-change path". The chip's Pull
action saves first, so editor state becomes the file and any unsaved
edits correctly count as local movement.

The conflict rule mirrors §51's push side: pull reverts local edits,
so any local change since last sync (contentRef vs baseRef) asks
before proceeding — with the note that a git checkpoint precedes the
overwrite, so History can restore. The push-conflict banner gained a
"Pull first" action; in the both-changed case that lands on the pull
ask next, which is honest (their edits or yours — something gets
overwritten, and the checkpoints keep both recoverable).

"Already up to date" still refreshes revisionId/baseRef/lastSyncAt —
a noop pull re-bases conflict detection, so a doc-side styling change
that fetches identically stops re-triggering the push ask.

Comments import is deliberately absent (needs the typed comments
module, #25); v0 pull is content only.

Verified in-app against the real API: collaborator batchUpdate →
clean pull applied + editor reloaded silently; both-sides-changed →
pull ask → forced pull won with before/after checkpoints in git log;
scratch Doc deleted after.

## 53. Comments module: read + reply + resolve only, marker-exact emission

`src/comments.ts` (#25) deliberately offers **no comment creation**:
positioned comments are unsupported (anchor format opaque — lesson 6,
issue #37), and unanchored creations would float uselessly; the safe
upstream writes are reply and resolve-via-reply, exactly the spec's
Reply-on-Doc boundary. Records carry `quotedText` prominently (it is
what Margin's re-anchoring consumes) plus `anchored` as presence-only
(orphaned and healthy are indistinguishable, #38). A 403/404 from the
comments endpoint returns null — "unavailable" must not read as
"none".

The fetch surface (#52) emits the `## Comments` section wrapped in the
exact `gpush:comments-*` markers the push side already strips
(UMISC-1), pinned by an offline round-trip test: fetch-append → push
strips to byte-identical input. The section's *content* format is ours
(author — quote — status, replies as nested blockquote lines); only
the markers are interop contract. `gdocs fetch` appends by default
(`--no-comments` opts out; unavailable degrades to no section);
`gdocs comments <url>` works on any Drive file id and prints or writes
the bare list.

Verified live: full fetch→reply→resolve loop on a scratch doc, and the
durable fixture's hand-anchored threads parse (BULLSEYE's UI-made
reply included). 156 offline tests; RT-1 green.

## 54. Sidebar comments import: provenance on threads, renderer-owned writes

Imported Doc threads are ordinary `CommentThread`s with three optional
fields (`provenance: 'imported'`, `driveCommentId`, `collaborator`)
rather than a parallel type — they ride the existing anchor remapping,
archive, and agent-round plumbing for free, and Claude sees them in
review context automatically (spec §Agent integration) with the
collaborator's name attached.

**Merge happens inside pull only**, via `session.mutateReview` — the
same external-change moment that rewrites the file, so the single-
writer rule holds (the renderer saved just before, reloads just
after). Append-only by Drive id: new threads anchor by `quotedText`
against the fresh markdown (`resolveQuote` → `makeAnchor`; misses
import as orphaned); known threads only gain unseen Drive replies
(`driveReplyId` is the merge key); a Doc-side resolve closes a locally
open imported thread; local shadow replies are never touched and never
sync. `fetchComments` returning null (unavailable) changes nothing.

**Upstream writes stay renderer-owned:** Reply-on-Doc and
resolve-on-Doc IPC handlers only make the Drive call and return the
result — the renderer records the sent reply through its normal
`updateReview` path (`addDocReply`), so main never becomes a second
review writer outside pull. Reply on Doc is a separate button on the
same composer (spec: sends exactly the typed text, under the user's
account); the card notes that plain replies stay in Margin. Resolving
an imported thread offers "Margin only" or "here and on the Doc"
(resolve-via-reply), defaulting to an explicit choice rather than a
setting.

Verified in-app against the real API: a Doc comment with a reply
imported on pull, anchored to the right sentence (live editor
highlight), collaborator chip + Docs badge rendered; Reply on Doc
landed on the Drive thread; resolve-with-sync marked it resolved
there. Scratch Doc deleted.

## 55. Quote mapper (#28): mdast-position segment map, ground-truth-driven

`src/anchormap.ts` renders the document the way Docs sees it — block
texts joined by '\n' (one join rule for paragraphs, list items, and
callout body lines; probes A7/A10/A13 agree), syntax markers absent —
while recording per-segment source offsets from mdast positions.
Quote resolution searches the rendered stream and maps back; a
normalization variant (curly→straight quotes, EN dash→`--` — A6's
finding; the dash is EN, not em) is tried when the literal form
misses. Soft-wrapped text inside `> `-prefixed blocks maps per line
(value ≠ source slice there). Ranges may legitimately begin or end
inside styling markers when the selection did (A2/A10) — those are
valid source characters and Margin anchors them fine.

Deliberate non-goals, documented rather than half-built: first
occurrence wins (Drive supplies no context or position — the fixture
itself demonstrated the collision when A9's quote matched my own
instruction text); title/chips/image-captions/cross-cell selections
orphan gracefully.

Margin's import tries source-literal `resolveQuote` first (exact,
cheap, and correct for plain-text quotes), the mapper second. All 15
fixture probes resolve offline against the harvested ground truth;
e2e in the app, a comment quoting across a bold span — previously an
orphan — anchored to the source range including the `**` markers.

## 56. Callouts without emoji; the blank-line-before-tables saga (#63)

Emoji read as tacky on professional docs (beta feedback). New chrome:
tint background + 3pt accent left border + bold accent-colored title,
default title = capitalized type name. The type signal on read moves
from emoji-prefix to **exact tint-background match** — machine-
readable, and stricter than the emoji heuristic (a user's own 1×1
table starting with ⚠️ can no longer false-positive into a callout).
Considered and rejected: inline icon images (staging machinery on
every push, fixed-pixel icons against resizable text, asset hosting).
**No reader migration** for old emoji docs, per Drew: their tint still
detects the callout; the emoji just rides along as literal title text.

The #63 fixes surfaced a real API constraint: `insertTable` always
inserts a newline first, and the API **refuses to delete** that
newline afterward (Invalid deletion range — probed). So the blank
line above tables is avoided at insert time: when the preceding block
is a plain paragraph this call just wrote, the table is inserted AT
that paragraph's trailing newline — the auto-newline becomes the
terminator, the old newline becomes the mandatory post-table
paragraph. Plain paragraphs only: an absorbed quote/heading/list
newline carries its style into the separator and reads back as a
phantom empty block (caught by RT-1 — exactly what the canary is
for). Table-to-table separators are structurally required by Docs;
those shrink to 6pt/zero-spacing instead, which the reader ignores
(empty paragraphs drop). Callout boxes lose their trailing blank via
omitTrailingNewline into the cell's own final paragraph. Table cell
padding bumped 2/5.75 → 4/7.5pt (deliberate deviation from the
reference extraction; Docs renders the original cramped). The bump
exposed a width-algorithm calibration drift: PADDING_PT was a
hardcoded 14 tuned to the old padding, so tight columns lost text
room and bold headers wrapped mid-word ("Component"). PADDING_PT is
now derived from TABLE_STYLE (left+right+3 slack) and the header's
unbreakable floor gets a 1.08 bold-width allowance — headers render
bold and the flat CHAR_PT average under-measured them all along. Cell
paragraph spacing bookends (Drew's hand-tuned values): 4pt above the
first paragraph, 4pt below the last, middle paragraphs keep the body
default 10pt gaps — replaces the bottom-heavy look from the trailing
paragraph's default after-spacing.

## 57. CLI entry guard uses realpath; real --help handling (#72)

The `gdocs` CLI returned nothing for every command when installed
globally — `npm i -g` links the bin as a symlink, and the entry guard
compared `import.meta.url` (which ESM resolves through the symlink to
the real file) against `pathToFileURL(process.argv[1])` (which keeps
the symlink path). They never matched, so `main()` never ran; exit 0,
no output, including `gdocs fetch <url>`. It only worked in dev because
`node src/cli.ts` invokes the real path directly. Fix: realpath
`process.argv[1]` before comparing (`invokedDirectly()`), with a
try/catch fallback to the raw path so a broken/missing entry can't throw.

While here, added real help: `--help`/`-h`/`help [command]` and
per-command `<cmd> --help`, all exit 0; the per-command check is
intercepted before the command body so `gdocs auth --help` prints help
instead of launching an OAuth flow. Unknown commands now print usage to
stderr and exit 1 (was stdout). USAGE/HELP are the single source of
truth for the text.

## 58. Agent skill ships in the package (skills/gdocs/)

The agent-facing SKILL.md for the `gdocs` CLI lives at
`packages/gdocs-sync/skills/gdocs/`, not in a separate skills repo —
`npx skills add` discovers a SKILL.md anywhere in a repo, and keeping
the skill next to the CLI means it versions with the flag surface it
documents (the reference tools' skills drifted from their CLIs more
than once). The skill documents the pending-suggestions push refusal
as an expected, recoverable state with explicit next steps, so agents
treat the guardrail as workflow rather than a tool failure.

## 59. Model catalog comes from the user's CLI, not from us (#93/#86)

`query(...).supportedModels()` returns the live `ModelInfo[]` the spawned
Claude Code CLI reports: `value` (pass back verbatim), `resolvedModel`
(the versioned id an alias resolves to), `displayName`, `description`,
`supportsEffort` + `supportedEffortLevels`, `supportsAdaptiveThinking`,
`supportsFastMode`, `supportsAutoMode`.

**The SDK vendors its own Claude Code binary, and that pins the model
catalog.** `@anthropic-ai/claude-agent-sdk` ships a per-platform CLI
inside a compressed Bun filesystem blob (`manifest.json` names the
version, `extractFromBunfs.js` unpacks it); there is no `cli.js`, which
is what made this hard to see. The SDK's patch number tracks the CLI
it carries: 0.3.206 → CLI 2.1.206. **The system `claude` on PATH is
never consulted** unless `pathToClaudeCodeExecutable` is set.

So the catalog moves when — and only when — the SDK dependency is
bumped. Drew's call (2026-07-25): **always use the vendored binary**,
never `pathToClaudeCodeExecutable`. Reproducibility beats freshness;
a per-machine CLI version we never tested is the worse failure mode,
and a dependency bump per model generation is an acceptable cadence.
**Add the SDK bump to the release checklist.**

Demonstrated end to end that day: SDK 0.3.206 (vendored CLI 2.1.206,
built 2026-07-09) reported `opus → claude-opus-4-8` while Drew's own
CLI 2.1.219 showed Opus 5 in `/model`. Bumping to 0.3.220 (vendored
CLI 2.1.220) flipped it to `opus → claude-opus-5` with no other
change. Ruled out along the way, each by direct test: nested-session
env vars, `ANTHROPIC_BASE_URL`, an on-disk catalog cache, and account
entitlement (the last disproved when Drew ran the probe himself and
still saw 4.8 — his Fable row carried the account-specific `Requires
usage credits` suffix, so identity matched and only the binary
differed).

Consequences for the picker: it must be **per-model data-driven**
(Haiku reports no effort levels and no adaptive thinking, so a global
five-level control is wrong); `value` is not always a clean alias
(`claude-fable-5[1m]`), so pass it through and display
`displayName`/`resolvedModel` rather than parsing it; and #86 (thinking
levels) is the same feature as #93, not a follow-on.

The catalog's `default` row is the **recommended** default (Sonnet),
not the user's configured default — those are different concepts.
Margin's existing empty-string option already passes no model and thus
defers to `~/.claude/settings.json`; keep that behavior and label it
for what it is.

## 60. Reference typography, not Google Docs cosplay (#83); reference.docx is not the style source (#57)

Drew's framing, adopted: Margin should match the **reference details** —
fonts, sizes, line spacing — in the editor and preview, and explicitly
should *not* try to look like Google Docs. Docs is one output target,
not the source of truth. Evidence it isn't: Margin's first real
document (Drew's 2026 self-review) was written in Margin and pasted
into a Workday rich-text form, never becoming a Doc.

Two consequences. **#83** builds a `resolveDocStyle() → CSS custom
properties` seam that editor and preview both consume; the Docs look is
one theme over that seam, never hardwired. **#57 is re-scoped**: a
runtime `.docx` importer is *not* the mechanism Drew wants. He wants a
customization surface — likely settings-screen-driven — with the design
still open. Do not build the docx importer; treat `styles.ts` as the
current resolved config and put the seam in front of it.

Non-goals reconfirmed with a shared reason (round-trip integrity):
smart quotes / `--`→en-dash substitution, and kramdown attribute lists
(`{: .post}`). Both would make fetch return text the author never
wrote, producing a permanent diff on every later push.

Copy-as-rich-text is **not** needed for the Workday case — copying out
of Preview already pastes as rich text. Building an explicit affordance
is wanted eventually but low priority.

## 61. Model preference cascade: app default → project → round (#93/#86/#73)

Drew's model, adopted: **Settings holds the app default**; a project
inherits it and may override; the override is **sticky** and lives in
`<workspaceRoot>/.margin/project.json`, so it travels with the folder
instead of sitting in one machine's `localStorage` (which is where it
used to live, keyed by workspace root — migrated once on first load,
then the key is deleted).

Three points his sketch didn't cover, decided here:
- **Projects not created through New Project** (any folder opened
  directly) have no `project.json` and fall back to the app default —
  same rule, no special case.
- **Effort rides the cascade with the model**, at every level. It is
  cleared when the selected model has no effort control (Haiku
  reports none) so a stale level can't leak onto a model that would
  reject it.
- **No session-only choice.** Claude Code's own picker offers "set as
  default" vs "this session only"; Margin's is always sticky, per
  Drew's wording. Add the transient option only if the absence is felt.

**Only one "default" is ever visible in a given list.** The catalog's
own `Default (recommended)` row appears in Settings and nowhere else;
every other surface offers only `Use my default`, which resolves
through Settings. Showing both — as the first build did — asks the
user to distinguish two options that differ only when Settings is
unset, and the difference is invisible from the list. Drew's reasoning:
anyone with an opinion about the recommended model can select it in
Settings, and anyone overriding at both levels is a power user who
doesn't need the recommendation surfaced again. Don't "restore" the
Default row to the project-level pickers.

One `ModelPicker` component serves all three surfaces so they cannot
drift, and it is driven entirely by `supportedModels()` — the option
list, the version strings, and which models even show an effort
control. Rows display the family name, the description (which leads
with the version, "Opus 5 · …"), and `resolvedModel` in monospace,
because the audience knows the difference between Opus 4.8 and Opus 5.

## Verification status (honest accounting)

Updated 2026-07-10, all verified by driving the built app over CDP:

- Editing: open/edit/save, autosave, comment compose → highlight → sidecar
  persistence, anchor mapping + re-anchoring (unit-tested), preview toggle
  with anchor highlighting, both Catppuccin themes.
- **Full live agent round** (after `/login` + SDK upgrade to 0.3.x): submit →
  git checkpoint → agent reads doc + review state → replies to the open
  thread → files a suggestion → adds a comment → summary → checkpoint →
  unlock. Accepting the suggestion replaced the text, autosaved, and kept
  the other anchors intact. Note: SDK 0.1.x fails mid-round with
  `tool_use ids must be unique` API 400s — stay on ≥0.3.
- Workspace explorer: root detection, nested grouping, modified dots
  (`git status -uall`), open-item badges, in-window switching, dedupe to
  other windows.
- History popover, model picker plumbing (picker UI verified; a non-default
  model round hasn't been exercised — it's a one-string pass-through).
- Fake agent mode exists but hasn't been exercised end-to-end in the UI
  (same code path as the real round minus the SDK; low risk).

## 62. Window reuse is decided by what the window holds (#119, #82)

Opening a document reuses the acting window only when that window holds
nothing the user would lose, and otherwise opens a new one. Three
states, per Drew:

| the window holds | opening a file/folder |
| --- | --- |
| the Welcome screen | replaces it |
| a new-project conversation | new window |
| an open document | new window |

Welcome is where you land, so replacing it is what the user expects and
spawning a second window strands an empty one. The other two are
places you navigated to, and both hold state.

Two things this depends on, both easy to break:

- **The rule is enforced in `openFile()`, but only reaches the cases
  whose callers pass `preferWindow`.** The reuse condition was already
  correct when #119 was filed; the bug was that the Welcome recents
  list, drag-drop (both via `IPC.openPath`) and File ▸ Open Recent
  called `openFile()` without a window, so every one of them took the
  new-window branch. A new call site that forgets the argument silently
  reintroduces the bug.
- **The setup screen refuses reuse whenever it is open**, not only once
  something has been typed. It's a destination, not a landing screen.
  That makes `createProject` a special case: it consumes the
  conversation into a real project, so it clears the flag before
  calling `openFile()`. Without that clear, creating a project opened
  the new document in a *second* window and left the setup screen
  behind in the first — which is what it did before this change.

## 63. The project root is keyed off `.margin/`, not `.git/` (#123, #124)

`findWorkspaceRoot()` resolves in this order, and where both apply the
**deeper** wins:

1. nearest ancestor holding a `.margin/`
2. the git toplevel
3. the file's own directory

Drew's reasoning: `.margin/` is a directory we control and git is not.
It also gives the user the only deliberate way to declare a project
boundary — nested markers mean nested projects, nearest wins — which is
the answer to "is `parent/` or `parent/child/` the project?" It is a
declaration, not an ambiguity.

The migration is a no-op: `.margin/` is written *at* whatever root (2)
or (3) produced, so every existing project already carries the marker
exactly where rule (1) looks.

Two guards, both there because `.margin/` is created automatically
rather than by the user, so stray markers are expected:

- **Deeper wins over the marker.** Open a loose `~/Writing/notes.md`
  once and `~/Writing/.margin/` exists; without this every git repo
  underneath would resolve to the whole of `~/Writing`.
- **The walk skips the home directory itself.** Same failure one level
  up: `~/.margin/` would make every file anywhere under home one
  project. A file sitting directly in home still resolves to home via
  rule (3).

This also fixes #123 for established projects: a nested file walks up,
finds the marker, and keeps the project instead of narrowing to its own
subfolder. It does not fix the case where no marker exists yet — both
siblings still fall to rule (3) — which is what the sticky-root half of
#123 is for.

## 64. Anchors must earn their position; sidecars survive a rename (#125, #126)

Two durability fixes to the review layer, both about the same instinct:
prefer an honest "I lost it" to a confident wrong answer.

**Anchor recovery no longer takes cheap early-outs.** Anchors are
offsets + quote + 32 chars of context either side. Inside the editor
they are remapped through CodeMirror's `ChangeDesc`, which is exact.
On load, offsets are stale and `reanchor()` re-resolves. Two shortcuts
there were wrong:

- The fast path accepted the stored offsets whenever they still held
  the quote. Insert the same words immediately before an anchor and
  those offsets sit on the *new* copy — identical text, so the comment
  silently adopted whatever the author had just typed. It now requires
  the context to match exactly as well; anything less falls through to
  scoring, which picks the real occurrence on context.
- A lone occurrence was accepted for being the only candidate. Delete
  the anchored text while the same words survive elsewhere and the
  comment migrated to a sentence it was never about. Occurrences are
  now scored whether there is one or many, and anything reproducing
  less than `MIN_CONTEXT_RATIO` (20%) of its stored context orphans
  instead.

The ratio is deliberately low. An anchor disturbed by ordinary editing
still scores well, because only one side of it moves — verified against
a word changed earlier in the sentence, the next sentence rewritten, a
paragraph inserted above, and list markers added. What scores near zero
is a *different* occurrence of the same words: it matches the space
before and the punctuation after, and nothing else.

**A rename outside Margin no longer drops the review.** The sidecar is
keyed by path, so `draft.md` -> `final.md` stranded
`draft.md.review.json` with nothing to load it — and the explorer
filters `.review.json` out, so the work looked deleted rather than
misplaced. On a miss, a sidecar whose own document is gone is a
candidate, and it is adopted only when there is exactly one and its
anchors still resolve against this file. That check is the whole
safeguard: a rename preserves the text, so the quotes land; an
unrelated new document sitting beside someone else's leftovers resolves
nothing and adopts nothing.

Adoption renames the sidecar rather than copying it — nothing is
duplicated, nothing is deleted, and the leftover cannot be adopted
twice.

Deliberately *not* an id in frontmatter. It is the only thing that
survives an arbitrary rename-and-move while the app is closed, but it
writes into the author's document, which is the same objection that
ruled out smart quotes and attribute lists (§60), and it duplicates on
copy so two files would claim one review.

## 65. Tests assert decisions, and bug fixes carry one (#131)

Two rules, adopted after noticing that #125 and #126 — both silent
data-corruption bugs — shipped with their reproductions written and then
deleted.

**A bug fix in shared or main logic ships with a case that fails without
the fix.** The cost is near zero because debugging already produced the
reproduction; the only work is committing it rather than throwing it
away. Proof that this is worth it: the anchor suite written afterwards
fails seven cases against the pre-#127 code, including one where a
comment silently relocated onto a different sentence. That net existed
during the debugging and was discarded.

**Every case must be traceable to a decision, a spec rule, or a filed
bug.** This is what keeps the suite from becoming the thing that breaks
on every change. A case that can be named — "an anchor whose context is
destroyed orphans rather than migrating" — survives refactoring, because
it asserts a rule the code is *for*. A case that cannot be named is
asserting how the code currently happens to work, and will fail the next
time that changes for a good reason.

The practical test when writing one: if this fails in six months, will
the reader be able to tell whether it is a bug or a deliberate change?
If not, the case is wrong.

Consequences, both deliberate:

- Coverage will be uneven and should be. High in `src/shared/`, where
  the rules live and where a defect is invisible to the author. Low in
  presentation, where the CDP screenshots are the honest check and a
  test would assert markup that is expected to churn.
- No coverage target. A percentage would reward exactly the tests this
  entry exists to prevent.

## 66. One composer; drafts are editable until they are sent (#121, #89)

Two rules that turn out to be the same rule: **something the author has
not sent yet belongs to the author, and nothing may change it but them.**

**The composer keeps its anchor once it holds work.** Selecting other text
and asking for a comment used to move the draft onto the new selection,
producing a comment attached to words it was never written about, with
nothing on screen saying so. Clearing the box instead would discard typed
work on a misclick, which is worse — a click that appears not to land is
recoverable, a paragraph that vanishes is not. So an empty composer
re-targets freely (the ordinary case of grabbing the wrong words), and one
holding work keeps its anchor, takes focus, and pulses.

"Holding work" is whitespace-insensitive, and in suggest mode an edited
replacement counts on its own — there, the replacement *is* the work, and
requiring a rationale before protecting it would throw away the edit.

A refusal is a jump like any other, so it behaves like one: the passage
comes back to the center of the editor, the composer to the center of the
sidebar, both eased rather than snapped, and both pulsed. The draft can
be a long way off-screen at the moment it is protected, and a protection
the author cannot find reads as nothing happening. The editor is scrolled
without being focused (`centerOnPos`, not `revealRange`) — focus belongs
to the draft, which is the whole point of the refusal.

Moving focus to the draft is also what made the sidebar half of that snap
while the editor half glided: `focus()` on an off-screen element scrolls
its container instantly, overwriting the smooth scroll on its first
frame. `preventScroll: true` fixes it. Worth remembering generally — the
animation reads as correctly written and is simply outvoted.

Not a second composer. Committing already stages a comment without sending
it, so several drafts before a round already work; a second buffer would
add a state to manage without adding capability.

**The composer's anchor is now remapped through every document change**,
like a review anchor. It was previously safe not to: any new selection
re-targeted the composer, so it rarely outlived an edit. It now stays put
by design, so an unmapped offset would re-point the draft at whatever slid
into its place — the failure this entry starts by removing, arriving by a
second route. If the quoted text is deleted outright the draft survives
and commits as orphaned: "text gone" is true, and claiming the neighbours
is not.

**Anything still in Draft state can be rewritten or taken back** — a
comment, a reply, a suggestion, a queued discussion message. The
asymmetry where a queued message could be deleted but not edited, and an
inline comment neither, had no justification behind it.

Three conditions, all necessary, and each one is a case in the suite:

- *It is the author's writing.* An imported Doc thread carries
  `author: 'user'` and the round it arrived in, so the naive test says
  "yours, this round" about a comment a colleague wrote.
- *It belongs to the round being composed.* Submitting is what makes
  something sent, and the counter moves past it at that moment.
- *It has not been published elsewhere.* A reply sent with "Reply on Doc"
  exists on the Doc under the author's name; editing the local copy would
  silently disagree with the copy other people are reading.

Deletion is one click, with no confirmation, matching the queued-message
✕ that has always worked this way. It only ever removes the author's own
unsent text, and a confirmation on every draft costs more than the loss
it prevents. If that proves wrong in use, the fix is a confirm on the one
case that takes more than a single message with it — deleting a thread
that has replies.

**An open edit box is not a second composer**, so both may be open at
once and any number of edits may be. The rule against a second composer
was about there being no capability gained; the rule protecting the
composer's draft is about risk, and the risk here is different in kind. A
composer holds text that exists nowhere else. An edit box holds a
revision to something already staged — abandon it and the original is
untouched. Closing one edit to open another would destroy typing to
prevent nothing.

**Submission is never blocked, by a draft or by an open edit.** A
disabled primary action would have to explain itself, and the submit
popover already exists to say what travels. It carries one line per kind
of uncommitted work, and they are not the same kind of line:

- The composer's draft survives the round — still open, still remapped —
  so its line is a fact.
- An open edit cannot survive. What it modifies becomes history the
  moment the round goes, the box closes, and the typing goes with it. Its
  line is a warning, and it exists because that loss was previously
  silent: the round went out carrying the saved wording, the box vanished
  with the round counter, and nothing had said either would happen.

Submitting deliberately does not save an open edit. The author typed it
and never confirmed it; committing half a rewrite sends it to Claude and
writes it into the record, which is worse than losing it because it
cannot be taken back.

## 67. `@path` chips resolve against the project's file list (#90)

Stored as plain `@path` text, always. The reference travels to the agent
and back through a round unchanged, and a sidecar stays readable in a text
editor — both stop being true the moment a chip becomes a structure with
an id in it. Everything below follows from the storage being plain.

**A chip resolves against the workspace file list, and nothing else.**
Not against the filesystem. That single rule answers two questions at
once:

- *References are confined to the project* without a containment check of
  its own. The scan is rooted at the project root, so `../secrets.md` and
  `/etc/passwd` name no file in the list and render as lost.
- *A reference to a file that has been deleted or renamed* renders the
  same way, in the same vocabulary as a lost anchor. There is nothing to
  distinguish "gone" from "never here", and nothing that needs to.

Matching is exact on the workspace-relative path, after normalizing
separators and stripping a leading `/` or `./`. Deliberately not fuzzy:
resolving `@plan.md` to `docs/plan.md` because it is the only match reads
as helpful until two files share a basename, and then a chip silently
points at the wrong one.

**Clicking follows the explorer's rule**, so a file behaves the same
wherever it is named: markdown opens in Margin, anything else opens in
whatever the desktop uses for it. Chips exist so the author and the agent
can point at *anything* in the project — a CSV of the evidence, a PNG of
the diagram — and most of that is not markdown. Sending a non-markdown
file to Margin would open an editor for a format it cannot edit.

**`openExternal` now refuses anything outside the project.** It used to
`shell.openPath` whatever it was given, which was fine while the explorer
was the only caller and every path came from the scan. A chip's path
comes from comment text, and the agent writes comment text — so this
became an untrusted request the moment chips shipped. The renderer
declining to make a bad chip clickable is a rendering decision; this is
the boundary that reaches the disk, and it is checked independently.
Symlinks are resolved before the containment test, and directories are
refused: opening one hands the request to a file manager, which is not
what naming a file in a comment asks for.

**The email guard is an exclusion, not a whitelist.** A reference opens
on `@` unless the character before it could continue a word — which is
what `drew@hays.fm` looks like. Stating it as "start of line or after
whitespace" instead would have been wrong for `(@docs/plan.md)`, which is
how a reference in an aside is usually written. Trailing sentence
punctuation is trimmed off the path for the same reason: the period in
"see @docs/plan.md." belongs to the sentence.

The agent is told it may write them, since they render identically from
either author. That is the payoff for plain storage.
## 68. A draft comment belongs to its document, not to its window

Found by asking what happens with two files open, and it was a
regression introduced by §66: lifting the composer's text into the store
is what let it outlive the document it was written for. Before that the
text lived in the component, which unmounted with the composer and took
the draft with it.

The observed behavior was both halves wrong at once. Drafting a comment
on `a.md` and switching to `b.md` closed the composer, so the draft
looked discarded — and then opening a composer on `b.md` produced a box
already holding the words written about `a.md`, attached to `b.md`'s
text. That is exactly the failure §66 exists to prevent, reached by a
route no single-document test can see.

**A draft is parked per document and restored on return.** The review
sidecar is per document; an uncommitted comment is a sidecar entry that
has not been committed yet, so the document is where it belongs. The
alternatives were all worse:

- *Blocking the file switch* is heavier than blocking submission, which
  is already refused (§66).
- *Discarding on switch* destroys typing, the thing every rule in §66
  refuses to do.
- *Bouncing back to the other document*, the way a refused re-target
  does, is wrong here: switching files is often **because** of what is
  being drafted. A `@path` chip in a comment is a link to another file
  (§67), so following one must not cost the comment being written.

The parked anchor is a full `Anchor`, and the return trip re-resolves it
with `reanchor` rather than trusting the offsets — the file can be edited
by the agent, by a round, or on disk while the draft is away, which is
the same reason stored anchors are re-resolved on load.

Per window and not persisted. Closing the window still loses the draft;
that is a smaller promise than "nothing typed is discarded" makes, and
worth revisiting if it bites.

**An empty composer is not parked.** Leaving a document with nothing
typed is what closing the composer means, and a composer that reopens by
itself on return is a surprise rather than a courtesy.

## 69. An edit links to the comment it answers, and the agent sets it (#100)

Claude often replies to a comment *and* proposes an edit. Those were two
unrelated objects that referenced each other only in prose — which is why
it wrote "see my thread reply", and why #100 read as a layout problem
when it was a data one. The tools could not express the relationship, so
it got expressed in English, and English does not render.

**One optional field, on the suggestion.** `inReplyTo` holds a thread id,
and that gives both directions from one place: a thread's linked edits
are found by scanning suggestions for its id. A second field on the
thread would be a second source of truth and the two ends could
disagree. One comment producing several edits is the multiplicity that
actually occurs ("change every C+I to C&I"), and N suggestions carrying
one thread id express it; one edit answering several comments is rare
enough not to model.

**The agent sets it**, through an optional `in_reply_to` on
`suggest_edit`, because the agent is the one proposing an edit in answer
to a thread. That makes the id untrusted input in the same sense an
agent-supplied path is, so it is validated before it is stored — and the
validation is deliberately **narrow: reject only what would be false**,
an id naming no thread on this document. A link to a *resolved* thread is
unusual but true, and refusing it would throw away a correct edit over a
judgement call that belongs to the author. The check runs before the
quote is resolved, so a call that gets both wrong reports both in one
round trip.

**Link, don't merge; pointers, not nesting.** The cards stay separate and
each keeps its own position in document order. Nesting would have made a
card sort somewhere other than its own anchor — the first exception to
the document-order rule, and every later feature would have cited it.
Instead each card carries a row pointing at its counterpart, and hovering
that row lights the counterpart card *and* its text in the document,
because it raises the same hover the pair already uses. Focusing a card
lights its counterpart too, one step quieter than hover or selected so it
answers "where is the other one" without competing with what is being
read.

**Deciding every linked edit does not resolve the thread, and does not
offer to.** The edits being handled is not evidence the comment is
answered — the author may have meant something broader than the edits
Claude found. What changes is that the rows stop being work: decided ones
collapse into one muted line recording what happened rather than
vanishing, because that line is the evidence the author would resolve
*on*.

**"Accept all" is still not built.** It is the obvious affordance once N
edits hang off one instruction, and it is a bulk irreversible action over
changes that may be spread across more document than fits on screen. #128
made a single accept recoverable, which was its prerequisite; it should
still be designed on its own rather than as a rider on the model it
depends on.

## 70. Git's absence never breaks a write path (#145, from the audit in #144)

Margin degrades without git everywhere by design: History and restore are
gated on `inGitRepo`, checkpoints fail non-fatally, and the project root
keys off `.margin/` rather than a repo (§63). Project creation was the one
place that did not. `initProjectRepo` guarded the *commit* and not the
*init*, so with no git on PATH `createProject` wrote the folder and every
seed file and then threw — leaving a project on disk that Margin never
opened, and that a retry refused as already existing.

The old comment is the interesting part: it anticipated git present but
unconfigured, the failure its author had actually seen, and not git
absent, which they hadn't. A guard written around one remembered failure
is not a guard around the dependency.

**The rule this settles: a missing optional dependency may remove a
feature, never a write already in progress.** Anything that creates files
completes; what needed git is simply absent afterwards.

**An explicit request is allowed to fail, but must fail visibly.** The
"No repo · Initialize" button is the other half: the user asked for a
repo, so not getting one is a legitimate outcome — but it used to reject
through IPC into a `void`ed promise, so the button did nothing at all,
which is the same silence with none of the honesty. It now reports what
happened and says git is unavailable.

Tested by removing git from PATH rather than by mocking, since a mock
would only assert the mock. The suite also covers the failure the
original code did anticipate, so the fix cannot regress it.

## 71. A round that produced nothing did not happen (#79, #106)

Two issues, one cause: **a failed round was recorded as a round that
happened.** `submitReview` increments the counter and un-queues the
author's discussion messages *before* the turn runs — correctly, since
that is what makes "unsent" computable (§62) and what lets the agent see
the messages. Nothing put either back when the turn then failed.

What the author was left with: every draft they had written reading as
"awaiting reply" against a turn that never answered; their queued
messages marked sent, unsendable without retyping; and a Submit button
that, pressed again, moved the counter *again* — stacking empty rounds
behind the real ones. The error line was the SDK's own text, which for
the case in #79 was "Failed to authenticate: OAuth session expired and
could not be refreshed" — accurate, and silent about the one action that
fixes it.

**A round that added nothing to the review is put back.** The counter
returns, the discussion messages go back into the queue. Drafts are
drafts again and the work is exactly where it was. This is what makes
**Retry mean the same thing as Submit** — there is no second code path,
and nothing new for the author to understand.

**A round that produced something keeps it.** Replies and suggestions
that landed before the failure are real work, and rolling back would
misstate them. Retry is not offered there, because pressing it would
mean something different — a new round on top of work that already
landed — and that is the author's call to make deliberately.

Cancelling gets the same recovery for free, and should: a cancelled round
is the clearest case of one that did not happen.

**The message names a next step.** Auth failures say to run `claude
/login`, since the fix is outside Margin and Margin cannot sign in on the
author's behalf. Network failures say to check the connection.
**Network is classified before auth**, deliberately: losing the
connection while a token refreshes produces an error mentioning both, and
of the two causes the connection is the one the author can see. Getting
that backwards sends someone to re-run `/login` over dead Wi-Fi. An
unrecognized error keeps its own words — inventing a friendly sentence
for it would hide the only information there is. The raw text still goes
to the activity log, for when the friendly guess is wrong.

**The status bar dismisses per occurrence, not per message.** It keyed
dismissal to the detail string, so a retry that failed *the same way* —
the likely retry — stayed hidden behind the first dismissal, and pressing
Retry appeared to do nothing at all. Found by the journey that submits
twice.

Not done here, and worth its own issue if it bites: detecting a dead
session *before* spending a turn on it (#79 asks). It costs a probe on
every submit to save a failure that now costs nothing but a click.

## 72. The review agent is a port with two implementations (#160)

Prompted by asking what a different agent SDK would cost. The measured
answer: only two files imported it, using four calls, so the *call shape*
was never the expensive part. What is expensive is everything Claude
Code's harness supplies — project skills and `CLAUDE.md` via
`settingSources`, the built-in `Read`/`Grep`/`Glob` the agent reads the
project with, the vendored model catalog, and `disallowedTools`, which is
the entire enforcement of "the agent never writes the real file tree" in
one line. #160 records that inventory.

So this is **a port, not an abstraction layer**. `ReviewAgent` states the
four things Margin asks of an agent — run a review turn, run a setup
turn, list models, cancel — and nothing below it pretends to be
provider-neutral. No neutral tool schema, no wrapper around the streamed
message types. Those would be speculative generality against a provider
nobody has named.

**The argument for doing it now is not portability.** It is that the
scripted agent already *was* a second implementation, living as
`if (process.env.MARGIN_FAKE_AGENT)` inside the module that talks to the
SDK — in three branches by the end, counting the `fail:` mode. Naming
the interface turned a disguise into a type: `claude.ts` no longer
mentions the fake agent, `fake.ts` no longer imports the SDK, and one
function decides which is in use.

What the port bought immediately:

- The capability surface is readable in one file, so the cost of a swap
  stays known instead of being rediscovered.
- The test seam stops running through an env-var branch in production
  code. The scripted agent is a peer of the real one, not a hole in it.
- `cleanEnv` and the model cache became private to the Claude
  implementation, where they belong — the catalog is a property of the
  vendored CLI (§59), not of "agents" generally.

A scripted agent has no catalog, so `fakeAgent.listModels()` returns an
empty list rather than inventing one; the picker then shows the app
default and nothing misleading.

Behaviour is unchanged, which the suites are the evidence for: 256 unit
assertions and 40 journeys pass across the move. The real Claude path is
exercised separately — no test uses it — by calling `listModels()`
through the built app and getting the live catalog back.

## 73. Two tiers exercise the real agent; the free one runs in CI (§72, #131)

Every journey runs the scripted agent, so nothing executed
`agents/claude.ts` at all. A renamed SDK export, a rejected option, an
invalid tool schema or a broken dynamic import would each have reached a
user before a test. The obvious objection — real rounds need credentials
CI cannot have and cost money — turns out to apply to only half of it.

**An unauthenticated turn is free, fast, and proves the shape.** With no
credentials the CLI answers in ~350ms for **zero tokens and zero
dollars**, because it never reaches a model. Getting as far as an auth
refusal is itself the assertion: the SDK loaded, our options were
understood, the MCP tools were built. Anything malformed fails somewhere
else, and does so specifically — breaking `settingSources` on purpose
failed the review turn while the setup turn, which does not pass that
option, stayed green.

An offline runner reports `network` instead, which is the same proof, so
the oracle accepts either and fails only on "no failure at all" or an
unrecognized one.

**That tier also pins a rule worth more than the shape check.** With no
credentials the CLI returns a **successful** result whose text is "Not
logged in · Please run /login", carrying `is_error`. A turn reading only
`subtype` would post that into the project discussion as though it were
review feedback and spend a round doing it — the first-run experience for
every new user. The handling existed; nothing tested it.

**The live tier is one real round, run by hand.** Cheapest model, a
three-line document, a fraction of a cent. It skips rather than fails
when unauthenticated — the same bargain the gdocs-sync live tier makes —
and prints the cause, because "expired" and "never signed in" need
different fixes. It is the only thing that can prove a real model
actually *calls* Margin's tools: the scripted agent mutates the session
directly and never produces an SDK message stream, so tool dispatch and
`describeToolUse` have no other coverage.

**The trap, which caught this work twice before it was a harness:** a
Claude Code session exports `CLAUDE_CODE_*` variables that authenticate a
child process on their own. Two hand-run "unauthenticated" probes passed
for entirely the wrong reason. The contract tier therefore inherits
nothing but `PATH` and gets a fresh `HOME`. For the same reason the live
tier *skips* when run from inside a Claude Code session: `cleanEnv()`
strips that session's token refresh deliberately (§ the CLAUDE.md
gotcha), so the spawned CLI falls back to whatever is on disk.

Not covered by either, and deliberately: whether the prompt produces good
reviews. That is judgement, and a test asserting it would be asserting
one model's mood.

## 74. Find a declaration, never invent one (#168) — replaces §63

§63 keyed the project root off `.margin/` rather than `.git/`, with the
deeper of marker and repo winning and the walk stopping before the home
directory. Both guards existed for one reason: **derivation had to be
made safe**, because a root was computed from a file path whether or not
anybody had said where the project was.

The workspace-model spec removes derivation instead of guarding it. The
walk now looks only for a declaration — `margin.json`, or a legacy
`.margin/` — and returns **null** when it finds none. No git toplevel, no
`dirname`, because both invent a project nobody asked for, and inventing
one is what turned `book/chapters/` and `book/notes/` into two projects
by accident.

What that retires: the marker-versus-git precedence, "the deeper of the
two wins", and git's role as a boundary at all. Git stays a feature —
checkpoints and history — and stops deciding what a project is.

**The home-directory guard survives, with a sharper reason.** Under the
old rules `~/.margin/` was created by accident the first time a loose
`~/notes.md` was opened. Treating that leftover as a declaration would
now hand every file under home to one enormous project — worse than the
behaviour the guard originally prevented.

**Steps 2 and 3 of that spec are more coupled than the build order
implies**, and this entry records the seam rather than pretending
otherwise. Removing the fallbacks requires deciding what an undeclared
file *does*, and that decision is step 3. Until it lands,
`findWorkspaceRoot` bridges by returning the document's own folder, and
`DocState.hasProject` carries the truth about whether anything was
actually declared. The bridge is not a declaration, and the accident is
narrowed rather than gone: a folder nobody declared no longer inherits a
whole repository, but project state written into it still creates a
`.margin/` that a later walk would find. Step 3 closes that.

## 75. Adoption is a declaration, and the record is the act (#169)

Step 3 of the workspace-model spec, and the half of §74 that was left
open. Two rules, and the second is what closes the accident.

**Opening a folder declares it.** Not a walk up from the folder, not a
search for something nearby: the folder that was chosen is the project,
and `margin.json` is written into it there and then. There is no
adoption that did not write the file and no file written without
adopting, which means the question "is this a project?" has exactly one
answer on disk that a person can look at. Opening `book/chapter1/`
therefore scopes the window to `chapter1` whatever `book/` says about
itself — the VSCode model, and the reason overlapping projects fall out
of the design rather than needing a mechanism.

**A window keeps the project it was opened as.** The corollary, and the
part that is easy to miss: resolution used to run on every document, so
browsing from `book/` into `chapter1/foo.md` would have re-rooted the
window on the nearer declaration and silently swapped the discussion,
the agent notes and the model preference. The root is now a property of
what was *opened* and travels with the window; the explorer scans from
it rather than from the open file. `DocumentSession.open` still verifies
the root it is handed — it must declare itself and contain the document
— and falls back to the walk otherwise, so an explicit root is a
preference, never a bypass.

**Without a declaration, nothing project-scoped reaches disk.** Five
write paths are gated on `hasProject`: agent notes, the discussion, the
project file, staged file proposals, and the Google Docs link. That is
what makes §74's `dirname` fallback safe to keep — it is a place to read
from, never a place to write to, so an undeclared folder never acquires
the `.margin/` a later walk would read back as a project. The accident
is now closed at both ends.

**The affordances are unavailable, not inert.** Gating the writes
silently would be worse than the accident it prevents: a discussion
message the author watched appear and that then vanished is a bug, not a
boundary. So the dock says the discussion belongs to a project and
offers to make one, the Docs menu says the same about a link, and the
explorer header carries a *Not a project* chip — which is also the
answer to "why isn't this folder my project?", now that the answer is
"because nothing declared it". The main-process guards still throw,
because the renderer declining is presentation and the boundary has to
live where the write does.

**A review round is the moment we ask**, since a round writes notes and
can stage proposals. Reviewing your own writing stays free — the sidecar
is a sibling of the document — and a comment written before adoption is
pending rather than wasted, which falls out of that and is not a feature
to build. The prompt offers the document's folder and, when it differs,
the repository above it; browsing is the escape. Not a bare OS picker:
that asks the author to think about paths at the moment they are
thinking about writing, and lets them choose `/`. Home is never a
candidate, because §74 refuses to *find* a project there and a
`margin.json` nothing would honor is worse than no offer at all.

Confirming carries straight on with whatever asked, so a round is not
two clicks of the same button.

## 76. Checking for updates is periodic; interrupting is not (#180)

Updates were checked once, at launch. An app left running for a week
never learned a release had happened — which is the normal condition for
anyone who rarely quits anything.

The obvious fix is a timer around the existing check, and it is worse
than the bug. `update-available` re-fires on every check, so a timer
wired to the existing dialog interrupts on a loop; and the interruption
is a modal taking focus in the middle of somebody's writing. **So the
timer moves state, and never a dialog.**

**The dialog is an interruption; the chip is a status.** That split is
what lets the two coexist. A quiet chip in the toolbar says an update
exists and opens the dialog when clicked. "Remind Me Later" silences the
interruption and leaves the chip, because deferring says something about
this moment and nothing about whether an update exists. "Skip This
Version" removes both, because that is a decision about the release.
Nothing pops on its own; Help → Check for Updates… is how you ask.

**A deferral must never become an install.** `autoInstallOnAppQuit`
stays false. Installing a downloaded update on the next quit was
proposed and rejected: someone may be staying on a working version
deliberately, and a global flag would infer consent from a button that
never asked for it. What was actually wrong there is narrower — a
declined restart left the update downloaded with nothing saying so, so
the app ran the old version indefinitely with no way to act short of
relaunching. The `ready` chip is that missing surface. If installing on
quit is ever wanted it needs its own button beside "Later", opt-in and
never inferred.

**"Remind Me Later" is a duration, not a calendar day.** The old pref
stored `YYYY-MM-DD`, so clicking it at 23:50 deferred for ten minutes.
Harmless while checks only happened at launch, and an annoyance the
moment they happen every six hours. Now a timestamp plus 24 hours; the
legacy field is still read so an existing deferral is honored, never
written. An unparseable value fails *open* — the alternative is an
update that can never announce itself again.

**A manual check always answers**, including "you are up to date", and
overrides an earlier deferral. Asking is not deferring, and a menu item
that silently does nothing is the same failure as the git button in
§70/#145.

`MARGIN_FAKE_UPDATE` stands in for a release. It is checked *before*
`app.isPackaged`, not inside a dev-only branch: Playwright's Electron
reports `isPackaged === true`, so a fake reachable only in dev is a fake
no journey can use — which is how the first version of this shipped
untested.

**Deliberately not: escalating to a dialog on its own.** The obvious
follow-on is a rule that eventually does interrupt — say, on the window
regaining focus after a long idle, with a clean editor and no round
running. It is not built, for two reasons that only became clear once
the chip existed.

Regaining focus is the moment somebody sat down to *write*, which makes
it close to the worst time to interrupt rather than the best. The
genuinely idle moment is the one before the click, and it is unreachable
precisely because the window is not focused.

And with a persistent chip in place, escalation only buys the person who
never looks at the toolbar. That may be worth something in an app with
many users; it is worth very little in one whose user knows the chip is
there.

If it ever earns its place, the threshold should be **time since the
update became available** — "offered for a week and never clicked" —
rather than time since focus, because that measures the thing actually
worth acting on rather than a proxy for it. The tripwire is noticing a
stale version has been running for weeks.

## 77. The engine outlives the app; hosts differ in what they can promise (#183)

Margin may not be the only host of its review model. The concrete
prompt was Obsidian — the assessment and the research live in #183 —
but the decision recorded here is about this codebase, and it holds
whether or not a plugin is ever built.

**The durable value is host-independent.** The anchor engine, the
review-state vocabulary, the sidecar schema, and the agent tool
contract none of them know Electron exists, and the unit suites prove
it — they compile `src/shared/` with esbuild and run it in bare Node.
What the Electron app uniquely contributes is a *guarantee*: exactly
two writers with a hard handoff, an editor locked read-only for the
length of a round. A vault, a web host, or anyone else's editor cannot
promise that; there the model degrades to snapshot-plus-reanchor, and
orphaning becomes routine instead of exceptional. That degradation is
acceptable — reanchoring on load is already how external edits are
absorbed — but it is the *host's* posture, not the engine's.

**So the boundary rule, effective now:** anywhere logic assumes the
document could not have changed underneath it, that assumption belongs
to the host. Shared code takes reanchoring as the contract and treats
the lock as an optimization one particular host happens to offer.

**§59 becomes host policy.** Claudian (the existing Claude-Code-in-
Obsidian plugin) proves the SDK's JS bundles into a plugin with an
`import.meta.url` patch, but the vendored CLI binary cannot ship that
way — Claudian *discovers* an installed Claude Code and passes it via
`pathToClaudeCodeExecutable`, the exact option §59 rejected for Margin.
Both choices are right, for different hosts: an app that ships its own
runtime pins for reproducibility; a plugin that cannot ship a binary
discovers. Which is why executable resolution, spawn, `cleanEnv`, and
everything else about *how a turn gets a process* stays out of the
engine. The §72 port is the seam; keep it one.

**Extraction is an option kept open, not scheduled work.** The whole
cost of holding it open is discipline the repo already has:
`src/shared/` stays Electron-free, project state flows through the
sidecar and the port, and host guarantees never leak into shared logic
as assumptions. That much is worth doing whether or not a second host
ever exists, because it is ordinary layering.

Cutting the package is a different commitment, and **the gate is a
second consumer that actually exists, not a position in the queue.** A
package with one consumer is a folder with extra ceremony — a separate
build, a separate test invocation, version skew, and any change that
crosses the boundary becoming two PRs. §42 earned that cost because the
second consumer was concrete and already written (the gpush/gfetch
CLIs). Here it is a plugin nobody has committed to building, and an API
designed against an imagined caller is designed against the most
accommodating caller there is. The usual ending is that the real host
wants a different shape, the boundary gets recut, and the ceremony was
paid in between.

Waiting for the workspace model to settle is still right — the
project/root model is part of the engine's API surface — but it is a
precondition, not a trigger.

**The trigger is a spike, and the spike is measuring the right risk.**
The claim above, that without a single-writer host "orphaning becomes
routine", is the load-bearing assumption and it is currently untested.
Inside Margin anchors remap *exactly*, through every ChangeDesc. In a
vault every edit is external, so every anchor goes through
quote-and-context matching instead — which is good, but degrades
specifically on repeated text and on edits that touch the anchored
range. The review surface assumes anchors mostly hold; if a meaningful
fraction orphan per session, the result is not a degraded Margin but a
materially weaker product.

So before any boundary is cut: load a document and its sidecar, apply a
realistic editing session the way an outside editor would, and report
what fraction of anchors survive. A couple of hundred lines, no
packaging, no plugin. If anchors hold, the plan is sound *and* there is
a real caller to design the API against. If they do not, that is worth
knowing before building a seam rather than after.

## 78. Tables: floor-aware page fit, a pageless budget, and no blank line above any table

A doc pushed with `gdocs push` 0.6.2 came back needing hand fixes.
Comparing it to the hand-tuned copy, element by element, showed three
kinds of change and nothing else: wider columns, blank paragraphs
removed above tables, and (from an earlier gpush.py create) the
title's space-above. The first two are engine behavior.

**Page fit takes width from slack, not from every column.** The old
fit scaled every column by the same factor once a table overflowed
468pt, so columns already at their unbreakable floor shrank too: an
ID column sized for "OQ10" and a one-word "Blocks" column holding
"Everything" both wrapped mid-word. Each column now carries a floor
(longest token or bold header, plus padding) next to its natural
width, and fit removes width from the slack above the floors in
proportion to that slack. Floor-bound columns keep their width; the
long-text columns, which wrap anyway, absorb the cut. Only when the
floors alone overflow does the old water-fill run, over the floors.
After this change the floor-bound columns land within a point of the
hand-tuned widths.

**Pageless tables get 540pt, not 468.** Docs are created pageless by
default (issues #53, #54), and in pageless mode a table may run past
the text column. The hand-tuned copy widened six of eight tables past
468pt, to at most 547pt (7.6in). The budget is the doc's actual mode
on update (read from `documentStyle`, so a user who flipped a doc to
paged gets paged fit), the push option on create, and 468 for library
callers that pass neither.

**Wrap tier `28·√typical − 20` (reference: 26).** Before the fit
squeezed them, the hand-tuned wrapping columns were 5–10% wider than
the reference formula: "Who decides" 105 → 115, "Description" 228 →
245, "Effect on testers" 178 → 187. 28 lands within a few points on
each. The one-line tier matched the hand-tuned widths already and is
unchanged.

**Not changed: pooling.** Column 0 still pools by header prefix, so
every `#` column in a doc shares the widest one's natural width. The
hand-tuned copy un-pooled those (43/36/33pt across tables with
different headers) while keeping identical-header tables identical.
Tightening the key to the full header row would match that. It is a
reference deviation for a few points of width and was left for a
second data point.

**No blank line above a table, after any block.** §56 absorbed the
preceding newline only after a plain paragraph, because the absorbed
block's old newline stays behind *after* the table in that block's
style and read back as a phantom heading/list/quote. Probing showed
the API refuses to delete the newline *before* a table but allows
deleting that leftover one when a paragraph follows it. So the table
now absorbs after any block, and the leftover is deleted in the same
batch as the cell fills (first, since it sits past every cell). When
a table follows instead, the leftover is the mandatory separator: it
is restyled to body text and shrunk, as stacked tables already were.
This also fixed the update path. A table rebuilt as the first block
of a region was inserted at the start of the *next* block, so the
auto-newline took that block's style: the empty HEADING_2 above the
"Known gaps" table. A region now absorbs the newline of the block
before it when that block ends exactly at the insertion point and is
not a table or callout. Covered live by `blanks.live.test.ts`; the
fake client does not model `insertTable`.

## 79. One implementation of a table cell's text styles

A push dropped every link in the table cells it wrote — on create,
and in every row a region rebuild touched — and the next push put
them back as style-only restyles. RT-1 ("identical re-push sends
nothing") only held on the third push.

The cause was two copies of the same rule. The in-place restyle
styled cells through `spanStyleRequests`, which knows links and
strikethrough. The fill in `applyBlocksAt` (create and rebuild) had
its own loop that knew bold, italic and code, and its base reset
cleared `link` explicitly. Nothing failed loudly: the diff saw the
cell text match and the styles not, and quietly restyled.

Both paths now call `tableCellTextRequests`. A side effect is that
inline code in a freshly written cell gets the full code look (Roboto
Mono, 11pt, green), which a restyled cell already had. Before, only
the font changed on create, so the two paths also disagreed there.

Tests: `tablefill.test.ts` runs offline against a fake doc that
already holds the table being inserted, and asserts the fill batch
carries both links (external URL and `#anchor`) on the right ranges.
`tablelinks.live.test.ts` covers create plus a one-row rebuild with a
re-push after each, which must send zero requests. Both fail on the
old fill; the live one reproduces the report's "re-push after create
sends 15 requests".

## 80. gdocs-sync publishes from GitHub Actions with trusted publishing

Releases were `npm publish` from a laptop signed in to npm. They now
start in `.github/workflows/gdocs-sync-publish.yml` on a
`gdocs-sync-v<version>` tag, authenticated by npm trusted publishing
(OIDC). No npm token exists on any machine or in repo secrets, and
every release carries provenance naming the commit and workflow run
that built it.

The workflow **stages** the release (`npm stage publish`); it never
publishes. A maintainer approves with 2FA before anything is public.
npm itself recommends this over letting a trusted publisher publish
directly. Without it, anyone who can push a tag (a leaked GitHub
token, a compromised Action) ships code to every machine with `gdocs`
installed globally, and that CLI holds a Google Drive token. The cost
is one approval per release, made on npmjs.com (Settings → Staged
packages), so no laptop needs an npm sign-in. The trusted publisher on
npmjs.com has "Allow npm publish" and "Allow npm dist-tag" both
unchecked, so the workflow *cannot* publish even if edited to try.

The workflow refuses two things. A tag that doesn't match
`package.json` would publish a version nobody chose. A commit that
isn't on `main` would put code on npm that the repo's history doesn't
contain. So the order is: bump in the PR, merge, tag `main`.

The tag prefix keeps clear of the app's `v*` release trigger. The
trust on npmjs.com is keyed to the workflow's filename, so renaming
the file is a release-breaking change until that setting is updated.
The manual path still works for anyone signed in to npm, but it isn't
the documented one.

## 81. A push repairs tables it didn't rebuild: stray blanks and old widths

0.7.0's table fixes only applied to tables a push rewrote. A table
whose text didn't change kept whatever an older version or an earlier
push had left: blank lines above it, and column widths from the old
468pt fit (an `A10` column at 29pt, wrapping mid-word). Worse, a stray
blank between a paragraph and a table defeated 0.7.0's absorb check,
which needs the block before a rebuilt region to end exactly where the
region starts. So a rebuild added a second blank instead of removing
the first.

**Blank lines.** Before diffing, every push removes runs of empty,
bullet-less paragraphs directly above a table or callout. Markdown
can't express one, so any there is an artifact. The API refuses to
delete the paragraph directly above a table, so the run goes by
deleting from the preceding paragraph's newline to just before the
last blank's. The preceding paragraph merges into that last newline
and keeps its own style, text and bullet; this was verified live for a
paragraph, a heading and a list item. Between two tables one separator
is mandatory, so only extras go. An empty list item is content, not a
blank, and stays. Running this first also restores the absorb check.

**Widths.** After the regions apply, every push compares each table's
column widths with the planned ones and sends
`updateTableColumnProperties` for any column that differs. That is a
style-only request: no text, comment or suggestion is touched, so this
runs on every push rather than behind a flag. Its one consequence is
that a column someone resized by hand in Docs goes back to the planned
width on the next push. The markdown owns the layout. A doc already at
the planned widths gets no requests, so RT-1 holds.

**Pageless budget 660pt, up from 540.** Measured in Docs at a wide
window, the pageless text column stops at about 667pt, and narrower
tables render centered in it. With 540 the Assumptions table's two
prose columns were still visibly cramped. 660 lets a wide table fill
the column: Assumption and Basis went from 240/198 to 327/291 on the
reference doc. On a narrow window the column is narrower than 660 and
Docs scrolls the table; that was accepted for the common wide-window
case.

## 82. A rebuilt block directly above a table keeps the table's newline

The API refuses to delete the newline directly above a table (§56).
A region rebuild deletes its old blocks whole, newline included. So
once a block sat flush against a table, editing it failed the entire
push with "Invalid deletion range". That was always true for plain
paragraphs (§56 absorbed their newline). 0.7.0 made it true for
headings, lists and quotes too.

A region that ends directly above a table now deletes up to but not
including that newline, and its rebuilt content ends on it. This is
the same move the doc-end case makes (`omitTrailingNewline`). The
builder already clears bullets and sets the named style across its
whole range, so the kept newline takes on the new block's paragraph
style. A region that only deletes the block above a table merges the
block before it into the kept newline instead, which leaves no blank.
An insert-only region above a table splits an empty paragraph off the
block above and writes into it, since text can't be inserted at a
table's own start index. After another table, it writes into the
separator.

## 83. Live-tier assertions resolve effective values; an unreadable fixture skips

Two live-tier failures, both present on `main` before the 0.7/0.8 table
work, were the tests' fault rather than the engine's.

**SI-2 asserted a value the API no longer returns.** The cell fill
writes `weightedFontFamily: Roboto`, 11pt, black on every cell run
(`tableCellTextRequests`, logged on a probe doc). The Docs API now
reads those runs back as `{}` for body cells and `{bold, foregroundColor}`
for header cells: it drops any property equal to the paragraph's named
style, and NORMAL_TEXT is Roboto 11pt. So "no run reports a font"
means "every run matches the default," which is the passing case. SI-2
now resolves the effective font (run, else the paragraph's named
style, else NORMAL_TEXT) and asserts Roboto. That still fails both
ways the original bug could recur: a cell run carrying the heading's
Lato explicitly, or a cell paragraph inheriting HEADING_2. Any future
live assertion on a text style should resolve it the same way rather
than read the run's own `textStyle`.

**The fixture tests were reading as the wrong account.** The cached
token has full `drive` scope (tokeninfo confirms it), so `drive.file`
was not the cause. The token belongs to a different Google account
from the one that decorated the fixture docs by hand: Drive answers
`files.get` with 404 and the Docs API with 403. No scope fixes that.
The fix is access, which only the owner can grant: share the fixtures
with the testing account as Commenter (Viewer cannot see suggestions,
which CP-R2 needs; Editor would let CP-R4's refusal test write if the
suggestions were ever cleared), or sign in as the owner.

Until then the harness probes each fixture with one `files.get` and
skips its tests on 404/403, printing why and what to do. Any other
status still fails, so an outage or a broken client doesn't pass as a
skip. Skipping beats failing here because the failure says nothing
about the engine, and a run that always has red in it trains people to
ignore red.

## 84. Changed tables are patched in place, not rebuilt (#26, tables)

A push rebuilt any table whose text changed: delete the whole table,
insert a new one. Every comment anchored anywhere in it, including in
cells nobody edited, came back as "Original content deleted" (CP-8,
splice-findings Finding 2).

A table → table `modify` is now patched in place, after the regions
and meta apply and against a fresh read:

- **Columns** pair by header text first, then by shared body content,
  so a renamed header still pairs with its column. **Rows** pair by how
  many of their paired cells match. Pairing beats delete+insert, so an
  edited row stays the same row (`tablepatch.ts`).
- **Shape** changes are only the rows and columns that went away or are
  new: deletes from the end, then inserts in new order.
- **Text** changes are a word-level diff per cell, applied as the
  anchor-preserving splice. A replacement is inserted strictly inside
  the old range and the old text deleted around it, so a comment on
  exactly the replaced words carries over (Finding 1). A pure insert at
  a comment's edge stays outside it, and one inside a comment grows it
  (Finding 3).
- **Styles** are re-applied to every cell from the markdown, through
  the same `tableCellTextRequests` the fill uses (§79), plus the table
  chrome, so links, bold and banding come out as on create. This is
  style-only, so anchors are unaffected.

The differ also pairs tables across a whole run of changes, not just
when the deleted and inserted tables are adjacent. A table edited
alongside the paragraph above it is still patched.

Verified by hand in the Docs UI (splice-findings Finding 4): ten
UI-made comments across every case in the issue all stayed anchored
through one push. `tablepatch.live.test.ts` checks text and
convergence for the same cases without comments.

What still orphans: a comment whose whole text is deleted, one on a
single replaced character (no interior insertion point), and anything
in a row or column that is itself removed. Callouts (1×1 tables) still
rebuild. Lists and code blocks, the rest of #26, are untouched here.

`<br>` in a table cell is now a soft line break (Shift+Enter), and
fetch writes cell line breaks back as `<br>`. GFM has no other way to
break a line in a cell. Before, `<br>` arrived in Docs as literal text,
and a cell's real line break collapsed to spaces on fetch.

## 85. Edited paragraphs, headings and quotes are spliced in place

Outside tables (§84), a push still deleted and rebuilt every block
whose text changed. Change one word in a paragraph and every comment on
that paragraph was orphaned. Prose is where most comments live.

A same-kind `modify` of a paragraph, heading (same level) or quote is
now spliced in place, using §84's machinery. A word-level diff of the
doc's text against the markdown's goes in as the anchor-preserving
splice, then the block is restyled from the markdown (`restyleRequests`,
style-only). Splices run in the same reverse-document-order loop as the
regions, against the read snapshot, so no extra reads are needed and
every index holds. On a tie (an insert before block k, a splice of
block k) the splice goes first.

Still rebuilt, by choice:

- A block with a smart chip or an inline image on either side. A chip
  is one index unit in the doc but its display text in the markdown,
  and an image needs `insertInlineImage`, so a text diff can't address
  either.
- A quote that gains or loses paragraphs, since its inner and edge
  paragraph spacing differ.
- A change of kind or heading level.
- Lists and code blocks, the remaining part of #26.

**The differ now pairs whole runs.** The LCS emits a run of
consecutively edited blocks as all deletes, then all inserts. The old
fusion step paired only an adjacent delete+insert, so in a run of N
edited paragraphs, N−1 were rebuilt. That was true before this change
and silently orphaned comments on most multi-paragraph edits. Within
each run, deleted and inserted blocks of the same kind (and heading
level) are now aligned in order, preferring similar text, and paired
into modifies. This also replaces §84's table-only run pairing.

Verified in the Docs UI (splice-findings Finding 5): nine comments on
prose survived one push of every edit type. The first attempt, before
the run-pairing fix, rebuilt six of the paragraphs and also misattached
one orphaned comment to unrelated text. A rebuild can be worse than
lossy. Three `update.live` cases that asserted one rebuilt region for a
paragraph edit now assert zero: the rule changed.

## 86. `==highlight==` maps to a #FFE599 text background, both ways

`==text==` is a common markdown extension, used by Obsidian among
others, but it isn't GFM. Before this, it reached Docs as literal equals
signs. Now it is a highlight in both directions:

- **Parse.** Found after GFM parsing, across a block's spans, so a
  highlight can wrap bold, italic and links. A delimiter is exactly two
  `=` (`===` never is), outside inline code. An opener needs a non-space
  after it and a closer a non-space before it, so `a == b` stays text,
  and unpaired delimiters stay literal. GFM's `\=` escape is consumed by
  the parser before a text pass could see it, so escaped equals signs
  are swapped for a private-use character before parsing and restored
  after: `=` in text, `\=` in code, where the backslash is literal.
- **Push.** A highlighted span gets a `backgroundColor` of #FFE599,
  Docs' "light yellow 2". Drew chose it over bright yellow; it reads as
  a highlighter and is distinct from the paler comment-anchor shading,
  checked side by side in the Docs UI. The base text-style reset now
  includes `backgroundColor`, so removing `==` clears the highlight.
- **Fetch.** Exactly that color, within float tolerance, reads back as
  `==…==`. Consecutive highlighted spans share one pair of markers,
  outermost. A literal `==` that could act as a delimiter is written
  `\==`; ones that can't (`a == b`) are left readable.
- **Diff.** Highlight is part of the style signature, so adding or
  removing one is an in-place restyle, never a rebuild.

Consequence of the reset: when a push touches a block (restyle, splice
or rebuild), a background color a collaborator set by hand in that block
is cleared. Their bold, italics and text color in a touched block were
already reset to the markdown, so this is consistent. Untouched blocks
keep everything, and other background colors are never read as
highlights.

## 87. Paragraph breaks in table cells; list continuation and nesting indents

**Cells.** GFM cells hold only inline content, and `<br>` is the one
break markdown has there. Drew's rule: a run of 2n `<br>` is n paragraph
breaks, and 2n+1 is n paragraph breaks followed by a line break. A
single `<br>` stays a line break (Shift+Enter, §84), and `<br><br>` is a
paragraph break (Enter). `<br><br>` also renders as a gap in markdown
previewers, so the markdown and the doc look alike. Paragraphs after the
first in a cell get 6pt above them, Drew's call over a full blank line;
our cell paragraphs otherwise have no spacing, so a bare paragraph break
would look like a line break. Outside tables, `<br><br>` stays two line
breaks.

Paragraph breaks are always plain characters on both sides. Docs reads
a paragraph mark back unstyled, so one carrying bold from `**a<br><br>b**`
would differ from the doc forever and restyle the cell on every push.

The reader used to drop paragraph breaks inside a cell, gluing the
paragraphs' text together ("First.Second."). That was data loss on
fetch, and a push of the fetched markdown wrote the glued text into the
doc. Cell paragraphs now read back as `<br><br>`. A paragraph break
someone makes in Docs survives: the cell patch's diff (§84) sees the
same character on both sides, so an edit elsewhere in the cell leaves
it alone. Column widths count a cell's longest line, not its whole text.

**Lists.** Lines after a hard break in a list item are indented to the
item's content column. Unindented, they were valid lazy continuations,
but they read badly. Nested items are now indented to their parent's
content column instead of two spaces per level: three under `1.`, four
under `10.`. With two, a bullet nested under a numbered item parsed as a
new top-level list, so a fetch-then-push split one nested list into
three. That was a pre-existing bug, found while testing the indent.

Not changed: a bullet nested under a numbered item reads back numbered,
because a Docs list has one numbering preset for all its levels. Mixed
bullet and number nesting needs custom list properties, which would be
its own change.

## 89. A push batches the writes it plans against its snapshot

The Docs quota counts `batchUpdate` calls, 60 a minute per user, not
the requests inside them. A push spent its calls one edit at a time:
one per prose splice (plus a read for its revision), three per table
patch (shape, text, styles, with a read-back between each), one per
region delete, one for restyles, one for meta, one for page mode on
create. A push with 14 edited tables reached the quota on its own, and
each 429 costs 90s in `withQuotaRetry` (§88).

**The queue.** `updateFromMarkdown` now collects every request it
plans from snapshot indices in one list: restyles, prose splices,
table patches, a region's delete and its split newline, and meta. The
sweep is still reverse document order (§85), so each request's indices
hold whatever was queued ahead of it. A batch applies its requests in
order, as separate batches would. The requests and their order are
unchanged; only the call boundaries move. The queue goes out:

- at the head of a region rebuild's first write (`applyBlocksAt`'s
  `lead`). Every first write there, a text segment or an
  `insertTable`, is planned without a read, so it can carry them;
- before a table that has to be patched by reads (below);
- at the end, with meta.

When the queue goes out on its own before anything else was written,
it requires the snapshot's revision, so a collaborator's edit since
the read is refused rather than written at stale indices. Otherwise a
write reads the current revision, as every write did before.

**Table patches join the sweep.** §84 ran them after the regions and
meta, each against a fresh read, locating the table by its markdown
ordinal. They now run at their place in the sweep against the
snapshot, like a splice: when the sweep reaches a table, nothing before
it has moved, and its own edits only shift what follows it.

**One request list per table patch.** The phases are the same (shape,
then text, then styles and chrome), with the same requests. The cell
indices each phase needs come from `cellLayout` instead of a read-back.
The layout was measured on a live doc: the first row starts one unit
past the table, each row and cell opens with a marker unit, a cell's
content follows its marker, the table ends one unit past its last cell,
and inserted rows and columns hold empty cells. `batching.test.ts`
pins the measured numbers for an empty table, a filled one with a
two-paragraph cell, and one after row and column deletes and inserts.

The prediction is only used when the snapshot agrees with it: the table
is rectangular and every cell's range matches its text. Merged cells or
anything but text in a cell fail that check, and the patch falls back
to the old path with reads between phases (`patchTableByReads`).

**Widths ride with the patch.** A patched table's column widths are
added to its request list: the columns the end-of-push reconcile (§81)
would fix, or all of them when a column was added or removed. The
reconcile still runs last against a fresh read and catches anything
the patch didn't.

**Create.** Page mode and the meta block go at the head of the first
content write.

Measured on the live tier (with §88's pacing, one run each, writes
counted at the client):

| | wall | writes | reads |
| --- | --- | --- | --- |
| before | 329s | 297 | 380 |
| after | 232s | 214 | 312 |

Writes by file, before → after: `tablepatch` 79 → 45, `blanks`
76 → 65, `prose` 48 → 37, `update` 21 → 13, `si` 18 → 12, `tabs`
17 → 16, `cellbreaks` 15 → 11, the rest 23 → 15. Writes are
`batchUpdate` plus `createDocument` (22 in both runs). Most of what
`tablepatch` still spends is creating its doc: every table on create
is an `insertTable` and a fill (below).

Not merged, by choice:

- The blank-line cleanup before the diff (§81). The diff reads its
  result.
- A table inserted by a rebuild: `insertTable`, read back, fill (§56).
  The fill's leftover-newline handling depends on what the read shows
  around the new table, so predicting it is a separate change.
- The final width reconcile, which needs the settled doc.

`requestsSent` still counts requests, not calls. RT-1 is unaffected: an
identical push queues nothing.
