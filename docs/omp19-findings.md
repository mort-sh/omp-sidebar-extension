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
- `split-window -c` is not always honoured. One long-running tmux 3.8 server on macOS, whose own directory had been moved
  to `~/.Trash`, started every pane there for `-c` a project, `/` and `/usr` alike; bun then exits 1 with "The current
  working directory was deleted", so the pane closes at once and the glue reports 20 s later that it did not start. A
  `cd` to an absolute path in the pane's own process works there, so the glue starts the tmux pane through `/bin/sh`,
  which changes to the session's directory first (`startIn`). Verified by: run (throwaway sessions on that server,
  2026-12-23). UNVERIFIED: why that server ignores `-c`; a new 3.8 server whose directory was trashed honours it.
- `bun src/pane/main.ts --demo <dir>` in a tmux split of a 200-column window went from 99 to 30 columns at start
  (`size` 0.25, so at most 50), to 50 when a folder with a long file name opened, back to 30 when it closed, and fitted
  again after `resize-window -x 160` (40 with the folder open). After `resize-pane -x 70` by hand it stayed at 70 through
  further opens and closes. Verified by: run (detached `tmux -L` server, 2026-12-09).
- Zellij resizes in steps and only says where a pane landed when asked: see the next section.

## Zellij panes and resizing (`autosize`)

Run 2026-12-10 on macOS (darwin 25.6.0, arm64) with Bun 1.4.4 and the official `zellij-aarch64-apple-darwin.tar.gz`
release binaries of Zellij 0.46.1 (the latest, 2026-11-24), 0.44.0 and 0.43.1, each matching the `.sha256sum` published
with its release (0.46.1: `b1a5f508d9876e28bb24ae095ddea3168a74522b8ddb6b1b9f556dfd0b0f7758`). Zellij ran in a PTY
(Bun's `terminal` spawn option, `@xterm/headless`) with `HOME`, `TMPDIR` and `ZELLIJ_CONFIG_DIR` in a temp dir, as
`scripts/zellij-smoke.ts` does. Outputs below are trimmed.

- omp's Zellij `openTerminal` runs `zellij action new-pane --direction right [--tab-id <t>] --name <n> --cwd <cwd>
  [--no-focus] -- <command>` and turns the printed id into `terminal_<n>` (`SRC/subprocess/terminal-launch/zellij.ts:127-153`);
  it refuses `--no-focus` (our unfocused open) before Zellij 0.45.0 (`zellij.ts:23`). Verified by: read.
- The program in a new pane gets that pane's own id. From a shell pane (`ZELLIJ_PANE_ID=0`), `zellij action new-pane
  --direction right --name 'File Tree' --cwd /tmp --no-focus -- <script>` printed `terminal_1` (exit 0) and the script
  saw `ZELLIJ=0`, `ZELLIJ_PANE_ID=1`, `ZELLIJ_SESSION_NAME=probe`, `ZELLIJ_SESSION_ID=d5414bff95a3` (0.44.0 sets no
  `ZELLIJ_SESSION_ID`) and `stty size` `27 60`. Verified by: run.
- `zellij action list-panes --json` lists every pane with `id`, `is_plugin`, `is_focused`, `is_floating`,
  `is_suppressed`, `is_selectable`, `tab_id`, `pane_x`, `pane_y`, `pane_columns`, `pane_rows` and
  `pane_content_columns`, the columns the program sees (`60` for the pane whose `stty size` said `60`; a frame or the
  divider makes it smaller than `pane_columns`). Terminal and plugin ids overlap (`plugin_0` and `terminal_0` both list
  `"id": 0`). `zellij action list-tabs --json` gives each tab's `tab_id` and `viewport_columns`, its pane area
  (`"tab_id":0,"viewport_columns":120,"display_area_columns":120` in a 120-column terminal). Same fields in 0.44.0 and
  0.46.1; the tests keep both recordings. Verified by: run.
- `zellij action resize <increase|decrease> <left|right|up|down> --pane-id terminal_1` resizes that pane, not the
  focused one, and the focused pane keeps `"is_focused": true`. It prints nothing and exits 0. There is no absolute
  size: each request moves the border by 5% of the tab's pane area, rounded Zellij's way. From a 60/60 split of 120
  columns `increase left` gave 54/66, then 48/72; `decrease left` 54/66 again. Steps were 5 columns at 100, 10 at 200,
  4 at 80, and 8 or 7 at 157 (149, 141, 133, 126, 118, ...). `increase right` on the rightmost pane shrank it (66 to
  60), so the sizer only moves the border it shares with a neighbour. Verified by: run (0.46.1 and 0.44.0).
- At a limit nothing moves and the exit code is still 0: `decrease left` stopped at 6 columns in a 120-column tab, and
  `increase left` stopped once the neighbour was down to 6 (`114/114` twice). Only the width read back shows it.
  A `list-panes` run right after a `resize` already shows the new geometry (every step of the runs above). Verified by: run.
- Failures: outside a session every `zellij action` prints `There is no active session!` and exits 1; `--pane-id
  terminal_99` prints `Pane with id Terminal(99) not found`, exit 2. With one session running,
  `ZELLIJ_SESSION_NAME=nope zellij action list-panes --json` still answered from it (exit 0). Verified by: run (0.46.1).
- Zellij 0.43.1 has neither command: `zellij action list-panes --json` printed `error: The subcommand 'list-panes'
  wasn't recognized` and `zellij action resize increase left --pane-id terminal_1` printed `error: Found argument
  '--pane-id' which wasn't expected`, both exit 2. The changelog dates both to 0.44.0 ("`zellij action list-panes`",
  "add --pane-id and --tab-id to all relevant CLI actions"). So auto-sizing needs Zellij 0.44.0, and omp's unfocused
  open 0.45.0. Verified by: run and read (`CHANGELOG.md` of zellij-org/zellij).
