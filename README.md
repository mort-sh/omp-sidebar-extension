# File Tree Sidebar

An IDE-style file tree for [omp](https://omp.sh) that shows what the agent is doing and where in your files: folders
expand to the files it reads and writes, edited files shimmer, and git status, sizes and ages sit in a right-hand column.
It is a port of the Claude Code mod [claude-code-filetree](https://github.com/data-goblin/claude-code-filetree) v0.2.26.

omp 19 extensions cannot draw a side panel, so the tree runs as its own program in a **terminal split pane** next to omp.
A small extension launches the pane, feeds it omp's tool activity over a local socket and relays its answers.

```
                                              X     <- close
sidebar-extension.filetree-port    ↑ ⌂ ↻ ◉ Σ ⊟      <- folder, header buttons
⑂ filetree-port                      +86 -13 M:2    <- branch, lines added/removed, modified files
/ : search                                          <- search box
j: ↓  k: ↑  h: ←  l: →  o: open  s: search          <- key hints
  ▸ ■ yargs-parser                            ⊘│    <- ⊘ = ignored by git
  ▸ ■ zod                                     ⊘│
▸ ■ scripts                                    │
▸ ■ src                             +30 -12 M:1│    <- folder with changes below it
▸ ■ test                             +56 -1 M:1│
  · .gitignore               2026-12-08 12:48  │    <- right column: date (or age / size)
  · AGENTS.md                2026-12-08 14:10  │
  · bun.lock                 2026-12-08 14:01  ┃    <- ┃ scrollbar thumb
  · package.json             2026-12-08 14:11  ┃
  · README.md                2026-12-08 14:11  ┃
  · tsconfig.json            2026-12-08 12:48  ┃
```
(The pane at 48×30 on this repository, scrolled to the end. Files the agent reads or writes expand their folders and
shimmer; the footer names the selected file.)

## Requirements

- omp 19 or newer (`@oh-my-pi/pi-coding-agent ^19`).
- [Bun](https://bun.sh) on `PATH` (the pane is a Bun program).
- A terminal that can place a split pane: **Windows Terminal**, **tmux** or **Zellij**, or any other terminal through a
  `launch` command (below). The omp terminal must be at least 110 columns wide.

## Install

```sh
bun install
bun run install-extension      # adds this checkout to ~/.omp/agent/config.yml (--dry-run previews)
```

Or load it for one session only: `omp --extension /path/to/this/repo`.

Once registered, a pane opens at every omp start; `/filetree-config start off` turns that off.

## Commands

- `/filetree [path]` opens the pane with focus (or focuses it) and shows the tree for `path`, default the session cwd.
  Without a pane host it says so; in a terminal narrower than 110 columns it asks you to widen it.
- `/filetree-config [key] [value]` changes a setting. Without arguments it asks for a key, then a value; with arguments
  it sets directly. A running pane restarts so the option applies. Keys and enumerated values complete with Tab.

Settings live in `sidebar-extension.json` in omp's agent directory:

| Key | Values | Default | Meaning |
|---|---|---|---|
| `activity` | `reads and writes`, `writes`, `reads`, `none` | `reads and writes` | which agent activity shimmers |
| `glyphs` | `auto`, `nerd`, `plain` | `auto` | icon set (`auto` follows omp's symbol preset) |
| `follow` | `on`, `off` | `on` | the tree scrolls to what the agent touches |
| `start` | `on`, `off` | `on` | open the pane when a session starts (only in a wide enough, supported terminal) |
| `column` | `date`, `age`, `size` | `date` | the right-hand column |
| `hints` | `on`, `off` | `on` | git-init hint outside a repo |
| `open` | `""`, `editor`, `preview`, or a command with `{path}` / `{dir}` | `""` | what double-click / Enter does to a file (`""` = default app) |
| `edit` | `""` or a command with `{path}` / `{line}` | `""` | what the preview's edit action does |
| `size` | `0.1`–`0.6` | `0.25` | fraction of the window the pane takes; updated when you drag the pane wider or narrower |
| `launch` | `""` or a command template | `""` | `""` = auto-detect Windows Terminal / tmux / Zellij |

`launch` is split into words like `open` (quotes keep a word whole, no shell). `{command}` expands in place to the pane's
argv words and `{cwd}` to the session cwd; without `{command}` the pane words are appended. For example:

```
/filetree-config launch wezterm cli split-pane --right --percent 25 --cwd {cwd} -- {command}
```

On Windows Terminal the pane is opened with `wt.exe -w 0 split-pane --vertical --size <size>` (found by full path,
because `wt` on `PATH` may be worktrunk's) and focus goes back to omp. tmux and Zellij panes go through omp's own
terminal launcher.

## Keys and mouse (tree focus)

`j` `k` / arrows move, `l` `h` expand / collapse (and step to the parent), Enter opens a file or toggles a folder,
Space toggles a folder, `y` / `Y` copy the relative / absolute path, `s` or `/` searches, `X` or Ctrl+C closes the pane.
Mouse: click selects, double-click opens, right-click copies the path, the wheel scrolls, the scrollbar drags, header
buttons act. A file selected in the tree is added to your next prompt as context ("the user has this file selected").

## Differences from the Claude Code mod

- **A separate pane instead of an in-app sidebar.** omp 19 extensions cannot draw a non-modal panel, so the tree is a
  second program in a terminal pane. It needs a terminal that can split (or a `launch` command).
- **Pane width is remembered** as `size` (a fraction of the window), because the terminal, not omp, owns the layout.
- **Resize, close and focus are the terminal's.** You drag the divider, close the pane with `X` or the terminal's own
  shortcut, and move focus with the terminal's shortcuts; `/filetree` reopens a closed pane.
- **No desktop surface** and no Claude Code layout rules (`/tui fullscreen` does not exist here).
- **Preview without syntax highlighting.**
- **No `gitOperation` / background-task evidence from the host.** omp does not report these; git and `gh` commands are
  recognised from the bash command line only, and background jobs are not shown.
- **Tool events come from omp's `tool_call` / `tool_result` events** (bash, read, write, edit, ast_edit, grep, glob,
  find). Subagent activity is forwarded into the same tree. A denied or failed call ends its activity via
  `tool_execution_end`.
- **Settings are omp's:** `sidebar-extension.json` plus `/filetree-config`, with the added `size` and `launch` keys.

## Development

```sh
bun run fix && bun run verify    # biome, tsc, bun test
bun src/pane/main.ts --demo .    # try the pane on a directory
bun scripts/e2e-smoke.ts         # real bridge + real pane in a PTY
bun scripts/omp-smoke.ts         # the installed omp with this extension
bun scripts/wt-smoke.ts          # opens a real pane in Windows Terminal for a few seconds
bun scripts/host-smoke.ts        # real omp, one prompt: tool events into the pane (spends one model turn)
bun scripts/wt-omp-smoke.ts      # real omp + real Windows Terminal pane through the extension
```

See `AGENTS.md` for the layout and conventions.

## Attribution

Ported from [data-goblin/claude-code-filetree](https://github.com/data-goblin/claude-code-filetree) v0.2.26, MIT
licensed, Copyright (c) 2026 Kurt Buhler (see `THIRD_PARTY_NOTICES.md`). This extension is MIT licensed (`LICENSE`).
