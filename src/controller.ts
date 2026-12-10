// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
// Host-agnostic port of hooks/register.tsx: all state and behaviour, no rendering (see view.ts).
import {
	ACTIVITY_TTL_MS,
	AGE_TICK_MS,
	BRANCH_ROW,
	COLLAPSE_MS,
	COLUMNS,
	DOUBLE_MS,
	FIND_LIMIT,
	FLASH_MS,
	FONT_SCRIPT,
	HOME_PRUNE,
	JUMP_INDEX_LIMIT,
	JUMP_RECENT,
	MIN_COLUMNS,
	NARROW_TEXT,
	NEWEST_SH,
	NO_REPO_DEPTH,
	PREVIEW_CHARS,
	PREVIEW_LINE,
	PRUNE,
	READ_REVEAL_LIMIT,
	SEARCH_REVEAL_LIMIT,
	SIZE_JOBS,
	SIZE_TIMEOUT_MS,
	SIZE_WALK_LIMIT,
	STALE_LIMIT,
	THEME_FILE,
	THEME_POLL_MS,
	TIME_TRIES,
	ZOXIDE_TIMEOUT_MS,
	ZOXIDE_TTL_MS,
} from "./constants";
import type { Host, Options, RunResult, Timer } from "./host";
import { type Candidate, frecency, parseZoxide, rankJump, readVisits, recentJump, type Visit, visited } from "./jump";
import { countArgv, counted, countFiles, locArgv, longFile, parseLoc, sumDirs } from "./loc";
import { LINUX_LAUNCH, openCommand, openWithCommand, tmuxOpenCommand } from "./open";
import { dirname, inside, isAbsolute, join, posix, relative, resolve, useDrives } from "./paths";
import { chainOf, type GitAction, gitActions, readOnly, readTargets } from "./shell";
import {
	type Activity,
	ancestorsOf,
	type Change,
	type Column,
	DEFAULT_THEME,
	dropBelow,
	type Entry,
	emptyTree,
	type FileNode,
	type FileTree,
	formatSize,
	type MetricSource,
	mapper,
	type PaneTheme,
	parseGit,
	parseNumstat,
	parseTheme,
	type Row,
	replaceChildren,
	rollCounts,
	rollUp,
	sortOrder,
	toNodes,
	underAny,
	visibleRows,
	type WhenStyle,
} from "./tree";

/** A tool call as the host reports it before it runs. `id` joins it with {@link ToolResult} later. */
export type ToolCall =
	/** Bash / PowerShell */
	| { id: string; kind: "shell"; command: string }
	/** Edit / Write / NotebookEdit: a file the tool changes. */
	| { id: string; kind: "write"; path: string }
	/** Read */
	| { id: string; kind: "read"; path: string }
	/** Grep / Glob: file names come with the result. */
	| { id: string; kind: "search" };

/** What the host's shell tool knows about git (upstream `BuiltinToolResults['Bash']['gitOperation']`). */
export type GitOperation = {
	commit?: { sha?: string };
	push?: unknown;
	branch?: { action?: string };
	pr?: { action?: string };
};

/** A tool call's outcome. Absent optional fields mean "not reported". */
export type ToolResult = {
	isError: boolean;
	/** The call was refused (permission) and did not run. */
	denied?: boolean;
	/** Shell: captured standard output. */
	stdout?: string;
	/** Search tools: matched file names (absolute or relative to the cwd). */
	filenames?: string[];
	/** Shell: set when the command was started in the background; its end arrives in prompt text. */
	backgroundTaskId?: string;
	gitOperation?: GitOperation;
	/** The host classified the call as read-only. */
	isReadOnly?: boolean;
};

type Pending = { actions: GitAction[]; ids: number[]; command: string; head: string };
type Since = { ms: number; mark: string; os: "linux" | "darwin" | "win32" };
type Job = { actions: GitAction[]; since: Since; initRepo: boolean; readOnly: boolean };
type Background = { p: Pending | null; job: Job; reads: string[] };
type Outcome = { state: "done" | "failed"; label: string; detail: string };
type InFlight = { call: ToolCall; cwd: string; pending: Pending | null; since: Since; job: Job | null };

const PROOF: Record<string, (op: GitOperation) => boolean> = {
	push: op => Boolean(op.push),
	merge: op => op.branch?.action === "merged",
	rebase: op => op.branch?.action === "rebased",
	"pr create": op => op.pr?.action === "created",
	"pr merge": op => op.pr?.action === "merged",
	"pr comment": op => op.pr?.action === "commented",
};

/** Preview text window and bookkeeping (upstream `previewed`). */
export type Previewed = { path: string; text: string; note: string };

/**
 * The window of a previewed text: `rows` lines from line index `top` (clamped), as plain numbered source. Nothing in
 * the pane renders Markdown, so the window is never padded with a reopened code fence: every line keeps its number.
 */
export function previewLines(text: string, top: number, rows: number): { text: string; top: number } {
	const lines = text.split("\n");
	const from = Math.max(0, Math.min(top, lines.length - 1));
	return { text: lines.slice(from, from + rows).join("\n"), top: from };
}

function fitSerialized(lines: string[], max: number): string[] {
	let size = 0;
	for (let i = 0; i < lines.length; i++) {
		size += JSON.stringify(lines[i]).length;
		if (size > max) return lines.slice(0, i);
	}
	return lines;
}

function taskEnds(text: string): [string, string][] {
	return [...text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)].flatMap(m => {
		const id = /<task-id>([^<]*)<\/task-id>/.exec(m[1] ?? "")?.[1]?.trim();
		const status = /<status>([^<]*)<\/status>/.exec(m[1] ?? "")?.[1]?.trim();
		return id && status ? [[id, status] as [string, string]] : [];
	});
}

function failAll(p: Pending): Outcome[] {
	return p.actions.map(a => ({ state: "failed", label: `${a.verb} failed`, detail: "" }));
}

function proven(p: Pending | null, results: Outcome[]): GitAction[] {
	return p ? p.actions.filter((_, i) => results[i]?.state !== "failed") : [];
}

function pruneArgsFor(broadRoot: boolean, ignored: string[] = []): string[] {
	const names = broadRoot ? [...PRUNE, ...HOME_PRUNE] : PRUNE;
	return [
		"(",
		...names.flatMap((name, i) => (i === 0 ? ["-name", name] : ["-o", "-name", name])),
		...ignored.flatMap(p => ["-o", "-path", p]),
		")",
		"-prune",
		"-o",
	];
}

function rootOfDisk(root: string): boolean {
	return root === "/" || /^[A-Za-z]:\/$/.test(root);
}

/**
 * The whole behaviour of the file-tree pane, driven by a {@link Host}. State lives in instance fields; every
 * mutation calls `host.invalidate()`. The renderer reads the public fields through `view()`.
 *
 * Entry points by upstream event:
 * - `session.start` → {@link sessionStart}; `classic.SessionStart` → {@link sessionRestart};
 *   `classic.CwdChanged` → {@link cwdChanged}; `classic.FileChanged` (via `host.watch`) → {@link fileChanged}
 * - `command.run filetree` → {@link command}; `prompt.submit` → {@link promptSubmit}; `prompt.attachment` →
 *   {@link promptAttachment}; `config.set theme` → {@link themeChanged}
 * - `tool.call` → {@link toolStart} + {@link toolEnd} / {@link toolFailed}
 * - `ui.message`/`ui.focus`/`ui.scroll` → the pane methods (`pressHeader`, `headerHover`, `rows*`, `search*`,
 *   `navButton`, `previewButton`, `paneFocused`, `scroll`)
 */
export class FileTreeController {
	// --- upstream plugin state (types/index.d.ts PluginState) ---
	tree: FileTree = emptyTree("");
	theme: PaneTheme = DEFAULT_THEME;
	activity: Activity[] = [];

	// --- upstream module-level variables (register.tsx:76-123), view-facing ones are public ---
	themeMtime: number | null = null;
	lightTerminal = false;
	noNerd = false;
	inTmux = false;
	previewLine = 1;
	previewed: Previewed | null = null;
	previewRows = 20;
	/** Split preview: its text, first line shown and body height; `splitShown` when the view drew it. */
	peeked: Previewed | null = null;
	peekTop = 0;
	peekRows = 0;
	splitShown = false;
	/** Follow the session cwd (upstream `follow`; not the `follow` option, see `followClaude`). */
	follow = true;
	hovered = "";
	viewport = { from: 0, max: 0 };
	home = "";
	pointer = true;
	/** The date column shows ages (upstream `settings.showAge`); the header button and `e` change it. */
	showAge: boolean;
	showHints: boolean;
	/** `headers` option: the Name / Git / value header row above the tree (upstream v0.8.3). */
	showHeaders: boolean;
	showReads: boolean;
	showWrites: boolean;
	followClaude: boolean;
	readonly editWithSetting: string;
	private openWithSetting: string;
	/** Right column of a new tree (upstream `settings.columnDefault`). */
	private columnDefault: Column;
	private noDock: boolean;
	private autoCollapseDefault: boolean;
	/** Auto-collapse toggled for the current root (upstream `t.autoCollapse`); null = follow the option. */
	private autoCollapse: boolean | null = null;
	/** Folders opened for the agent, with the time they close (upstream `autoOpened`). */
	private autoOpened = new Map<string, number>();
	private collapseTimer: Timer | null = null;
	private collapseAt = 0;
	private blink: Timer | null = null;
	private themePoll: Timer | null = null;
	private ageTick: Timer | null = null;
	private generation = 0;
	private lastPress = { key: "", at: 0 };
	private scanning: Promise<void> | null = null;
	private scanJobs: Job[] = [];
	private gitRun: Promise<void> | null = null;
	private gitNext: Promise<void> | null = null;
	private queuedReads: string[] = [];
	private searchIndex: { root: string; paths: Promise<string[]> } | null = null;
	private activityId = 0;
	private lastSync = 0;
	private dirty: { root: string; files: Record<string, Change> } = { root: "", files: {} };
	private markId = 0;
	private listSeq = 0;
	private lastRoot = "";
	private sizeEpoch = 0;
	/** Upstream `dirEpoch`: bumped for a folder whose running scan a change made stale. */
	private dirEpoch = new Map<string, number>();
	private sizeActive = 0;
	private sizeQueue: string[] = [];
	private sizing = new Set<string>();
	private listLatest = new Map<string, number>();
	private unreadable = new Set<string>();
	private background = new Map<string, Background>();
	private inflight = new Map<string, InFlight>();
	private timers = new Set<Timer>();
	private unwatch: (() => void) | null = null;
	private previewLoading: string | null = null;
	private peekPath = "";
	private peekLoading: string | null = null;
	/** Bumped when a write invalidates the split's text, so a read started before it is dropped. */
	private peekEpoch = 0;
	private disposed = false;
	private dirTimes = new Map<string, number>();
	private timeQueue: string[] = [];
	private timing = new Set<string>();
	private timeActive = 0;
	private timeFailed = new Set<string>();
	private timeTries = new Map<string, number>();
	/**
	 * `loc` column (upstream v0.10.1 `metrics.loc*`): non-blank lines per file and per folder (-1: the scan gave up),
	 * the folders whose own files are counted, queued `[folder, deep]` scans, running ones as `d<dir>`/`s<dir>`, failures.
	 */
	private locCache = new Map<string, number>();
	private locListed = new Set<string>();
	private locQueue: [string, boolean][] = [];
	private locBusy = new Set<string>();
	private locTries = new Map<string, number>();
	/** `files` column (upstream `metrics.fileCounts`): files below each folder (-1: gave up), queue, running, failures. */
	private fileCounts = new Map<string, number>();
	private countQueue: string[] = [];
	private counting = new Set<string>();
	private countTries = new Map<string, number>();
	/** Bumped whenever a folder date, size, line or file count starts, finishes or is dropped: the value sort uses it. */
	private metricEpoch = 0;
	/** The last {@link rows} result, the tree it came from and the metric epoch it saw. */
	private rowMemo: { t: FileTree; epoch: number; rows: Row[] } | null = null;
	/**
	 * Upstream v0.10.1 `zjump`: the `z` folder list is open, its typed query, the selected row, the folders it shows and
	 * when the tree was last rooted at each (view-facing).
	 */
	zjump: { on: boolean; query: string; sel: number; rows: string[]; when: Record<string, number> } = {
		on: false,
		query: "",
		sel: 0,
		rows: [],
		when: {},
	};
	/** Bumped by every list refresh and close: a refresh that finds it bumped since it started drops its result. */
	private jumpSeq = 0;
	/** Whether a remembered folder exists, asked once per opening of the list (upstream `jumpExists`). */
	private jumpExists = new Map<string, boolean>();
	private zoxideCache: { at: number; rows: Promise<Candidate[]> } | null = null;
	/** The visits as last loaded or saved (upstream `visitsCache`). */
	private visitsCache: Promise<Record<string, Visit>> | null = null;

