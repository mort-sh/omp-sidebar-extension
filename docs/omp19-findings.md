# omp 19.4.9 findings this design rests on

Verified 2026-12-08 against `@oh-my-pi/pi-coding-agent` 19.4.9 (`src/` paths below, abbreviated `SRC/`) unless stated.
"read" = read the file; "grep" = searched with grep; "run" = executed on Windows 11 with Bun 1.4.1 and omp 19.4.9.
Re-verify after every `@oh-my-pi/*` upgrade. Anything not pointed at a line is under [UNVERIFIED](#unverified).

## No non-modal side panel for extensions

- Extension UI methods are `setStatus`, `setWidget`, `setFooter`, `setHeader`, `setTitle`, `onTerminalInput` and `custom`;
  none places a persistent panel beside the transcript. `SRC/extensibility/extensions/types.ts:476` (`onTerminalInput`),
  `:505` (`setStatus`), `:514` (`setWidget`), `:517` (`setFooter`), `:520` (`setHeader`), `:530` (`custom`). Verified by: read.
- The extension guide (the `omp://extensions.md` harness doc; it is not shipped as a file inside the package) lists
  `setFooter` and `setHeader` as "Current no-op methods in this controller" (`omp://extensions.md:1141-1145`) and
  limits `setWidget` to `placement: "aboveEditor" | "belowEditor"` (`:1149-1150`); the type is
  `SRC/extensibility/extensions/types.ts:297` (`WidgetPlacement`). Verified by: read.
- The same guide says child sessions reuse imported factories while "module-level variables remain shared across those
  sessions" (`omp://extensions.md:75`), which supports the shared `globalThis` slot. Verified by: read of the doc, not live.
- `custom()` shows one view with keyboard focus until `done`: an overlay over the transcript or in place of the editor,
  optionally fullscreen (alternate screen), optional mouse reporting. `types.ts:312-325`, doc at `:525-530`. Verified by: read.
- The extension receives a UI facade, not the TUI instance, so the layout cannot be changed from an extension. Source:
  spike run by the research worker (xterm-headless harness, results in the earlier `spike-results.md`): the widget factory
  gets `requestRender/size/suspend`, `SRC/modes/controllers/extension-ui-controller.ts:378`; the layout reads
  `terminal.columns` in `modes/controllers/command-controller.ts:250,607`, `selector-controller.ts:308`,
  `modes/interactive-mode.ts:3774`, and pi-tui renders via `tui.ts` `render(width)` (`:1084`, `:1763`, `:3121`).
  Not re-read for this log; treated as the reason for the separate pane. Verified by: spike (run), lines quoted from it.

## Tool events and the denied-call finding

- `tool_call` fires before execution and may block; `tool_result` after. `SRC/extensibility/extensions/types.ts:2270-2271`
  (handler overloads), event shapes `SRC/extensibility/shared-events.ts:373-443`. Verified by: read.
- A call denied by approval policy throws before `tool_call`: `SRC/extensibility/extensions/wrapper.ts:348-350`.
  A `tool_call` handler that blocks makes the wrapper throw without executing: `wrapper.ts:366-405`.
  `tool_result` is emitted only after execution: `wrapper.ts:613-658`. So denied and blocked calls never produce
  `tool_result`. Verified by: read.
- `tool_execution_end` fires for every settled call, with `isError`: `pi-agent-core/src/agent-loop.ts:3673-3691`
  (`emitToolResult`), forwarded to extensions by `SRC/extensibility/extensions/lifecycle-mirror.ts:174-183`; event type
  `types.ts:1560-1566`. The glue therefore tracks calls in flight by `toolCallId` and fails them from `tool_execution_end`.
  Verified by: read (and a unit test with a fake API).

## Subagent sessions

- Extension factories are rebound to every subagent session; `ctx.agent.kind` is `"sub"` there. `types.ts:779-790`.
  Verified by: read.
- A subagent session's runner is initialised without a mode, so `ctx.mode` is `"print"`, not `"tui"`:
  `SRC/modes/runtime-init.ts:62-67` (`mode = "print"` default) and the subagent call
  `SRC/task/executor.ts:6273-6282` (no `mode` passed); the main TUI passes `"tui"` at
  `SRC/modes/controllers/extension-ui-controller.ts:485`; `ctx.mode` comes from the runner (`runner.ts:1100`, `:2181`).
  The glue forwards tool events whenever a bridge exists, whatever the mode. Verified by: read.
- Subagent sessions run in the same process (the executor builds them with `createAgentSession`, `executor.ts`), so
  `globalThis` is shared; the glue keeps its single bridge in a `Symbol.for` slot on `globalThis`. Verified by: read of the
  executor call path; not observed live (see UNVERIFIED).

## Tool names and inputs used by `src/tool-map.ts`

| `toolName` | Defined | Input used | Result used |
|---|---|---|---|
| `bash` | `SRC/tools/bash.ts:907` | `command` (`BashToolInput`, `bash.ts:596`) | text content, `details.exitCode` (non-zero only) |
| `read` | `tools/read.ts:1520` | `path` (`read.ts:959`), with inline selectors | none |
| `write` | `tools/write.ts:392` | `path`, `content` (`write.ts:138-141`) | none |
| `edit` | `edit/index.ts:526` | `input: string` (`edit/schemas.ts:33-43`) | `EditToolDetails` (`tools/details/edit.ts:63`: `path`, `perFileResults`, `move`, `sourcePath`) |
| `ast_edit` | `tools/ast-edit.ts:171` | `paths` (`ast-edit.ts:44-51`) | `details.files` |
| `grep` | `tools/grep.ts:559` | `pattern`, `path` (`grep.ts:77-85`) | `details.files`, `details.cwd` |
| `glob` | `tools/glob.ts:129` | `path` (`glob.ts:38-45`) | `details.files`, `details.cwd` |

Verified by: read/grep. `find`'s runtime `toolName` and `details.hits[].rel` shape are UNVERIFIED.

- Hashline write/edit targets may be `[path#TAG]`; `unwrapHashlineHeaderPath` strips it (`SRC/tools/hashline-header-path.ts:2,10-12`)
  and is a root export (`SRC/index.ts:86`). Verified by: read.
- Root exports used: `getAgentDir` (`SRC/index.ts:6`), `onThemeChange` via `export * from "./ui/theme/service"`
  (`index.ts:48`, `ui/theme/service.ts:231`). Verified by: read.
- `before_agent_start` event `{reason: "prompt" | "revive", prompt}` (`types.ts:1459-1467`) may return `{ message }`
  (`types.ts:2040-2044`). Contained timers: `ctx.setTimeout/setInterval/clearTimer` (`types.ts:1149-1164`).
  Verified by: read.

## `openTerminal` (tmux / Zellij panes)

- `ctx.ui.openTerminal?(request): Promise<TerminalLaunchResult>`: `types.ts:432`; result `{multiplexer, placement, id?, warning?}`:
  `SRC/subprocess/terminal-launch/types.ts:111-118`. Verified by: read.
- Requests are validated by `validateRequest` (`SRC/subprocess/terminal-launch/validate.ts:15`); `test/launch.test.ts` runs
  our tmux and Zellij requests through it (deep import in tests only). tmux needs an active `TMUX` session or target
  (`tmux.ts:38`); `name` is a capability only some providers declare (`types.ts:13`; our Zellij request sets it, tmux does not).
  Verified by: read and run (unit test).

## Windows Terminal

- `wt` on this user's `PATH` resolves to worktrunk's `wt.exe`, not Windows Terminal, so the glue spawns
  `%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe` by full path. Verified by: run (`where wt`, spawn by full path).
- `wt.exe -w 0 split-pane --vertical --size 0.25 --title T -d <cwd> <program> <args> ; move-focus left`, with `;` as its
  own argv element, spawned with `Bun.spawn` without a shell, opened the pane and returned focus to omp: exit code 0,
  pane connected. Verified by: run (`scripts/wt-smoke.ts`, 2026-12-08).
- `WT_SESSION` is inherited by omp's child processes. Verified by: run (env in the PTY harness).
- `wt.exe` cannot resize a pane that already exists: its command line has `new-tab`, `split-pane`, `focus-tab`,
  `move-focus`, `move-pane` and `swap-pane`, and the size is only `split-pane --size` at creation
  (<https://learn.microsoft.com/en-us/windows/terminal/command-line-arguments>). So `autosize` does nothing in Windows
  Terminal. Verified by: read (vendor docs, 2026-12-09).

## Resizing the pane after launch (`autosize`)

- A program in a tmux pane gets `TMUX` and `TMUX_PANE`; `tmux display-message -p -t "$TMUX_PANE" '#{window_width}'`
  prints the window width and `tmux resize-pane -t "$TMUX_PANE" -x N` sets the pane to exactly `N` columns (tmux 3.5a:
  `99 200`, then `37 200` after `-x 37`). Verified by: run (detached `tmux -L` server, 2026-12-09).
- omp's tmux `openTerminal` runs `tmux split-window -h [-d] -c <cwd> -t <request.target ?? TMUX_PANE> -P -F
  '#{pane_id}' -- <command>` (`SRC/subprocess/terminal-launch/tmux.ts:40-62`). The program it starts sees `TMUX_PANE`
  set to the new pane, which is also the id `split-window -P` prints, not omp's pane: the same argv run from a process
  with `TMUX_PANE=%0` printed `%1`, and the new pane's `$TMUX_PANE` was `%1`. Verified by: read and run (detached
  `tmux -L` server, 2026-12-09). So the pane targets its own `TMUX_PANE`, and the glue asks for auto-sizing only on
  that launch path; a custom `launch` would hand the pane omp's inherited `TMUX_PANE`.
- `bun src/pane/main.ts --demo <dir>` in a tmux split of a 200-column window went from 99 to 30 columns at start
  (`size` 0.25, so at most 50), to 50 when a folder with a long file name opened, back to 30 when it closed, and fitted
  again after `resize-window -x 160` (40 with the folder open). After `resize-pane -x 70` by hand it stayed at 70 through
  further opens and closes. Verified by: run (detached `tmux -L` server, 2026-12-09).
- Zellij resizes in steps only: `zellij action resize [right|left|up|down|+|-] --pane-id <id>`, with the pane's id in
  `ZELLIJ_PANE_ID` (<https://zellij.dev/documentation/cli-actions.html>). There is no absolute width, so `autosize` has
  no Zellij sizer. Verified by: read (vendor docs, 2026-12-09); Zellij was not installed to run it.

## IPC and PTY on Windows

- Named pipes `\\.\pipe\<name>` work with `node:net` under Bun 1.4.1 (listen and connect), with token-first-line
  authentication, queueing and close. Verified by: run (`test/bridge.test.ts`, `scripts/e2e-smoke.ts`).
- `Bun.spawn(..., { terminal: { cols, rows, data } })` gives a real PTY on Windows with `proc.terminal.write`. Verified by:
  run (`scripts/pane-smoke.ts`, `scripts/e2e-smoke.ts`, `scripts/omp-smoke.ts`).

## UNVERIFIED

| Item | What would verify it |
|---|---|
| `\;` escaping of a literal semicolon inside a `wt.exe` argument (the separator form is verified) | spawn `wt.exe` with an argument containing `;` and see whether it splits |
| Real tmux and Zellij launches through `openTerminal` (only request validation is run) | run omp inside tmux and Zellij, run `/filetree`, observe the pane and `result.id` |
| macOS and Linux (unix socket in a 0700 temp dir, `tmux resize-pane`, `xdg-open`/`open`) | run the test suite and `scripts/e2e-smoke.ts` there |
| `find`'s runtime `toolName` and `details.hits[].rel`; `ast_edit` `details.files` shapes | run each tool in omp and log the `tool_result` event |
| Subagent sessions share `globalThis` with the main session and report `ctx.mode === "print"` | log `ctx.mode`, `ctx.agent.kind` and a `globalThis` marker from a `task` subagent (see `scripts/host-smoke.ts` for the main-session part) |
| Pane width ratio: wt `--size` fraction and the reported `width` message (tmux now reports against `#{window_width}`) | measure with a known window width |
| Zellij resizing: the step size of `zellij action resize --pane-id`, the first Zellij version with `--pane-id`, and `ZELLIJ_PANE_ID` in a pane opened through `openTerminal` (`autosize` has no Zellij sizer until then) | in Zellij, run `zellij action resize --help` and resize the pane by id |
| Auto-sizing through the real extension in omp under tmux (only `--demo` in tmux and the fake sizer are run) | run omp in tmux with `autosize on`, `/filetree`, open folders, then drag the divider |
| What tmux does with a `resize-pane -x` below its minimum pane width (the pane treats any resize within 1 s of its own request at the same window width as that request) | resize-pane to 1 column and read `#{pane_width}` |
| Spike claims about the TUI render path (lines quoted from the earlier spike) | re-read those lines after an upgrade |
| Behaviour with several omp processes sharing one terminal window | open two omp sessions and `/filetree` in both |
