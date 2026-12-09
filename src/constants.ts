// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).

export const BRANCH_ROW = "#branch";
export const FLASH_MS = 2700;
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
export const SIZE_TIMEOUT_MS = 15_000;
export const SIZE_JOBS = 2;
export const SIZE_WALK_LIMIT = 50_000;
export const AGE_TICK_MS = 60_000;
export const PREVIEW_CHARS = 90_000;
export const PREVIEW_LINE = 2_000;
/** Upstream's `/filetree` needs at least this many terminal columns. */
export const MIN_COLUMNS = 110;