	constructor(
		readonly host: Host,
		readonly options: Options,
	) {
		this.showReads = options.activity.includes("reads");
		this.showWrites = options.activity.includes("writes");
		this.followClaude = options.follow !== "off";
		this.columnDefault = options.column === "age" ? "date" : options.column;
		this.showAge = options.column === "age";
		this.showHints = options.hints !== "off";
		this.showHeaders = options.headers !== "off";
		this.openWithSetting = typeof options.open === "string" ? options.open : "";
		this.editWithSetting = typeof options.edit === "string" ? options.edit.trim() : "";
		this.noDock = options.start === "off";
		this.autoCollapseDefault = options.collapse === "on";
	}

	// ---------------------------------------------------------------- view-facing helpers

	/** True when the plain Unicode glyph set is in use (upstream `unicode`; no `desktop` branch here). */
	get unicode(): boolean {
		const g = this.options.glyphs;
		// Host difference: `nerdHint` (the host already has a Nerd Font) overrides the probe when glyphs is auto.
		return g === "plain" || (g === "auto" && this.options.nerdHint !== true && this.noNerd);
	}

	/** Light palette in use: no Omarchy theme loaded and the host is light. */
	get light(): boolean {
		return !this.themeMtime && this.lightTerminal;
	}

	shortPath(path: string): string {
		return this.home && inside(this.home, path) ? `~${path.slice(this.home.length)}` : path;
	}

	/** Start loading the preview of `path` unless it is loaded or loading; invalidates when done. */
	ensurePreview(path: string): void {
		if (this.previewed?.path === path || this.previewLoading === path) return;
		this.previewLoading = path;
		void this.loadPreview(path).finally(() => {
			if (this.previewLoading === path) this.previewLoading = null;
			this.host.invalidate();
		});
	}

	/** Queue size jobs for directories (view calls this for visible rows when sizes are shown). */
	wantSizes(dirs: string[]): void {
		for (const dir of dirs)
			if (!this.sizing.has(dir) && !this.sizeQueue.includes(dir)) {
				this.sizeQueue.push(dir);
				this.metricEpoch += 1;
			}
		this.pumpSizes();
	}

	/** Header button hover state changed (upstream `{over}` message from the header button client). */
	headerHover(id: string, over: boolean): void {
		if (over || this.hovered === id) {
			this.hovered = over ? id : "";
			this.host.invalidate();
		}
	}

	/**
	 * The visible rows in display order (header sort applied). Memoised: the tree is sorted again only when a sort
	 * input changed (nodes, expanded folders, hidden files, query, the sort itself, and the git data or folder
	 * values for the column it sorts by), never on a repaint, a hover or a cursor move.
	 */
	rows(): Row[] {
		const t = this.tree;
		const m = this.rowMemo;
		if (
			m &&
			m.t.nodes === t.nodes &&
			m.t.expanded === t.expanded &&
			m.t.showHidden === t.showHidden &&
			m.t.query === t.query &&
			m.t.root === t.root &&
			m.t.sortCol === t.sortCol &&
			m.t.sortDir === t.sortDir &&
			(t.sortCol !== "git" || (m.t.git === t.git && m.t.diff === t.diff && m.t.counts === t.counts)) &&
			(t.sortCol !== "metric" ||
				(m.t.column === t.column && m.t.dirSizes === t.dirSizes && m.epoch === this.metricEpoch))
		)
			return m.rows;
		const rows = this.ordered(t);
		this.rowMemo = { t, epoch: this.metricEpoch, rows };
		return rows;
	}

	/** `t`'s visible rows in the header sort's order (for a tree that may not be the current one). */
	private ordered(t: FileTree): Row[] {
		return visibleRows(t, sortOrder(t, this.metricOf(t)));
	}

	/** Upstream v0.10.1 `metricOf` / `metricKnown` / `metricWorking` (hooks/order.ts:10-30) for every right column. */
	private metricOf(t: FileTree): MetricSource {
		if (t.column === "loc")
			return {
				value: n => this.locCache.get(n.id) ?? -1,
				known: n =>
					n.kind === "link" ||
					this.locCache.has(n.id) ||
					(n.kind === "file" && (!counted(n.name) || this.locListed.has(n.parent))),
				working: n =>
					this.locBusy.has(`d${n.id}`) ||
					this.locBusy.has(`s${n.id}`) ||
					this.locBusy.has(`s${n.parent}`) ||
					this.locQueue.some(([d]) => d === n.id || d === n.parent),
			};
		if (t.column === "files")
			return {
				value: n => (n.kind === "dir" ? (this.fileCounts.get(n.id) ?? -1) : -1),
				known: n => n.kind !== "dir" || this.fileCounts.has(n.id),
				working: n => n.kind === "dir" && (this.counting.has(n.id) || this.countQueue.includes(n.id)),
			};
		return t.column === "size"
			? {
					value: n => (n.kind === "dir" ? (t.dirSizes[n.id] ?? -1) : n.size),
					known: n => n.kind !== "dir" || n.id in t.dirSizes,
					working: n => n.kind === "dir" && (this.sizing.has(n.id) || this.sizeQueue.includes(n.id)),
				}
			: {
					value: n => (n.kind === "dir" ? (this.dirTimes.get(n.id) ?? 0) : n.mtime),
					known: n => n.kind !== "dir" || this.dirTimes.has(n.id),
					working: n =>
						n.kind === "dir" &&
						(this.timing.has(n.id) ||
							this.timeQueue.includes(n.id) ||
							[...this.timing].some(w => inside(w, n.id))),
				};
	}

	/** How the date column writes times (the `dates`, `clock` and `ageStyle` options, and whether it shows ages). */
	get when(): WhenStyle {
		const o = this.options;
		return { age: this.showAge, ageStyle: o.ageStyle, dates: o.dates, clock: o.clock };
	}

	/** What the right column shows, as upstream's `column` button reads it (`age` is the date column with ages). */
	get column(): Options["column"] {
		return this.tree.column === "date" && this.showAge ? "age" : this.tree.column;
	}

	/**
	 * Upstream v0.10.1 `pressButton('column', to)` (hooks/buttons.ts:64-73, 121-130): show `to` in the right column, make
	 * it the default of later trees and later sessions (`host.saveColumn`), and tick the age column only while it shows.
	 */
	private setColumn(to: Options["column"]): void {
		const column: Column = to === "age" ? "date" : to;
		this.showAge = to === "age";
		this.columnDefault = column;
		if (this.tree.column !== column) this.patch(() => ({ column }));
		else this.host.invalidate();
		this.syncAgeTick();
		this.host.saveColumn(to);
	}

	/**
	 * Upstream `sortBy`: a new column sorts descending, the same column again ascending, a third time unsorted. The
	 * cursor stays on its node; a scrolled tree moves so that node keeps its screen row.
	 */
	private sortBy(col: "name" | "git" | "metric"): void {
		const { cursor } = this.tree;
		const { max } = this.viewport;
		const scroll = this.tree.scroll === null ? null : Math.min(this.tree.scroll, max);
		const before = scroll === null || !cursor ? -1 : this.rows().findIndex(r => r.node.id === cursor);
		this.patch(cur =>
			cur.sortCol !== col
				? { sortCol: col, sortDir: "desc" }
				: cur.sortDir === "desc"
					? { sortDir: "asc" }
					: { sortCol: "", sortDir: "desc" },
		);
		if (before < 0 || scroll === null) return;
		const after = this.rows().findIndex(r => r.node.id === cursor);
		if (after >= 0 && after !== before)
			this.patch(() => ({ scroll: Math.max(0, Math.min(max, scroll + after - before)) }));
	}

	// ---------------------------------------------------------------- state plumbing

	private patch(fn: (t: FileTree) => Partial<FileTree>): void {
		this.tree = { ...this.tree, ...fn(this.tree) };
		this.host.invalidate();
	}

	private setActivities(fn: (list: Activity[]) => Activity[]): void {
		this.activity = fn(this.activity).slice(-6);
		this.host.invalidate();
	}

	private after(ms: number, fn: () => void): Timer {
		const inner = this.host.after(ms, () => {
			this.timers.delete(timer);
			if (!this.disposed) fn();
		});
		const timer: Timer = {
			cancel: () => {
				this.timers.delete(timer);
				inner.cancel();
			},
		};
		this.timers.add(timer);
		return timer;
	}

	private cwdOf(): string {
		return posix(this.host.cwd());
	}

	/** Cancel every timer and watch; the controller is unusable afterwards. */
	dispose(): void {
		this.disposed = true;
		this.blink?.cancel();
		this.blink = null;
		this.themePoll?.cancel();
		this.themePoll = null;
		this.ageTick?.cancel();
		this.ageTick = null;
		for (const t of this.timers) t.cancel();
		this.timers.clear();
		this.unwatch?.();
		this.unwatch = null;
	}

	/** Redraw every minute while the age column is on screen (upstream `ageTick`), and only then. */
	private syncAgeTick(): void {
		this.ageTick?.cancel();
		this.ageTick =
			this.showAge && this.tree.column === "date" && !this.disposed
				? this.host.every(AGE_TICK_MS, () => this.host.invalidate())
				: null;
	}

	// ---------------------------------------------------------------- listing

	/** `path` exists and is a folder (links followed). */
	private async isDir(path: string): Promise<boolean> {
		try {
			return (await this.host.stat(path)).kind === "dir";
		} catch {
			return false;
		}
	}

	private async exists(path: string): Promise<boolean> {
		try {
			await this.host.stat(path);
			return true;
		} catch {
			return false;
		}
	}