- What that means for omp on Zellij 0.44.x: the glue opens the pane unfocused at session start and after
  `/filetree-config` (`openPane(ctx, false)`, `src/extension.ts`), which omp refuses before 0.45.0 with "zellij
  new-pane --no-focus requires Zellij 0.45.0 or newer (found 0.44.x)" (`SRC/subprocess/terminal-launch/zellij.ts:23,
  66-77`), shown as a warning; `/filetree` opens it focused, which 0.44 allows. Verified by: read (omp not run in Zellij).
- Command latency, 8 runs each against a two-pane session from outside it: on 0.46.1 `list-panes --json` 25-34 ms
  (median 28), `list-tabs --json` 24-36 ms, `resize ... --pane-id` 24-32 ms; on 0.44.0 `list-panes --json` 179-205 ms
  (median 193), `list-tabs --json` 18-25 ms, `resize` 18-29 ms. The review measured `list-panes` at 305-336 ms on
  0.44.0. So a six-step fit (a read, six steps, a read-back) takes about 0.25 s on 0.46.1 and 0.5-0.8 s on 0.44.0: a
  resize can start while it runs. One against the steps is the user's (the pane withdraws its request); one the same
  way is seen as someone else's move, but with an own step possibly still landing the final width is unknown, so it is
  not saved and is fitted over (the pane stops its steps and fits again from where it lands).
  Verified by: run (2026-12-10).
- Zellij hands the `TMUX`/`TMUX_PANE` of the terminal it was started in to its panes: started with
  `TMUX=/private/tmp/tmux-501/default,4242,0 TMUX_PANE=%7`, a pane of a 0.46.1 and of a 0.44.0 session saw both, next
  to its own `ZELLIJ_PANE_ID=1`. tmux's `display-message -p -t <pane> '#{window_width} #{pane_width}'` answers both
  widths at once (tmux 3.5a, a 200-column window split in two: `%0: 200 100`, `%1: 200 99`). So the pane uses the
  sizer whose pane is as wide as its terminal, tmux first. Where the Zellij pane is as wide as the tmux pane around it
  (alone in its tab, without a frame) that is tmux, whose pane holds all of Zellij; Zellij's own sizer reads no window
  there anyway (no neighbour). The glue always opens the sidebar beside omp, so only a pane started by hand gets there.
  Verified by: run (the variables and widths); the frameless case is inferred from the code, not run.
- Start-up: omp's tmux `openTerminal` is a plain `split-window -h [-d]` with no size
  (`SRC/subprocess/terminal-launch/tmux.ts:56-62`), and the glue resizes the new tmux pane only with `autosize` off
  (`src/extension.ts:304`), so the glue never resizes a pane that auto-sizes. Anything else that resizes the pane as it
  starts (a tmux layout hook, Zellij re-laying out a tab, the window) is seen by the multiplexer first: the pane's first
  window read can report a width the program has not been told about yet. Before the second review that read found no
  matching pane, auto-sizing never started and the resize's settle was reported as the user's width (the harness: pane
  40 of 200 while the program still had 80, the resize 30 ms later: `{t:"width", columns: 40, of: 200}`, no request).
  Verified by: read, and run in the unit tests' fakes (no real start-up resize was caught).
- 0.46.1 opens a first-run "Welcome to Zellij" desktop wizard over the first pane, with "Copy Zellij to a Permanent
  Folder" and "Install Zellij.app" ticked and Enter approving; Esc dismisses it. Input typed into a new session before
  it is dismissed lands in the wizard. Verified by: run.
- `scripts/zellij-smoke.ts` (160x40 PTY, sidebar opened with omp's `new-pane ... --no-focus` from the shell pane,
  `--demo` with `size` 0.25), after the second review's fixes, on 0.46.1: opened at 80 columns, fitted to 32 (six
  `resize decrease left` steps of 8; at most 40, at least 30), 40 with a folder of long names open, 32 again when it
  closed, 30 after the terminal shrank to 120 columns, 24 after the resize keys in the shell pane (Ctrl n, l, Enter) and
  still 24 through another open and close. The shell pane kept the focus throughout. The `zellij` commands the sidebar
  ran: 12 at start (`list-panes`, `list-tabs`, `list-panes`, 6 steps, `list-panes`, then `list-panes`, `list-tabs` for
  the settle), 5 per later fit, 7 for the window change, 2 for the resize by hand, none in 5 idle seconds or after the
  resize by hand. On 0.44.0 (a two-pane layout, since it has no `--no-focus`): 78 → 30 → 38 → 30 → 28 (120 columns,
  where 0.44.0 landed a five-step shrink on 28 though the pane's estimate kept to the 30 target or more) → 22 by hand,
  then no more resizes. On 0.43.1 the sidebar ran one `zellij action list-panes --json` (exit 2) and kept its width.
  Verified by: run.
- `scripts/zellij-smoke.ts --during` presses Ctrl n, -, Enter in the shell pane (against the sidebar's shrinking steps)
  as soon as its first step starts. On 0.46.1 the sidebar ran 1 of its 6 steps (2 in both earlier runs), on 0.44.0 2,
  then read the window once for the settle and stopped: it stayed at the user's 120 (0.46.1; 112 earlier) or 110
  (0.44.0) columns through a folder opening and closing, and the shell pane kept the focus. (In `--demo` there is no
  glue, so the `width` report itself is not seen; the unit tests check it.) Verified by: run.
- `scripts/zellij-smoke.ts --during-with` instead runs one `zellij action resize decrease left --pane-id terminal_1`
  (the sidebar's own way) as soon as its first step starts. Before the second review the sidebar ran its remaining
  steps from there, landed one step past its goal, took that for the user's and stopped fitting (the review: 24 on
  0.46.1, 22 on 0.44.0, staying there). Now, on 0.46.1, the command log shows its first step, the extra one, its second
  step and no more (so it saw 56, past the reach of its two steps), a window read for the settle, then a new request of
  three steps: it settled on 32, went to 40 with the folder open and back to 32. On 0.44.0 the same commands: 30, 38
  open, 30 closed. Five steps of the sidebar's own each time, focus kept. Verified by: run.
- Zellij lands a grow a column under the pane's estimate when the width it keeps is a fraction under the one it shows
  (the review: a 171-column tab, from 22, one step asked for 31, landed on 30, on 0.46.1 and 0.44.0). A grow cut short
  by the cap can then end a whole step short of a width that still fits (a 202-column tab, cap 91: 81 instead of 91).
  The pane now decides again from a landing more than a column under its target (`fittedLanding`, `src/pane/fit.ts`);
  `test/fit.test.ts` runs the rule as a closed loop against a model of Zellij's unrounded width. Verified by: the
  review's runs (not repeated here) and the unit tests.

## The inline view (`ctx.ui.custom` with a rows object)

Without a split-pane host the pane program runs headless (`--inline`) and the glue draws its `frame` messages in a
`custom()` view. Facts it rests on (read in 19.4.9; "probe" = a probe extension in the omp 19.6.1 binary on PATH, run
in a 100x30 PTY through `@xterm/headless`, no prompt sent, 2026-12-14):

- Rows objects as views and widgets, and the factory's `ui` host (`requestRender`, `size`, `suspend`), came with omp
  19.2.0 ("UI factories receive a lightweight UI host", `@oh-my-pi/pi-coding-agent` `CHANGELOG.md:993-995`); the
  inline view needs 19.2.0 or newer. The peer range stays `^19`. Verified by: read.
- A rows object is `{ render(width), handleInput?, dispose? }` (`SRC/extensibility/extensions/render-types.ts:18-27`);
  the factory gets `ui` with `requestRender`, `size`, `suspend` (`:48-61`) and `done`
  (`SRC/extensibility/extensions/types.ts:327-332`); options `{ overlay, fullscreen, mouse, onHandle, signal }` (`:313-324`).
- Without `overlay` the view goes in the composer's place (`SRC/modes/controllers/extension-ui-controller.ts:1672-1675`);
  `onHandle` is called only for overlays (`:1676-1693`, `types.ts:320`; probe: not called). An overlay off Tern is full
  width at the bottom edge (`modes/controllers/extension-ui-blocks.tsx:13-24`) and covers the transcript.
- Another dialog in the composer's place (a tool approval, `ask`, `ui.select`) closes the open one without settling its
  `custom()` promise (`SRC/modes/interactive-mode.ts:6677-6678`: `showEditorAreaDialog` first calls
  `this.#editorAreaDialog?.close()`); the rows object's `dispose` is then the only signal (`render-output.tsx:125-131`).
  The glue treats `dispose` as the view going away. Verified by: read, and the rig test that drops a view that way.
