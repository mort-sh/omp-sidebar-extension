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

## Other `openTerminal` providers (not used)

- Herdr (`SRC/subprocess/terminal-launch/herdr.ts:16-32`): pane placement types `/bin/sh <script>` into the new pane's
  shell (`:43-60`, `:99-131`), so the shell outlives the program; no split ratio in the request; `result.id` is the pane id.
  Session: `HERDR_ENV=1` or `HERDR_{PANE,TAB,WORKSPACE}_ID` (pi-tui `driver/mux/detect.ts:19`); the desktop app
  (`HC_TERMINAL_ID`, `detect.ts:95-97`) rejects direction, focus and label (`herdr.ts:193-198`). Rejected on Windows.
- cmux (`cmux.ts:5-24`, `:41-67`) and Orca (`orca.ts:13-32`, `:72-209`) type shell text and need
  `shellGrammar: "posix"` (`validate.ts:118-127`), which nothing proves for the user's shell; Orca pane splits have no
  focus option and its `id` is the terminal handle. omp's detection order is herdr, tmux, screen, zellij, cmux, wmux,
  then Orca (`detect.ts:32`, `:54-60`); none of these helpers is exported from the package root. Verified by: read.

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
| Herdr, cmux and Orca as pane hosts (researched, not built) | a real session of each |