	private async list(dir: string): Promise<FileNode[] | null> {
		try {
			const entries = await this.host.list(dir);
			const resolved: Entry[] = await Promise.all(
				entries.map(async (e): Promise<Entry> => {
					if (!e.isLink) return { name: e.name, kind: e.kind, mtimeMs: e.mtimeMs, size: e.size, isLink: false };
					try {
						const target = await this.host.stat(join(dir, e.name));
						return target.kind === "dir"
							? { name: e.name, kind: "dir", mtimeMs: target.mtimeMs, size: 0, isLink: false }
							: { name: e.name, kind: "file", mtimeMs: target.mtimeMs, size: target.size, isLink: true };
					} catch {
						return { name: e.name, kind: "other", mtimeMs: 0, size: 0, isLink: true };
					}
				}),
			);
			this.unreadable.delete(dir);
			return toNodes(dir, resolved);
		} catch (err) {
			if (!(await this.exists(dir))) return [];
			if (!this.unreadable.has(dir)) {
				this.unreadable.add(dir);
				this.host.toast(
					`could not list ${this.shortPath(dir)}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
			return null;
		}
	}

	private async loadDirs(dirs: string[]): Promise<Map<string, FileNode[]>> {
		const root = this.tree.root;
		const seq = ++this.listSeq;
		for (const dir of dirs) this.listLatest.set(dir, seq);
		const results = await Promise.all(dirs.map(async dir => [dir, await this.list(dir)] as const));
		const listed = new Map<string, FileNode[]>();
		for (const [dir, kids] of results) {
			if (this.listLatest.get(dir) !== seq) continue;
			this.listLatest.delete(dir);
			if (kids) listed.set(dir, kids);
		}
		this.patch(t => (t.root === root ? { nodes: replaceChildren(t.nodes, listed) } : {}));
		return listed;
	}

	// ---------------------------------------------------------------- git

	private git(cwd: string, args: string[], timeoutMs = 20_000): Promise<RunResult> {
		return this.host.run(["git", "--no-optional-locks", "-C", cwd, ...args], {
			timeoutMs,
			env: { GIT_OPTIONAL_LOCKS: "0" },
		});
	}

	private async detectRepo(): Promise<void> {
		const t = this.tree;
		if (!t.root) return;
		let top = "";
		let prefix = "";
		try {
			const run = await this.git(t.root, ["rev-parse", "--show-prefix", "--show-toplevel"], 5_000);
			const [p = "", tl = ""] = run.exitCode === 0 ? run.stdout.split("\n") : [];
			prefix = p.trim();
			top = tl.trim();
		} catch {
			top = "";
		}
		this.patch(cur => (cur.root === t.root ? { top, prefix } : {}));
	}

	private async readGit(): Promise<void> {
		const t = this.tree;
		if (!t.root || !t.top) return;
		const root = t.root;
		try {
			const status = await this.git(root, [
				"status",
				"--porcelain=v1",
				"-b",
				"-z",
				"--ignored=traditional",
				"--untracked-files=normal",
				"--",
				".",
			]);
			if (status.exitCode !== 0) return;
			const parsed = parseGit(status.stdout, root, t.prefix);
			const diff: Record<string, [number, number]> = {};
			const head = await this.git(root, ["diff", "HEAD", "--numstat", "-z", "--", "."]);
			if (head.exitCode === 0) parseNumstat(head.stdout, root, t.prefix, diff);
			const files = { ...parsed.files };
			if (parsed.untrackedDirs.length) {
				const others = await this.git(root, [
					"ls-files",
					"-o",
					"--exclude-standard",
					"-z",
					"--",
					...parsed.untrackedDirs.map(d => d.slice(root.length + 1) || "."),
				]);
				if (others.exitCode === 0)
					for (const rel of others.stdout.split("\0").filter(Boolean)) files[join(root, rel)] = "new";
			}
			for (const path of Object.keys(diff)) if (files[path] === "new") delete diff[path];
			this.dirty = { root, files };
			this.patch(cur =>
				cur.root === root
					? {
							git: parsed.git,
							ignored: parsed.ignored,
							untrackedDirs: parsed.untrackedDirs,
							branch: parsed.branch,
							counts: rollCounts(files, root),
							diff: rollUp(diff, root),
						}
					: {},
			);
		} catch {
			return;
		}
	}

	/** Single-flight git refresh with one coalesced trailing run. */
	private refreshGit(): Promise<void> {
		if (!this.gitRun) {
			this.gitRun = this.readGit().finally(() => {
				this.gitRun = null;
			});
			return this.gitRun;
		}
		const rerun = () => {
			this.gitNext = null;
			return this.refreshGit();
		};
		this.gitNext ??= this.gitRun.then(rerun, rerun);
		return this.gitNext;
	}

	/** Replace the tree by an empty one rooted at `root` (keeps the hidden and size toggles) and load it. */
	async reset(root: string, focus = false): Promise<void> {
		const prev = this.tree;
		// Upstream `reset`: every root the tree shows is a visit the z list remembers.
		if (root) void this.recordVisit(root);
		this.generation += 1;
		this.blink?.cancel();
		this.blink = null;
		this.clearAutoCollapse();
		this.autoCollapse = null;
		this.lastRoot = root;
		this.searchIndex = null;
		this.sizeEpoch += 1;
		this.sizeQueue = [];
		this.timeQueue = [];
		this.dirTimes.clear();
		this.timeFailed.clear();
		this.timeTries.clear();
		this.dropCounts();
		this.metricEpoch += 1;
		this.tree = {
			...emptyTree(root),
			showHidden: prev.showHidden,
			column: prev.root ? prev.column : this.columnDefault,
			split: prev.split,
		};
		if ((this.ageTick !== null) !== (this.showAge && this.tree.column === "date")) this.syncAgeTick();
		this.host.invalidate();
		const title = `Files: ${root.split("/").pop() || root}`;
		if (focus) await this.host.openPane({ title, focus: true });
		else if (!this.noDock) await this.host.openPane({ title });
		await this.loadDirs([root]);
		await this.detectRepo();
		await this.refreshGit();
	}

	private async revealPaths(paths: string[]): Promise<void> {
		const tried = new Set<string>();
		for (let pass = 0; pass < 32; pass++) {
			const t = this.tree;
			const loaded = new Set(t.nodes.filter(n => n.loaded).map(n => n.id));
			if (t.nodes.some(n => n.parent === t.root)) loaded.add(t.root);
			const need = new Set<string>();
			for (const p of paths) {
				for (const dir of [t.root, ...ancestorsOf(p, t.root).reverse()]) {
					if (!loaded.has(dir)) {
						if (!tried.has(dir)) need.add(dir);
						break;
					}
				}
			}
			if (need.size === 0) return;
			for (const dir of need) tried.add(dir);
			await this.loadDirs([...need]);
		}
	}

	private broad(root: string): boolean {
		return root === this.home || root === "/" || /^[A-Za-z]:\/$/.test(root);
	}

	private pruneArgs(root: string, ignored: string[] = []): string[] {
		return pruneArgsFor(this.broad(root), ignored);
	}

	/**
	 * `dir` is one of the folders the scans skip below the root (`PRUNE`, plus `HOME_PRUNE` at a home or disk root, as
	 * search does): shown as a row itself, its date and counts cover only the files directly in it.
	 */
	private pruned(dir: string): boolean {
		const name = dir.split("/").pop() ?? "";
		return PRUNE.includes(name) || (this.broad(this.tree.root) && HOME_PRUNE.includes(name));
	}

	private async newer(paths: string[], sinceMs: number): Promise<string[]> {
		const stats = await Promise.all(
			paths.map(async p => {
				try {
					return (await this.host.stat(p)).mtimeMs > sinceMs ? p : "";
				} catch {
					return "";
				}
			}),
		);
		return stats.filter(Boolean);
	}

	private async changedSince(root: string, since: Since, depth: number, ignored: string[] = []): Promise<string[]> {
		if (rootOfDisk(root)) return [];
		const test = since.mark ? ["-newer", since.mark] : ["-newermt", `@${(since.ms / 1000).toFixed(3)}`];
		try {
			const run = await this.host.run(
				[
					"find",
					"-H",
					root,
					"-xdev",
					...(depth ? ["-maxdepth", String(depth)] : []),
					...this.pruneArgs(root, ignored.filter(p => inside(root, p)).slice(0, 40)),
					...test,
					"-print0",
				],
				{ timeoutMs: 8_000 },
			);
			return run.stdout.split("\0").filter(p => p && p !== root);
		} catch {
			return [];
		}
	}

	private async changedInRepo(
		root: string,
		since: Since,
		before: Record<string, Change>,
		ignored: string[],
	): Promise<{ hits: string[]; gone: string[] }> {
		if (since.os !== "win32") return { hits: await this.changedSince(root, since, 0, ignored), gone: [] };
		if (this.dirty.root !== root) return { hits: [], gone: [] };
		const entries = Object.entries(this.dirty.files);
		const gone = entries.filter(([p, c]) => c === "del" && before[p] !== "del").map(([p]) => p);
		const live = entries.filter(([, c]) => c !== "del").map(([p]) => p);
		return { hits: await this.newer(live.slice(0, 4_000), since.ms), gone };
	}

	private async sinceNow(writes: boolean): Promise<Since> {
		const ms = this.host.now();
		const os = this.host.platform;
		if (os !== "darwin" || !writes) return { ms, mark: "", os };
		const mark = `${(this.host.env("TMPDIR") || "/tmp").replace(/\/+$/, "")}/filetree-${this.host.sessionId()}-${++this.markId}.mark`;
		try {
			await this.host.run(["touch", mark], { timeoutMs: 3_000 });
			return { ms, mark, os };
		} catch {
			return { ms, mark: "", os };
		}
	}

	// ---------------------------------------------------------------- sizes

	private async walkSize(dir: string): Promise<number> {
		let total = 0;
		let seen = 0;
		let level = [dir];
		while (level.length) {
			const next: string[] = [];
			for (const d of level) {
				let entries: Awaited<ReturnType<Host["list"]>>;
				try {
					entries = await this.host.list(d);
				} catch {
					continue;
				}
				for (const e of entries) {
					if (++seen > SIZE_WALK_LIMIT) return -1;
					if (e.kind === "dir" && !e.isLink) next.push(join(d, e.name));
					else if (e.kind === "file") total += e.size;
				}
			}
			level = next;
		}
		return total;
	}

	private async dirSize(dir: string): Promise<number> {
		if (rootOfDisk(dir)) return -1;
		if (this.host.platform === "win32") return this.walkSize(dir);
		try {
			const run = await this.host.run(["du", "-skxH", dir], { timeoutMs: SIZE_TIMEOUT_MS });
			const kb = Number(run.stdout.trim().split(/\s/)[0] || Number.NaN);
			return Number.isFinite(kb) ? kb * 1024 : -1;
		} catch {
			return -1;
		}
	}

	private pumpSizes(): void {
		while (this.sizeActive < SIZE_JOBS && this.sizeQueue.length) {
			const dir = this.sizeQueue.shift() ?? "";
			const epoch = this.epochOf(dir);
			this.sizing.add(dir);
			this.sizeActive += 1;
			this.metricEpoch += 1;
			void this.dirSize(dir)
				.then(bytes => {
					if (epoch === this.epochOf(dir))
						return this.patch(cur =>
							inside(cur.root, dir) ? { dirSizes: { ...cur.dirSizes, [dir]: bytes } } : {},
						);
					const cur = this.tree;
					if (
						cur.column === "size" &&
						inside(cur.root, dir) &&
						!(dir in cur.dirSizes) &&
						!this.sizeQueue.includes(dir)
					)
						this.sizeQueue.push(dir);
				})
				.catch(() => undefined)
				.finally(() => {
					this.sizing.delete(dir);
					this.sizeActive -= 1;
					this.metricEpoch += 1;
					this.pumpSizes();
				});
		}
	}

	/** Upstream `epochOf`: a scan's result applies only while neither the whole tree nor its folder went stale. */
	private epochOf(dir: string): string {
		return `${this.sizeEpoch}:${this.dirEpoch.get(dir) ?? 0}`;
	}

	/**
	 * Upstream v0.10.1 `staleSizes` (hooks/sizes.ts): with no paths (↻, the Windows fallback), every folder value and
	 * queued scan goes. With paths (an edit, a write, what a bash command changed), only what lies above or below them:
	 * those folders' dates, sizes, line and file counts and their failed tries, and the result of a scan running over
	 * them. Other folders keep their values, failed ones stay blank, and their running scans still land.
	 */
	private staleSizes(paths?: string[]): void {
		this.metricEpoch += 1;
		if (!paths) {
			this.sizeEpoch += 1;
			this.dirEpoch.clear();
			this.sizeQueue = [];
			this.timeQueue = [];
			this.dirTimes.clear();
			this.timeFailed.clear();
			this.timeTries.clear();
			this.dropCounts();
			this.patch(() => ({ dirSizes: {} }));
			return;
		}
		if (!paths.length) return;
		const busy = new Set([
			...this.sizing,
			...this.timing,
			...this.counting,
			...[...this.locBusy].map(k => k.slice(1)),
		]);
		for (const d of busy)
			if (paths.some(p => inside(d, p) || inside(p, d))) this.dirEpoch.set(d, (this.dirEpoch.get(d) ?? 0) + 1);
		for (const p of paths) {
			for (let d = p, prev = ""; d !== prev; prev = d, d = dirname(d)) {
				this.dirTimes.delete(d);
				this.timeFailed.delete(d);
				this.timeTries.delete(d);
				this.countTries.delete(d);
				this.locTries.delete(`d${d}`);
				this.locTries.delete(`s${d}`);
			}
			for (const d of [...this.dirTimes.keys()]) if (inside(p, d)) this.dirTimes.delete(d);
			// The file's own count and every total above it; file counts inside a changed folder.
			this.locCache.delete(p);
			this.locListed.delete(p);
			for (let d = dirname(p), prev = p; d !== prev; prev = d, d = dirname(d)) {
				this.locCache.delete(d);
				this.locListed.delete(d);
				this.fileCounts.delete(d);
			}
			for (const d of [...this.fileCounts.keys()]) if (inside(p, d)) this.fileCounts.delete(d);
		}
		this.patch(cur => {
			const keep: Record<string, number> = {};
			for (const [dir, bytes] of Object.entries(cur.dirSizes))
				if (!paths.some(p => inside(dir, p))) keep[dir] = bytes;
			return { dirSizes: keep };
		});
	}

	/**
	 * Upstream `settleSizes` (after a bash command that writes): a command can change files the change scan misses, so
	 * every known value is counted again, but a folder whose scan failed stays blank and keeps its tries unless
	 * something changed under it; then {@link staleSizes} for what the command changed.
	 */
	private settleSizes(changed: string[]): void {
		this.locListed.clear();
		this.dirTimes.clear();
		for (const [d, n] of this.locCache) if (n >= 0) this.locCache.delete(d);
		for (const [d, n] of this.fileCounts) if (n >= 0) this.fileCounts.delete(d);
		this.metricEpoch += 1;
		this.patch(cur => ({ dirSizes: Object.fromEntries(Object.entries(cur.dirSizes).filter(([, n]) => n < 0)) }));
		this.staleSizes(changed);
	}

	// ---------------------------------------------------------------- lines of code and file counts (upstream v0.10.1)

	/** Forget every line and file count and the scans queued for them (a new root, or a write anywhere). */
	private dropCounts(): void {
		this.locCache.clear();
		this.locListed.clear();
		this.locTries.clear();
		this.locQueue = [];
		this.fileCounts.clear();
		this.countTries.clear();
		this.countQueue = [];
	}

	/** Non-blank lines of a file, or of every file below a folder; undefined until counted, -1 when the scan gave up. */
	lines(id: string): number | undefined {
		return this.locCache.get(id);
	}

	/** The files directly in `dir` have their line counts (a file missing from {@link lines} has no counted line). */
	linesListed(dir: string): boolean {
		return this.locListed.has(dir);
	}

	/** Files below a folder; undefined until counted, -1 when the count gave up. */
	fileCount(dir: string): number | undefined {
		return this.fileCounts.get(dir);
	}

	/** A file with more non-blank lines than this shows its count in red (the `long` option; 0 = never). */
	get longFile(): number {
		return longFile(this.options.long);
	}

	/**
	 * Upstream `wantLoc` (view calls it for the rows on screen while the `loc` column shows): `deep` counts everything
	 * below each folder, else the files directly in it. Shortest paths first and counted folders skipped, since one
	 * deep scan counts every folder below it too.
	 */
	wantLoc(dirs: string[], deep: boolean): void {
		let added = false;
		for (const dir of dirs) {
			if (this.locBusy.has(`${deep ? "d" : "s"}${dir}`) || this.locQueue.some(([d, k]) => d === dir && k === deep))
				continue;
			this.locQueue.push([dir, deep]);
			added = true;
		}
		if (!added) return;
		this.metricEpoch += 1;
		this.locQueue.sort(([a], [b]) => a.length - b.length);
		this.pumpLoc();
	}

	private pumpLoc(): void {
		while (this.locBusy.size < SIZE_JOBS && this.locQueue.length) {
			const [dir, deep] = this.locQueue.shift() ?? ["", false];
			if (deep ? this.locCache.has(dir) : this.locListed.has(dir)) continue;
			const key = `${deep ? "d" : "s"}${dir}`;
			const epoch = this.epochOf(dir);
			let retry = false;
			this.locBusy.add(key);
			this.metricEpoch += 1;
			const giveUp = () => {
				if (deep && !this.locCache.has(dir)) this.locCache.set(dir, -1);
				this.locListed.add(dir);
			};
			void this.scanLoc(dir, deep)
				.then(
					files => {
						if (epoch !== this.epochOf(dir)) return;
						this.locTries.delete(key);
						if (!files) return giveUp();
						for (const [path, n] of files) this.locCache.set(path, n);
						if (deep)
							for (const [d, n] of sumDirs(files, dir)) {
								this.locCache.set(d, n);
								this.locListed.add(d);
							}
						this.locListed.add(dir);
					},
					() => {
						if (epoch !== this.epochOf(dir)) return;
						const tries = (this.locTries.get(key) ?? 0) + 1;
						this.locTries.set(key, tries);
						if (tries >= TIME_TRIES) giveUp();
						else retry = true;
					},
				)
				.finally(() => {
					this.locBusy.delete(key);
					// Queued again only once it stopped running, so the next paint cannot start a second copy.
					if (retry && !this.locQueue.some(([d, k]) => d === dir && k === deep)) this.locQueue.push([dir, deep]);
					this.metricEpoch += 1;
					if (this.disposed) return;
					// A scan that a write made stale is asked for again by the next paint, if its rows still show.
					this.host.invalidate();
					this.pumpLoc();
				});
		}
	}

	/**
	 * Line counts under `dir` (upstream `locArgv` run, 15 s): null when it cannot be counted here (Windows, the root of a
	 * disk). A pruned folder itself (`node_modules`, `.git`, ...) counts only the files directly in it, as for its date.
	 */
	private async scanLoc(dir: string, deep: boolean): Promise<Map<string, number> | null> {
		if (this.host.platform === "win32" || rootOfDisk(dir)) return null;
		const shallow = !deep || this.pruned(dir);
		const run = await this.host.run(locArgv(dir, this.pruneArgs(this.tree.root), shallow), {
			timeoutMs: SIZE_TIMEOUT_MS,
		});
		// A count cut short would be too low: a failed try instead (grep's exit code only says whether a line matched).
		if (run.isStdoutTruncated) throw new Error("output cut short");
		return parseLoc(run.stdout, dir);
	}

	/** Upstream `wantCounts`: count the files below each folder on screen while the `files` column shows. */
	wantCounts(dirs: string[]): void {
		let added = false;
		for (const dir of dirs) {
			if (this.counting.has(dir) || this.countQueue.includes(dir)) continue;
			this.countQueue.push(dir);
			added = true;
		}
		if (!added) return;
		this.metricEpoch += 1;
		this.countQueue.sort((a, b) => a.length - b.length);
		this.pumpCounts();
	}

	private pumpCounts(): void {
		while (this.counting.size < SIZE_JOBS && this.countQueue.length) {
			const dir = this.countQueue.shift() ?? "";
			if (this.fileCounts.has(dir)) continue;
			const epoch = this.epochOf(dir);
			let retry = false;
			this.counting.add(dir);
			this.metricEpoch += 1;
			void this.scanCounts(dir)
				.then(
					found => {
						if (epoch !== this.epochOf(dir)) return;
						this.countTries.delete(dir);
						if (!found) this.fileCounts.set(dir, -1);
						else for (const [d, n] of found) this.fileCounts.set(d, n);
					},
					() => {
						if (epoch !== this.epochOf(dir)) return;
						const tries = (this.countTries.get(dir) ?? 0) + 1;
						this.countTries.set(dir, tries);
						if (tries >= TIME_TRIES) this.fileCounts.set(dir, -1);
						else retry = true;
					},
				)
				.finally(() => {
					this.counting.delete(dir);
					if (retry && !this.countQueue.includes(dir)) this.countQueue.push(dir);
					this.metricEpoch += 1;
					if (this.disposed) return;
					this.host.invalidate();
					this.pumpCounts();
				});
		}
	}

	/** Upstream `pumpCounts`' scan: files below `dir` and each folder under it; null on Windows and at a disk root. */
	private async scanCounts(dir: string): Promise<Map<string, number> | null> {
		if (this.host.platform === "win32" || rootOfDisk(dir)) return null;
		const shallow = this.pruned(dir);
		const run = await this.host.run(countArgv(dir, this.pruneArgs(this.tree.root), shallow), {
			timeoutMs: SIZE_TIMEOUT_MS,
		});
		if (run.isStdoutTruncated) throw new Error("output cut short");
		return countFiles(run.stdout, dir);
	}

	// ---------------------------------------------------------------- folder dates (upstream v0.8.3 `dirTimes`)

	/** Modification time (ms) of the newest file under `dir`; 0 while unknown, after failed scans or for no files. */
	dirTime(dir: string): number {
		return this.dirTimes.get(dir) ?? 0;
	}

	/** Queue newest-file scans for folders on screen (view calls this while the date or age column shows). */
	wantTimes(dirs: string[]): void {
		let added = false;
		for (const dir of dirs) {
			if (this.dirTimes.has(dir) || this.timeFailed.has(dir) || this.timing.has(dir)) continue;
			if (this.timeQueue.includes(dir)) continue;
			this.timeQueue.push(dir);
			added = true;
		}
		if (!added) return;
		this.metricEpoch += 1;
		// Shortest paths first: one scan of a folder also dates every folder below it.
		this.timeQueue.sort((a, b) => a.length - b.length);
		this.pumpTimes();
	}

	private pumpTimes(): void {
		while (this.timeActive < SIZE_JOBS && this.timeQueue.length) {
			const dir = this.timeQueue.shift() ?? "";
			if (this.dirTimes.has(dir) || [...this.timing].some(w => inside(w, dir))) continue;
			const epoch = this.epochOf(dir);
			this.timeActive += 1;
			this.timing.add(dir);
			this.metricEpoch += 1;
			void this.newestUnder(dir)
				.then(
					found => {
						if (epoch !== this.epochOf(dir)) return;
						for (const [d, ms] of found) this.dirTimes.set(d, ms);
						this.timeTries.delete(dir);
						this.metricEpoch += 1;
						this.host.invalidate();
					},
					() => {
						if (epoch !== this.epochOf(dir)) return;
						const tries = (this.timeTries.get(dir) ?? 0) + 1;
						this.timeTries.set(dir, tries);
						if (tries < TIME_TRIES) {
							if (!this.timeQueue.includes(dir)) this.timeQueue.push(dir);
							return;
						}
						this.timeFailed.add(dir);
						this.metricEpoch += 1;
						this.host.invalidate();
					},
				)
				.finally(() => {
					this.timeActive -= 1;
					this.timing.delete(dir);
					this.metricEpoch += 1;
					// A failed scan said so while it was still running: settle the value sort now that it is not.
					if (this.tree.sortCol === "metric" && !this.disposed) this.host.invalidate();
					if (epoch !== this.epochOf(dir) && !this.disposed) {
						const known = this.dirTimes.has(dir) || this.timeQueue.includes(dir);
						if (!known && inside(this.tree.root, dir)) this.timeQueue.push(dir);
						this.host.invalidate();
					}
					if (!this.disposed) this.pumpTimes();
				});
		}
	}

	/** Newest file time of `dir` and of every folder below it (pruned names skipped, links not followed). */
	private async newestUnder(dir: string): Promise<Map<string, number>> {
		const out = new Map<string, number>([[dir, 0]]);
		if (rootOfDisk(dir)) return out;
		const fold = (file: string, ms: number) => {
			for (let d = dirname(file); d.length >= dir.length; d = dirname(d)) {
				if ((out.get(d) ?? 0) < ms) out.set(d, ms);
				if (d === dir) break;
			}
		};
		if (this.host.platform === "win32") {
			let seen = 0;
			let level = [dir];
			while (level.length) {
				const next: string[] = [];
				for (const d of level) {
					const entries = await this.host.list(d);
					out.set(d, out.get(d) ?? 0);
					for (const e of entries) {
						if (++seen > SIZE_WALK_LIMIT) throw new Error("walk limit");
						if (e.kind === "dir" && !e.isLink && !PRUNE.includes(e.name)) next.push(join(d, e.name));
						else if (e.kind === "file") fold(join(d, e.name), e.mtimeMs);
					}
				}
				level = next;
			}
			return out;
		}
		// A pruned folder itself (node_modules, .git, ...) is dated by the files directly in it only.
		const shallow = this.pruned(dir);
		const run = await this.host.run(
			[
				"sh",
				"-c",
				NEWEST_SH,
				"sh",
				dir,
				this.host.platform === "darwin" ? "-f%m %N" : "-c%Y %n",
				...(shallow ? ["-maxdepth", "1"] : this.pruneArgs(this.tree.root)),
			],
			{ timeoutMs: SIZE_TIMEOUT_MS },
		);
		if (run.exitCode !== 0) throw new Error(run.stderr || "find failed");
		const lines = run.stdout.split("\n");
		if (run.isStdoutTruncated) lines.pop();
		for (const line of lines) {
			const at = line.indexOf(" ");
			const secs = Number(line.slice(0, at));
			if (at > 0 && Number.isFinite(secs)) out.set(line.slice(at + 1), secs * 1000);
		}
		return out;
	}

	// ---------------------------------------------------------------- flash / follow

	private openDirs(t: FileTree): string[] {
		const open = new Set(t.expanded);
		return t.nodes.filter(n => n.kind === "dir" && n.loaded && open.has(n.id)).map(n => n.id);
	}

	private keepTop(cur: FileTree, expanded: string[]): Partial<FileTree> {
		if (this.followClaude) return { scroll: null };
		const top = this.ordered(cur)[cur.scroll ?? this.viewport.from]?.node.id;
		const at = top ? this.ordered({ ...cur, expanded }).findIndex(r => r.node.id === top) : -1;
		return at < 0 ? {} : { scroll: at };
	}

	private flash(tones: Record<string, string>): void {
		const unique = Object.keys(tones);
		if (unique.length === 0) return;
		const mine = ++this.generation;
		const root = this.tree.root;
		this.blink?.cancel();
		this.blink = null;
		const opened: string[] = [];
		this.patch(cur => {
			if (cur.root !== root) return {};
			const open = new Set(cur.expanded);
			const bright = new Set([...(cur.flashOn ? cur.flash.filter(id => !unique.includes(id)) : []), ...unique]);
			const dim = new Set<string>();
			const all: Record<string, string> = cur.flashOn ? { ...cur.flashTones } : {};
			if (cur.flashOn) {
				for (const id of cur.flashDim) dim.add(id);
			}
			for (const id of unique) {
				const tone = tones[id] ?? "orange";
				all[id] = tone;
				if (id === BRANCH_ROW) continue;
				const chain = ancestorsOf(id, cur.root);
				if (!chain.some(a => !open.has(a))) continue;
				for (const a of chain) {
					if (!open.has(a)) {
						opened.push(a);
						dim.add(a);
						all[a] = all[a] ?? tone;
					}
					open.add(a);
				}
			}
			for (const id of bright) dim.delete(id);
			return {
				flash: [...bright],
				flashDim: [...dim],
				flashOn: true,
				flashTones: all,
				expanded: [...open],
				...this.keepTop(cur, [...open]),
			};
		});
		this.markOpened(opened, unique);
		if (this.generation !== mine) return;
		this.blink = this.host.after(FLASH_MS, () => {
			if (this.generation !== mine || this.disposed) return;
			this.blink = null;
			this.patch(() =>
				this.generation === mine ? { flash: [], flashDim: [], flashOn: false, flashTones: {} } : {},
			);
		});
	}

	private async followCwd(): Promise<boolean> {
		if (!this.follow) return false;
		const cwd = this.cwdOf();
		if (this.tree.root === cwd) return false;
		await this.reset(cwd);
		return true;
	}

	// ---------------------------------------------------------------- git activity

	private startGit(actions: GitAction[]): number[] {
		const now = this.host.now();
		const ids = actions.map(() => ++this.activityId);
		this.setActivities(cur => [
			...cur.filter(a => a.state === "running" || now - a.at < ACTIVITY_TTL_MS),
			...actions.map((a, i) => ({
				id: ids[i] ?? 0,
				kind: a.kind,
				label: a.running,
				state: "running" as const,
				detail: "",
				at: now,
				tone: a.tone,
				nerd: a.icon.nerd,
				plain: a.icon.plain,
			})),
		]);
		return ids;
	}

	private async headOf(cwd: string): Promise<string> {
		try {
			const run = await this.git(cwd, ["rev-parse", "HEAD"], 5_000);
			return run.exitCode === 0 ? run.stdout.trim() : "";
		} catch {
			return "";
		}
	}

	private async outcomes(p: Pending, ok: boolean, op: GitOperation | undefined): Promise<Outcome[]> {
		const chain = chainOf(p.command);
		const after =
			p.actions.some(a => a.verb === "commit") && !op?.commit
				? await this.headOf(this.tree.root || this.cwdOf())
				: "";
		return p.actions.map((a): Outcome => {
			if (a.verb === "commit") {
				const sha = op?.commit?.sha || (after && after !== p.head ? after : "");
				return sha
					? { state: "done", label: a.done, detail: sha.slice(0, 7) }
					: { state: "failed", label: `${a.verb} failed`, detail: "" };
			}
			if ((op && PROOF[a.verb]?.(op)) || (ok && chain.and)) return { state: "done", label: a.done, detail: "" };
			if (!ok && chain.and && chain.size === 1) return { state: "failed", label: `${a.verb} failed`, detail: "" };
			return { state: "done", label: `ran ${a.kind}`, detail: "" };
		});
	}

	private finishGit(p: Pending, results: Outcome[]): void {
		const now = this.host.now();
		this.setActivities(cur =>
			cur.map(a => {
				const i = p.ids.indexOf(a.id);
				const result = i < 0 ? undefined : results[i];
				return result ? { ...a, ...result, at: now } : a;
			}),
		);
		this.after(ACTIVITY_TTL_MS + 500, () =>
			this.setActivities(cur => cur.filter(a => a.state === "running" || a.at > now)),
		);
	}

	private async settleBackground(text: string): Promise<void> {
		if (this.background.size === 0 || !text.includes("<task-notification>")) return;
		for (const [id, status] of taskEnds(text)) {
			const task = this.background.get(id);
			if (!task) continue;
			this.background.delete(id);
			const ok = status === "completed";
			const results = task.p ? await this.outcomes(task.p, ok, undefined) : [];
			if (task.p) this.finishGit(task.p, results);
			if (this.showReads) this.queuedReads.push(...task.reads);
			this.scheduleScan({ ...task.job, actions: proven(task.p, results) });
		}
	}

	private async gitPaths(root: string, prefix: string, committed: boolean): Promise<string[]> {
		const map = mapper(root, prefix);
		try {
			const run = committed
				? await this.git(root, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", "HEAD"], 5_000)
				: await this.git(root, ["diff", "--cached", "--name-only", "-z"], 5_000);
			return run.exitCode === 0
				? run.stdout
						.split("\0")
						.filter(Boolean)
						.flatMap(rel => map(rel) ?? [])
				: [];
		} catch {
			return [];
		}
	}

	private async gitDir(cwd: string): Promise<string> {
		for (let dir = cwd, i = 0; i < 64; i++) {
			try {
				const dot = join(dir, ".git");
				const st = await this.host.stat(dot);
				if (st.kind === "dir") return dot;
				const ref = /^gitdir:\s*(.+)$/m.exec(String(await this.host.read(dot)))?.[1]?.trim();
				if (ref) return resolve(dir, ref, this.home);
			} catch {
				const up = dirname(dir);
				if (up === dir) return "";
				dir = up;
				continue;
			}
			return "";
		}
		return "";
	}

	/** Re-list the root and open folders and refresh git (throttled to once per 2 s unless `force`). */
	async sync(force = false): Promise<void> {
		const now = this.host.now();
		if (!force && now - this.lastSync < 2_000) return;
		this.lastSync = now;
		this.searchIndex = null;
		const t = this.tree;
		if (!t.root) return;
		await this.loadDirs([t.root, ...this.openDirs(t)]);
		if (t.top) await this.refreshGit();
	}

	private async copyPath(id: string, absolute: boolean): Promise<void> {
		const t = this.tree;
		const text =
			!absolute && id !== t.root && inside(t.root, id)
				? id.slice(t.root.endsWith("/") ? t.root.length : t.root.length + 1)
				: id;
		// Host difference: no per-surface copy target; the host decides where the text goes.
		const done = await this.host.copy(text);
		this.host.toast(done ? `Copied ${text}` : "Could not copy the path");
	}

	private async afterBash(jobs: Job[]): Promise<void> {
		const reads = this.queuedReads;
		this.queuedReads = [];
		if (await this.followCwd()) return;
		const t = this.tree;
		if (!t.root) return;
		const actions = jobs.flatMap(j => j.actions);
		const writers = jobs.filter(j => !j.readOnly);
		const since = (writers.length ? writers : jobs).reduce(
			(a, j) => (j.since.ms < a.ms ? j.since : a),
			(writers[0] ?? jobs[0])?.since ?? { ms: 0, mark: "", os: "linux" as const },
		);
		const writes = !jobs.every(j => j.readOnly);
		const before = this.dirty.root === t.root ? this.dirty.files : {};
		if (jobs.some(j => j.initRepo)) await this.detectRepo();
		else if (!t.top && (await this.exists(join(t.root, ".git")))) await this.detectRepo();
		const probed = this.tree;
		if (probed.top && (writes || probed.top !== t.top)) await this.refreshGit();
		if (writes) this.searchIndex = null;
		const fresh = this.tree;
		const ignored = new Set(fresh.ignored);
		const tones: Record<string, string> = {};
		if (writes) {
			const found = fresh.top
				? await this.changedInRepo(t.root, since, before, fresh.ignored)
				: {
						hits: since.os === "win32" ? [] : await this.changedSince(t.root, since, NO_REPO_DEPTH),
						gone: [] as string[],
					};
			// Upstream `afterBash` (hooks/activity.ts:108-111): only what the command changed goes stale.
			if (!fresh.top && since.os === "win32") this.staleSizes();
			else this.settleSizes([...found.hits, ...found.gone].slice(0, STALE_LIMIT));
			const hits = found.hits.filter(x => inside(t.root, x) && !underAny(x, ignored, t.root)).slice(0, FIND_LIMIT);
			await this.revealPaths(hits);
			const loaded = this.tree;
			const dirs = [
				...new Set([loaded.root, ...this.openDirs(loaded), ...hits.map(dirname), ...found.gone.map(dirname)]),
			].filter(d => inside(loaded.root, d));
			const listed = await this.loadDirs(dirs);
			if (!fresh.top && since.os === "win32")
				for (const kids of listed.values())
					for (const n of kids) if (n.mtime > since.ms && hits.length < FIND_LIMIT) hits.push(n.id);
			this.patch(cur => {
				const ids = new Set(cur.nodes.map(n => n.id));
				return { expanded: cur.expanded.filter(id => ids.has(id)) };
			});
			const present = new Set(this.tree.nodes.map(n => n.id));
			const touchTone = actions.find(a => !["commit", "push", "add"].includes(a.verb))?.tone ?? "orange";
			if (this.showWrites) for (const id of hits) if (present.has(id)) tones[id] = touchTone;
		}
		if (this.showReads) {
			const found: string[] = [];
			for (const r of reads) {
				if (found.length >= READ_REVEAL_LIMIT) break;
				if (r !== t.root && inside(t.root, r) && !underAny(r, ignored, t.root) && (await this.exists(r)))
					found.push(r);
			}
			if (found.length) {
				await this.revealPaths(found);
				const shown = new Set(this.tree.nodes.map(n => n.id));
				for (const r of found) if (shown.has(r) && !tones[r]) tones[r] = "purple";
			}
		}
		if (this.showWrites && actions.length) {
			const final = this.tree;
			const committed = actions.some(a => a.verb === "commit");
			if ((committed || actions.some(a => a.verb === "add")) && final.top) {
				const paths = (await this.gitPaths(final.root, final.prefix, committed))
					.filter(x => !underAny(x, ignored, final.root))
					.slice(0, READ_REVEAL_LIMIT);
				await this.revealPaths(paths);
				const shown = new Set(this.tree.nodes.map(n => n.id));
				for (const x of paths) if (shown.has(x)) tones[x] = "green";
			}
			const pushLike = actions.find(
				a =>
					["push", "pull", "fetch", "checkout", "switch", "branch", "merge", "rebase", "tag"].includes(a.verb) ||
					a.kind.startsWith("gh "),
			);
			if (pushLike) tones[BRANCH_ROW] = pushLike.tone;
			else if (committed) tones[BRANCH_ROW] = "green";
		}
		this.flash(tones);
	}

	private scheduleScan(job: Job): void {
		this.scanJobs.push(job);
		if (this.scanning) return;
		this.scanning = (async () => {
			while (this.scanJobs.length) {
				const jobs = this.scanJobs;
				this.scanJobs = [];
				try {
					await this.afterBash(jobs);
				} finally {
					const marks = jobs.map(j => j.since.mark).filter(Boolean);
					if (marks.length)
						await this.host.run(["rm", "-f", ...marks], { timeoutMs: 3_000 }).catch(() => undefined);
				}
			}
		})().finally(() => {
			this.scanning = null;
		});
	}

	private async touched(paths: string[], tone: string, show: boolean): Promise<void> {
		if (tone !== "purple") {
			const changed = new Set(paths.map(posix));
			if (this.previewed && changed.has(this.previewed.path)) this.previewed = null;
			if (changed.has(this.peekPath)) {
				this.peeked = null;
				this.peekLoading = null;
				this.peekEpoch++;
			}
		}
		if (await this.followCwd()) return;
		const t = this.tree;
		if (!t.root) return;
		const within = paths.map(posix).filter(p => inside(t.root, p));
		if (within.length === 0) return;
		if (tone !== "purple") {
			this.searchIndex = null;
			this.staleSizes(within);
			await this.revealPaths(within.map(dirname));
			await this.loadDirs([...new Set(within.map(dirname))].filter(d => inside(t.root, d)));
			await this.refreshGit();
		} else await this.revealPaths(within);
		if (!show) return;
		const tones: Record<string, string> = {};
		for (const p of within) tones[p] = tone;
		this.flash(tones);
	}

	private async reveal(paths: string[]): Promise<void> {
		if (await this.followCwd()) return;
		await this.revealPaths(paths);
		const opened: string[] = [];
		this.patch(cur => {
			const open = new Set(cur.expanded);
			for (const p of paths)
				for (const a of ancestorsOf(p, cur.root))
					if (!open.has(a)) {
						open.add(a);
						opened.push(a);
					}
			return { expanded: [...open], cursor: paths[paths.length - 1] ?? cur.cursor, scroll: null };
		});
		this.markOpened(opened, paths);
	}

	// ---------------------------------------------------------------- auto-collapse (upstream v0.8.3)

	/** Auto-collapse is on: the toolbar toggle for this root, else the `collapse` option. */
	get autoCollapseOn(): boolean {
		return this.autoCollapse ?? this.autoCollapseDefault;
	}

	/** Folders opened to show the agent's reads and writes close `COLLAPSE_MS` after it last touched them. */
	private markOpened(opened: string[], touched: string[]): void {
		const until = this.host.now() + COLLAPSE_MS;
		for (const d of opened) if (!this.autoOpened.has(d)) this.autoOpened.set(d, until);
		for (const d of this.autoOpened.keys())
			if (touched.some(p => p === d || inside(d, p))) this.autoOpened.set(d, until);
		if (this.autoCollapseOn) this.armCollapse();
	}

	private armCollapse(): void {
		if (!this.autoOpened.size) return;
		const next = Math.min(...this.autoOpened.values());
		if (this.collapseTimer && this.collapseAt <= next) return;
		this.collapseTimer?.cancel();
		this.collapseAt = next;
		this.collapseTimer = this.after(Math.max(1, next - this.host.now() + 50), () => {
			this.collapseTimer = null;
			this.collapseAt = 0;
			this.collapseExpired();
		});
	}

	private collapseExpired(): void {
		if (!this.autoCollapseOn) return;
		const now = this.host.now();
		const shut: string[] = [];
		for (const [dir, until] of [...this.autoOpened]) {
			if (until > now) continue;
			this.autoOpened.delete(dir);
			shut.push(dir);
		}
		this.armCollapse();
		if (!shut.length) return;
		const gone = new Set(shut);
		this.patch(cur => {
			// A cursor or selection hidden by a closing folder moves to the topmost closed folder; nothing else moves,
			// so auto-collapse never selects a folder the user did not pick (the extension reports selections).
			const top = shut.filter(d => !shut.some(o => o !== d && inside(o, d)));
			const outOfSight = (p: string) => (p ? top.find(d => d !== p && inside(d, p)) : undefined);
			return {
				expanded: cur.expanded.filter(d => !gone.has(d)),
				cursor: outOfSight(cur.cursor) ?? cur.cursor,
				selected: outOfSight(cur.selected) ?? cur.selected,
			};
		});
	}

	/** The user moved to or into these folders: they are theirs now and stay open. */
	private claimMarks(cursor: string): void {
		for (const d of [...this.autoOpened.keys()]) if (cursor === d || inside(d, cursor)) this.autoOpened.delete(d);
	}

	private clearAutoCollapse(): void {
		this.autoOpened.clear();
		this.collapseTimer?.cancel();
		this.collapseTimer = null;
		this.collapseAt = 0;
	}

	// ---------------------------------------------------------------- search

	private async walk(root: string, depth: number, limit: number): Promise<string[]> {
		const out: string[] = [];
		let level = [root];
		for (let d = 0; d < depth && level.length && out.length < limit; d++) {
			const next: string[] = [];
			for (const dir of level) {
				for (const n of (await this.list(dir)) ?? []) {
					if (n.kind === "dir") {
						if (!PRUNE.includes(n.name)) next.push(n.id);
					} else out.push(n.id);
				}
				if (out.length >= limit) break;
			}
			level = next;
		}
		return out;
	}

	private async listAll(t: FileTree): Promise<string[] | null> {
		try {
			if (!t.top && this.host.platform === "win32")
				return await this.walk(t.root, rootOfDisk(t.root) ? 3 : 6, 20_000);
			const run = t.top
				? await this.git(t.root, ["ls-files", "-co", "--exclude-standard", "-z"], 10_000)
				: await this.host.run(
						[
							"find",
							"-H",
							t.root,
							"-xdev",
							"-maxdepth",
							rootOfDisk(t.root) ? "3" : "6",
							...this.pruneArgs(t.root),
							"-type",
							"f",
							"-print0",
						],
						{ timeoutMs: 10_000 },
					);
			if (t.top && run.exitCode !== 0) return null;
			const paths = run.stdout.split("\0").filter(Boolean);
			if (run.isStdoutTruncated) paths.pop();
			return paths.map(p => (isAbsolute(p) ? p : join(t.root, p)));
		} catch {
			return null;
		}
	}

	private indexPaths(t: FileTree): Promise<string[]> {
		if (this.searchIndex?.root !== t.root) {
			const index: { root: string; paths: Promise<string[]> } = {
				root: t.root,
				paths: this.listAll(t).then(paths => {
					if (paths === null && this.searchIndex === index) this.searchIndex = null;
					return paths ?? [];
				}),
			};
			this.searchIndex = index;
		}
		return (this.searchIndex as { paths: Promise<string[]> }).paths;
	}

	private async search(query: string): Promise<string[]> {
		if (!this.tree.query.trim()) this.searchIndex = null;
		this.patch(() => ({ query }));
		const q = query.trim().toLowerCase();
		if (!q) return [];
		const t = this.tree;
		const hits = (await this.indexPaths(t))
			.filter(p => relative(t.root, p).toLowerCase().includes(q))
			.slice(0, SEARCH_REVEAL_LIMIT);
		if (this.tree.query !== query) return [];
		await this.revealPaths(hits);
		const shown = this.tree;
		const ids = new Set(shown.nodes.map(n => n.id));
		const stale = [...new Set(hits.filter(p => !ids.has(p)).map(dirname))].filter(d => inside(shown.root, d));
		if (stale.length) await this.loadDirs(stale);
		return hits;
	}

	private async jump(query: string): Promise<void> {
		const hits = (await this.search(query)).slice(0, 10);
		this.patch(cur => {
			const open = new Set(cur.expanded);
			for (const p of hits) for (const a of ancestorsOf(p, cur.root)) open.add(a);
			return { query: "", expanded: [...open], cursor: hits[0] ?? cur.cursor, scroll: null };
		});
		// The user went there: a folder the agent opened around the hit is theirs now (as with a cursor move).
		if (hits[0] && this.autoOpened.size) this.claimMarks(this.tree.cursor);
	}

	// ---------------------------------------------------------------- probes

	private async fontState(charset: string): Promise<"ok" | "stale" | "missing"> {
		try {
			const out = (
				await this.host.run(["sh", "-c", FONT_SCRIPT, "sh", charset], { timeoutMs: 5_000 })
			).stdout.trim();
			return out === "stale" || out === "missing" ? out : "ok";
		} catch {
			return "missing";
		}
	}

	private async finePointerOk(): Promise<boolean> {
		if (!this.host.env("HERDR_ENV")) return true;
		try {
			const out = (
				await this.host.run([this.host.env("HERDR_BIN_PATH") || "herdr", "--version"], { timeoutMs: 3_000 })
			).stdout;
			const [major = 0, minor = 0, fix = 0] = (/(\d+)\.(\d+)\.(\d+)/.exec(out) ?? []).slice(1).map(Number);
			return major * 1e6 + minor * 1e3 + fix >= 9_001;
		} catch {
			return false;
		}
	}

	// ---------------------------------------------------------------- preview / open

	private async loadPreview(path: string): Promise<void> {
		this.previewed = await this.readText(path);
	}

	/** A file's text as the previews show it: capped, control characters dropped, with a note when cut or unreadable. */
	private async readText(path: string): Promise<Previewed> {
		let text = "";
		let note = "";
		try {
			const stat = await this.host.stat(path);
			if (stat.size > 4_000_000) note = `${formatSize(stat.size)}, too large to preview`;
			else {
				text = await this.host.read(path);
				if (text.slice(0, 8000).includes("\0")) {
					text = "";
					note = `binary file, ${formatSize(stat.size)}`;
				}
			}
		} catch (err) {
			note = `could not read: ${String((err as Error)?.message ?? err).split("\n")[0]}`;
		}
		const total = text.length;
		let lines = text
			.slice(0, PREVIEW_CHARS)
			.replace(/\r\n?/g, "\n")
			.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
			.split("\n");
		if (total > PREVIEW_CHARS && lines.length > 1) lines.pop();
		lines = lines.map(l => (l.length > PREVIEW_LINE ? `${l.slice(0, PREVIEW_LINE)}…` : l));
		const fit = fitSerialized(lines, PREVIEW_CHARS);
		if (total > PREVIEW_CHARS || fit.length < lines.length)
			note = `first ${fit.length.toLocaleString("en")} lines of ${total.toLocaleString("en")} characters`;
		return { path, text: fit.join("\n"), note };
	}

	// ---------------------------------------------------------------- split preview (upstream v0.8.3 `split`)

	/** The file the split shows: the one under the cursor, else the selected one; "" on a folder or nothing. */
	peekTarget(): string {
		const t = this.tree;
		const cur = t.nodes.find(n => n.id === t.cursor);
		if (cur) return cur.kind === "dir" ? "" : cur.id;
		const sel = t.selected ? t.nodes.find(n => n.id === t.selected) : undefined;
		return sel && sel.kind !== "dir" ? sel.id : "";
	}

	/** Show `path` in the split: a new file starts at its top; the text loads once and invalidates when ready. */
	ensurePeek(path: string): void {
		if (path !== this.peekPath) {
			this.peekPath = path;
			this.peeked = null;
			this.peekTop = 0;
		}
		if (this.peeked || this.peekLoading === path) return;
		this.peekLoading = path;
		const epoch = this.peekEpoch;
		void this.readText(path).then(p => {
			// A write landed while this read was in flight: its text may be the old one, and a newer read follows.
			if (epoch !== this.peekEpoch) return;
			if (this.peekLoading === path) this.peekLoading = null;
			if (this.peekPath === path) this.peeked = p;
			this.host.invalidate();
		});
	}

	private toggleSplit(): void {
		this.peekTop = 0;
		this.patch(cur => ({ split: !cur.split }));
	}

	private scrollSplit(to: number): void {
		const last = Math.max(0, (this.peeked?.text.split("\n").length ?? 1) - this.peekRows);
		const top = Math.max(0, Math.min(last, to));
		if (top === this.peekTop) return;
		this.peekTop = top;
		this.host.invalidate();
	}

	private async showPreview(path: string): Promise<void> {
		await this.loadPreview(path);
		this.patch(() => ({ preview: path, previewTop: 0, selected: path }));
		this.after(100, () => this.parkPreview());
	}

	private parkPreview(): void {
		void this.host.focusPane(this.editWithSetting || this.inTmux ? "edit" : "back").catch(() => {});
	}

	private park(): void {
		void this.host.focusPane("nav-o").catch(() => {});
	}

	private async closePreview(): Promise<void> {
		this.patch(() => ({ preview: "", previewTop: 0 }));
		this.after(100, () => this.park());
	}

	private async scrollPreview(by: number): Promise<void> {
		const t = this.tree;
		const last = Math.max(0, (this.previewed?.text.split("\n").length ?? 1) - this.previewRows);
		const top = Math.max(0, Math.min(last, t.previewTop + by));
		if (top !== t.previewTop) this.patch(() => ({ previewTop: top }));
	}

	private async openFile(path: string, how: { mode?: string; line?: number } = {}): Promise<void> {
		const mode = (how.mode ?? this.openWithSetting).trim();
		if (mode === "preview") return this.showPreview(path);
		const os = this.host.platform;
		if (mode === "editor" && (os === "win32" || !this.host.env("TMUX"))) {
			this.host.toast(
				"Open with: editor requires tmux on Linux or macOS. Clear Open with to use the default app, or set a custom command.",
			);
			return;
		}
		const native = (p: string) => (os === "win32" ? p.replace(/\//g, "\\") : p);
		const custom = mode === "editor" ? null : openWithCommand(mode, native(path), native(dirname(path)), how.line);
		const editor = mode === "editor" ? this.host.env("VISUAL") || this.host.env("EDITOR") || "vi" : undefined;
		try {
			const { argv, init } = editor
				? tmuxOpenCommand(editor, path, how.line)
				: custom
					? {
							argv: os === "linux" ? ["sh", "-c", LINUX_LAUNCH, "sh", ...custom] : custom,
							init: { timeoutMs: 10_000 },
						}
					: openCommand(os, path);
			const run = await this.host.run(argv, init);
			if (run.exitCode !== 0)
				this.host.toast(
					`could not open ${path} with ${editor ?? custom?.[0] ?? argv[0]}: ${run.stderr.trim().split("\n")[0] || `exit ${run.exitCode}`}`,
				);
		} catch {
			this.host.toast(`could not open ${path} with ${editor ?? custom?.[0] ?? "the default app"}`);
		}
	}

	private async editPreview(path: string): Promise<void> {
		if (this.editWithSetting || this.inTmux)
			await this.openFile(path, { mode: this.editWithSetting || "editor", line: this.previewLine });
	}

	private async quickLook(path: string): Promise<void> {
		try {
			await this.host.run(
				[
					"sh",
					"-c",
					'(nohup qlmanage -p "$1" >/dev/null 2>&1 &); sleep 0.4; osascript -e \'tell application "System Events" to set frontmost of first process whose name is "qlmanage" to true\' >/dev/null 2>&1 || true',
					"sh",
					path,
				],
				{ timeoutMs: 10_000 },
			);
		} catch {
			this.host.toast(`could not preview ${path} with Quick Look`);
		}
	}

	// ---------------------------------------------------------------- tree interaction

	private async toggle(n: FileNode): Promise<void> {
		this.autoOpened.delete(n.id);
		if (n.kind === "dir" && !this.tree.expanded.includes(n.id)) await this.loadDirs([n.id]);
		this.patch(t => {
			const open = new Set(t.expanded);
			if (n.kind === "dir") open.has(n.id) ? open.delete(n.id) : open.add(n.id);
			return { expanded: [...open], cursor: n.id, selected: n.kind === "dir" ? t.selected : n.id };
		});
	}

	private async press(n: FileNode): Promise<void> {
		const now = this.host.now();
		const isDouble = this.lastPress.key === n.id && now - this.lastPress.at < DOUBLE_MS;
		this.lastPress = { key: isDouble ? "" : n.id, at: now };
		if (!isDouble) {
			await this.toggle(n);
			return;
		}
		await this.openNode(n);
	}

	private async openNode(n: FileNode): Promise<void> {
		if (n.kind === "dir") {
			this.follow = false;
			await this.reset(n.id);
		} else await this.openFile(n.id);
	}

	private async navigate(key: string, shift = false): Promise<void> {
		const t = this.tree;
		const rows = this.rows();
		const at = rows.findIndex(r => r.node.id === t.cursor);
		const cur = rows[at]?.node;
		// Only a cursor move or a folder toggle claims auto-opened folders; `a`, `p`, `f`, `b` and `y` leave them alone.
		let claim = false;
		const move = (d: number) => {
			const target = rows[Math.max(0, Math.min(rows.length - 1, (at < 0 ? 0 : at) + d))];
			if (target) this.patch(() => ({ cursor: target.node.id, scroll: null }));
			claim = true;
		};
		const toggle = async (n: FileNode) => {
			await this.toggle(n);
			claim = true;
		};
		const page = Math.max(1, this.peekRows - 1);
		const peek: Record<string, number> = { f: page, b: -page, pageup: -page, pagedown: page };
		if (key === "p") this.toggleSplit();
		else if (t.split && this.splitShown && key in peek) this.scrollSplit(this.peekTop + (peek[key] ?? 0));
		else if (key === "up" || key === "k") move(-1);
		else if (key === "down" || key === "j") move(1);
		else if (key === "pageup") move(-10);
		else if (key === "pagedown") move(10);
		else if (key === "home") move(-rows.length);
		else if (key === "end") move(rows.length);
		else if (cur && (key === "y" || key === "Y")) await this.copyPath(cur.id, key === "Y" || shift);
		else if (cur && (key === "right" || key === "l") && cur.kind === "dir" && !t.expanded.includes(cur.id))
			await toggle(cur);
		else if (cur && (key === "left" || key === "h")) {
			if (cur.kind === "dir" && t.expanded.includes(cur.id)) await toggle(cur);
			else if (cur.parent !== t.root) {
				this.patch(() => ({ cursor: cur.parent }));
				claim = true;
			}
		} else if (cur && key === "return") await (cur.kind !== "dir" ? this.openNode(cur) : toggle(cur));
		else if (cur && (key === " " || key === "space"))
			await (cur.kind !== "dir" && this.host.platform === "darwin" ? this.quickLook(cur.id) : toggle(cur));
		else if (key === "a") await this.pressHeader("autocollapse");
		else if (key === "e") this.setColumn(this.column === "age" ? "date" : "age");
		else if (key === "z") this.jumpOpen();
		else if (key === "n") this.sortBy("name");
		else if (key === "g") this.sortBy("git");
		else if (key === "m") this.sortBy("metric");
		if (claim && this.autoOpened.size) this.claimMarks(this.tree.cursor);
	}

	private async loadTheme(): Promise<void> {
		const path = `${this.host.env("HOME") ?? ""}/${THEME_FILE}`;
		try {
			const stat = await this.host.stat(path);
			if (stat.kind !== "file") throw new Error("no theme file");
			if (stat.mtimeMs === this.themeMtime) return;
			this.theme = parseTheme(String(await this.host.read(path)));
			this.themeMtime = stat.mtimeMs;
			this.host.invalidate();
		} catch {
			if (this.themeMtime === 0) return;
			this.theme = DEFAULT_THEME;
			this.themeMtime = 0;
			this.host.invalidate();
		}
	}

	// ---------------------------------------------------------------- public: lifecycle events

	/** `session.start`: detect the environment, start pollers, (re)build or reopen the tree. Resolves once the
	 * synchronous part is done; the probes and first load continue in the background (call `host.invalidate`). */
	async sessionStart(): Promise<void> {
		const windows = this.host.platform === "win32";
		useDrives(windows);
		this.inTmux = !windows && Boolean(this.host.env("TMUX"));
		this.home = posix((this.host.env("HOME") || this.host.env("USERPROFILE") || "").replace(/[\\/]+$/, ""));
		this.activityId = Math.max(this.activityId, ...this.activity.map(a => a.id));
		void (async () => {
			this.pointer = await this.finePointerOk();
			try {
				const remote = Boolean(this.host.env("SSH_CONNECTION") || this.host.env("SSH_TTY"));
				this.noNerd = !remote && (windows || (await this.fontState("f04eb")) !== "ok");
			} catch {
				this.noNerd = true;
			}
			await this.loadTheme();
			this.themeChanged();
			this.themePoll?.cancel();
			this.themePoll = this.themeMtime ? this.host.every(THEME_POLL_MS, () => void this.loadTheme()) : null;
			this.syncAgeTick();
			const t = this.tree;
			if (t.flashOn) this.patch(() => ({ flash: [], flashDim: [], flashOn: false, flashTones: {} }));
			if (t.preview) this.patch(() => ({ preview: "", previewTop: 0 }));
			this.setActivities(cur =>
				cur.map(a => (a.state === "running" ? { ...a, state: "failed", label: `${a.kind} interrupted` } : a)),
			);
			const cwd = this.cwdOf();
			if (!t.root || t.nodes.length === 0 || (this.follow && t.root !== cwd)) await this.reset(cwd);
			else if (!this.noDock) await this.host.openPane({ title: `Files: ${t.root.split("/").pop() || t.root}` });
		})();
	}

	/** `classic.SessionStart`: `source` is `startup|clear|resume|fork`. Also (re)arms the git index/HEAD watch. */
	async sessionRestart(source: string, cwd: string): Promise<void> {
		if (source === "clear" || source === "resume" || source === "fork") {
			void (async () => {
				await this.loadTheme();
				const root = this.follow || !this.lastRoot ? this.cwdOf() : this.lastRoot;
				const t = this.tree;
				if (t.root !== root || t.nodes.length === 0) await this.reset(root);
			})();
		}
		// Host difference: upstream returned `watchPaths`; here the controller asks the host to watch them.
		const gd = await this.gitDir(posix(cwd));
		this.unwatch?.();
		this.unwatch = gd ? this.host.watch([join(gd, "index"), join(gd, "HEAD")], f => this.fileChanged(f)) : null;
	}

	/** `classic.CwdChanged`. */
	cwdChanged(): void {
		void this.followCwd();
	}

	/** A watched file changed (`classic.FileChanged`); git metadata triggers a forced sync 300 ms later. */
	fileChanged(path: string): void {
		if (/[\\/]\.git[\\/]|[\\/](index|HEAD)$/.test(path)) this.after(300, () => void this.sync(true));
	}

	/** The host's colour scheme setting changed (`config.set theme`). */
	themeChanged(): void {
		const light = this.host.isLight();
		if (light === this.lightTerminal) return;
		this.lightTerminal = light;
		this.host.invalidate();
	}

	/**
	 * `/filetree [path]` → reply text. `columns` is the terminal width (host difference: upstream also required the
	 * fullscreen layout, which this host does not have).
	 */
	async command(args: string, columns: number): Promise<string> {
		if (columns < MIN_COLUMNS) return NARROW_TEXT;
		this.noDock = false;
		const arg = (args ?? "").trim();
		const cwd = this.cwdOf();
		this.follow = !arg;
		const root = arg ? resolve(cwd, arg, this.home) : cwd;
		await this.reset(root, true);
		return `File tree on ${this.shortPath(root)}${this.follow ? " (follows the cwd)" : ""}.`;
	}

	/**
	 * `prompt.submit`: returns the context strings to add to the prompt. Also settles background git tasks named in
	 * the text, follows the cwd (else syncs) and reveals `@path` mentions in the tree.
	 */
	async promptSubmit(text: string): Promise<string[]> {
		void this.settleBackground(text);
		if (!(await this.followCwd())) void this.sync();
		const t = this.tree;
		const context: string[] = [];
		if (t.selected && (await this.exists(t.selected)))
			context.push(
				`The user has this file selected in the file tree; "this" or "it" in the prompt likely refers to it: ${t.selected}`,
			);
		const mentions = [...text.matchAll(/@([^\s"'`]+)/g)]
			.map(m => (m[1] ?? "").replace(/[.,;:!?)]+$/, ""))
			.filter(Boolean)
			.map(p => resolve(t.root, p, this.home))
			.filter(p => inside(t.root, p));
		if (mentions.length) {
			void (async () => {
				const found: string[] = [];
				for (const p of mentions) {
					try {
						await this.host.stat(p);
						found.push(p.replace(/\/$/, ""));
					} catch {}
				}
				if (found.length) await this.reveal(found);
			})();
		}
		return context;
	}

	/** `prompt.attachment`: background task notifications may arrive as attachments. */
	promptAttachment(text: string): void {
		void this.settleBackground(text);
	}

	// ---------------------------------------------------------------- public: tools

	/** Before a tool runs (upstream: the part of the `tool.call` handler before `next(e)`). */
	async toolStart(call: ToolCall): Promise<void> {
		if (call.kind !== "shell") {
			// Host difference: non-shell tools need nothing before they run; remembered so toolEnd can find the call.
			this.inflight.set(call.id, {
				call,
				cwd: "",
				pending: null,
				since: { ms: 0, mark: "", os: this.host.platform },
				job: null,
			});
			return;
		}
		const command = call.command;
		const cwd = this.cwdOf();
		const actions = gitActions(command);
		const quiet = !actions.length && readOnly(command);
		const since = await this.sinceNow(!quiet);
		const before = actions.some(a => a.verb === "commit") ? this.tree : null;
		const head = before?.top ? await this.headOf(before.root) : "";
		const pending: Pending | null = actions.length ? { actions, ids: this.startGit(actions), command, head } : null;
		const job: Job = { actions: [], since, initRepo: actions.some(a => a.init), readOnly: quiet };
		this.inflight.set(call.id, { call, cwd, pending, since, job });
	}

	/** The tool threw instead of returning (upstream: the `catch` around `next(e)`). */
	toolFailed(id: string): void {
		const f = this.inflight.get(id);
		this.inflight.delete(id);
		if (!f) return;
		if (f.pending) this.finishGit(f.pending, failAll(f.pending));
		if (f.since.mark) void this.host.run(["rm", "-f", f.since.mark], { timeoutMs: 3_000 }).catch(() => undefined);
	}

	/** After a tool ran (upstream: the part of the `tool.call` handler after `next(e)`). */
	async toolEnd(id: string, result: ToolResult): Promise<void> {
		const f = this.inflight.get(id);
		this.inflight.delete(id);
		if (!f) return;
		const call = f.call;
		if (call.kind === "shell") {
			const pending = f.pending;
			if (pending && result.denied) {
				const ids = pending.ids;
				this.setActivities(cur => cur.filter(a => !ids.includes(a.id)));
			}
			if (result.denied) {
				if (f.since.mark)
					void this.host.run(["rm", "-f", f.since.mark], { timeoutMs: 3_000 }).catch(() => undefined);
				return;
			}
			const out: Partial<ToolResult> = result.isError ? {} : result;
			const reads = this.showReads
				? readTargets(call.command, f.cwd, typeof out.stdout === "string" ? out.stdout : "", this.home)
				: [];
			const job: Job = { ...(f.job as Job), readOnly: (f.job as Job).readOnly || result.isReadOnly === true };
			if (out.backgroundTaskId) this.background.set(out.backgroundTaskId, { p: pending, job, reads });
			else
				void (async () => {
					const results = pending ? await this.outcomes(pending, !result.isError, out.gitOperation) : [];
					if (pending) this.finishGit(pending, results);
					this.queuedReads.push(...reads);
					this.scheduleScan({ ...job, actions: proven(pending, results) });
				})();
			if (this.follow && /(^|[;&|\s])(cd|pushd|popd)(\s|$)/.test(call.command))
				this.after(400, () => void this.followCwd());
			return;
		}
		if (result.denied || result.isError) return;
		if (call.kind === "write") {
			if (call.path) void this.touched([call.path], "orange", this.showWrites);
		} else if (call.kind === "read") {
			if (!this.showReads) return;
			void this.touched([posix(call.path)], "purple", true);
		} else {
			if (!this.showReads) return;
			const names = result.filenames;
			if (!Array.isArray(names) || names.length === 0) return;
			const cwd = this.cwdOf();
			void this.touched(
				names.slice(0, SEARCH_REVEAL_LIMIT).map(f => resolve(cwd, posix(f), this.home)),
				"purple",
				true,
			);
		}
	}

	// ---------------------------------------------------------------- public: pane messages

	/** Header button pressed: `up cwd refresh hidden size collapse unselect external`, the `sort-*` column headers. */
	async pressHeader(id: string): Promise<void> {
		const t = this.tree;
		if (id === "up") {
			this.follow = false;
			await this.reset(dirname(t.root));
		} else if (id === "cwd") {
			this.follow = true;
			await this.reset(this.cwdOf());
		} else if (id === "refresh") {
			this.searchIndex = null;
			this.staleSizes();
			await this.loadDirs([t.root, ...t.expanded]);
			await this.detectRepo();
			await this.refreshGit();
			if (t.query.trim()) await this.search(t.query);
		} else if (id === "hidden") this.patch(cur => ({ showHidden: !cur.showHidden }));
		else if (id === "size") this.setColumn(COLUMNS[(COLUMNS.indexOf(this.column) + 1) % COLUMNS.length] ?? "date");
		else if (id === "collapse")
			this.patch(cur => ({
				expanded: [],
				nodes: dropBelow(
					cur.nodes,
					cur.nodes.filter(x => x.parent === cur.root && x.kind === "dir").map(x => x.id),
				),
			}));
		else if (id === "unselect") this.patch(() => ({ selected: "" }));
		else if (id === "split") this.toggleSplit();
		else if (id === "autocollapse") {
			this.autoCollapse = !this.autoCollapseOn;
			if (this.autoCollapseOn) {
				// Turning it on also closes, at once, what was opened for the agent while it was off.
				const open = new Set(this.tree.expanded);
				for (const d of [...this.autoOpened.keys()]) if (!open.has(d)) this.autoOpened.delete(d);
				this.armCollapse();
			} else {
				this.collapseTimer?.cancel();
				this.collapseTimer = null;
				this.collapseAt = 0;
			}
			this.host.invalidate();
		} else if (id === "external" && t.preview) await this.openFile(t.preview, { mode: "" });
		else if (id === "sort-name") this.sortBy("name");
		else if (id === "sort-git") this.sortBy("git");
		else if (id === "sort-metric") this.sortBy("metric");
	}

	// ---------------------------------------------------------------- z jump list (upstream v0.10.1 hooks/jump.ts)

	/**
	 * Upstream `zoxideRows`: zoxide's folders and scores, asked at most every 10 s; none when zoxide is missing. The run
	 * is cached from its start, so keys typed while zoxide still runs do not start another one.
	 */
	private zoxideRows(): Promise<Candidate[]> {
		const now = this.host.now();
		if (this.zoxideCache && now - this.zoxideCache.at < ZOXIDE_TTL_MS) return this.zoxideCache.rows;
		const rows = this.host.run(["zoxide", "query", "--list", "--score"], { timeoutMs: ZOXIDE_TIMEOUT_MS }).then(
			run =>
				run.exitCode !== 0
					? []
					: parseZoxide(run.stdout).map(c => ({
							path: posix(c.path).replace(/([^:])\/+$/, "$1"),
							score: c.score,
						})),
			() => [],
		);
		this.zoxideCache = { at: now, rows };
		return rows;
	}

	/** The visits, loaded once (the promise is cached, so visits recorded before the load finishes share it). */
	private visits(): Promise<Record<string, Visit>> {
		this.visitsCache ??= this.host.loadState("visits").then(readVisits, () => ({}));
		return this.visitsCache;
	}

	/**
	 * Change the saved visits with `change`, applied by the host to what is stored now, so another pane's visits are kept.
	 * When the state cannot be written the change still applies to this pane's copy.
	 */
	private changeVisits(change: (visits: Record<string, Visit>) => Record<string, Visit>): Promise<void> {
		const before = this.visits();
		const after = this.host
			.updateState("visits", stored => change(readVisits(stored)))
			.then(readVisits, async () => change(await before));
		this.visitsCache = after;
		return after.then(() => undefined);
	}

	/** Upstream `recordVisit`: one more visit to `dir`, saved for later sessions. */
	private recordVisit(dir: string): Promise<void> {
		const now = this.host.now();
		return this.changeVisits(v => visited(v, dir, now));
	}

	/** Upstream `forgetVisits`: drop folders that no longer exist from the saved visits. */
	private forgetVisits(dirs: string[]): Promise<void> {
		const gone = new Set(dirs);
		return this.changeVisits(v => Object.fromEntries(Object.entries(v).filter(([d]) => !gone.has(posix(d)))));
	}

	/**
	 * Upstream `jumpRefresh`: rebuild the list for the query. Candidates are zoxide's folders, the visited folders (by
	 * frecency) and the tree's own folders (listed ones, then the folders of the search index, up to 4,000). With no
	 * query the list shows at most 10 folders, the most recently visited first, filled up with the best scored; with one,
	 * up to 50 matches ranked zoxide style. A visited folder that is gone (or no longer a folder) is left out and
	 * forgotten; the root is offered only for a typed query (as upstream).
	 */
	private async jumpRefresh(): Promise<void> {
		const mine = ++this.jumpSeq;
		const live = () => mine === this.jumpSeq && this.zjump.on;
		const t = this.tree;
		const now = this.host.now();
		const [zox, seen, index] = await Promise.all([this.zoxideRows(), this.visits(), this.indexPaths(t)]);
		if (!live()) return;
		const cands: Candidate[] = [...zox];
		for (const [path, v] of Object.entries(seen)) cands.push({ path: posix(path), score: frecency(v, now) });
		const dirs = new Set<string>([t.root]);
		for (const n of t.nodes) if (n.kind === "dir") dirs.add(n.id);
		for (const p of index) {
			if (dirs.size >= JUMP_INDEX_LIMIT) break;
			for (let d = dirname(p); d.length > t.root.length && !dirs.has(d); d = dirname(d)) dirs.add(d);
		}
		for (const d of dirs) cands.push({ path: d, score: 0 });
		const query = this.zjump.query;
		const typed = query.trim() !== "";
		const recent = typed
			? []
			: recentJump(seen)
					.map(posix)
					.filter(p => p !== t.root)
					.slice(0, JUMP_RECENT * 2);
		const ranked = typed
			? rankJump(cands, query)
			: [...new Set([...recent, ...rankJump(cands, "").filter(p => p !== t.root)])];
		const remembered = new Set(Object.keys(seen).map(posix));
		const there = await Promise.all(
			ranked.map(async p => {
				if (dirs.has(p) || !remembered.has(p)) return true;
				const known = this.jumpExists.get(p);
				if (known !== undefined) return known;
				const exists = await this.isDir(p);
				this.jumpExists.set(p, exists);
				return exists;
			}),
		);
		if (!live()) return;
		const gone = ranked.filter((_, k) => !there[k]);
		if (gone.length) await this.forgetVisits(gone);
		if (!live()) return;
		this.zjump.rows = ranked.filter((_, k) => there[k]).slice(0, typed ? undefined : JUMP_RECENT);
		this.zjump.when = Object.fromEntries(Object.entries(seen).map(([p, v]) => [posix(p), v.at]));
		this.zjump.sel = Math.min(this.zjump.sel, Math.max(0, this.zjump.rows.length - 1));
		this.host.invalidate();
	}

	/** Upstream `jumpOpen` (`z`): open the list on the recent folders and move the keyboard to its input. */
	jumpOpen(): void {
		this.zjump = { ...this.zjump, on: true, query: "", sel: 0, rows: [] };
		this.jumpExists.clear();
		void this.jumpRefresh();
		void this.host.focusPane("jump");
		this.host.invalidate();
	}

	/** Upstream `jumpInput`: the typed query changed; the list ranks again from its first row. */
	async jumpInput(value: string): Promise<void> {
		if (!this.zjump.on) return;
		this.zjump.query = value;
		this.zjump.sel = 0;
		this.host.invalidate();
		await this.jumpRefresh();
	}

	/** Upstream `jumpClose`: close the list (and give the keyboard back to the tree with `refocus`). */
	jumpClose(refocus = false): void {
		if (!this.zjump.on) return;
		this.zjump = { ...this.zjump, on: false, query: "", sel: 0, rows: [] };
		this.jumpSeq += 1;
		this.host.invalidate();
		if (refocus) void this.host.focusPane("nav-o");
	}

	/**
	 * Upstream `jumpTo`: root the tree at `dir` (it stops following the cwd, as after a double-clicked folder). A folder
	 * that is gone, or is now a file, is forgotten, said in a toast, and the list refreshes without it. Host difference: omp's session stays
	 * where it is (upstream also moves Claude with `/cd`; omp 19 gives extensions no command to move the session).
	 */
	private async jumpTo(dir: string): Promise<void> {
		if (!(await this.isDir(dir))) {
			await this.forgetVisits([dir]);
			this.host.toast(`${this.shortPath(dir)} no longer exists`);
			void this.jumpRefresh();
			return;
		}
		this.jumpClose(true);
		this.follow = false;
		await this.reset(dir);
	}

	/** Upstream `jumpKey` for the keys that are not typing: Esc closes, Enter jumps, Up and Down pick a row. */
	async jumpKey(key: "escape" | "return" | "up" | "down"): Promise<void> {
		const j = this.zjump;
		if (!j.on) return;
		if (key === "escape") this.jumpClose(true);
		else if (key === "return") {
			const dir = j.rows[j.sel];
			if (dir) await this.jumpTo(dir);
		} else {
			j.sel = Math.max(0, Math.min(j.rows.length - 1, j.sel + (key === "up" ? -1 : 1)));
			this.host.invalidate();
		}
	}

	/** Rows message `{press: id, ctrl, shift}` (click on a row; in the z list, on a folder to jump to). */
	async rowsPress(id: string, mods: { ctrl?: boolean; shift?: boolean } = {}): Promise<void> {
		if (this.zjump.on) {
			if (this.zjump.rows.includes(id)) await this.jumpTo(id);
			return;
		}
		void this.sync();
		const t = this.tree;
		const n = t.nodes.find(x => x.id === id);
		if (!n) return;
		if (t.scroll === null) this.patch(() => ({ scroll: this.viewport.from }));
		if (mods.ctrl || mods.shift) await this.openNode(n);
		else await this.press(n);
		if (this.autoOpened.size) this.claimMarks(this.tree.cursor);
	}

	/** Rows message `{copy: id, shift}` (right click): copy the relative path, absolute with `shift`. */
	async rowsCopy(id: string, shift = false): Promise<void> {
		void this.sync();
		await this.copyPath(id, shift);
	}

	/** Rows message `{scrollTo: 0..1}` (scrollbar drag). */
	rowsScrollTo(fraction: number): void {
		void this.sync();
		const t = this.tree;
		const to = Math.round(Math.max(0, Math.min(1, fraction)) * this.viewport.max);
		if (to !== t.scroll) this.patch(() => ({ scroll: to }));
	}

	/** Rows message `{tab}`: upstream ignores it apart from the sync every rows message triggers. */
	rowsTab(_tab: string): void {
		void this.sync();
	}

	/**
	 * Rows message `{key, ctrl, shift}`: a key while the rows (or preview) have focus. Ctrl is ignored. While the z list
	 * is open its keys go to it (upstream `navigate`); typing reaches it through {@link jumpInput}.
	 */
	async rowsKey(key: string, mods: { ctrl?: boolean; shift?: boolean } = {}): Promise<void> {
		if (this.zjump.on) {
			if (key === "escape" || key === "return" || key === "up" || key === "down") await this.jumpKey(key);
			return;
		}
		void this.sync();
		const t = this.tree;
		if (t.preview) {
			const page = Math.max(1, this.previewRows - 2);
			const by: Record<string, number> = {
				up: -1,
				k: -1,
				down: 1,
				j: 1,
				f: page,
				b: -page,
				pageup: -page,
				pagedown: page,
				home: Number.NEGATIVE_INFINITY,
				end: Number.POSITIVE_INFINITY,
			};
			if (key === "left" || key === "h") await this.closePreview();
			else if (key === "e") await this.editPreview(t.preview);
			else if (key in by) await this.scrollPreview(by[key] ?? 0);
			return;
		}
		await this.navigate(key, Boolean(mods.shift));
	}

	/** Mouse wheel over the pane (`ui.scroll`); at least 3 rows per event. `overSplit`: the pointer is on the split. */
	async scroll(by: number, overSplit = false): Promise<void> {
		const t = this.tree;
		if (this.zjump.on) return;
		const step = Math.sign(by) * Math.max(3, Math.abs(by));
		if (t.preview) {
			await this.scrollPreview(step);
			return;
		}
		if (overSplit && this.splitShown) {
			this.scrollSplit(this.peekTop + step);
			return;
		}
		const to = Math.max(0, Math.min(this.viewport.max, (t.scroll ?? this.viewport.from) + step));
		if (to !== t.scroll) this.patch(() => ({ scroll: to }));
	}

	/** Search box text changed (live filter). */
	async searchInput(value: string): Promise<void> {
		await this.search(value);
	}

	/** Search box submitted: jump to the first hit, then give the focus back to the list. */
	async searchSubmit(value: string): Promise<void> {
		await this.jump(value);
		this.after(100, () => this.park());
	}

	/** The search box's clear button. */
	async searchClear(): Promise<void> {
		await this.search("");
	}

	/** Key hint buttons: `j k h l` navigate and park focus, `o` opens, `s` focuses the search box. */
	async navButton(key: "j" | "k" | "h" | "l" | "o" | "s"): Promise<void> {
		if (key === "o") await this.navigate("return");
		else if (key === "s") await this.host.focusPane("q");
		else {
			await this.navigate(key);
			this.park();
		}
	}

	/** Preview buttons: `back`, `pv-j|k|f|b`, `edit`, `external`. */
	async previewButton(key: "back" | "pv-j" | "pv-k" | "pv-f" | "pv-b" | "edit" | "external"): Promise<void> {
		const t = this.tree;
		if (key === "back") await this.closePreview();
		else if (key === "edit") await this.editPreview(t.preview);
		else if (key === "external") await this.pressHeader("external");
		else {
			const by = { "pv-j": 1, "pv-k": -1, "pv-f": this.previewRows - 2, "pv-b": 2 - this.previewRows }[key];
			await this.scrollPreview(by);
			this.parkPreview();
		}
	}

	/** The pane received focus (`ui.focus`). */
	paneFocused(): void {
		void this.sync();
	}
}