- Rows are cut to `width` (`SRC/ui/extensions/render-output.tsx:103-106`; probe: yes). Taller than the screen: the
  composer-place view keeps its last rows (pi-tui `term/backend.ts:1497-1503`; probe: rows 30-59 of 60), an overlay or
  fullscreen view its first (`backend.ts:1106-1112, 1140-1142`; probe: rows 0-29). The glue therefore asks for fewer rows
  than the screen has.
- `handleInput` gets each key's raw bytes (releases dropped) and each paste as `\x1b[200~…\x1b[201~`
  (`render-output.tsx:137-153`; probe: `j`, `\x02`, `\x1b[98;5u`, `\x1b`, `\x1b[A` and a paste arrived byte for byte).
- No mouse reaches a rows object: its canvas has no `onMouse` (`render-output.tsx:137-153`) and `onTerminalInput`
  forwards keys and pastes only (`extension-ui-controller.ts:1706-1716`). Probe: an SGR click reached neither.
- Extension shortcuts are looked up only by the composer's key handler (`SRC/modes/controllers/input-controller.ts:745`,
  `:836-868`), so while the view has focus Ctrl+B reaches `handleInput`, not the shortcut (probe: yes; after closing,
  the shortcut fired). The glue handles Ctrl+B there itself.
- omp turns on kitty keyboard flags 1|4 (disambiguate, alternate keys) where the terminal supports them, else xterm
  modifyOtherKeys (pi-tui `driver/process/terminal-input.ts:1073-1077`), so Esc, Ctrl+letters and Alt chords arrive as
  `CSI … u` or `CSI 27;m;cp ~`; `src/pane/input.ts` decodes both to the legacy events. Kitty and Ghostty add Caps Lock
  (64) and Num Lock (128) to the reported modifier; omp masks them (pi-tui `driver/input/keys.ts`, `LOCKS`), and so do
  the pane's decoder and the glue's hide-key check. Under the disambiguate flag keypad keys arrive as kitty's keypad
  code points 57399-57426; the pane decodes them as omp does (`driver/input/keys.ts:205-235`). xterm's modifyOtherKeys
  reports Shift+letter with the shifted keysym (`CSI 27;2;72~` for Shift+H; invisible-island.net/xterm/modified-keys.html,
  "How It Works": case conversion happens before the keysym is used), kitty with the unshifted key: both are accepted.
