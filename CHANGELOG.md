# Changelog

## Unreleased

- In tmux the sidebar opens again when tmux starts its pane in a folder that was deleted or moved to the Trash. The pane used to close at once, and omp said 20 seconds later that it did not start.

## 0.8.0 - 2026-12-18

- `/sidebar` (and `/filetree-config`) without arguments opens a settings panel instead of the menu: pick a setting with the arrow keys, change it in place with Enter, step a choice with ←→ and reset it with `r`. Every change is saved at once, and a running pane restarts once, when the panel closes, if a setting it reads changed. `/sidebar <key> <value>` still sets one from the prompt.

## 0.7.0 - 2026-12-18

- The `start` setting is gone: the sidebar always starts hidden and opens only when you open it (`Ctrl+B`, your `toggleKey`, or `/filetree`). A `start` saved by an older version, which could still open it at every session start, is removed from `sidebar-extension.json` the next time omp starts.

## 0.6.0 - 2026-12-17

- The mort-sh catalog is now called mort-mart: install with `omp plugin install omp-sidebar-extension@mort-mart` after `omp plugin marketplace add mort-sh/mort-mart`.
- Auto-collapse is now on by default: a folder that opened only to show the agent's work closes again 10 seconds after the agent last touched it, unless you moved into it or toggled it yourself. The settings file saves every key, so an install that already has one keeps its `collapse` value: `/sidebar collapse on` turns it on there.
- Saving settings now writes a temporary file and renames it into place, so an interrupted save can no longer leave a cut-off `sidebar-extension.json` that loads as all defaults. A symlinked settings file is written through to its target.

## 0.5.0 - 2026-12-14

- In Herdr and Orca the sidebar opens as a split pane beside omp, and its pane closes with it; Orca needs a POSIX login shell, and the tree shows inside omp where a pane cannot be opened or omp is narrower than 110 columns. cmux gets the same, untested (built from omp's launcher and cmux's documentation, never run).

## 0.4.0 - 2026-12-14

- Without tmux, Zellij, Windows Terminal or a `launch` command, `Ctrl+B` and `/filetree` show the tree inside omp under the transcript; `Ctrl+B` hides it again and the selected file still reaches your next prompt.
- `/sidebar` opens a settings menu and sets keys directly (`/filetree-config` still works); new settings `toggleKey` (the shortcut, or `off`), `focusKey`, `maxWidth` and `minWidth` for auto-sizing, and `viewHeight` for the tree inside omp.

## 0.3.0 - 2026-12-12

- The sidebar starts hidden by default. Use `Ctrl+B` from omp to open or close it; a tip below the composer shows the shortcut.

## 0.2.0 - 2026-12-12

- The right-hand column shows dates and ages in upstream's formats, and `e` flips between the age and the exact date and time.
- New `loc` and `files` right-hand columns: non-blank lines per file and file counts per folder, with folder sums; `long` marks files over a line count in red.
- `z` opens a folder jump list: type fragments zoxide style to rank folders from zoxide and your visits, Enter jumps.
- Auto-sizing works in Zellij, in Zellij's own resize steps, and leaves the pane alone when you resize it yourself; with tmux and Zellij nested, only the pane that holds the sidebar is resized.
- Folder scans for search and the new columns skip what search skips and refresh only what changed.
- `/filetree-config` answers apply to the running sidebar at once.
- Commands the pane runs are stopped with their whole process group on timeout and when the pane closes.

## 0.1.0 - 2026-12-10

Initial release.

- A file-tree sidebar for omp in a terminal split pane (Windows Terminal, tmux or Zellij, or your own `launch` command) that follows what the agent reads and writes, with git status and activity marks.
- Human-readable dates, split preview, auto-collapse, column-header sorting and tmux auto-sizing.
- `/filetree` opens the pane; `/filetree-config` changes its settings.
