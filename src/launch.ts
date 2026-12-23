/**
 * Pure helpers that decide how the sidebar pane program is started next to omp: which terminal hosts it, and the exact
 * argv / request for Windows Terminal, tmux, Zellij, Herdr, cmux, Orca or a user-supplied command template.
 */
import * as path from "node:path";
import { words } from "./open";

/** Hosts omp's `openTerminal` reaches by typing a command line into a new pane's interactive shell. */
export type ShellHost = "herdr" | "cmux" | "orca";

export type PaneHost = "wt" | "tmux" | "zellij" | ShellHost;

/** Environment as `process.env` gives it. */
export type Env = Record<string, string | undefined>;

export const HOST_NAMES: Record<ShellHost, string> = { herdr: "Herdr", cmux: "cmux", orca: "Orca" };

export const isShellHost = (host: PaneHost | null): host is ShellHost =>
	host === "herdr" || host === "cmux" || host === "orca";

/**
 * Which terminal can place a split pane: tmux, Zellij, then Herdr, cmux and Orca, then Windows Terminal. The markers
 * of a multiplexer started inside another host are inherited by its panes, so the multiplexer must win: tmux and Zellij
 * inside Herdr, cmux or Orca, and tmux or Zellij inside Windows Terminal. Herdr strips `TMUX*` and `ZELLIJ*` from its
 * panes, so a Herdr started inside tmux or Zellij is not mistaken for them.
 */
export function detectPaneHost(env: Env, platform: NodeJS.Platform): PaneHost | null {
	if (env.TMUX) return "tmux";
	if (env.ZELLIJ !== undefined) return "zellij";
	const shell = shellPaneHost(env, platform);
	if (shell) return shell;
	if (platform === "win32" && env.WT_SESSION) return "wt";
	return null;
}

/**
 * The shell-input host whose markers name a live pane omp's launcher can split, in omp's own order (pi-tui
 * `driver/mux/detect.ts`: herdr before cmux, Orca last as the outer application): the Herdr TUI's `HERDR_PANE_ID` (the
 * Herdr desktop app's `HC_TERMINAL_ID` alone does not count: omp places its terminals itself there, without a direction
 * or focus), cmux's `CMUX_SURFACE_ID`, Orca's `ORCA_PANE_KEY` with `ORCA_WORKTREE_ID`. Never on Windows: omp refuses
 * Herdr there, and the pane's closing wrapper (`closingCommand`) needs `/bin/sh`.
 */
export function shellPaneHost(env: Env, platform: NodeJS.Platform): ShellHost | null {
	if (platform === "win32") return null;
	if (env.HERDR_PANE_ID?.trim()) return "herdr";
	if (env.CMUX_SURFACE_ID?.trim()) return "cmux";
	if (env.ORCA_PANE_KEY?.trim() && env.ORCA_WORKTREE_ID?.trim()) return "orca";
	return null;
}

/** Shells that read the POSIX command line omp types into a cmux or Orca pane (`cd '<cwd>' && '<arg>' ...`). */
const POSIX_SHELLS: Record<string, true> = {
	sh: true,
	ash: true,
	dash: true,
	bash: true,
	zsh: true,
	ksh: true,
	ksh93: true,
	mksh: true,
	oksh: true,
	loksh: true,
	pdksh: true,
	yash: true,
};

/**
 * The login shell cmux and Orca start in a new pane (`$SHELL`, which they and their panes inherit), and whether it
 * reads POSIX grammar. Unset or unknown is not POSIX.
 */
export function loginShell(env: Env): { name: string; posix: boolean } {
	const name = path.posix.basename(env.SHELL?.trim() ?? "");
	return { name, posix: Object.hasOwn(POSIX_SHELLS, name) };
}

/**
 * The CLI of `host` as omp's launcher runs it from omp's process: plain `herdr` (`herdr.ts` argv), plain `cmux`
 * (`cmux.ts`), and Orca's `ORCA_CLI_COMMAND`, `orca-dev` or `orca` (`orca.ts` `resolveOrcaCli`; inside an Orca terminal
 * it never picks Linux's `orca-ide`, which is for outside one).
 */