- `custom()` only mounts UI (`extension-ui-controller.ts:1630-1700`); a handler that does not await it returns at once.
  Real omp run (`scripts/omp-smoke.ts`, no prompt) at 80x30, 140x40 and 200x50: Ctrl+B shows the tree under the
  transcript, keys reach it, Ctrl+B hides it and the composer takes text, `/filetree src` shows it and replies, Ctrl+C
  closes it. One real model turn with the tree open (`scripts/inline-turn-smoke.ts`, omp 19.6.1, 2026-12-14): the
  transcript above the open tree went through 5 states (the prompt, Working…, the `Read alpha/beta/deep.ts` block, the
  reply `done`), and the tree opened `alpha/beta` down to `deep.ts`, so the agent turn and the tool events kept running
  while the view held the keyboard. That run inherited `NO_COLOR=1` from the agent's shell, so neither omp nor the pane
  drew colour and the read shimmer could not be seen there; `test/inline-pane.test.ts` shows the shimmer colours in
  the frames of a real `--inline` pane for a read. The script now drops `NO_COLOR`.
- `setWidget` rows factories have no row cap (the 10-line cap is for string arrays, `SRC/ui/dock/widgets.tsx:32-33`;
  probe: 15 rows) and repaint through `ui.requestRender()` (probe: yes); `/new` and `/resume` clear widgets
  (`extension-ui-controller.ts:428-432`, `:470`).
- An unhandled rejection or uncaught exception in omp's process ends the session (`pi-utils/src/postmortem.ts:844-884`):
  why the tree stays a separate process here too.

## Herdr, cmux and Orca panes

Read in 19.4.9 and diffed against the 19.6.1 package (`npm pack @oh-my-pi/pi-coding-agent@19.6.1
@oh-my-pi/pi-tui@19.6.1`, 2026-12-14): `terminal-launch/{herdr,cmux,orca,validate,shared,types,providers}.ts`,
`utils/shell-quote.ts` and pi-tui `driver/mux/detect.ts` are identical; only `zellij.ts` changed (its version parsing).
Runs on macOS 25.6 arm64 with Herdr 0.9.5 (`~/.local/bin/herdr`), Orca 1.4.306 (`/usr/local/bin/orca`, headless runtime
`orcad 0.1.0+7887fa159e9e`) and the omp 19.6.1 binary. cmux is not installed (`which cmux`: nothing, no `cmux.app`), so
nothing about cmux was run. The owner's Herdr desktop app (herdr-core) was running and was not touched; every run used a
private instance.

How each was run in isolation:

