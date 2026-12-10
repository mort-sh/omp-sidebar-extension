// Contract between the host-agnostic file-tree core and whatever TUI host drives it.
// Derived from the engine surface used by data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import type { COLUMNS } from "./constants";

/** One directory entry as returned by {@link Host.list}. `isLink` marks a symlink (not followed by `list`). */
export interface HostEntry {
	name: string;
	kind: "file" | "dir" | "other";
	mtimeMs: number;
	size: number;
	isLink: boolean;
}

/** Result of {@link Host.stat}: link targets are followed. */
export interface HostStat {
	kind: "file" | "dir" | "other";
	size: number;
	mtimeMs: number;
	isLink?: boolean;
}

/** Result of {@link Host.run}. A non-zero `exitCode` is a result, not an exception. */
export interface RunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	/** True when stdout was cut short by the host's output cap. */
	isStdoutTruncated?: boolean;
}

/** A cancellable timer handle. */
export interface Timer {
	cancel(): void;
}

/** Keys of the elements the controller may ask the host to focus inside the pane (`jump`: the z list's input). */
export type FocusKey = "nav-o" | "q" | "edit" | "back" | "jump";

/** Everything the controller needs from the outside world. All paths are the host's native paths. */
export interface Host {
	/** Operating system the commands run on. */
	readonly platform: "win32" | "darwin" | "linux";
	/** List a directory (does not follow links). Throws on failure. */
	list(dir: string): Promise<HostEntry[]>;
	/** Stat a path, following links. Throws when it does not exist. */
	stat(path: string): Promise<HostStat>;
	/** Read a file as text. Throws on failure. */
	read(path: string): Promise<string>;
	/** Run a program without a shell. Resolves with the exit code, rejects only when it cannot be run. */
	run(argv: string[], init?: { timeoutMs?: number; env?: Record<string, string> }): Promise<RunResult>;
	/** Environment variable, if set. */
	env(name: string): string | undefined;
	/** The session's current working directory (native path). */
	cwd(): string;
	/** Stable id of the session; used in temp file names. */
	sessionId(): string;
	/** Current time in epoch milliseconds. */
	now(): number;
	/** Run `fn` once after `ms`. */
	after(ms: number, fn: () => void): Timer;
	/** Run `fn` every `ms` until cancelled. */
	every(ms: number, fn: () => void): Timer;
	/** Show a short notice to the user. */
	toast(text: string): void;
	/** Copy text to the clipboard; resolves with whether it worked. */
	copy(text: string): Promise<boolean>;
	/** The controller's state changed: repaint the pane (cheap; may be called often). */
	invalidate(): void;
	/** True when the host runs a light colour scheme (upstream: host `theme` setting starting with `light`). */
	isLight(): boolean;
	/** Watch files (git `index`/`HEAD`); `onChange` gets the changed path. Returns a dispose function. */
	watch(paths: string[], onChange: (path: string) => void): () => void;
	/** Show the pane (focused when `focus`). */
	openPane(opts: { title: string; focus?: boolean }): Promise<void>;
	/** Hide the pane. */
	closePane(): Promise<void>;
	/** Move keyboard focus to a keyed element of the pane. */
	focusPane(key: FocusKey): Promise<void>;
	/**
	 * The right column the header button or `e` stopped on (upstream saves it as its `column` option): the host keeps it
	 * as the default for later sessions.
	 */
	saveColumn(column: Options["column"]): void;
	/**
	 * Upstream `$.state`: plugin state that outlives the pane and the session (`visits`: the z list's folder visits).
	 * Resolves undefined when nothing was saved or it cannot be read.
	 */
	loadState(key: "visits"): Promise<unknown>;
	/**
	 * Change plugin state under `key`: `update` gets what is stored now (also another pane's latest write) and returns
	 * the new value, which is written and resolved. Rejects when it cannot be written.
	 */
	updateState(key: "visits", update: (stored: unknown) => unknown): Promise<unknown>;
}

/** The upstream `userConfig` options this port carries (plugin.json), same allowed values and defaults except `column`. */
export interface Options {
	/** Which Claude activity shimmers: `reads and writes` | `writes` | `reads` | `none`. */
	activity: "reads and writes" | "writes" | "reads" | "none";
	/** Icon set: `auto` | `nerd` | `plain`. */
	glyphs: "auto" | "nerd" | "plain";
	/** `on`: the tree scrolls to what Claude touches. */
	follow: "on" | "off";
	/** `on`: open the pane at session start. */
	start: "on" | "off";
	/** Default right column, one of {@link COLUMNS} (host difference: `age` by default, upstream `date`). */
	column: (typeof COLUMNS)[number];
	/** How the date column writes a day (upstream v0.10.1 `dates`): `year-month-day` | `day-month` | `month-day`. */
	dates: "year-month-day" | "day-month" | "month-day";
	/** How the date column writes the time (upstream v0.10.1 `clock`): `24h` | `12h`. */
	clock: "24h" | "12h";
	/** How the age column writes an age (upstream v0.10.1 `ageStyle`): `short` (12m) | `words` (12 minutes ago). */
	ageStyle: "short" | "words";
	/** `loc` column (upstream v0.10.1 `long`): a file with more non-blank lines shows its count in red; `off` = never. */
	long: string;
	/** `on`: show the git hint line outside a repo. */
	hints: "on" | "off";
	/** `on`: a Name / Git / value header row above the tree (upstream v0.8.3 `headers`). */
	headers: "on" | "off";
	/** `on`: folders opened for the agent close 10 s after its last touch (upstream v0.8.3 `collapse`). */
	collapse: "on" | "off";
	/** Where the split preview (`p`) sits: `bottom` above the footer or `top` under the header (upstream v0.8.3). */
	split: "bottom" | "top";
	/** Open-with: `""` default app, `editor`, `preview`, or a command with `{path}`/`{dir}`. */
	open: string;
	/** Edit-with command (`{path}`/`{line}`), `""` = `$VISUAL`/`$EDITOR`/`vi` in tmux. */
	edit: string;
	/** Extra input (not upstream): host already uses a Nerd Font; with `glyphs: auto` this overrides the probe. */
	nerdHint?: boolean;
}

/** Upstream defaults, except `column` (`age` here, `date` upstream). */
export const DEFAULT_OPTIONS: Options = {
	activity: "reads and writes",
	glyphs: "auto",
	follow: "on",
	start: "on",
	column: "age",
	dates: "year-month-day",
	clock: "24h",
	ageStyle: "short",
	long: "500",
	hints: "on",
	headers: "on",
	collapse: "off",
	split: "bottom",
	open: "",
	edit: "",
};
