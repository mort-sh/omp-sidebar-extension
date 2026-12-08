# Sidebar Extension

Right-hand sidebar for omp: file tree, git status and activity, ported from the Claude Code sidebar mod

## What's here

- `src/extension.ts` — the extension entry point (`package.json`'s `omp.extensions` points at
  it). Registers:
  - `greet` tool — callable by the LLM.
  - `/greet` slash command — same behavior, invoked by the user.
  - `session_start` hook — notifies once per session and bumps a persisted run count.
- `src/settings.ts` — JSON-file settings persistence in omp's agent dir (`getAgentDir()`),
  with field-by-field fallback to defaults on a missing/malformed file.
- `src/render.ts` — pure, theme-aware rendering helpers kept separate from `extension.ts` so
  they're unit-testable without any TUI or `ExtensionAPI` wiring.
- `scripts/install.ts` — idempotently adds this repo's absolute path to the `extensions:`
  array in `~/.omp/agent/config.yml`, so the extension loads in every session.
- `test/` — `bun:test` suites for `settings.ts` and `render.ts`.
- `AGENTS.md` (`CLAUDE.md` imports it) — the agent guide: layout, commands, conventions, and the
  worktree and code-graph workflow. Keep it in step with the code.
- `.config/wt.toml` — [worktrunk](https://worktrunk.dev) project hooks: `bun install` in new
  worktrees, lint before commit, check + lint + test before merge, code-graph indexing.
- `.claude/settings.json` — Claude Code permissions (the `bun run` gate and read-only `cbm`/git
  pre-approved, destructive commands denied) and a hook that runs `bun run fix` after every edit.
- `.cbmignore`, `.gitignore`, `.gitattributes` — code-graph scope, ignored per-machine state
  (worktrees, local Claude settings, `.env`), LF line endings.

## Writing your extension

Replace the example tool, command, and hook in `src/extension.ts` with real behavior. Keep the
pattern: registration only in the factory body; runtime actions inside `pi.on(...)`,
`execute(...)`, and command `handler(...)` callbacks (calling action methods like
`pi.sendMessage()` during factory execution throws `ExtensionRuntimeNotInitializedError`).
Then update the sections below to describe the real tool/command/widget.

## Setup

```sh
bun install
bun run install-extension   # add this repo's path to ~/.omp/agent/config.yml
```

Or load it for a single session without installing: `omp --extension /path/to/this/repo`.

## Usage

- As a tool: the LLM can call `greet({ name })` and receives a greeting plus the running
  invocation count.
- As a slash command: `/greet <name>` sends the same greeting into the conversation and shows
  a themed notification.

## Development

```sh
bun run check    # tsc --noEmit
bun run lint     # biome check
bun run fix      # biome check --write (same paths as lint)
bun run test     # bun test
bun run verify   # check + lint + test
```

- `test/settings.test.ts` covers `loadSettings`/`saveSettings`: missing file, malformed JSON,
  partially-invalid fields, and a round trip — all against a real temp file, no mocking.
- `test/render.test.ts` covers `renderGreeting` against a hand-written fake `Theme` exposing
  only the `fg` method the function under test touches.

## Verifying the install

```sh
omp plugin list --json     # if installed as a managed plugin
omp plugin doctor          # health check
echo "" | omp -p --no-tools --mode=json   # from another directory: expect a clean session event
```
