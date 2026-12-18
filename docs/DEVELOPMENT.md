# Developing Margin

## Requirements

- Node.js 20+ and git on `PATH`
- A logged-in Claude Code (`claude -p "ok"` should work in a plain terminal) —
  review rounds run through your existing Claude subscription via the
  [Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)

## Run from source

```bash
npm install
npm run dev            # electron-vite dev server with HMR
```

Production build:

```bash
npm run build && npm start
# or open a file/folder directly:
npx electron . path/to/doc.md
```

No credentials handy? `MARGIN_FAKE_AGENT=1 npm run dev` runs review rounds
with a scripted turn — the full pipeline, no tokens.

## Package

```bash
make package-linux     # AppImage + pacman into dist/
make package-mac       # dmg + zip (run on macOS)
```

AppImages need libfuse2; on Arch-family systems run with
`--appimage-extract-and-run` or `pacman -S fuse2`.

## Opening from the command line

Margin accepts a markdown file **or a folder** as its argument (a folder
opens its first markdown document; the explorer shows the rest). Both routes
into the running instance via the single-instance lock.

- **Linux (pacman install):** `margin <folder-or-file>` works out of the box
  (`/usr/bin/margin`).
- **AppImage:** alias it — `alias margin='/path/to/Margin.AppImage'`.
- **macOS:** add a shell function:

  ```bash
  margin() { open -a Margin "$(realpath "${1:-.}")"; }
  ```

- **Dev checkout:** `npx electron . <folder-or-file>` after a build.

## Release

```bash
make release           # bump version, tag, push — GitHub Actions does the rest
```

The tag push triggers `.github/workflows/release.yml`: typecheck, per-platform
builds, and one GitHub Release carrying the artifacts plus the
`latest*.yml` feeds that in-app auto-update reads.

macOS signing/notarization is optional until these repo secrets exist
(unsigned builds download fine but won't auto-update):
`MAC_CERTIFICATE_BASE64` (base64 .p12, Developer ID Application),
`MAC_CERTIFICATE_PASSWORD`, and for notarization `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.

### gdocs-sync (npm)

`@dru89/gdocs-sync` publishes from GitHub, not from a laptop
(DECISIONS §80). Bump the version in the PR that carries the change,
merge, then tag the merge on `main`:

```bash
cd packages/gdocs-sync && npm version <x.y.z> --no-git-tag-version   # in the PR
git tag gdocs-sync-v<x.y.z> origin/main && git push origin gdocs-sync-v<x.y.z>   # after merge
```

`.github/workflows/gdocs-sync-publish.yml` checks that the tag matches
`package.json` and that the commit is on `main`, runs typecheck, the
offline suite and the build, then **stages** the version with
`npm stage publish`. Staged means uploaded but not public: someone with
2FA on the npm account approves it before it ships. Approve on
npmjs.com at <https://www.npmjs.com/settings/dru89/staged-packages>; no
npm sign-in on a laptop is needed. The CLI route also works from any
signed-in machine:

```bash
npm stage list @dru89/gdocs-sync      # find the stage id
npm stage approve <stage-id>          # prompts for 2FA; this is the release
```

The workflow authenticates with npm trusted publishing, so
there is no token to rotate. The trust is configured once on npmjs.com
under the package's Settings → Trusted publisher: GitHub Actions, owner
`dru89`, repository `margin`, workflow `gdocs-sync-publish.yml`, no
environment, with **both** "Allow npm publish" and "Allow npm dist-tag"
left unchecked (staging is always allowed). Renaming
the workflow file breaks publishing until that setting matches again.

## Layout

```
src/main/       Electron main process — windows, menu, sessions, git, agent
  agents/       The review-agent port and its implementations (#160)
    port.ts     What Margin needs from an agent; the only stable contract
    claude.ts   Agent SDK: review turns, MCP review tools, model catalog
    fake.ts     Scripted agent (MARGIN_FAKE_AGENT), incl. fail: mode
  session.ts    Per-window document session; review lifecycle + file watching
src/preload/    contextBridge API (window.margin)
src/renderer/   React UI — CodeMirror editor, review sidebar, discussion dock
src/shared/     Types + anchor resolution shared by both processes
site/           Static marketing site (published as-is by Netlify)
```

Architecture: [ARCHITECTURE.md](ARCHITECTURE.md). Why things are the way they
are: [../DECISIONS.md](../DECISIONS.md) — read it before changing behavior,
and add a numbered entry when you make a non-obvious call. Agent-facing
contributor notes live in [../CLAUDE.md](../CLAUDE.md), including the CDP
smoke-test recipe used in place of a test framework.
