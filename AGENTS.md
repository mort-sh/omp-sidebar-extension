# sidebar-extension

Harness-neutral guide: Claude Code, Oh My Pi (omp), Codex and Hermes all read this file.
`CLAUDE.md` imports it and adds only Claude Code specifics.

An [omp](https://omp.sh) coding-agent extension that gives omp a file-tree sidebar (file tree, git status, Claude/omp
activity), ported from the Claude Code mod [data-goblin/claude-code-filetree](https://github.com/data-goblin/claude-code-filetree)
v0.2.26, with the column headers, folder dates, auto-collapse and split preview of v0.8.3 and the date formats,
loc/files columns and z folder jump list of v0.10.1 (MIT, see
`THIRD_PARTY_NOTICES.md`). omp 19 gives extensions no way to draw a non-modal side panel, so the sidebar is a
**standalone TUI program** (`src/pane/main.ts`) that runs under plain `bun` in a terminal split pane next to omp (tmux,
Zellij, Herdr, cmux, Orca, Windows Terminal or a user `launch` command), or, where none exists, headless (`--inline`) with its finished
frames drawn by the glue in an omp `ctx.ui.custom()` view; a thin omp extension (`src/extension.ts`) launches it and
feeds it over local IPC (`src/protocol.ts`). Pane code never runs inside omp's process. One bridge + pane per omp process; subagent sessions only forward tool events.
`README.md` has setup and usage; `docs/omp19-findings.md` logs the verified omp 19 facts (with `path:line`) and what is still UNVERIFIED.

## Layout

```
src/paths.ts          path helpers (posix, drives, join/dirname/resolve/inside/relative)         ported, pure
src/tree.ts           tree model, git status/numstat parsing, rollups, visibleRows, formatting   ported, pure
src/loc.ts            loc/files columns: find+grep argv, output parsers, folder sums, formatLoc  ported, pure
src/jump.ts           z jump list: zoxide parsing, visit frecency, fragment matching and ranking ported, pure
src/icons.ts          Nerd Font icons, git colours, status priority                             ported, pure
src/shell.ts          Bash command classifier (git/gh actions, read-only, read targets)          ported, pure
src/open.ts           open/edit command builders (xdg-open, tmux, PowerShell, {path}/{line})     ported, pure
src/host.ts           the `Host` contract (fs, run, clock, clipboard, pane control...) and `Options`
src/constants.ts      upstream constants (timeouts, limits, colours, FONT_SCRIPT, NEWEST_SH) and the pane size/fit limits
src/rows.ts           row/segment data types, shimmer, row-cut rule, faint()
src/controller.ts     FileTreeController: all upstream state and behaviour (register.tsx), host-agnostic
src/view.ts           view(controller, size) -> PaneView: pure data of what the pane shows
src/protocol.ts       JSON-lines IPC between the omp glue and the pane (message unions, encode, LineDecoder)
src/pane/input.ts     terminal input parser (keys, paste, SGR mouse, focus)
src/pane/render.ts    PaneView -> terminal lines + hit rectangles (colour modes, wide chars, scrollbar)
src/pane/node-host.ts the real Host on Bun/Node (fs, Bun.spawn, OSC 52 + clipboard tool, fs.watch), the tmux and Zellij PaneSizers, pure Zellij argv/JSON helpers
src/pane/app.ts       pane program logic over injectable Terminal/Transport/PaneSizer (input, painting, resize, auto-sizing)
src/pane/fit.ts       pure: where auto-sizing asks the pane to go (tmux: the width; Zellij: whole steps, shrink hysteresis)
src/pane/main.ts      entry: `bun src/pane/main.ts --connect <address> [--token t] [--inline]` or `--demo [dir]`; FrameTerminal/InlineTransport for `--inline`
src/inline.ts         pure glue helpers of the inline view: hide-key bytes, view rows/columns, caret cell, hint row
src/keys.ts           pure: shortcut chords (parse omp key ids, labels, their legacy/kitty/modifyOtherKeys bytes)
src/extension.ts      the omp glue (package.json omp.extensions): launches the pane, feeds tool events, /filetree, /sidebar (alias /filetree-config), the toggle and focus shortcuts
src/settings.ts       settings persisted as JSON in omp's agent dir (the upstream options + size, autosize, maxWidth, minWidth, launch, toggleKey, focusKey, viewHeight)
src/launch.ts         pure: pane host detection (tmux/zellij/herdr/cmux/orca/wt), wt argv, custom launch template, openTerminal requests, the self-closing pane wrapper, POSIX login-shell rule, Herdr resize argv
src/bridge.ts         IPC server for one pane (named pipe / 0700 unix socket, token first line, queue until ready)
src/tool-map.ts       pure: omp tool_call/tool_result events -> the pane's ToolCall/ToolResult (path normalisation)
scripts/install.ts    `bun run install-extension`: idempotently adds this checkout to ~/.omp/agent/config.yml
scripts/pane-smoke.ts manual PTY check of the pane at 48x30 through @xterm/headless (not in `bun test`)
scripts/e2e-smoke.ts  manual: real bridge + real pane in a PTY over a real pipe
scripts/omp-smoke.ts  manual: the installed omp in a PTY without a pane host: the inline view (Ctrl+B, keys, hide, /filetree, Ctrl+C); `--cols`/`--rows`
scripts/wt-smoke.ts   manual: opens the real pane in Windows Terminal through wtArgv for a few seconds
scripts/host-smoke.ts manual, spends one model turn: real omp in a PTY, one prompt (read + git branch), pane grid + read colours + git footer
scripts/host-smoke-ext.ts smoke-only extension entry used by host-smoke (real glue, pane in a logged PTY)
scripts/inline-turn-smoke.ts manual, spends one model turn: real omp without a pane host, one prompt with the inline tree open (transcript above it, the tree following the read)
scripts/inline-smoke-ext.ts smoke-only extension entry used by inline-turn-smoke (real glue, scratch settings, no pane host)
scripts/wt-omp-smoke.ts manual: real omp + real Windows Terminal pane through the extension (no prompt)
scripts/herdr-smoke.ts manual: real omp in a private Herdr TUI in a PTY (temp HOME/XDG/socket): start on without focus, size (and that the glue's resize is not saved as `size`), `/filetree` with focus, Ctrl+C, `/sidebar toggle`, `/sidebar size` restart, omp ending; no shell pane left, foreign panes kept
scripts/orca-smoke.ts manual: real omp in a private headless Orca runtime (`orca serve`, orcad, temp HOME/profile): the same closes, plus a fish `$SHELL` getting the inline view
scripts/mux-smoke-ext.ts smoke-only extension entry used by herdr-smoke and orca-smoke (real glue, environment kept, scratch settings)
scripts/zellij-smoke.ts manual: real Zellij in a PTY (temp config/data/sockets), sidebar `--demo` beside a shell pane, auto-sizing widths per phase; `--during`/`--during-with`: a resize against/along its first fit
scripts/screenshots.ts regenerates the README pictures: real PaneApp on @xterm/headless, assertions per scene; `--check` fails on stale pictures
scripts/term-svg.ts   cells to framed SVG, Nerd Font icons as outlines, scene assertions (vendored from the make-readme skill)
scripts/nerd-glyphs.ts  pure lookup of the committed icon outlines (scripts/nerd-glyphs.json) for the pictures
scripts/extract-nerd-glyphs.ts `bun run nerd-glyphs`: re-extracts nerd-glyphs.json from the pinned, sha256-checked Symbols Nerd Font
scripts/opentype.d.ts minimal types for opentype.js (extraction only)
docs/omp19-findings.md verified omp 19 facts with path:line, plus the UNVERIFIED list
docs/images/         generated README pictures (hero, tree-activity, tree-activity-plain, column-*, sort, split, search, preview, inline): never hand-edit
test/                 bun:test suites; world.ts = fake Host + manual clock, pane-harness.ts = fake terminal + IPC, mux-fixtures.ts = recorded Herdr/Orca CLI output
scripts/release.ts    release gate and releases: check | prepare | publish | notes (shared, with release.test.ts; CONTRIBUTING.md)
scripts/omp-integration.ts real omp sessions with the installed extension, locally or --docker (shared, with its test; CONTRIBUTING.md)
.config/release.json  release settings: catalog name, package dir, version files, gate checks
.config/omp-integration.json what the omp integration checks: commands, TUI steps, a tool call
.github/              CI (gate, Conventional Commits, release, omp integration + its Dockerfile), issue and pull request templates (shared)
CHANGELOG.md          `## Unreleased`, then one section per release; the release notes
```

## Commands

| Command | Purpose |
|---|---|
| `bun install` | Install (use `bun add <pkg>`; never hand-edit dependencies in `package.json`) |
| `bun run check` | `tsc --noEmit` |
| `bun run lint` | `biome check src test scripts` |
| `bun run fix` | `biome check --write src test scripts` |
| `bun run test` | `bun test` |
| `bun run verify` | check + lint + test. **"Done" means you ran this and it passed.** |
| `bun run install-extension` | Register this checkout in `~/.omp/agent/config.yml` (edits the user config; `--dry-run` previews) |
| `bun run screenshots` | Regenerate `docs/images/*.svg` from the real pane program (deterministic; commit the result) |
|`bun run nerd-glyphs`|Re-extract `scripts/nerd-glyphs.json` after adding or changing a Nerd Font icon in `src/` (downloads the pinned font; `--font <ttf>` uses a local copy)|
| `bun scripts/release.ts check` | The release gate: the checks in `.config/release.json` (verify + picture check) |
| `make ci` | Every CI job on the last commit; `git push` runs most of them first (CONTRIBUTING.md, "Checks") |
| `bun scripts/omp-integration.ts [--docker]` | Real omp sessions with the installed extension (`--docker`: newest omp in a container, as CI runs it daily) |
| `bun scripts/release.ts prepare <patch\|minor\|major\|x.y.z>` | Open the release pull request (`--dry-run` previews); see CONTRIBUTING.md |

## Conventions

- README pictures are generated by `scripts/screenshots.ts`: regenerate them (`bun run screenshots`) whenever rendering
  changes, and never edit the SVGs by hand.
- Bun >=1.3.7, TypeScript strict, Biome 2.x. Tabs (width 3), 120 columns, LF, double quotes,
  trailing commas, semicolons. Claude Code formats after every edit (`PostToolUse` hook running
  `bun run fix`). omp does not: a project `.omp/config.yml` cannot enable `lsp.formatOnWrite`
  (tested; only the user config or a `--config` overlay does), so run `bun run fix` before
  `bun run verify`.
- Peer dependency: `@oh-my-pi/pi-coding-agent ^19` (pinned in devDependencies). Re-check the
  API surface against the installed version after an upgrade.
- Registration happens in the factory body; anything that acts (`pi.sendMessage`, `ctx.ui`)
  runs inside `pi.on(...)` / `execute(...)` / command callbacks. Calling an action method
  during factory execution throws `ExtensionRuntimeNotInitializedError`.
- Every behavior change ships with `bun test` coverage. Prefer real behavior over mocking: the settings tests use a
  real temp file, the bridge tests a real pipe/socket; the extension tests drive `createExtension(deps)` through a
  hand-written fake `ExtensionAPI` and an injected bridge/launcher.
- Settings live in `sidebar-extension.json` under `getAgentDir()`; tests always pass an explicit
  temp file, never the real one. `scripts/install.ts` edits the real `~/.omp/agent/config.yml`: use
  `--dry-run`, or point `OMP_CONFIG_PATH` at a scratch file, when exercising it.
- Import host values and types only from the package root `@oh-my-pi/pi-coding-agent` (deep paths break when files
  move; `validate.ts` is deep-imported in a test only). Never import `@oh-my-pi/pi-tui`. Pane code imports nothing from `@oh-my-pi/*`.
- Extension API reference: `../docs/omp-extension-kb/` when this repo sits inside the `omp-extensions`
  meta-repo (optional; index in its `README.md`).
- Commits, pull requests, the changelog and releases follow `CONTRIBUTING.md`, shared by the four mort-sh omp
  extensions: one-line Conventional Commits with no trailers, squash-merged pull requests with Conventional titles, a
  `## Unreleased` changelog line for every user-visible change. Commit when a task is done; never `--no-verify`.

## GitHub Actions

GitHub Actions minutes are limited, so GitHub runs the heavy checks only for a release. Yours run on this machine.

- Run `make ci` before you push. The pre-push hook (`make setup` turns it on) runs the checks too; never skip it.
- Merge with `make ship PR=<number>`, only when asked to. It checks the pull request here first.
- Never add a workflow that starts on a push, a pull request or a schedule. Add new checks to `make ci`.
- Start a hosted run only to cut a release.

## Release

[mort-mart](https://github.com/mort-sh/mort-mart) is the omp catalog users install this extension from
(`omp plugin install omp-sidebar-extension@mort-mart`); it pins each release's commit. Releasing follows
`CONTRIBUTING.md`: `bun scripts/release.ts prepare <patch|minor|major|x.y.z>` opens the release pull request (changelog,
version, gate); merging it makes CI tag `vX.Y.Z`, publish the GitHub release and start mort-mart's sync, which pins the
release in the catalog (it also runs daily). Never tag, bump the version or move mort-mart's pin by hand.

## Worktrees (worktrunk)

Feature work happens in a worktree, not on `main`. On Windows the CLI is `git-wt` (`wt` is
Windows Terminal). Worktrees land in `.claude/worktrees/<branch>` (gitignored) once the user's
worktrunk config has `[projects."github.com/<owner>/<repo>"]` with
`worktree-path = ".claude/worktrees/{{ branch | sanitize }}"`; that key is user-config only, and
without the entry worktrees land beside the repo. Project hooks are in `.config/wt.toml`:

- `pre-start` `bun install --frozen-lockfile`; `post-start` indexes the worktree's code graph.
- `pre-commit` runs `bun run lint`; `pre-merge` runs check + lint + test together
  (`git-wt hook pre-merge` runs that gate on demand); `post-merge` re-indexes the target;
  `pre-remove` drops the graph.

```bash
git-wt switch --create <branch>     # work there
git-wt merge                        # squash, rebase, gate, fast-forward main, remove worktree
```

If `git-wt` stops on hook approval, **stop and tell the user to run `git-wt config approvals
add`**. Never pass `--yes`. Sub-agents get a pre-made worktree: `git-wt switch --create <b>
--no-cd --no-hooks` (then `bun install` there), with the absolute path in their prompt.

## Code graph (`cbm`)

`cbm` queries this checkout's codebase-memory index (scope: `.cbmignore`; each worktree is its
own project). Use it for structure and callers, grep for literals and prose.

```bash
cbm search --name-pattern '.*Settings.*'
cbm trace_path openPane --direction inbound --depth 1
cbm get_code_snippet <qualified_name>
cbm index_repository        # full mode: fast mode skips test files
```

The index does not update itself: re-index after pulling or a large edit. An empty result
usually means the wrong checkout or a stale index (`cbm names -v`, `cbm index_status`), not
missing code. It misses `obj.method()` calls where `obj` is not `self`: grep `\.name\(` too.

## Issue tracking (beads)

Issues live in [beads](https://github.com/steveyegge/beads) (`bd`, prefix `sidebar-`), not in markdown TODOs. `.beads/`
holds the tracked `config.yaml` + `metadata.json`; the Dolt database (`.beads/embeddeddolt/`) is gitignored and lives in
the main checkout. Linked worktrees resolve to that same database (`bd where`), so never `bd init` in one. Issues sync
through the Dolt remote (`refs/dolt/data` on `origin`), not git commits; `.beads/issues.jsonl` is an optional export.

```bash
bd ready                         # unblocked open issues
bd show <id>                     # details + dependencies
bd create "title" -t task -p 2   # new issue (-t bug|feature|task|chore, -p 0 highest .. 4)
bd update <id> --claim           # take it (sets in_progress)
bd close <id> --reason "..."     # done
bd prime                         # full workflow context (a Claude Code SessionStart hook runs it)
```

Do not run `bd dolt push`/`pull` unless asked. Fresh clone: `bd bootstrap` builds the database (from the remote,
else a fresh one).