export function hostCli(host: ShellHost, env: Env): string {
	if (host === "herdr") return "herdr";
	if (host === "cmux") return "cmux";
	return env.ORCA_CLI_COMMAND?.trim() || (env.ORCA_DEV_REPO_ROOT?.trim() ? "orca-dev" : "orca");
}

/**
 * The variable naming the pane a program runs in, the variable the host sets in each pane to its own CLI (preferred
 * in the pane: it exists there whatever the pane shell's PATH), and the CLI words that close that pane.
 */
const OWN_PANE: Record<ShellHost, { variable: string; bin?: string; close: string }> = {
	herdr: { variable: "HERDR_PANE_ID", bin: "HERDR_BIN_PATH", close: 'pane close "$id"' },
	cmux: { variable: "CMUX_SURFACE_ID", close: 'close-surface --surface "$id"' },
	orca: { variable: "ORCA_TERMINAL_HANDLE", bin: "ORCA_CLI_COMMAND", close: 'terminal close --terminal="$id"' },
};

/**
 * The pane argv wrapped so the pane closes once the program ends, however it ends: these hosts type the command into
 * an interactive shell, which would otherwise stay behind in an empty pane. `/bin/sh -c` runs the program, then closes
 * the pane its own variable names (the host sets it for each pane: `HERDR_PANE_ID`, `CMUX_SURFACE_ID`,
 * `ORCA_TERMINAL_HANDLE`) with the pane's own CLI variable (`HERDR_BIN_PATH`, `ORCA_CLI_COMMAND`), else omp's CLI
 * (`$2`). It closes nothing when that variable is empty, names omp's own pane (`$1`), or when the program ran inside a
 * tmux or Zellij that the pane's shell started (`TMUX` non-empty, `ZELLIJ` set): there the variable is whatever that
 * multiplexer's server inherited, possibly another pane's id.
 */
export function closingCommand(host: ShellHost, command: string[], env: Env): string[] {
	const { variable, bin, close } = OWN_PANE[host];
	const cli = bin ? `"\${${bin}:-$cli}"` : '"$cli"';
	const script =
		`own=$1 cli=$2; shift 2; "$@"; id=\${${variable}-}; [ -n "$id" ] && [ "$id" != "$own" ] && ` +
		`[ -z "\${TMUX-}" ] && [ -z "\${ZELLIJ+x}" ] && exec ${cli} ${close} >/dev/null 2>&1`;
	return ["/bin/sh", "-c", script, "sh", env[variable] ?? "", hostCli(host, env), ...command];
}

/**
 * The CLI argv that closes a pane the launch created, by the id `openTerminal` returned: Herdr's pane id, Orca's
 * terminal handle. Null for cmux, whose result id is a pane (not a surface) id.
 */
export function closePaneArgv(host: ShellHost, id: string, env: Env): string[] | null {
	const cli = hostCli(host, env);
	if (host === "herdr") return [cli, "pane", "close", id];
	if (host === "orca") return [cli, "terminal", "close", `--terminal=${id}`, "--json"];
	return null;
}

/** Full path of Windows Terminal's `wt.exe` (a bare `wt` on PATH may be another program, e.g. worktrunk's). */
export function wtExePath(env: Env): string | null {
	const base = env.LOCALAPPDATA;
	return base ? path.win32.join(base, "Microsoft", "WindowsApps", "wt.exe") : null;
}

/** The program line of the pane: `bun <main.ts> --connect <address> --token <token>`. */
export function paneCommand(opts: { bun: string; mainTs: string; address: string; token: string }): string[] {
	return [opts.bun, opts.mainTs, "--connect", opts.address, "--token", opts.token];
}

/** Executable path of bun, or null when it is not on PATH. */
export function findBun(which: (cmd: string) => string | null = c => Bun.which(c)): string | null {
	return which("bun");
}