- Herdr: `herdr` in a PTY (Bun's `terminal` spawn, `@xterm/headless`) with `HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME`
  and `TMPDIR` in a temp dir and every `HERDR*`/`HC_*`/`TMUX*`/`ZELLIJ*`/`XDG_*` variable dropped. `herdr status` then
  names `<temp>/config/herdr/herdr.sock`, and the CLI reaches only that server. `onboarding = false` in its
  `config.toml` skips the first-run dialog. Verified by: run.
- Orca: `ORCA_SERVE_RUNTIME=orcad orca serve --bind 127.0.0.1 --port <p> --no-pairing --json` with `HOME`,
  `ORCA_USER_DATA_PATH` and `TMPDIR` in a temp dir: "Orca's headless server is running from a temporary profile", no
  window. `orca status --json` in that environment reports `runtime.state: "ready"` for it (and `"not_running"` before it
  started). Its terminal daemon outlives `serve` and is killed by pid at the end. Verified by: run.

omp's side (read):

- `ctx.ui.openTerminal` is `launchTerminal` (`SRC/modes/controllers/extension-ui-controller.ts:350`), which validates
  every request (`SRC/subprocess/terminal-launch.ts:49`) and calls the provider. Detection markers: Herdr
  `HERDR_ENV=1` or `HERDR_{PANE,TAB,WORKSPACE}_ID`, cmux `CMUX_WORKSPACE_ID`/`CMUX_SURFACE_ID`/`CMUX_REMOTE_TRANSPORT`,
  Orca `ORCA_PANE_KEY` with `ORCA_WORKTREE_ID` (pi-tui `driver/mux/detect.ts:16-29`); precedence herdr, tmux, screen,
  zellij, cmux, wmux, then Orca last "so a multiplexer running inside them wins" (`detect.ts:32`, `:54-60`, header
  `:1-9`). None is a root export, so `src/launch.ts` carries its own copy of the markers it needs.
- Herdr TUI (`SRC/subprocess/terminal-launch/herdr.ts`): pane placement takes `direction` right/down and `focus`, no
  shell grammar (`:16-25`); it writes the argv to a self-deleting script and types `/bin/sh <script>` (`:43-61`), runs
  `herdr pane split <target ?? HERDR_PANE_ID> --direction right --cwd <cwd> [--focus|--no-focus]`, then
  `herdr pane run <id> <line>` (`:100-134`); `result.id` is the new pane id (`:126`). Refused on Windows (`:242-244`);
  `HERDR_*` wins over `HC_TERMINAL_ID` (`:246-247`). The desktop app path (`HC_TERMINAL_ID`, `hc run`) refuses
  `direction` and `focus` (`:193-199`): it places the terminal itself.
- cmux (`cmux.ts`): pane placement needs `shellGrammar: "posix"` and types `cd <cwd> && <argv>` built by
  `quotePosixArgvAsciiSafe` (`:14-15`, `:53`; `SRC/utils/shell-quote.ts:47-51`) via `cmux --json new-split right
  [--workspace W] --surface S --command <text> [--focus true|false]` (`:53-62`); needs `CMUX_WORKSPACE_ID` or
  `CMUX_SURFACE_ID` (`:45-47`); `result.id` is `pane_id`/`pane_ref` (`:67`), not the surface.
- Orca (`orca.ts`): pane placement has no `focus` (`:16-23`) and needs `shellGrammar: "posix"`; it resolves omp's
  terminal handle from `ORCA_PANE_KEY`/`ORCA_WORKTREE_ID` with `terminal list` (`:71-157`), then runs
  `<cli> terminal split --terminal=<handle> --direction=horizontal --command=<cd … && …> --json` (`:166-178`);
  `result.id` is the new terminal's handle (`:183`). The CLI is `ORCA_CLI_COMMAND`, `orca-dev` with
  `ORCA_DEV_REPO_ROOT`, else `orca` (`:36-44`).
- `validateRequest` refuses a cmux/Orca request without `shellGrammar: "posix"` and a Herdr/tmux/Zellij request with it
  (`validate.ts:118-127`), `focus` on Orca panes (`:110-112`), and control bytes in shell-input argv (`:61-66`).
  `test/launch.test.ts` runs our three requests through it and through `createTerminalLauncher` with a CLI runner that
  answers with the recorded output below (`test/mux-fixtures.ts`).

Herdr, run (private session, Herdr 0.9.5):

- A pane's shell is `$SHELL` (`-sh` with `SHELL=/bin/sh`; `herdr --default-config`: "Empty means $SHELL, then
  /bin/sh") and gets `HERDR_ENV=1`, `HERDR_PANE_ID`, `HERDR_TAB_ID`, `HERDR_WORKSPACE_ID`, `HERDR_SOCKET_PATH`,
  `HERDR_BIN_PATH`. Started with `TMUX`, `TMUX_PANE`, `ZELLIJ`, `ZELLIJ_PANE_ID` and a marker variable set, its pane saw
  only the marker: Herdr drops the tmux and Zellij variables, so a Herdr inside tmux or Zellij is found as Herdr, and a
  tmux or Zellij started inside Herdr carries both and is found as tmux or Zellij (tmux and Zellij first, as required).
- omp's Herdr backend (`createTerminalLauncher`, real CLI) from a process with the shell pane's variables: `herdr pane
  split w1:p1 --direction right --cwd … --no-focus` answered `{"result":{"pane":{"pane_id":"w1:p2",…}}}`, then `herdr pane
  run w1:p2 "/bin/sh /…/omp-herdr-Q3tOTV/launch"`; the result was `{multiplexer:"herdr",placement:"pane",id:"w1:p2"}`.
  The program saw `HERDR_PANE_ID=w1:p2` (its own pane, not omp's), and its parent was `/bin/sh` (the script) under the
  pane's interactive shell. When it exited, pane `w1:p2` stayed, with the shell prompt: the leftover shell is real.
  `--no-focus` kept the focus on `w1:p1`.
- `herdr pane close "$HERDR_PANE_ID"` typed into a pane closed that pane (it left `pane list`); `herdr pane close w1:p2`
  afterwards: `{"error":{"code":"pane_not_found"}}`, exit 1. `herdr --skill`: "Closed tab and pane IDs are not reused",
  and a moved pane's process keeps resolving its old id. So the sidebar's own `HERDR_PANE_ID` always names its pane.
- Size: `pane split` without `--ratio` splits in half (`ratio 0.5`, 67/67 of 134). `herdr pane layout --pane <id>` gives
  the tab's `area`, every pane's `rect` and every split's `direction`, `ratio` and `rect`; a split's left part is
  `round(width * ratio)` columns (134 at 0.4 → 54, at 0.45 → 60, at 0.7 → 94, nested 121 at 0.5 → 61). `herdr pane
  resize --pane <id> --direction left|right --amount a` moves the divider by `a` of the split's width (0.5 → 0.4 → 0.3
  with `left 0.1` on the right pane; default amount 0.05; the sign of `a` is ignored), the ratio stays within 0.1-0.9
  (`right 5` → 0.9), and on a pane with a neighbour on its right `--direction right` moves that right border instead
  (the nested pane: `left 0.1` moved its own split 0.5 → 0.4, `right 0.2` changed nothing, the outer split being at 0.9).
  Each call answers with the new layout. Timing: `pane layout` 9-28 ms, `pane resize` 10-18 ms.
- What the program sees is narrower than the rect, by an amount the layout does not report: 77 columns in an 80-column
  rect, 51 in 54, 24 in 27, 10 in 13, but 133 for a lone pane of 134; Herdr's `[ui]` settings `pane_borders`,
  `pane_outer_borders`, `pane_scrollbars` and `pane_gaps` change it (`herdr --default-config`).
- Herdr's default prefix is `Ctrl+B`; in a pane running `cat -v`, `Ctrl+B Ctrl+B x` printed `^Bx`: pressing it twice
  forwards one, as in tmux.
- `scripts/herdr-smoke.ts` (real omp 19.6.1 with this extension in the private Herdr, 200x50, a shell pane in a second
  tab, `start on`, `size` 0.25), 13 of 13 passed: start on opened `w1:p3` with the focus kept on omp's `w1:p1`, at 44
  columns of a 174-column tab (0.25), drawing the tree; `Ctrl+C` in it closed `w1:p3` (no pane left); `/filetree` opened
  `w1:p4` with the focus; `/sidebar toggle` closed it; `/sidebar size 0.35` closed the running pane and opened the next
  at 61 of 174; ending omp closed the last one; omp's pane and the other tab's pane survived each close.
  Verified by: run (2026-12-14).
- The same smoke after the review, with a check that `size` is still 0.25 once the first pane settled: before the fix
  it read `0.24277456647398843` (42/173: the pane saw the glue's own resize, 44 rect columns, as 42 of omp's 173 and
  reported it as a hand resize, saved 0.8 s later), and the restarted pane stayed at 87 of 174 (Herdr's half): the old
  pane closed itself only after the next split, which then had it on its right, where the resize argv does not shrink.
  The glue now takes the pane's first `width` report within 5 s of its own resize as that resize (not saved), and a
  `/sidebar` restart closes the running Herdr or Orca pane by its id (`herdr pane close`, `orca terminal close`) before
  it splits the next. Then 14 of 14 passed: `size` 0.25 kept, the restart at 61 of 174. Verified by: run (2026-12-14).

Orca, run (private headless runtime, Orca 1.4.306):

- `orca terminal create --help`: "macOS and Linux execution hosts spawn the login shell". With `SHELL=/bin/sh` in the
  runtime's environment, a new terminal's shell was `-/bin/sh` with `SHELL=/bin/sh`, `TERM_PROGRAM=Orca`,
  `ORCA_PANE_KEY`, `ORCA_WORKTREE_ID`, `ORCA_TAB_ID`, `ORCA_TERMINAL_HANDLE` (its own handle) and `ORCA_CLI_COMMAND`
  (`<profile>/cli/bin/orca`).
- omp's Orca backend (real CLI): `terminal list --worktree=id:<id> --json`, then `terminal split
  --terminal=term_145ae6a6-… --direction=horizontal --command=cd '/tmp/ors-…/proj' && '/bin/sh' '/tmp/ors-…/probe.sh'
  --json`, answering `{"ok":true,"result":{"split":{"handle":"term_b8befd48-…","leafId":"ee4dd113-…",…}}}`. The program
  saw `ORCA_TERMINAL_HANDLE=term_b8befd48-…` (its own), its parent was the pane's login shell, and after it exited the
  terminal stayed at a shell prompt: the leftover shell is real here too. `orca terminal close --terminal
  "$ORCA_TERMINAL_HANDLE"` typed into it removed it from `terminal list` (the close itself exits 143: it is killed with
  its terminal).
- In the headless runtime the tab's `activeLeafId` became the new pane's leaf after the split, and `orca terminal switch
  --terminal=<omp's>` answered `navigated: false` (there is no window). Pane widths do not exist there (every terminal
  reported `stty size` 40 120). `orca terminal --help` lists list, show, read, send, wait, create, switch, close,
  rename, set-pane-title and split: no resize and no focus command for a pane.
- `scripts/orca-smoke.ts` (real omp 19.6.1 in a terminal of the private runtime, another terminal beside it, `start
  on`), 12 of 12 passed: start on split omp's terminal and drew the tree; `Ctrl+C` in it, `/sidebar toggle`, the
  `/sidebar size` restart and `/exit` each closed the sidebar's terminal and left none behind; omp's and the other
  terminal survived; started again with `SHELL=/usr/bin/fish`, omp made no split and showed once "Orca types the
  sidebar's command into a new shell and your shell (fish) is not a POSIX shell, so the tree shows inside omp."
  Verified by: run (2026-12-14).

Decisions:

- Order: tmux, Zellij, then Herdr, cmux, Orca (omp's own order among them, Orca last as the outer application), then
  Windows Terminal (`detectPaneHost`). None of the three counts on Windows (omp refuses Herdr there, and the closing
  wrapper below needs `/bin/sh`). A host counts only with a pane omp's backend can split: Herdr `HERDR_PANE_ID`
  (not `HERDR_ENV` alone, which makes omp fail with "requires a pane ID"), cmux `CMUX_SURFACE_ID` (the
  split's target and the close below), Orca both `ORCA_PANE_KEY` and `ORCA_WORKTREE_ID`. The Herdr desktop app
  (`HC_TERMINAL_ID` alone) is left to the inline view: omp cannot place its terminal to the right or keep the focus.
- No leftover shell: the pane argv is wrapped as `/bin/sh -c '<script>' sh <omp's id> <cli> <argv…>`; the script runs
  the program and then `exec <cli> pane close "$HERDR_PANE_ID"` / `terminal close --terminal="$ORCA_TERMINAL_HANDLE"` /
  `close-surface --surface "$CMUX_SURFACE_ID"`, unless that variable is empty or equals omp's own (`closingCommand`).
  It runs whichever way the program ends, including omp dying (the pane exits when its socket closes). It also closes
  nothing when `TMUX` is non-empty or `ZELLIJ` is set: then the pane's shell started tmux or Zellij (from its rc
  files), the program runs inside it, and the id variable is whatever that server inherited, possibly another pane's
  (with `TMUX` set and `HERDR_PANE_ID=w1:p7` the earlier script ran `pane close w1:p7`: `test/launch.test.ts` failed
  that way before the guard, under a real `/bin/sh`). The cost is an empty
  pane left for such users. Herdr strips `TMUX*`/`ZELLIJ*` from its panes (run above), so a direct Herdr pane never
  trips this; an Orca or cmux app started from inside tmux would (all its panes inherit `TMUX`).
- Which CLI: omp's own calls are what its launcher runs from omp's process (`hostCli`): plain `herdr` (`herdr.ts`
  `:109-119`, `:130`; it ignores `HERDR_BIN_PATH`), plain `cmux`, Orca's `ORCA_CLI_COMMAND`/`orca-dev`/`orca`
  (`orca.ts:36-44`). The glue's Herdr layout and resize and the close of a pane that never connected use those, since
  omp's launcher has just run them from the same PATH. The close inside the pane prefers the pane's own variable,
  `HERDR_BIN_PATH` or `ORCA_CLI_COMMAND` (both set by the host in every pane, run above), which exists there whatever
  the pane shell's PATH, and falls back to omp's name; cmux sets no such variable, so it is `cmux` from the pane's PATH
  (that cmux puts it there is a guess, below). A pane that never connects within the connect timeout is closed by the
  id `openTerminal` returned (Herdr pane id, Orca handle; cmux's is a pane id, so nothing).
- POSIX: Herdr needs none (omp types `/bin/sh <script>`). cmux and Orca type `cd '…' && '…' …`, which omp's own
  quoting cannot make grammar-neutral (the `cd … &&` is omp's); they start the login shell from `$SHELL` (Orca: run
  above; cmux: Ghostty-based, UNVERIFIED), which omp
  inherits from them, so `$SHELL` is the evidence: its basename must be sh, ash, dash, bash, zsh, ksh, ksh93, mksh,
  oksh, loksh, pdksh or yash. Otherwise the tree shows inline, with one notice per omp process. The typed text the
  launcher produces was run under sh, bash and zsh in a unit test and reached the wrapper's argv unchanged, non-ASCII
  included.
- The glue's own Herdr resize is not saved as `size` (above); a user's drag within those 5 s, before the pane reported
  the glue's resize, would be dropped once. A width dragged later is saved against omp's width, not the tab's (bead
  `sidebar-sal`).
- Narrow omp: these three hosts showed the tree inside omp from 40 columns before they were supported, so an open in
  an omp narrower than a split's 110 columns shows it inline again (with `ctx.ui.custom`), decided per open
  (`inlineOpen`). tmux, Zellij and Windows Terminal keep the released 110-column message.
- Failure: an `openTerminal` that throws (or is missing) drops that open's bridge and shows the tree inline on a new
  one (a pane the host made anyway holds the old address and token, and cannot connect in its place), for that open
  only, saying the next open tries again: the failure is immediate, so retrying costs nothing. A pane that never
  connects within the connect timeout is closed by its id and the tree shows inline for the rest of the process,
  opened as an inline open is (needs `ctx.ui.custom` and 40 columns, else the old "did not start" message and nothing
  sticks; shown for a user's open, hidden for `start on`), until a `/sidebar` setting change that restarts the pane.
- Size: Herdr gets one exact resize after the split (`herdr pane layout`, then `herdr pane resize` from
  `herdrResizeArgv`: `size` of the tab's area, at most `maxWidth`, at least 10 columns) whatever `autosize` says;
  shrinking a pane with a neighbour on its right is skipped. No Herdr `PaneSizer`: the layout reports rects, not the
  columns the program sees, and the difference depends on four `[ui]` settings, so a sizer could neither tell its own
  pane from one around it (the rule the tmux and Zellij sizers rely on) nor land a content width without guessing.
  cmux: `resize-pane --pane <id|ref> (-L|-R|-U|-D) [--amount <n>]` and `close-surface [--surface <id|ref>]` appear in
  a copy of its CLI help (dev.build, "Optimize Codex Configuration…"), not in <https://cmux.com/docs/api>, which says
  `new-split --command` starts the command "in the new terminal shell; the shell stays open after it exits" and that
  `CMUX_SURFACE_ID` is "auto-set: current surface ID". The unit of `--amount` is not documented and nothing was run,
  so the split stays as cmux makes it. Orca's CLI has no resize. `autosize` does nothing in all three. `minWidth` is
  not applied to Herdr's resize: it is "never more than the cap that `size` and `maxWidth` give" (README, settings
  help), and this resize goes to that cap, so the floor could never lift it.
- cmux, from its issue tracker (manaflow-ai/cmux#17375, cmux 0.64.21, read 2026-12-14; not run here): surface ids
  are UUIDs (`--surface <UUID>`, "explicit surface UUIDs resolve globally"; the fixtures use UUIDs). After a pane is
  moved to another workspace its shell keeps the old `CMUX_WORKSPACE_ID`, and `cmux close-surface --surface
  "$CMUX_SURFACE_ID"` fails with "not_found: Surface not found" (or "Workspace not found"); cmux also refuses to close
  a workspace's last surface ("Cannot close the last surface"). Both leave the sidebar's pane behind, and nothing else
  closes it: the wrapper never falls back to closing a workspace. The same report's reproduction reads
  `.surface_ref` from `new-split --json`, while omp's backend reads `pane_id`/`pane_ref` (`cmux.ts:67`), so omp may
  return no id there; the glue needs none for cmux.
- Focus: Herdr and cmux pass `focus` (`Ctrl+B` and start on: false; `/filetree`: true). Orca cannot be asked; the glue
  does not move the focus back (`terminal switch` acts on tabs and is for when the user asks).

## IPC and PTY on Windows

- Named pipes `\\.\pipe\<name>` work with `node:net` under Bun 1.4.1 (listen and connect), with token-first-line
  authentication, queueing and close. Verified by: run (`test/bridge.test.ts`, `scripts/e2e-smoke.ts`).
- `Bun.spawn(..., { terminal: { cols, rows, data } })` gives a real PTY on Windows with `proc.terminal.write`. Verified by:
  run (`scripts/pane-smoke.ts`, `scripts/e2e-smoke.ts`, `scripts/omp-smoke.ts`).

## UNVERIFIED

| Item | What would verify it |
|---|---|
| `\;` escaping of a literal semicolon inside a `wt.exe` argument (the separator form is verified) | spawn `wt.exe` with an argument containing `;` and see whether it splits |
| Real tmux and Zellij launches through `openTerminal` (only request validation is run; the Zellij smoke types the same `new-pane` command into a shell pane) | run omp inside tmux and Zellij, run `/filetree`, observe the pane and `result.id` |
| macOS and Linux (unix socket in a 0700 temp dir, `tmux resize-pane`, `xdg-open`/`open`) | run the test suite and `scripts/e2e-smoke.ts` there |
| `find`'s runtime `toolName` and `details.hits[].rel`; `ast_edit` `details.files` shapes | run each tool in omp and log the `tool_result` event |
| Subagent sessions share `globalThis` with the main session and report `ctx.mode === "print"` | log `ctx.mode`, `ctx.agent.kind` and a `globalThis` marker from a `task` subagent (see `scripts/host-smoke.ts` for the main-session part) |
| Pane width ratio: wt `--size` fraction and the reported `width` message (tmux now reports against `#{window_width}`) | measure with a known window width |
| Auto-sizing through the real extension in omp under tmux or Zellij (only `--demo` in tmux and Zellij and the fake sizers are run), including the `width` report of a resize by hand during the pane's steps, and a start whose first window read catches a resize the pane has not seen yet (only the fakes) | run omp in tmux or Zellij with `autosize on`, `/filetree`, open folders, then drag the divider; for the start, a tmux `after-split-window` hook that resizes the new pane after a short delay |
| Zellij beyond the runs above: a mouse drag of the divider (only the resize keys were run), nested splits and stacked panes beside the sidebar, several clients of different sizes, versions other than 0.43.1, 0.44.0 and 0.46.1, Linux (`scripts/zellij-smoke.ts` drops `XDG_*` for it, untried) | repeat `scripts/zellij-smoke.ts` with those layouts, clients and binaries |
| A Zellij pane inside tmux, and tmux inside a Zellij pane, end to end (the variables Zellij passes on and tmux's `#{pane_width}` are run; the choice between the sizers only in unit tests), and a lone frameless Zellij pane being as wide as its tmux pane (inferred) | run `--demo` in a Zellij pane inside tmux and in a tmux pane inside Zellij; neither outer pane may move |
| Zellij's rounding of a 5% step when the pane sees a width half a column off its own (the fit rule is proven as a closed loop against a model whose width is at most half a column off the one shown and rounds half up, `test/fit.test.ts`; 0.44.0 landed a shrink after a window change on 28, under the 30 target the estimate kept to, which that model cannot do) | step panes from fractional widths and compare the read-backs with the estimate |
| What tmux does with a `resize-pane -x` below its minimum pane width (the pane treats any resize within 1 s of its own request at the same window width as that request) | resize-pane to 1 column and read `#{pane_width}` |
| Spike claims about the TUI render path (lines quoted from the earlier spike) | re-read those lines after an upgrade |
| Behaviour with several omp processes sharing one terminal window | open two omp sessions and `/filetree` in both |
| The read shimmer in the inline tree during a real model turn, on screen (the run above had `NO_COLOR=1`; the frames carry it in the real-pane test) | rerun `bun scripts/inline-turn-smoke.ts`, which now drops `NO_COLOR`, and look at the colours it prints for deep.ts |
| The inline view in real kitty-protocol terminals (Ghostty, kitty, WezTerm): the decoding is unit-tested and the PTY runs used xterm.js, which speaks no kitty protocol | open it there and press Esc, Ctrl+C, Ctrl+B |
| Inline view cost on large trees (frames go over the socket as whole lines at up to 11 per second while the tree shimmers) | time a repo with thousands of open rows |
| Orca desktop app: where the focus lands after the split (orcad makes the new pane the tab's active leaf), the split's width, that `terminal close` removes a split pane from the window as it does in orcad, and that the app sets `ORCA_TERMINAL_HANDLE` and `$SHELL` in its panes as orcad does (only the headless runtime was run) | In Orca with a bash or zsh `$SHELL`, run `omp` in a terminal: start on or `Ctrl+B` opens the tree to the right (note where the focus is); `Ctrl+C` in the tree, `Ctrl+B`, `/sidebar size 0.3` and `/exit` each leave no empty pane; `echo $ORCA_TERMINAL_HANDLE` in a split shows its own handle |
| Orca's shell setting, if the app has one that differs from `$SHELL` (the POSIX rule reads `$SHELL`) | set a fish default shell in Orca with `SHELL=/bin/zsh`, then `Ctrl+B` in omp |
| cmux entirely (not installed): `new-split --command` typing into the login shell (and which shell that is: assumed `$SHELL`), `cmux` being on PATH in the new pane, `CMUX_SURFACE_ID` naming the new split's own surface, `close-surface --surface` closing that split (known to fail after a move to another workspace and for a workspace's last surface, above), `--focus false` keeping the focus, the JSON reply carrying `pane_id`/`pane_ref`; `resize-pane --amount` units | In cmux with a zsh `$SHELL`: `omp`, `Ctrl+B` (focus stays in omp), `Ctrl+C` in the tree (no empty pane left), `/filetree` (focus moves), `/sidebar toggle`, `/exit`; `cmux --json new-split right --command 'echo $CMUX_SURFACE_ID'` to see the reply and the id |
| Herdr beyond 0.9.5 on macOS with default `[ui]` settings: Linux, other versions, `pane_gaps`/borders off (the resize argv relies on a split's left part being `round(width * ratio)` and on its divider being the pane's `x`) | run `bun scripts/herdr-smoke.ts` there, and with those settings in the temp `config.toml` |
| A width you give a Herdr, cmux or Orca pane by hand is saved as columns over omp's width, not the tab's (no sizer reads the window there) | drag the divider, restart the pane with `/sidebar size` unchanged and compare |
