/**
 * Pure helpers that decide how the sidebar pane program is started next to omp: which terminal hosts it, and the exact
 * argv / request for Windows Terminal, tmux, Zellij or a user-supplied command template.
 */
import * as path from "node:path";
import { words } from "./open";

export type PaneHost = "wt" | "tmux" | "zellij";

/** Environment as `process.env` gives it. */
export type Env = Record<string, string | undefined>;

/**
 * Which terminal can place a split pane. A multiplexer running inside Windows Terminal wins over `wt` (the pane must
 * land in the multiplexer's window). `wt` needs Windows and `WT_SESSION`.
 */
export function detectPaneHost(env: Env, platform: NodeJS.Platform): PaneHost | null {
	if (env.TMUX) return "tmux";
	if (env.ZELLIJ !== undefined) return "zellij";
	if (platform === "win32" && env.WT_SESSION) return "wt";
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

/** `tmux resize-pane` argv that gives pane `paneId` about `size` of a window `columns` wide. */
export function tmuxResizeArgv(paneId: string, columns: number, size: number): string[] {
	return ["tmux", "resize-pane", "-t", paneId, "-x", String(Math.max(10, Math.round(columns * size)))];
}
