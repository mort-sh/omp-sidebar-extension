<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">filetree for omp</h1>

<p align="center">
  An IDE-style file tree that follows what the agent reads and writes in <a href="https://omp.sh">omp</a>, ported from
  the Claude Code mod <a href="https://github.com/data-goblin/claude-code-filetree">claude-code-filetree</a>.
</p>

<p align="center">
  <img src="docs/images/hero.svg" alt="omp on the left with a Read and an Edit tool block, the file tree pane on the right with the read file in purple, the edited file in orange, git counts and a committed chip in the footer" width="809">
</p>

This is a terminal split pane, not an in-app sidebar. omp 19 extensions cannot draw a non-modal side panel, so the tree
runs as its own Bun program in a pane to the right of omp. A thin extension launches that pane, feeds it omp's tool
activity over a local socket and relays its answers. Where no split pane can be opened, the same program runs without
a terminal of its own and omp shows its frames in a view under the transcript (see
[Without a split pane](#without-a-split-pane)).

| Piece | What it does |
|---|---|
| **The pane** | A file tree with git status, line counts, a date, age, size, lines-of-code or file-count column, sorting by any column and a split file preview. Folders open to the files the agent touches, and those files shimmer. |
| **`Ctrl+B`** | Opens or closes the sidebar from omp without moving focus; without a split pane, shows or hides the tree inside omp. |
| **`/filetree [path]`** | Opens the pane with focus, or focuses it, and shows the tree for `path` (default: the session's working directory, which the tree then follows). |
| **`/sidebar`** | A settings panel (keys, widths, shortcuts, ...) where you change each setting in place; `/sidebar <key> [value]` sets one, `/sidebar toggle` toggles the sidebar. |
| **Selected file** | The file you select in the tree is added to your next prompt as context. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

Requires omp 19 and [Bun](https://bun.sh) 1.3.7 or newer on `PATH` (the pane is a Bun program); the tree inside omp
(no split pane) needs omp 19.2.0 or newer, which added the row views and their `ui.size()`. The tree shows in a
split pane in [tmux](https://github.com/tmux/tmux), [Zellij](https://zellij.dev), [Herdr](https://herdr.dev) (its
terminal UI), [cmux](https://cmux.com), [Orca](https://github.com/stablyai/orca) or
[Windows Terminal](https://github.com/microsoft/terminal), or in any other terminal through a `launch` command (see
[Settings](#settings)); cmux and Orca only when your login shell (`$SHELL`) is a POSIX shell (see
[Herdr, cmux and Orca](#herdr-cmux-and-orca); cmux support is untested). A split pane needs an omp terminal at least
110 columns wide; in Herdr, cmux and Orca a narrower omp shows the tree inside omp instead. In any other terminal it
shows inside omp ([Without a split pane](#without-a-split-pane)), from 40 columns.

```bash
git clone https://github.com/mort-sh/omp-sidebar-extension
cd omp-sidebar-extension
bun install
bun run install-extension
```

`install-extension` adds this checkout to the `extensions:` list in `~/.omp/agent/config.yml`; `--dry-run` previews the
change, and a second run changes nothing. To try the extension once without installing it:

```bash
omp --extension path/to/omp-sidebar-extension/src/extension.ts
```

> [!NOTE]
> The sidebar starts hidden and opens only when you open it. The tip below the composer shows `Ctrl+B` (or your `toggleKey`) to open or close it. If tmux uses
> `Ctrl+B` as its prefix, press `Ctrl+B` twice to forward it to omp; the same goes for Herdr, whose default prefix is
> `Ctrl+B`. `/filetree` also opens the pane.

> [!NOTE]
> On Windows, Windows Terminal's `wt.exe` is located by its full path, because `wt` on `PATH` may be worktrunk's.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Without a split pane

Outside tmux, Zellij, Herdr, cmux, Orca and Windows Terminal, and without a `launch` command (iTerm2, Ghostty,
Terminal.app, kitty, the VS Code terminal, the Herdr desktop app, ...), `Ctrl+B` starts the pane program in the
background and shows its tree in omp's own view, in the
composer's place, about 60% of the screen high (at most 140 columns wide). omp's transcript keeps updating above it: in
a real turn with the tree open, the agent's Read block and its reply appeared above the tree, and the tree opened the
folders down to the file the agent read.

<p align="center">
  <img src="docs/images/inline.svg" alt="omp's transcript with a user message and a Read tool block, and under it the file tree drawn inside omp, followed by the hint row: Ctrl+B back to the prompt, Ctrl+C close the tree" width="809">
</p>

What differs from a split pane:

- **The view holds the keyboard while it is shown.** `Ctrl+B` hides it and gives the prompt back; the tree keeps running
  hidden, so the file you selected still goes with your next prompt, and `Ctrl+B` shows it again as you left it.
- **There is no mouse.** omp hands the view keys and pastes only, so use the keys (`j`/`k`/`h`/`l`, `o`, `s`, `e`, ...).
- **`Ctrl+C` closes the tree** (the header's `X` needs a mouse); `/filetree` and `Ctrl+B` start it again.
- **Copying a path (`y`, `Y`) uses the clipboard program** (`pbcopy`, `wl-copy`, `xclip`, `xsel`, `clip.exe`): the tree has no
  terminal of its own to send the terminal's clipboard sequence to, so without one of those copying says it failed.
- **omp can take the composer's place for a moment** (a tool approval, a question): the tree then hides, and `Ctrl+B`
  shows it again.
- **The tree is never resized**, so `size` and `autosize` do not apply.

## The pane

<table>
<tr>
<td width="50%"><img src="docs/images/tree-activity.svg" alt="The pane alone with Nerd Font icons: users.ts in purple, server.ts in orange, git line with branch, ahead count and totals, and a footer with the selected file and a committed chip"></td>
<td width="50%"><img src="docs/images/tree-activity-plain.svg" alt="The same pane with glyphs plain: triangles, squares and dots instead of Nerd Font icons"></td>
</tr>
<tr><td align="center"><code>glyphs nerd</code></td><td align="center"><code>glyphs plain</code></td></tr>
</table>

The pictures show the Nerd Font icon set (left). In a terminal without a Nerd Font, `glyphs plain` (or `auto`, which
picks one of the two) shows Unicode symbols instead (right).

From top to bottom (symbols as in the `glyphs plain` picture):

- **Header.** `X` closes the pane. Below it, the folder name and the header buttons: `⊘` clear the selection (only while
  a file is selected), `↑` parent folder, `⌂` back to the session's working directory (dim once the tree has moved away
  from it: after `↑`, opening a folder as the root, or `/filetree <path>`), `◉` / `○` show or hide hidden files, `Σ`
  cycle the right-hand column (date, age, size, loc, files), `⊟` collapse all, `◷` auto-collapse (lit while on), `⊡`
  the split preview, and `↻` reload tree and git. In a narrow pane `◷`, `Σ`, `⊟` and `↻` give way, in that order.
- **Git line.** Branch, commits ahead (`↑`) and behind (`↓`) the upstream, the upstream name, lines added and removed
  against `HEAD`, and counts of untracked (`?:`), modified (`M:`) and deleted (`D:`) files. A clean tree says `clean`.
- **Search box and key hints.** A box labelled `/`, then clickable hints for `j` `k` `h` `l`, `o` open and `s` search.
- **Column headers.** `Name`, then `Git` over the line and file counts (once there are any) and `Modified` (or `Size`,
  `LOC`, `# Files`) over the right-hand column. Click one to sort by it (see below). `headers off` hides the row.
- **Rows.** A caret and icon per folder or file, the name, then on the right, in aligned columns, the line counts
  (`+14 -3`), the folder's change counts (`?:1 M:2`), the right-hand column, and the git mark (`M`, `?`, `D` and the
  other letters of `git status --short`). Ignored paths are grey with `⊘`. A folder row rolls up the counts of
  everything below it. When names would get narrower than 10 columns, the right-hand column and then the counts make
  room.
- **Footer.** `selected: <file>` on the left. On the right, the latest git or `gh` command the agent ran, such as
  `committed a41be09`, for 45 seconds after it finishes.

Files the agent reads shimmer purple, files it writes shimmer orange, and files it commits or stages with `git add`
turn green (when `activity` includes writes). Folders open to them and the tree scrolls to the newest one unless
`follow` is `off`. `activity` picks which of these show. With auto-collapse on (the default; `collapse`, `a` or `◷`), a folder that
opened only to show the agent's work closes again 10 seconds after the agent last touched something in it, unless you
moved into it or toggled it yourself.

The right-hand column shows how long ago each file changed by default (`now`, `12m`, `3h`, `4d`, then `Dec 2` past a
week and the year past a year); a folder shows its newest file. `column` sets it. The `Σ` button cycles date, age,
size, lines of code and file counts, `e` flips between the age and the exact date and time (from any other column it
goes to the age), and the pane saves the column it stops on as `column`, so the next session starts with it:

<table>
<tr>
<td width="50%"><img src="docs/images/column-date.svg" alt="The pane with a date column: 2026-12-08 14:52 for users.ts, and each folder dated by its newest file"></td>
<td width="50%"><img src="docs/images/column-size.svg" alt="The pane with a size column: 412 B, 427 B, 2.2 K and folder totals such as 41.0 M for node_modules"></td>
</tr>
<tr>
<td align="center"><code>/sidebar column date</code></td>
<td align="center"><code>/sidebar column size</code></td>
</tr>
</table>

`dates` writes the date column's day as `2026-11-04`, `04-11` or `11-04` and `clock` its time as `15:40` or `3:40 PM`.
`ageStyle words` writes the age as `just now`, `12 minutes ago`, `3 hours ago`, `yesterday`, `2 days ago`,
`3 weeks ago` or `2 months ago`, and as the exact date and time (in `dates` and `clock`) from 90 days on. Days are
calendar days, so `yesterday` holds across a daylight saving change.

`loc` counts the non-blank lines of each text file, and a folder shows the sum of everything below it (`0` when it holds
no text). Binary files, minified `.min.js` and `.min.css` bundles and lock files (`*.lock`, `*-lock.json`,
`*lock.yaml`) show nothing. A file with more lines than `long` (500) shows its count in red. `files` shows how many
files are below each folder.

<table>
<tr>
<td width="50%"><img src="docs/images/column-loc.svg" alt="The pane with a LOC column: src 712, routes 26, users.ts 12, cli.ts 612 in red as it is over 500 lines, README.md 48"></td>
<td width="50%"><img src="docs/images/column-files.svg" alt="The pane with a # Files column: src 5, routes 2, test 1, node_modules 0, and nothing beside the files"></td>
</tr>
<tr>
<td align="center"><code>/sidebar column loc</code></td>
<td align="center"><code>/sidebar column files</code></td>
</tr>
</table>

Both are counted in the background with `find` and `grep`, two folders at a time and only for the rows on screen. They
skip the folders search skips outside a git repository (with the tree rooted at your home folder or a disk root, also
`Library`, `AppData` and `.Trash`) and stay on the folder's own file system. Such a folder on screen, such as
`node_modules`, counts only the files directly in it. `…` marks a count on its way. An edit counts again only the file
and the folders above it; a command the agent runs that writes also counts every known value again. A count that fails
three times (15 seconds each) leaves its row blank until a file under it changes or you press `↻`. On Windows both
columns stay blank.

Click a column header, or press `n` (`Name`), `g` (`Git`) or `m` (the right-hand column), to sort the tree by that
column. The first click sorts descending, marked `▾`: Z to A, most lines changed, newest or largest first. The second
click sorts ascending (`▴`), and the third returns to name order.

`Git` counts the lines added and removed, then the kind of change (deleted, modified, renamed, added, untracked). A
folder sorts by its newest file, its total size, lines or files; until those values arrive, its level keeps name order.

Folders stay above files, and every open folder is sorted the same way, search results included. The cursor stays on
its file. A new root, or a pane restart, clears the sort.

The pictures show the tree sorted newest first, and the split preview of the file under the cursor:

<table>
<tr>
<td width="50%"><img src="docs/images/sort.svg" alt="The pane sorted by Modified, newest first: the header reads Modified ▾, src leads with its routes folder (users.ts 8m, health.ts 2d), then server.ts (now), config.ts (40m) and cli.ts (1d); test, then node_modules; package.json (5h) before README.md (3d)"></td>
<td width="50%"><img src="docs/images/split.svg" alt="The split preview under the tree: users.ts under the cursor, and below a rule src/routes/users.ts with 1–4/15 beside it and lines 1 to 4 of the file, numbered"></td>
</tr>
<tr>
<td align="center">click <code>Modified</code> (or <code>m</code>)</td>
<td align="center"><code>p</code> on <code>users.ts</code></td>
</tr>
</table>

`p` (or `⊡`) shows the file under the cursor in a split under the tree (or under the header, with `split top`): its
lines numbered, `a–b/N` beside the name, and `partial` when the file was too long to read whole. While it shows, `f`
and `b` (or PgUp and PgDn) page it and the wheel over it scrolls it. It hides on a folder, when the pane is too short
for it, and on `p` again. The agent's `write`, `edit` and `ast_edit` calls on the file reload it; a change made any
other way (a bash command, your editor) shows once the cursor moves to another file and back.

Search narrows the tree to paths that contain what you type, and a file opens in the pane's own preview:

<table>
<tr>
<td width="50%"><img src="docs/images/search.svg" alt="Search for route: the tree shows only the src and routes folders with health.ts and users.ts"></td>
<td width="50%"><img src="docs/images/preview.svg" alt="Preview of src/server.ts: numbered lines of TypeScript replace the tree"></td>
</tr>
<tr>
<td align="center"><code>s</code>, then <code>route</code></td>
<td align="center"><code>/sidebar open preview</code>, then double-click a file</td>
</tr>
</table>

Search ignores case and opens the folders of the first 60 matches. In a git repository it searches the files git lists
(tracked, and untracked ones that are not ignored); elsewhere it searches six folder levels deep (three at the root of a
disk) and skips `.git`, `node_modules`, `target`, `.venv`, `__pycache__`, `dist` and `.next`, plus `Library`, `AppData`
and `.Trash` when the tree's root is your home folder or a disk root.

Both previews read at most 90,000 characters of a file and cut lines longer than 2,000 characters with `…`; past that
the full preview says `first <n> lines of <m> characters`. A file over 4,000,000 bytes shows
`<size>, too large to preview`, and a binary file `binary file, <size>`.

`z` opens the jump list in place of the tree: the search row reads `/ jump:` and the rows are folders, each with the
folder it sits in and, under `Last accessed`, when the tree was last rooted there (written like the date or age
column; the column headers do not sort here). With nothing typed it shows at most 10 folders: the ones the tree was
rooted at most recently first, filled up with the best scored. Type fragments in order, zoxide style (the last one must
be in the folder's name), and the list ranks up to 50 folders from [zoxide](https://github.com/ajeetdsouza/zoxide)
(when installed), the folders the tree visited (more often and more recently scores higher) and the tree's own folders.
Up and Down pick a folder, Enter or a click roots the tree there (it then stops following the session's working
directory), and Esc closes the list, as does leaving the pane for 400 ms. A remembered folder that no longer exists, or
is now a file, drops out of the list. While the list is open the pane does not resize itself; it fits the tree again
when the list closes. The visits are kept in `sidebar-extension-state.json` (see [Commands](#commands)), so the list
carries over to the next session and to other sessions.

| Input | Effect |
|---|---|
| `j` `k` or arrow keys | Move down and up. |
| PgUp, PgDn, Home, End | Move ten rows, or to the first or last row. PgUp and PgDn page the split preview while it shows. |
| `l` / `h` | Expand a folder / collapse it, or step to the parent. |
| Enter or `o` | Open a file (what `open` says), or toggle a folder. |
| Space | Toggle a folder, or select a file (on macOS: Quick Look the file). |
| `y` / `Y` | Copy the relative / absolute path. |
| `s` | Search. |
| `a` | Turn auto-collapse on or off (`collapse`). |
| `e` | Show the exact date and time instead of the age, or the age instead of the date, sizes, lines or file counts. |
| `n` / `g` / `m` | Sort by name / git changes / the right-hand column: descending, ascending, off. |
| `p` | Show or hide the split preview of the file under the cursor. |
| `z` | Open the folder jump list (see above); in it, type to filter, Up and Down to pick, Enter to jump, Esc to close. |
| `f` / `b` | Page the split preview down / up while it shows. |
| Ctrl+C | Close the pane. Clicking the `X` in the top row does the same. |
| Click | Select a file, or toggle a folder. |
| Double-click | Open a file (what `open` says), or make a folder the tree's root. |
| Right-click | Copy the relative path (absolute with Shift). |
| Wheel, scrollbar drag | Scroll; the wheel over the split preview scrolls the preview. |
| Header buttons | Act as described above; a column header sorts by its column. |
| In the search box: Enter | Jump to the first match, open the folders of the first ten matches, clear the query and give the focus back to the tree. |
| In the search box: Esc, Tab or Down | Give the focus back to the tree and keep the query. Ctrl+U or the box's `×` clears it. |
| In the preview: `j` `k` or arrow keys | Scroll a line; `f` `b` or PgUp PgDn scroll a page, Home and End go to the start and end. |
| In the preview: `h` or `← files` | Go back to the tree. |
| In the preview: `e` | Edit the file (see `edit` under [Settings](#settings)); the `↗` button opens it in the default app. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Commands

| Command | Effect |
|---|---|
| `/filetree [path]` | Opens the pane with focus, or focuses it, shows the tree for `path` and replies `File tree on <path>.`. Without `path` it shows the session's working directory and follows it (`File tree on <path> (follows the cwd).`). |
| `/sidebar` | The settings panel: every key with its value. ↑↓ pick a setting, Enter changes it in place (flips an `on`/`off` setting, steps a choice, or edits a number, a command or a shortcut), ←→ step a choice, `r` resets it to its default and Esc closes. Every change is saved at once, and a refused value stays open with the reason. A running pane restarts once, when the panel closes, if a setting it reads changed. Where omp cannot show the panel (no TUI), a menu instead: pick a key, answer with omp's own list or text input, and the menu comes back until you dismiss it; the pane restarts the same way when it closes. |
| `/sidebar <key>` | Asks for the value of `key`. |
| `/sidebar <key> <value>` | Sets the value directly and replies with the saved value (`filetree column = "size"`). A running pane restarts so a setting it reads applies (not for `viewHeight` and the shortcuts); a shortcut (`toggleKey`, `focusKey`) applies at the next omp start, and the reply says so. |
| `/sidebar toggle` | Does what the toggle key does. |
| `/filetree-config ...` | The old name of `/sidebar`, kept: it takes the same arguments and does the same. |

Keys and enumerated values complete with Tab. Settings are saved in `sidebar-extension.json` in omp's agent directory.
Beside it, `sidebar-extension-state.json` lists the folders the tree was rooted at, for the `z` list; it is readable by
you only (mode 600), and panes of several sessions add to it without losing each other's visits.

Without a pane host, `/filetree` shows the tree inside omp ([Without a split pane](#without-a-split-pane)). For a split
pane in a terminal narrower than 110 columns (inside omp: 40 columns) it asks you to widen it first, and without Bun on
`PATH` it says that the pane needs Bun.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Settings

`/sidebar` opens the settings panel, where every change is saved at once; `/sidebar <key> <value>` sets one from the
prompt.

| Key | Values | Default | Meaning |
|---|---|---|---|
| `activity` | `reads and writes`, `writes`, `reads`, `none` | `reads and writes` | Which agent activity shimmers. |
| `glyphs` | `auto`, `nerd`, `plain` | `auto` | Icon set; `auto` follows omp's symbol preset. |
| `follow` | `on`, `off` | `on` | The tree scrolls to what the agent touches. |
| `column` | `date`, `age`, `size`, `loc`, `files` | `age` | The right-hand column: the date and time a file changed (`2026-12-05 14:30`), how long ago (`4d`, `Dec 2`, `2025`), its size, its non-blank lines, or a folder's file count. A folder shows its newest file, total size, total lines or files below it. `Σ` and `e` change it, and save what they stop on here. |
| `dates` | `year-month-day`, `day-month`, `month-day` | `year-month-day` | How the date column writes a day: `2026-11-04 15:40`, `04-11 15:40` or `11-04 15:40`. |
| `clock` | `24h`, `12h` | `24h` | How the date column writes the time: `15:40` or `3:40 PM`. |
| `ageStyle` | `short`, `words` | `short` | How the age column writes an age: `12m`, or `12 minutes ago` and `yesterday` (the exact date and time from 90 days on). |
| `long` | a whole number of lines, `off` | `500` | In the `loc` column, a file with more non-blank lines than this shows its count in red; `off` and `0` turn that off. |
| `hints` | `on`, `off` | `on` | Show the git-init hint outside a repo. |
| `headers` | `on`, `off` | `on` | Show the `Name` / `Git` / `Modified` column header row. |
| `collapse` | `on`, `off` | `on` | Close folders that opened for the agent 10 seconds after it last touched them, unless you moved into one or toggled it yourself (also `a` and `◷`). |
| `open` | `""`, `editor`, `preview`, or a command with `{path}` / `{dir}` | `""` | What double-click and Enter do to a file (`""` is the default app). `editor` runs `$VISUAL`, `$EDITOR` or `vi` in a tmux window, and works only inside tmux on Linux and macOS. |
| `edit` | `""` or a command with `{path}` / `{line}` | `""` | What the preview's edit action does. `""` means the `editor` of `open`, so the action shows only inside tmux. |
| `split` | `bottom`, `top` | `bottom` | Where the split preview that `p` shows sits: above the footer or under the header. |
| `size` | `0.1` to `0.6` | `0.25` | Fraction of the window the pane takes, and the most it fits itself to; updated when you resize the pane by hand. |
| `autosize` | `on`, `off` | `on` | tmux, and Zellij 0.44.0 or newer (not Herdr, cmux, Orca or Windows Terminal): the pane fits its width to the tree (at least `minWidth` columns, or all of the cap when that is fewer, and at most the cap: `size` of the window or `maxWidth`, whichever is smaller), until you resize it by hand. Zellij resizes in steps of 5% of the tab's pane area, so there the pane grows by whole steps until the tree fits (never past the cap, give or take the column Zellij's own rounding adds), and shrinks by whole steps only once the tree wants at least 4 columns less than it was fitted to. Elsewhere, or in an older Zellij, it does nothing. |
| `maxWidth` | `10` to `999` columns, `off` | `off` | The most columns the pane auto-sizes to; with `size` the smaller wins (in Zellij too, give or take its rounding column), and a pane past it shrinks back to it. Without a split pane: the widest frame of the inline view (`off`: 140; never under 40). |
| `minWidth` | `10` to `999` columns | `30` | The fewest columns the pane auto-sizes to; never more than the cap that `size` and `maxWidth` give. |
| `launch` | `""` or a command template | `""` | `""` auto-detects tmux, Zellij, Herdr, cmux, Orca or Windows Terminal (in that order), and otherwise shows the tree inside omp. |
| `toggleKey` | an omp key (`ctrl+b`, `alt+t`, `ctrl+shift+e`, `f5`), `off` | `ctrl+b` | The shortcut that opens and closes the sidebar (inside omp: shows and hides it); the tip below the composer shows it, and `off` removes both. A key that types or edits text (a letter, digit, symbol, Space, Enter, Tab, Backspace, Esc) needs `ctrl`, `alt` or `super` (Shift alone only types another character); F keys, the arrows, Home, End, PgUp, PgDn, Insert and Delete may stand alone. `ctrl+m`, `ctrl+j`, `ctrl+i`, `ctrl+h`, `ctrl+[`, `ctrl+3` and `ctrl+8` are refused: many terminals send them as Enter, Tab, Backspace or Esc. Inside the inline view `Ctrl+B` always hides it too. Applies at the next omp start; a key omp reserves is refused, and one that omp or another extension already uses is saved with a warning naming it. |
| `focusKey` | an omp key, `off` | `off` | A shortcut that opens the sidebar with focus, as `/filetree` does (without changing its folder). Applies at the next omp start. |
| `viewHeight` | `0.2` to `0.9` | `0.6` | Without a split pane: how much of omp's screen height the tree takes (it always leaves 6 rows for the transcript). |

`launch` is split into words like `open` (quotes keep a word whole, there is no shell). `{command}` expands in place to
the pane's argv words and `{cwd}` to the session's working directory; without `{command}` the pane words are appended.
For example, in [WezTerm](https://wezterm.org):

```text
/sidebar launch wezterm cli split-pane --right --percent 25 --cwd {cwd} -- {command}
```

`/sidebar launch ""` (or `''`, or an empty answer when `/sidebar launch` asks) sets `launch` back to
`""`; the same works for `open` and `edit`.

With `launch` empty, the first host found wins: tmux, then Zellij, then Herdr, cmux and Orca, then Windows Terminal. A
tmux or Zellij started inside one of the others wins over it, since the pane must open beside omp in the innermost one.
On Windows Terminal the pane is opened with `wt.exe -w 0 split-pane --vertical --size <size>`, and focus goes back to
omp unless `/filetree` opened the pane. tmux, Zellij, Herdr, cmux and Orca panes go through omp's own terminal
launcher (see [Herdr, cmux and Orca](#herdr-cmux-and-orca) for what differs there). In Zellij that
launcher opens a pane without taking the focus only from Zellij 0.45.0 on: on 0.44.x the `Ctrl+B` open, automatic open at
startup, and reopen after `/sidebar` fail with omp's message that `--no-focus` needs 0.45.0, while
`/filetree`, which focuses the pane, opens it, and it auto-sizes there.

In tmux and Zellij alike, a resize you make while the pane is in the middle of its own resize (in Zellij a six-step fit
takes about 0.25 seconds on 0.46.1 and 0.5 to 0.8 seconds on 0.44.0) is undone once if it goes the same way as the
pane's. The pane sees that someone else moved it and stops its steps, but while one of its own steps may still be
landing it cannot know the final width, so it saves nothing and fits again from where it lands. A resize against the
pane's own is kept, and auto-sizing stops; so does a resize while the pane is idle.

In Zellij the pane estimates where a step lands from the width it sees, and does not ask for a grow whose estimate
passes `size`, even where Zellij would have landed within it. With Zellij inside tmux, or tmux inside Zellij, the pane
resizes the inner pane, the one exactly as wide as its terminal.

### Herdr, cmux and Orca

omp opens a pane in these by typing a command line into the new pane's shell, so the sidebar's command closes its own
pane when the tree ends, whichever way it ends (`X`, `Ctrl+C`, `Ctrl+B`, `/sidebar` restarting it, omp quitting): no
empty shell is left behind. It closes only the pane it runs in, named by the variable the host sets for each pane
(`HERDR_PANE_ID`, `CMUX_SURFACE_ID`, `ORCA_TERMINAL_HANDLE`), and never one with omp's own id; when `/sidebar` restarts
it, the sidebar also closes the Herdr or Orca pane it opened, by the id the host gave it, before it opens the next one
beside omp. If your shell's startup
files start tmux or Zellij in every new pane, the tree runs inside that, its id could be another pane's, and the empty
pane is left for you to close.

When omp is narrower than 110 columns, that open shows the tree inside omp (from 40 columns), as in a terminal without
a split pane; a later open in a wider omp is a split again. If omp cannot open the pane, that open shows the tree
inside omp and says why; the next open tries the split again. If the pane opens but its program never connects, the
sidebar closes that pane and shows the tree inside omp for the rest of the session; changing a setting with `/sidebar`
(one that restarts the pane) or restarting omp tries the split again.

| | Herdr | cmux (untested) | Orca |
|---|---|---|---|
| Tested | in a private Herdr 0.9.5 with omp | never run: built from omp's launcher and cmux's documentation | in Orca 1.4.306's headless runtime with omp, not in the Orca app |
| Found by (macOS and Linux) | `HERDR_PANE_ID` (the terminal UI; the desktop app's terminals get the tree inside omp) | `CMUX_SURFACE_ID` | `ORCA_PANE_KEY` and `ORCA_WORKTREE_ID` |
| Shell | any: omp types `/bin/sh <script>` | a POSIX login shell | a POSIX login shell |
| Width | Herdr splits in half; the sidebar then resizes its pane to `size` of the tab (at most `maxWidth`) | cmux's split | Orca's split: Orca's CLI cannot resize a pane |
| `autosize` | does nothing | does nothing | does nothing |
| Focus | as in tmux | as in tmux (assumed: cmux's `--focus false` was never run) | Orca's split has no focus option, so `Ctrl+B` may move the focus into the tree (unverified in the Orca app) |
| Closing | always | not after the pane was moved to another workspace, and not when it is the workspace's last surface: cmux refuses both, and the empty pane stays | always |

cmux and Orca type `cd '<dir>' && '<program>' ...` into the login shell they start, which they take from `$SHELL`. With
a `$SHELL` that is not a POSIX shell (sh, bash, zsh, dash, ksh, mksh, yash; not fish, nu, PowerShell or csh) the tree
shows inside omp, and omp says why once. A `launch` command still works there.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## How it differs from the Claude Code mod

**It is a separate pane instead of an in-app sidebar.** omp 19 extensions cannot draw a non-modal panel, so the tree
is a second program. In tmux, Zellij, Herdr, cmux, Orca, Windows Terminal or through a `launch` command it is a
terminal pane of its own;
anywhere else omp draws its frames in a view that holds the keyboard while it is shown (`Ctrl+B` hides it).

**The pane width is the terminal's, and in tmux and Zellij the pane sizes itself.** The terminal, not omp, owns the
layout, so the width is stored as `size`, a fraction of the window. With `autosize` on (tmux, or Zellij 0.44.0 and
newer), the pane fits itself to the tree up to `size` until you resize it by hand, without taking the focus. Upstream
has no auto-sizing: Claude Code keeps the width you drag. `/sidebar autosize off` keeps the width you set.

**Resize, close and focus belong to the terminal.** You drag the divider, close the pane with `X` or the terminal's own
shortcut, and move focus with the terminal's shortcuts. `/filetree` reopens a closed pane.

**There is no desktop surface** and no Claude Code layout rules; `/tui fullscreen` does not exist here.

**The preview has no syntax highlighting.** The split preview (`p`) shows text files only: upstream's treemap of a
folder, images, video frames and PDF or Office pages are not ported, so on a folder the split stays hidden.

**The right-hand column shows ages by default.** Upstream's default is `date`; here `column` defaults to `age`. A
settings file from an earlier version that saved `column` as `date` keeps the date until `/sidebar column age`
or `Σ`. Upstream saves the column through Claude Code's plugin config and keeps the old one with a toast when the
config refuses; here the pane tells the extension, which saves `sidebar-extension.json` a moment later.

**Line and file counts skip work upstream does.** A folder named like the ones search skips (`node_modules`, `.git` and
the rest, and at a home or disk root `Library`, `AppData` and `.Trash`), shown as a row itself, counts only the files
directly in it, as its date already does; upstream counts everything in it.
The scans use `find -xdev`, so a mounted volume below a folder is not counted; upstream's cross into it. A folder whose
count arrived with its parent's is not scanned again, and the root of a disk is not counted at all. A count whose
output passes the pane's 8 MB limit is a failed try instead of a short count. A count that runs out of time stops
together with every process it started.

**A `z` jump moves only the tree.** Upstream also moves Claude there with `/cd` (its `jump` setting, `tree and Claude`
by default); omp 19 gives extensions no command to move the session, so here the jump re-roots the tree as upstream's
`jump tree` does and there is no `jump` setting. The list's folder icons and `jump` word are violet (`#c678dd`, or a
dark violet on a light theme) rather than the terminal's own magenta, there is no `jump=` Palette entry, and in a pane
too narrow for both the `Last accessed` date gives way to the names. The visits live in a file of their own instead
of Claude Code's plugin state, written under a lock so that sessions merge their visits.

**A sort lasts as long as the pane.** Upstream keeps it in the session's saved tree; here a pane restart (including
the one after `/sidebar`) returns to name order, as it closes expanded folders. When the tree is scrolled, a
re-sort scrolls it so the cursor keeps its row on screen; upstream keeps the scroll offset.

**Auto-collapse keeps a folder only when you go there.** Moving the cursor onto or into a folder the agent opened (with
a key, a click or a search jump), or toggling it, keeps it open; the agent's own reveals, including `@` mentions in
your prompt, do not. Upstream also keeps every such folder around the cursor after any tree key, including `a`, `p`
and `y`, so turning auto-collapse on there never closes the folders the cursor sits in.

**There is no `gitOperation` or background-task evidence from the host.** omp does not report these, so git and `gh`
commands are recognised from the bash command line only, and background jobs are not shown.

**Tool events come from omp's `tool_call` and `tool_result` events** (bash, read, write, edit, ast_edit, grep, glob,
find). Subagent activity is forwarded into the same tree. A denied or failed call ends its activity through
`tool_execution_end`.

**Settings are omp's.** They live in `sidebar-extension.json` and are changed with `/sidebar`, which adds the
`size`, `autosize` and `launch` keys.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Development

```bash
bun run verify                       # tsc --noEmit, biome check, bun test
bun run fix                          # biome check --write
bun run screenshots                  # regenerate docs/images/*.svg
bun scripts/screenshots.ts --check   # fail when a picture differs from what the pane draws now
bun run nerd-glyphs                  # re-extract icon outlines after changing a Nerd Font icon in src/
bun src/pane/main.ts --demo .        # try the pane on a directory
```

Manual checks that run the real pieces. `wt-smoke` and `wt-omp-smoke` open real Windows Terminal panes, `host-smoke`
spends a model turn, and `zellij-smoke` needs Zellij 0.44.0 or newer (macOS only; its session and temp dir are removed
at the end). `herdr-smoke` and `orca-smoke` run the installed omp with this extension in a private Herdr or a private
headless Orca runtime (temp home and profile, removed at the end; your own Herdr and Orca are not touched):

```bash
bun scripts/pane-smoke.ts        # the pane in a PTY at 48x30 through @xterm/headless
bun scripts/e2e-smoke.ts         # real bridge and real pane in a PTY
bun scripts/omp-smoke.ts         # the installed omp with this extension
bun scripts/wt-smoke.ts          # opens a real pane in Windows Terminal for a few seconds
bun scripts/host-smoke.ts        # real omp, one prompt: spends one model turn
bun scripts/inline-turn-smoke.ts # real omp, no split pane, one prompt with the tree open: spends one model turn
bun scripts/wt-omp-smoke.ts      # real omp and a real Windows Terminal pane
bun scripts/zellij-smoke.ts      # real Zellij in a PTY: the pane's auto-sized widths beside a shell pane
bun scripts/herdr-smoke.ts       # real omp in a private Herdr: open, focus, size, every way of closing
bun scripts/orca-smoke.ts        # real omp in a private headless Orca: open, every way of closing, a fish $SHELL
```

```text
src/
  extension.ts      omp entry point: launches the pane, feeds tool events, /filetree, /sidebar
  bridge.ts         IPC server for one pane (named pipe or unix socket)
  launch.ts         pane host detection and launch commands (tmux, Zellij, Herdr, cmux, Orca, Windows Terminal, custom)
  inline.ts         the tree inside omp (no split pane): view size, hide key, caret cell, hint row
  keys.ts           shortcut chords: omp key ids, labels and the bytes terminals send for them
  settings.ts       settings persisted as JSON in omp's agent directory
  tool-map.ts       omp tool events to the pane's tool calls
  protocol.ts       messages between the extension and the pane
  controller.ts     all tree state and behaviour, independent of the terminal
  view.ts           what the pane shows, as plain data
  tree.ts, shell.ts git and tree parsing, bash command classifier
  host.ts           the host contract the controller runs on, and the pane's options
  constants.ts      timeouts, limits and colours
  icons.ts, rows.ts icons and git colours, row types
  open.ts, paths.ts open and edit commands, path helpers
  pane/             the Bun program: input, rendering, the real host, the auto-sizing fit, main.ts
scripts/            installer, smoke checks, screenshot generator and its SVG writer (term-svg.ts)
test/               bun:test suites; world.ts is a fake host on a manual clock
docs/               omp19-findings.md and the generated pictures in images/
```

The pictures in this README are not hand-drawn: `scripts/screenshots.ts` runs the real pane program on a headless
terminal with a fake host and a manual clock, and converts the terminal's cells to SVG with `scripts/term-svg.ts`. The
script itself draws only the window frame, the omp stand-in on the left of the hero and the one-column divider between
it and the pane, the omp transcript above the inline view and that view's hint row. Two runs give identical files, and `bun scripts/screenshots.ts --check` (run by `bun test`) fails when a
picture differs from what the pane draws now.
Nerd Font icons are drawn as vector outlines taken from the pinned Symbols Nerd Font Mono (v3.5.1, see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)) and committed as `scripts/nerd-glyphs.json`, so they look right on
GitHub and in viewers without the font; a test fails when `src/` uses an icon that file lacks, and `bun run nerd-glyphs`
re-extracts it (it downloads the font and checks its sha256).

Contributor and agent guidelines, including the full source map, are in [AGENTS.md](AGENTS.md); the verified omp 19
facts behind the design, and what is still unverified, are in [docs/omp19-findings.md](docs/omp19-findings.md).

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Attribution

Ported from [data-goblin/claude-code-filetree](https://github.com/data-goblin/claude-code-filetree) v0.2.26, with the
column header row and its sort, folder dates, auto-collapse and the split preview of v0.8.3, and the date, clock and
age formats, the lines-of-code and file-count columns and the `z` folder jump list of v0.10.1; MIT licensed, Copyright
(c) 2026 Kurt Buhler; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). This extension is licensed under
[MIT](LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
