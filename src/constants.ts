// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).

export const BRANCH_ROW = "#branch";
export const FLASH_MS = 2700;
/** Upstream v0.8.3: with auto-collapse on, a folder opened for the agent closes this long after its last touch. */
export const COLLAPSE_MS = 10_000;
export const RUNNING_MAX_MS = 600_000;
export const NO_REPO_DEPTH = 4;
export const DOUBLE_MS = 450;
export const FIND_LIMIT = 200;
export const READ_REVEAL_LIMIT = 12;
export const SEARCH_REVEAL_LIMIT = 60;
export const ACTIVITY_TTL_MS = 45_000;
export const ADD_COLOR = "#98c379";
export const DEL_COLOR = "#e06c75";
export const LIGHT_ADD_COLOR = "#14532d";
export const LIGHT_DEL_COLOR = "#7f1d1d";
export const LIGHT_HOVER = "#f0f2f5";
export const THEME_FILE = ".local/state/omarchy/current/theme/colors.toml";
export const THEME_POLL_MS = 2000;
export const FONT_SCRIPT =
	'if command -v fc-list >/dev/null 2>&1; then f=$(fc-list ":charset=$1" file | grep -vi lastresort | head -n1 | cut -d: -f1); fi; ' +
	'[ -n "$f" ] || f=$(ls "$HOME"/Library/Fonts/*Nerd* /Library/Fonts/*Nerd* 2>/dev/null | head -n1); ' +
	'[ -n "$f" ] || { echo missing; exit 0; }; m=$(stat -c %Z "$f" 2>/dev/null || stat -f %c "$f"); p=$PPID; ' +
	'while [ -n "$p" ] && [ "$p" -gt 1 ]; do c=$(ps -o comm= -p "$p" 2>/dev/null); c=$(basename "$c" 2>/dev/null | tr -d " "); case "$c" in ' +
	"ghostty|kitty|alacritty|Alacritty|foot|footclient|wezterm-gui|konsole|gnome-terminal-|xterm|urxvt|st|Terminal|iTerm2) " +
	'e=$(ps -o etime= -p "$p" 2>/dev/null | awk -F\'[-:]\' \'{n=NF; s=$n+60*$(n-1); if (n>2) s+=3600*$(n-2); if (n>3) s+=86400*$(n-3); print s}\'); [ -n "$e" ] && [ $(( $(date +%s) - e )) -lt "$m" ] && echo stale || echo ok; exit 0;; esac; ' +
	'p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d " "); done; echo ok';
export const PRUNE = [".git", "node_modules", "target", ".venv", "__pycache__", "dist", ".next"];
export const HOME_PRUNE = ["Library", "AppData", ".Trash"];
/** Upstream v0.10.1 hooks/activity.ts: a bash command marks at most this many changed paths stale. */
export const STALE_LIMIT = 2_000;
export const SIZE_TIMEOUT_MS = 15_000;
export const SIZE_JOBS = 2;
export const SIZE_WALK_LIMIT = 50_000;
/** Upstream v0.8.3: a folder whose newest-file scan failed this many times shows no date. */
export const TIME_TRIES = 3;
/**
 * Upstream v0.8.3 `NEWEST_SH`: `sh -c NEWEST_SH sh <dir> <stat format> <find args...>` prints one `<secs> <folder>` line
 * per folder under `<dir>` (itself included) with the modification time of the newest file below it.
 */
export const NEWEST_SH =
	'd=$1; s=$2; shift 2; find "$d" "$@" -type f -exec stat "$s" {} + 2>/dev/null | awk -v d="$d" \'{ t = $1 + 0; p = substr($0, index($0, " ") + 1); while (1) { i = match(p, /\\/[^\\/]*$/); if (!i) break; p = substr(p, 1, i - 1); if (length(p) < length(d)) break; if (t > m[p]) m[p] = t; if (p == d) break } } END { for (k in m) print m[k], k }\'';
export const AGE_TICK_MS = 60_000;
/** Upstream v0.10.1 `COLUMNS` (hooks/buttons.ts:39): the right column values, in the order the header button cycles them. */
export const COLUMNS = ["date", "age", "size", "loc", "files"] as const;
/** Upstream v0.10.1 hooks/jump.ts: zoxide's list is asked at most this often, and may take this long. */
export const ZOXIDE_TTL_MS = 10_000;
export const ZOXIDE_TIMEOUT_MS = 3_000;
/** The z list takes folders from the search index until it has this many. */
export const JUMP_INDEX_LIMIT = 4_000;
/** The z list opens on this many recent folders. */
export const JUMP_RECENT = 10;
/** Upstream v0.10.1 hooks/pane.tsx `JUMP_BLUR_MS`: the z list closes this long after the pane loses the focus. */
export const JUMP_BLUR_MS = 400;
/** The z list's folder icons and `jump` chip (upstream: the terminal's magenta, `ansi256(5)`). */
export const JUMP_COLOR = "#c678dd";
export const LIGHT_JUMP_COLOR = "#6b21a8";
export const PREVIEW_CHARS = 90_000;
export const PREVIEW_LINE = 2_000;
/** Upstream's `/filetree` needs at least this many terminal columns. */
export const MIN_COLUMNS = 110;
/** What `/filetree` says in a terminal narrower than {@link MIN_COLUMNS} (the glue and the pane both say it). */
export const NARROW_TEXT = `filetree shows in the sidebar, which needs a terminal at least ${MIN_COLUMNS} columns wide. Widen it, then run /filetree.`;
/** Fraction of the terminal window the pane takes (`size` setting): bounds and default. */
export const SIZE_MIN = 0.1;
export const SIZE_MAX = 0.6;
export const DEFAULT_SIZE = 0.25;
/** Auto-sizing: quiet time after the tree changed before the pane asks for a new width (ms). */
export const FIT_MS = 500;
/** Auto-sizing: the pane never fits itself narrower than this (or than its `size` limit, when that is smaller). */
export const FIT_MIN_COLUMNS = 30;
/** Auto-sizing: the pane shrinks only when it would free at least this many columns. */
export const FIT_SHRINK_COLUMNS = 4;
