# sidebar-extension

Harness-neutral guide: Claude Code, Oh My Pi (omp), Codex and Hermes all read this file.
`CLAUDE.md` imports it and adds only Claude Code specifics.

An [omp](https://omp.sh) coding-agent extension. Right now it holds the starter example: a `greet`
tool, a `/greet` slash command and a `session_start` hook that keep a run count in
`sidebar-extension.json` (in omp's agent dir). `README.md` has setup and usage. The example is a
placeholder: when you replace it, update this intro and the Layout below in the same commit.

## Layout

```
src/extension.ts     entry point (package.json omp.extensions): `greet` tool, `/greet` command, `session_start` hook
src/settings.ts      settings persisted as JSON in omp's agent dir: load (per-field fallback), save
src/render.ts        pure theme-aware render helpers, unit-testable without any ExtensionAPI wiring
scripts/install.ts   `bun run install-extension`: idempotently adds this checkout to ~/.omp/agent/config.yml
test/                bun:test suites for settings and render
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

## Conventions

- Bun >=1.3.7, TypeScript strict, Biome 2.x. Tabs (width 3), 120 columns, LF, double quotes,
  trailing commas, semicolons. Claude Code formats after every edit (`PostToolUse` hook running
  `bun run fix`). omp does not: a project `.omp/config.yml` cannot enable `lsp.formatOnWrite`
  (tested; only the user config or a `--config` overlay does), so run `bun run fix` before
  `bun run verify`.
- Peer dependency: `@oh-my-pi/pi-coding-agent ^18` (pinned in devDependencies). Re-check the
  API surface against the installed version after an upgrade.
- Registration happens in the factory body; anything that acts (`pi.sendMessage`, `ctx.ui`)
  runs inside `pi.on(...)` / `execute(...)` / command callbacks. Calling an action method
  during factory execution throws `ExtensionRuntimeNotInitializedError`.
- Every behavior change ships with `bun test` coverage. Prefer real behavior over mocking
  `ExtensionAPI`: the settings tests use a real temp file, the render tests a hand-written fake theme.
- Settings live in `sidebar-extension.json` under `getAgentDir()`; tests always pass an explicit
  temp file, never the real one. `scripts/install.ts` edits the real `~/.omp/agent/config.yml`: use
  `--dry-run`, or point `OMP_CONFIG_PATH` at a scratch file, when exercising it.
- Extension API reference: `../docs/omp-extension-kb/` when this repo sits inside the `omp-extensions`
  meta-repo (optional; index in its `README.md`).
- Commits: descriptive imperative subjects (`Add ...`, `Fix ...`). Commit when a task is done;
  never `--no-verify`.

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
cbm trace_path renderGreeting --direction inbound --depth 1
cbm get_code_snippet <qualified_name>
cbm index_repository        # full mode: fast mode skips test files
```

The index does not update itself: re-index after pulling or a large edit. An empty result
usually means the wrong checkout or a stale index (`cbm names -v`, `cbm index_status`), not
missing code. It misses `obj.method()` calls where `obj` is not `self`: grep `\.name\(` too.