/**
 * wt's command-line parser splits on `;`. A literal semicolon inside an argument is written `\;` (Windows Terminal
 * command-line docs); a bare `;` is reserved for the separators this module adds itself.
 */
export function wtEscape(arg: string): string {
	return arg.replaceAll(";", "\\;");
}

/**
 * `wt.exe -w 0 split-pane --vertical --size <size> --title <title> -d <cwd> <command...>` followed (unless `focus`) by
 * `; move-focus left`, which hands the focus back to omp. Spawn without a shell.
 */
export function wtArgv(opts: {
	wtPath: string;
	size: number;
	title: string;
	cwd: string;
	command: string[];
	focus: boolean;
}): string[] {
	return [
		opts.wtPath,
		"-w",
		"0",
		"split-pane",
		"--vertical",
		"--size",
		String(opts.size),
		"--title",
		wtEscape(opts.title),
		"-d",
		wtEscape(opts.cwd),
		...opts.command.map(wtEscape),
		...(opts.focus ? [] : [";", "move-focus", "left"]),
	];
}

/**
 * A user's `launch` template split like upstream's Open-with (quotes keep a word whole, no shell). A word that is
 * exactly `{command}` becomes the pane argv words; `{cwd}` expands to the session cwd; `{command}` inside a longer word
 * is replaced by the pane words joined with spaces. Without `{command}` the pane words are appended. Empty template: null.
 */
export function customArgv(template: string, command: string[], cwd: string): string[] | null {
	const ws = words(template);
	if (ws.length === 0) return null;
	const out: string[] = [];
	let used = false;
	for (const w of ws) {
		if (w === "{command}") {
			out.push(...command);
			used = true;
			continue;
		}
		if (w.includes("{command}")) used = true;
		out.push(w.replaceAll("{command}", command.join(" ")).replaceAll("{cwd}", cwd));
	}
	if (!used) out.push(...command);
	return out;
}

/**
 * The pane argv started by `/bin/sh` from `cwd` (from `/` when that is gone). A tmux server can start its panes in its
 * own directory whatever `split-window -c` says (seen once, docs/omp19-findings.md), and bun exits at once when that
 * directory was deleted or moved to the Trash.
 */
export function startIn(cwd: string, command: string[]): string[] {
	return ["/bin/sh", "-c", 'cd -- "$1" 2>/dev/null || cd /; shift; exec "$@"', "sh", cwd, ...command];
}

/** Request for omp's `ctx.ui.openTerminal` on tmux: a pane to the right, direct execution (no shell). */
export function tmuxRequest(opts: { command: string[]; cwd: string; focus: boolean }) {
	return {
		multiplexer: "tmux" as const,
		placement: "pane" as const,
		direction: "right" as const,
		execution: "direct" as const,
		focus: opts.focus,
		command: opts.command,
		cwd: opts.cwd,
	};
}

/** Request for `ctx.ui.openTerminal` on Zellij: a named pane to the right. */
export function zellijRequest(opts: { command: string[]; cwd: string; focus: boolean }) {
	return {
		multiplexer: "zellij" as const,
		placement: "pane" as const,
		direction: "right" as const,
		execution: "direct" as const,
		focus: opts.focus,
		name: "File Tree",
		command: opts.command,
		cwd: opts.cwd,
	};
}

/**
 * Request for `ctx.ui.openTerminal` on the Herdr TUI: a pane to the right of omp's (`HERDR_PANE_ID`). omp writes the
 * argv into a self-deleting script and types `/bin/sh <script>`, so no shell grammar is assumed.
 */
export function herdrRequest(opts: { command: string[]; cwd: string; focus: boolean }) {
	return {
		multiplexer: "herdr" as const,
		placement: "pane" as const,
		direction: "right" as const,
		execution: "shell-input" as const,
		focus: opts.focus,
		command: opts.command,
		cwd: opts.cwd,
	};
}

/** Request for `ctx.ui.openTerminal` on cmux: a split to the right of omp's surface, typed as POSIX shell text. */
export function cmuxRequest(opts: { command: string[]; cwd: string; focus: boolean }) {
	return {
		multiplexer: "cmux" as const,
		placement: "pane" as const,
		direction: "right" as const,
		execution: "shell-input" as const,
		focus: opts.focus,
		shellGrammar: "posix" as const,
		command: opts.command,
		cwd: opts.cwd,
	};
}

/** Request for `ctx.ui.openTerminal` on Orca: a split right of omp's pane, typed as POSIX shell text; no focus option. */
export function orcaRequest(opts: { command: string[]; cwd: string }) {
	return {
		multiplexer: "orca" as const,
		placement: "pane" as const,
		direction: "right" as const,
		execution: "shell-input" as const,
		shellGrammar: "posix" as const,
		command: opts.command,
		cwd: opts.cwd,
	};
}

/** `herdr pane layout --pane <id>`: the tab's pane area, its panes and its splits as JSON. */
export function herdrLayoutArgv(cli: string, paneId: string): string[] {
	return [cli, "pane", "layout", "--pane", paneId];
}

type Rect = { x: number; y: number; width: number; height: number };
const isRect = (r: unknown): r is Rect =>
	typeof r === "object" &&
	r !== null &&
	["x", "y", "width", "height"].every(k => typeof (r as Record<string, unknown>)[k] === "number");

/**
 * The `herdr pane resize` argv that gives pane `paneId` `size` of the tab's pane area (at most `max` columns, at least
 * 10), from `herdr pane layout` output. Null when it is that wide already or cannot get there: no split whose divider is
 * the pane's left edge, or (to shrink) another pane on its right, since `--direction right` would move that border. In
 * Herdr 0.9.5 a split's left part is `round(width * ratio)` columns, the ratio stays within 0.1-0.9, and
 * `resize --direction left|right --amount a` moves the pane's divider by `a` of the split's width (docs/omp19-findings.md).
 */
export function herdrResizeArgv(
	cli: string,
	layout: string,
	paneId: string,
	size: number,
	max?: number,
): string[] | null {
	let l: { area?: unknown; panes?: unknown; splits?: unknown } | undefined;
	try {
		l = JSON.parse(layout)?.result?.layout;
	} catch {
		return null;
	}
	const area = l?.area;
	const panes = Array.isArray(l?.panes) ? (l.panes as { pane_id?: unknown; rect?: unknown }[]) : [];
	const rect = panes.find(p => p?.pane_id === paneId)?.rect;
	if (!isRect(area) || !isRect(rect) || !Array.isArray(l?.splits)) return null;
	const split = (l.splits as { direction?: unknown; ratio?: unknown; rect?: unknown }[]).find(
		s =>
			s?.direction === "right" &&
			typeof s.ratio === "number" &&
			isRect(s.rect) &&
			s.rect.x + Math.round(s.rect.width * s.ratio) === rect.x &&
			s.rect.y <= rect.y &&
			rect.y + rect.height <= s.rect.y + s.rect.height,
	) as { ratio: number; rect: Rect } | undefined;
	if (!split) return null;
	const width = split.rect.width;
	const target = Math.max(10, Math.min(Math.round(area.width * size), max ?? Number.POSITIVE_INFINITY));
	const ratio = Math.min(0.9, Math.max(0.1, (width - target) / width));
	if (Math.round(width * ratio) === Math.round(width * split.ratio)) return null;
	const grow = ratio < split.ratio;
	if (!grow && rect.x + rect.width !== area.x + area.width) return null;
	const amount = Math.abs(split.ratio - ratio).toFixed(6);
	return [cli, "pane", "resize", "--pane", paneId, "--direction", grow ? "left" : "right", "--amount", amount];
}

/** `tmux resize-pane` argv that gives pane `paneId` about `size` of a window `columns` wide. */
export function tmuxResizeArgv(paneId: string, columns: number, size: number): string[] {
	return ["tmux", "resize-pane", "-t", paneId, "-x", String(Math.max(10, Math.round(columns * size)))];
}
