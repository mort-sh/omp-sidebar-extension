/**
 * File Tree Sidebar: omp 19 extensions cannot draw a sidebar, so the file tree runs as a separate pane program
 * (`src/pane/main.ts`) in a terminal split pane (tmux, Zellij, Herdr, cmux, Orca, Windows Terminal or a user `launch`
 * command). Where none of those exists the same program runs headless (`--inline`) and sends its finished frames,
 * which this module draws in an omp view (`ctx.ui.custom`) that Ctrl+B shows and hides. This module launches it,
 * feeds it omp's tool activity over a local socket (`bridge.ts`) and relays its answers.
 *
 * One bridge + pane per omp process, owned by the main agent's session. Subagent sessions (same process) load this
 * extension too; they only forward their tool events. All state therefore lives in one object on `globalThis`.
 * Subagent sessions report `ctx.mode === "print"` (the executor initialises their runner without a mode), so tool
 * events are forwarded whenever a bridge exists, whatever the mode. Every callback that can run outside a dispatched handler is wrapped so a throw never reaches omp.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	type KeyId,
	onThemeChange,
	type ShortcutConflict,
	unwrapHashlineHeaderPath,
} from "@oh-my-pi/pi-coding-agent";
import { type Bridge, startBridge } from "./bridge";
import { MIN_COLUMNS, NARROW_TEXT } from "./constants";
import type { ToolCall } from "./controller";
import {
	frameRows,
	INLINE_MAX_COLUMNS,
	INLINE_MIN_COLUMNS,
	INLINE_NARROW_TEXT,
	inlineColumns,
	inlineHint,
	inlineRows,
	isHideKey,
} from "./inline";
import { type Chord, chordLabel, parseChord } from "./keys";
import {
	closePaneArgv,
	closingCommand,
	cmuxRequest,
	customArgv,
	detectPaneHost,
	type Env,
	findBun,
	HOST_NAMES,
	herdrLayoutArgv,
	herdrRequest,
	herdrResizeArgv,
	hostCli,
	isShellHost,
	loginShell,
	orcaRequest,
	type PaneHost,
	paneCommand,
	type ShellHost,
	startIn,
	tmuxRequest,
	tmuxResizeArgv,
	wtArgv,
	wtExePath,
	zellijRequest,
} from "./launch";
import type { OmpMessage, PaneMessage } from "./protocol";
import {
	clampSize,
	DEFAULT_SETTINGS,
	DEFAULT_VIEW_HEIGHT,
	defaultSettingsPath,
	ENUM_VALUES,
	GLUE_KEYS,
	loadSettings,
	SETTING_HELP,
	SETTING_KEYS,
	type SettingKey,
	type Settings,
	SHORTCUT_KEYS,
	saveSettings,
	setSetting,
	toOptions,
	widthLimit,
} from "./settings";
import { openSettingsPanel, type PanelSetting, type SettingsModel } from "./settings-panel";
import { type MapOptions, mapToolCall, mapToolResult } from "./tool-map";

export const NO_VIEW_TEXT =
	"filetree needs a split pane (tmux, Zellij, Herdr, cmux, Orca or Windows Terminal) or omp's interactive view.";
export const NO_BUN_TEXT = "filetree needs bun on PATH to run its pane; it was not found.";
export const SELECTION_TYPE = "com.mort-sh.filetree.selection";

/** Byte-identical to upstream's sentence. */
export const selectionSentence = (file: string): string =>
	`The user has this file selected in the file tree; "this" or "it" in the prompt likely refers to it: ${file}`;

type Level = "info" | "warning" | "error";

/** `file` as people read it: under the home directory as `~/…`. */
const shownPath = (file: string): string => {
	const home = os.homedir();
	return home && file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
};

/** Everything the glue needs from the outside world; tests inject fakes. */
export interface Deps {
	env: Env;
	platform: NodeJS.Platform;
	columns(): number;
	/** Absolute path of the pane entry point. */
	mainTs: string;
	settingsFile: string;
	bun(): string | null;
	startBridge: typeof startBridge;
	/** Start a detached process without a shell (Windows Terminal / custom launch). */
	spawn(argv: string[], cwd: string): Promise<{ ok: true } | { ok: false; error: string }>;
	/** Run a short CLI command without a shell and collect its output (Herdr's layout and resize); never rejects. */
	run(argv: string[], cwd: string): Promise<{ exitCode: number | null; stdout: string }>;
	/**
	 * Start the headless inline pane without a shell, in a process group of its own (a Ctrl+C typed while omp's terminal
	 * is in cooked mode must not reach it), keeping a handle so a pane that does not exit can be killed.
	 */
	spawnInline(argv: string[], cwd: string): Promise<{ ok: true; child: InlineChild } | { ok: false; error: string }>;
	exists(file: string): Promise<boolean>;
	onThemeChange(listener: () => void): () => void;
	/** Milliseconds a launched pane may take to connect. */
	connectTimeout: number;
	/** Debounce for saving the remembered pane width. */
	saveDelay: number;
	/** Milliseconds a dropped inline pane may take to exit before it is killed. */
	killGrace: number;
}

/** The running inline pane process. */
export interface InlineChild {
	readonly pid: number;
	/** Settles when the process has exited. */
	readonly exited: Promise<unknown>;
	/** Kill it (and, on POSIX, its process group) at once. */
	kill(): void;
}

export const defaultDeps = (): Deps => ({
	env: process.env,
	platform: process.platform,
	columns: () => process.stdout.columns ?? 0,
	mainTs: path.join(import.meta.dir, "pane", "main.ts"),
	settingsFile: defaultSettingsPath(),
	bun: () => findBun(),
	startBridge,
	async spawn(argv, cwd) {
		try {
			const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
			proc.unref();
			return { ok: true };
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	},
	async run(argv, cwd) {
		try {
			const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
			const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
			return { exitCode, stdout };
		} catch {
			return { exitCode: null, stdout: "" };
		}
	},
	async spawnInline(argv, cwd) {
		try {
			const posix = process.platform !== "win32";
			// `detached` makes it a session and process-group leader on POSIX (setsid).
			const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: posix });
			proc.unref();
			const child: InlineChild = {
				pid: proc.pid,
				exited: proc.exited,
				kill() {
					try {
						if (posix) process.kill(-proc.pid, "SIGKILL");
						else proc.kill();
					} catch {
						try {
							proc.kill("SIGKILL");
						} catch {}
					}
				},
			};
			return { ok: true, child };
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	},
	exists: async file => {
		try {
			await fs.access(file);
			return true;
		} catch {
			return false;
		}
	},
	onThemeChange: listener => onThemeChange(() => listener()),
	connectTimeout: 20_000,
	saveDelay: 800,
	killGrace: 1_000,
});

/** The shortcuts the main session registered when omp loaded the extension. */
interface BoundKeys {
	toggle: string;
	focus: string;
	/** The parsed toggle key (null for `off`), which also hides the inline view. */
	toggleChord: Chord | null;
	/** `pi.getShortcutConflict` of that load, where omp has it. */
	conflictOf: ((id: string) => ShortcutConflict | undefined) | null;
}

export interface Shared {
	bridge: Bridge | null;
	/** The open that is in flight (the bridge is assigned only after it starts listening). */
	opening: Promise<string | null> | null;
	settings: Settings | null;
	selected: string | null;
	lastCwd: string;
	inflight: Map<string, ToolCall[]>;
	replies: Map<number, (text: string) => void>;
	nextReply: number;
	unsubTheme: (() => void) | null;
	/** Latest main-session context; refreshed on every main dispatch. */
	ctx: ExtensionContext | null;
	saveTimer: unknown;
	connectTimer: unknown;
	generation: number;
	/** The running pane is the headless `--inline` one, drawn in an omp view. */
	inline: boolean;
	/** The inline pane's last frame. */
	frame: { lines: string[]; cursor: { x: number; y: number } | null } | null;
	/** The open inline view (null while hidden). */
	view: { close(): void; repaint(): void } | null;
	/** The frame size last sent to the inline pane. */
	viewSize: { columns: number; rows: number } | null;
	/** The inline pane process while it runs. */
	child: InlineChild | null;
	/** Waiting for a dropped inline pane to exit (and killing it after `killGrace`). */
	stopping: Promise<void> | null;
	/**
	 * The shortcuts read from the settings when omp first loaded the extension in this process. Subagent sessions load
	 * it again later (same process): they must not change what the main session registered.
	 */
	keys: BoundKeys | null;
	/** The Herdr, cmux or Orca pane the running pane was launched into, with the id `openTerminal` returned. */
	launched: { host: ShellHost; id: string | null } | null;
	/**
	 * The glue resized the running Herdr pane itself (to `size`): the pane's first `width` report within `until` (epoch
	 * ms) is that resize, not a width the user gave it.
	 */
	ownResize: { generation: number; until: number } | null;
	/**
	 * A Herdr, cmux or Orca pane never connected in this process: the tree shows inside omp until a `/sidebar` setting
	 * change that restarts the pane (or omp restarts).
	 */
	hostFailed: boolean;
	/** The notice that cmux or Orca was passed over for a shell without POSIX grammar was shown. */
	shellWarned: boolean;
}

export const newShared = (): Shared => ({
	bridge: null,
	opening: null,
	settings: null,
	selected: null,
	lastCwd: "",
	inflight: new Map(),
	replies: new Map(),
	nextReply: 1,
	unsubTheme: null,
	ctx: null,
	saveTimer: null,
	connectTimer: null,
	generation: 0,
	inline: false,
	frame: null,
	view: null,
	viewSize: null,
	child: null,
	stopping: null,
	keys: null,
	launched: null,
	ownResize: null,
	hostFailed: false,
	shellWarned: false,
});

const SHARED_KEY = Symbol.for("com.mort-sh.filetree.shared");
const globalShared = (): Shared => {
	const g = globalThis as unknown as Record<symbol, Shared | undefined>;
	let s = g[SHARED_KEY];
	if (!s) {
		s = newShared();
		g[SHARED_KEY] = s;
	}
	return s;
};

/** Contain anything a callback throws (sync or async). */
function safe<A extends unknown[]>(fn: (...args: A) => unknown): (...args: A) => void {
	return (...args) => {
		try {
			const r = fn(...args);
			if (r instanceof Promise) r.catch(() => {});
		} catch {}
	};
}

const RESTART_SOURCE = { new: "clear", resume: "resume", fork: "fork" } as const;
const TIP_KEY = "filetree:toggle-tip";

export function createExtension(deps: Deps = defaultDeps(), shared: Shared = globalShared()) {
	// omp's own TUI tracks resizes even when Bun's process.stdout.columns is stale.
	let terminalUi: { size(): { columns: number } } | undefined;
	const columns = () => terminalUi?.size().columns ?? deps.columns();
	const mapOpts = (): MapOptions => ({ win: deps.platform === "win32", unwrap: unwrapHashlineHeaderPath });

	const notify = (text: string, level: Level = "info") => {
		try {
			shared.ctx?.ui.notify(text, level);
		} catch {}
	};

	const settingsOf = async (): Promise<Settings> => {
		shared.settings ??= await loadSettings(deps.settingsFile);
		return shared.settings;
	};

	const send = (msg: OmpMessage) => {
		try {
			shared.bridge?.send(msg);
		} catch {}
	};

	const sendCwd = (cwd: string) => {
		if (cwd && cwd !== shared.lastCwd) {
			shared.lastCwd = cwd;
			send({ t: "cwd", cwd });
		}
	};

	const clearTimers = (ctx: ExtensionContext | null) => {
		for (const key of ["saveTimer", "connectTimer"] as const) {
			if (shared[key] !== null) {
				try {
					ctx?.clearTimer(shared[key] as never);
				} catch {}
				shared[key] = null;
			}
		}
	};

	/** Close the inline view (if open) without telling the pane: it is going away or was told already. */
	const closeView = () => {
		const view = shared.view;
		shared.view = null;
		try {
			view?.close();
		} catch {}
	};

	const dropBridge = async () => {
		const bridge = shared.bridge;
		shared.bridge = null;
		++shared.generation;
		closeView();
		shared.inline = false;
		shared.launched = null;
		shared.ownResize = null;
		shared.frame = null;
		shared.viewSize = null;
		shared.selected = null;
		shared.inflight.clear();
		for (const resolve of shared.replies.values()) resolve("");
		shared.replies.clear();
		if (shared.connectTimer !== null) {
			try {
				shared.ctx?.clearTimer(shared.connectTimer as never);
			} catch {}
			shared.connectTimer = null;
		}
		const child = shared.child;
		shared.child = null;
		if (child) shared.stopping = stopChild(child);
		if (bridge) await bridge.close().catch(() => {});
	};

	/**
	 * A dropped inline pane exits once its socket closes; one that has not after `killGrace` (hung, or ignoring the
	 * socket) is killed with its process group. Never rejects.
	 */
	const stopChild = async (child: InlineChild): Promise<void> => {
		try {
			const gone = await Promise.race([child.exited.then(() => true), Bun.sleep(deps.killGrace).then(() => false)]);
			if (!gone) child.kill();
		} catch {}
	};

	const saveSoon = () => {
		const ctx = shared.ctx;
		if (!ctx) return;
		if (shared.saveTimer !== null) ctx.clearTimer(shared.saveTimer as never);
		shared.saveTimer = ctx.setTimeout(
			safe(async () => {
				shared.saveTimer = null;
				if (shared.settings) await saveSettings(shared.settings, deps.settingsFile);
			}),
			deps.saveDelay,
		);
	};

	const onPane = (generation: number) =>
		safe((m: PaneMessage) => {
			if (generation !== shared.generation) return;
			switch (m.t) {
				case "selected":
					shared.selected = m.path;
					break;
				case "toast":
					notify(m.text);
					break;
				case "reply": {
					const resolve = shared.replies.get(m.id);
					if (resolve) {
						shared.replies.delete(m.id);
						resolve(m.text);
					} else notify(m.text);
					break;
				}
				case "frame":
					shared.frame = { lines: m.lines, cursor: m.cursor };
					shared.view?.repaint();
					break;
				case "width": {
					// The pane reports the resize the glue gave a Herdr pane as it would the user's: not saved.
					const own = shared.ownResize;
					if (own?.generation === generation) {
						shared.ownResize = null;
						if (Date.now() <= own.until) break;
					}
					// The inline view's size is omp's, not a width the user gave the pane.
					if (!shared.inline && m.of > 0 && m.columns > 0 && shared.settings) {
						const size = clampSize(m.columns / m.of);
						if (Math.abs(size - shared.settings.size) >= 0.005) {
							shared.settings = { ...shared.settings, size };
							saveSoon();
						}
					}
					break;
				}
				case "column": {
					// Upstream saves the column its header button stops on, so later sessions start with it.
					const result = shared.settings && setSetting(shared.settings, "column", m.column);
					if (result?.ok && result.settings.column !== shared.settings?.column) {
						shared.settings = result.settings;
						saveSoon();
					}
					break;
				}
				case "closed":
					void dropBridge();
					break;
			}
		});

	/**
	 * The split-pane host to use (null: none, the inline view), and why a detected one is passed over: cmux and Orca type
	 * POSIX shell text into the login shell they start (`$SHELL`), which is used only when it reads POSIX grammar.
	 */
	const splitHost = (): { host: PaneHost | null; skipped?: string } => {
		const host = detectPaneHost(deps.env, deps.platform);
		if (!isShellHost(host)) return { host };
		if (shared.hostFailed) return { host: null };
		if (host === "herdr") return { host };
		const shell = loginShell(deps.env);
		if (shell.posix) return { host };
		const named = shell.name ? `your shell (${shell.name})` : "your shell ($SHELL is not set)";
		return {
			host: null,
			skipped: `filetree: ${HOST_NAMES[host]} types the sidebar's command into a new shell and ${named} is not a POSIX shell, so the tree shows inside omp.`,
		};
	};

	/**
	 * Whether this open shows the tree inside omp: without a `launch` command and a usable split-pane host, and, decided
	 * per open, in Herdr, cmux or Orca while omp is narrower than a split needs (there it showed inside omp from 40
	 * columns before these hosts were supported). tmux, Zellij and Windows Terminal keep the 110-column refusal.
	 */
	const inlineOpen = (ctx: ExtensionContext, settings: Settings): boolean => {
		if (settings.launch.trim()) return false;
		const host = splitHost().host;
		if (host === null) return true;
		return isShellHost(host) && columns() < MIN_COLUMNS && typeof ctx.ui.custom === "function";
	};

	/** Why the inline view cannot show now (no `ctx.ui.custom`, or under its 40-column floor), or null. */
	const inlineRefusal = (ctx: ExtensionContext): string | null => {
		if (typeof ctx.ui.custom !== "function") return NO_VIEW_TEXT;
		return columns() < INLINE_MIN_COLUMNS ? INLINE_NARROW_TEXT : null;
	};

	/** Tell the inline pane its frame size when it changed. */
	const sendSize = (columns: number, rows: number) => {
		const last = shared.viewSize;
		if (last && last.columns === columns && last.rows === rows) return;
		shared.viewSize = { columns, rows };
		send({ t: "size", columns, rows });
	};

	/** Show the inline view (no-op when shown or when the pane is a split pane). Never awaited: it holds focus. */
	const showView = (ctx: ExtensionContext) => {
		if (!shared.inline || !shared.bridge || shared.view) return;
		const generation = shared.generation;
		let mine: Shared["view"] = null;
		// The view went away without `hideView`: `custom()` settled, or omp unmounted it without settling (another dialog
		// took the composer's place; omp then only calls the rows' `dispose`). The pane stops painting too.
		const settle = () => {
			if (shared.view !== mine || !mine) return;
			shared.view = null;
			if (generation === shared.generation) send({ t: "shown", shown: false });
		};
		try {
			const opened = ctx.ui.custom<void>((ui, theme, _keys, done) => {
				let closed = false;
				mine = {
					close: () => {
						if (closed) return;
						closed = true;
						done(undefined);
					},
					repaint: () => ui.requestRender(),
				};
				shared.view = mine;
				const rowsFor = (screenRows: number) =>
					inlineRows(screenRows, shared.settings?.viewHeight ?? DEFAULT_VIEW_HEIGHT);
				// `maxWidth` caps the frame, never below the inline floor.
				const columnsFor = (width: number) =>
					inlineColumns(
						width,
						Math.max(INLINE_MIN_COLUMNS, widthLimit(shared.settings?.maxWidth ?? "off") ?? INLINE_MAX_COLUMNS),
					);
				const size = ui.size();
				sendSize(columnsFor(size.columns), rowsFor(size.rows));
				send({ t: "shown", shown: true });
				const fullHint = inlineHint(shared.keys?.toggle ?? "ctrl+b");
				return {
					dispose: settle,
					render(width: number): readonly string[] {
						const rows = rowsFor(ui.size().rows);
						if (generation === shared.generation) sendSize(columnsFor(width), rows);
						const hint = width >= fullHint.length + 1 ? fullHint : "Ctrl+B prompt · Ctrl+C close";
						return [...frameRows(shared.frame, rows), theme.fg("muted", ` ${hint}`)];
					},
					handleInput(data: string): void {
						// Handled here, before anything reaches the pane: a hung or dead pane cannot keep the focus.
						if (isHideKey(data, shared.keys?.toggleChord ?? null)) hideView();
						else if (generation === shared.generation) send({ t: "input", data });
					},
				};
			});
			Promise.resolve(opened).then(settle, settle);
		} catch {
			settle();
		}
	};

	/** Hide the inline view; the pane keeps running (and keeps its selection for the next prompt). */
	const hideView = () => {
		if (!shared.view) return;
		closeView();
		send({ t: "shown", shown: false });
	};

	/** `fallback`: the Herdr, cmux or Orca launch that failed; the inline view can take its place. */
	type Launched = { ok: true } | { ok: false; error: string; fallback?: ShellHost };

	/**
	 * Give a new Herdr pane `size` of the tab's pane area (at most `maxWidth`): omp's request carries no size and Herdr
	 * splits in half. Herdr has no auto-sizing (docs/omp19-findings.md), so this runs whatever `autosize` says.
	 */
	const sizeHerdrPane = async (id: string, settings: Settings, cwd: string, generation: number) => {
		const cli = hostCli("herdr", deps.env);
		const layout = await deps.run(herdrLayoutArgv(cli, id), cwd);
		if (layout.exitCode !== 0) return;
		const argv = herdrResizeArgv(cli, layout.stdout, id, settings.size, widthLimit(settings.maxWidth));
		if (!argv) return;
		// Armed first: the pane may see the resize before the command returns. The pane starts within seconds; a later
		// report is the user's.
		if (generation === shared.generation) shared.ownResize = { generation, until: Date.now() + 5_000 };
		await deps.run(argv, cwd);
	};

	/** Open the pane in Herdr, cmux or Orca through omp's launcher, wrapped so the pane closes when the program ends. */
	const launchInShellHost = async (
		ctx: ExtensionContext,
		host: ShellHost,
		settings: Settings,
		command: string[],
		cwd: string,
		focus: boolean,
	): Promise<Launched> => {
		const name = HOST_NAMES[host];
		if (!ctx.ui.openTerminal) return { ok: false, error: "this omp cannot open a terminal pane", fallback: host };
		const generation = shared.generation;
		const wrapped = closingCommand(host, command, deps.env);
		const request =
			host === "herdr"
				? herdrRequest({ command: wrapped, cwd, focus })
				: host === "cmux"
					? cmuxRequest({ command: wrapped, cwd, focus })
					: orcaRequest({ command: wrapped, cwd });
		try {
			const result = await ctx.ui.openTerminal(request);
			// Dropped while omp opened it (closed, restarted, shut down): the pane cannot connect and closes itself.
			if (generation !== shared.generation) return { ok: true };
			shared.launched = { host, id: result?.id ?? null };
			if (result?.warning) notify(`filetree: ${result.warning}`, "warning");
			if (host === "herdr" && result?.id) await sizeHerdrPane(result.id, settings, cwd, generation);
			return { ok: true };
		} catch (e) {
			const why = e instanceof Error ? e.message : String(e);
			return { ok: false, error: `${name} could not open a pane (${why})`, fallback: host };
		}
	};

	/** Start the pane process next to omp. `bridge` is already listening. */
	const launch = async (
		ctx: ExtensionContext,
		settings: Settings,
		bridge: Bridge,
		focus: boolean,
	): Promise<Launched> => {
		const bun = deps.bun();
		if (!bun) return { ok: false, error: NO_BUN_TEXT };
		const command = paneCommand({ bun, mainTs: deps.mainTs, address: bridge.address, token: bridge.token });
		const cwd = path.resolve(ctx.cwd);
		if (shared.inline) {
			const started = await deps.spawnInline([...command, "--inline"], cwd);
			if (!started.ok) return started;
			shared.child = started.child;
			return { ok: true };
		}
		if (settings.launch.trim()) {
			const argv = customArgv(settings.launch, command, cwd);
			if (!argv) return { ok: false, error: "the launch command is empty" };
			return deps.spawn(argv, cwd);
		}
		const host = splitHost().host;
		if (isShellHost(host)) return launchInShellHost(ctx, host, settings, command, cwd, focus);
		if (host === "wt") {
			const wtPath = wtExePath(deps.env);
			if (!wtPath) return { ok: false, error: "LOCALAPPDATA is not set, cannot find wt.exe" };
			return deps.spawn(wtArgv({ wtPath, size: settings.size, title: "File Tree", cwd, command, focus }), cwd);
		}
		if (host === "tmux" || host === "zellij") {
			if (!ctx.ui.openTerminal) return { ok: false, error: "this omp cannot open a terminal pane" };
			// tmux on Windows may have no `/bin/sh`.
			const direct = deps.platform === "win32" ? command : startIn(cwd, command);
			const request =
				host === "tmux" ? tmuxRequest({ command: direct, cwd, focus }) : zellijRequest({ command, cwd, focus });
			try {
				const result = await ctx.ui.openTerminal(request);
				// With autosize on the pane sizes itself from the start (and tells its own resizes from the user's).
				if (host === "tmux" && result?.id && settings.autosize !== "on") {
					const columns = deps.columns();
					if (columns > 0) await deps.spawn(tmuxResizeArgv(result.id, columns, settings.size), cwd);
				}
				return { ok: true };
			} catch (e) {
				return { ok: false, error: e instanceof Error ? e.message : String(e) };
			}
		}
		return { ok: false, error: NO_VIEW_TEXT };
	};

	/** Why the tree cannot open here now (no host at all, or a terminal too narrow), or null. */
	const refusal = (ctx: ExtensionContext, settings: Settings): string | null => {
		if (inlineOpen(ctx, settings)) return inlineRefusal(ctx);
		return columns() < MIN_COLUMNS ? NARROW_TEXT : null;
	};

	/** `hello.autosize`: `size` with the column limits that are set. */
	const autosizeOf = (settings: Settings) => {
		const min = widthLimit(settings.minWidth);
		const max = widthLimit(settings.maxWidth);
		return { size: settings.size, ...(min ? { min } : {}), ...(max ? { max } : {}) };
	};

	/**
	 * Start the pane. `show`: the caller shows the inline view once it opened (a user's open, not a restart of a hidden
	 * view), so a fallback to it shows it too. `inline`: this open shows the tree inside omp whatever the host.
	 */
	const startPane = async (
		ctx: ExtensionContext,
		focus: boolean,
		show: boolean,
		inline = false,
	): Promise<string | null> => {
		const settings = await settingsOf();
		const generation = ++shared.generation;
		const sessionId = ctx.sessionManager.getSessionId();
		let bridge: Bridge;
		try {
			bridge = await deps.startBridge(
				{
					onMessage: onPane(generation),
					onDisconnect: safe(() => {
						if (generation === shared.generation) void dropBridge();
					}),
					onConnect: safe(() => {
						if (generation !== shared.generation) return;
						if (shared.connectTimer !== null) {
							shared.ctx?.clearTimer(shared.connectTimer as never);
							shared.connectTimer = null;
						}
					}),
				},
				{ sessionId },
			);
		} catch (e) {
			return `filetree could not open its socket: ${e instanceof Error ? e.message : String(e)}`;
		}
		shared.bridge = bridge;
		shared.inline = inline || inlineOpen(ctx, settings);
		shared.lastCwd = ctx.cwd;
		const skipped = settings.launch.trim() ? undefined : splitHost().skipped;
		if (skipped && !shared.shellWarned) {
			shared.shellWarned = true;
			notify(skipped, "warning");
		}
		// Auto-sizing only where this glue itself splits the pane off with tmux or Zellij: the new pane then gets its own
		// `TMUX_PANE` / `ZELLIJ_PANE_ID`. A custom `launch` (another terminal, another pane) would leave it holding omp's.
		// The pane itself finds out whether the multiplexer can resize it (Zellij 0.44.0 or newer) and stays quiet if not.
		const host = detectPaneHost(deps.env, deps.platform);
		const fits =
			settings.autosize === "on" &&
			!settings.launch.trim() &&
			(host === "tmux" || host === "zellij") &&
			Boolean(ctx.ui.openTerminal);
		bridge.send({
			t: "hello",
			options: toOptions(settings, ctx.ui.theme.symbols.preset === "nerd"),
			cwd: ctx.cwd,
			sessionId,
			light: !ctx.ui.theme.dark,
			columns: deps.columns(),
			...(fits ? { autosize: autosizeOf(settings) } : {}),
			// The z list's visits, beside the settings file.
			stateFile: path.join(path.dirname(deps.settingsFile), "sidebar-extension-state.json"),
		});
		const launched = await launch(ctx, settings, bridge, focus);
		if (!launched.ok) {
			if (generation !== shared.generation) return launched.error;
			await dropBridge();
			// A Herdr, cmux or Orca pane that could not be opened: this open shows the tree inline, on a bridge of its own
			// (a pane the host made anyway would hold the failed launch's address and token). The next open tries again.
			if (!launched.fallback || inlineRefusal(ctx)) return launched.error;
			const name = HOST_NAMES[launched.fallback];
			notify(
				`filetree: ${launched.error}; the tree shows inside omp until you close it, and the next open tries ${name} again.`,
				"warning",
			);
			return startPane(ctx, focus, show, true);
		}
		shared.connectTimer = ctx.setTimeout(
			safe(() => {
				shared.connectTimer = null;
				if (generation !== shared.generation || !shared.bridge || shared.bridge.connected) return;
				const pane = shared.launched;
				void dropBridge();
				const retry = "filetree: the pane did not start. Run /filetree to try again.";
				if (!pane) return notify(retry, "warning");
				// A Herdr, cmux or Orca pane that never connected: close it (it is the one just created), and show the
				// tree inside omp from now on, opened the way an inline open is (shown when it was shown).
				const close = pane.id ? closePaneArgv(pane.host, pane.id, deps.env) : null;
				if (close) void deps.spawn(close, path.resolve(ctx.cwd));
				if (inlineRefusal(ctx)) return notify(retry, "warning");
				const name = HOST_NAMES[pane.host];
				shared.hostFailed = true;
				notify(
					`filetree: the ${name} pane did not start, so the tree shows inside omp from now on; change a setting with /sidebar, or restart omp, to try ${name} again.`,
					"warning",
				);
				void openPane(ctx, false, show).then(err => {
					if (err) notify(err, "warning");
					else if (show) showView(ctx);
				});
			}),
			deps.connectTimeout,
		);
		return null;
	};

	/**
	 * Open the pane (no-op when one is running). Concurrent callers share one in-flight open.
	 * Resolves to an error text, or null on success.
	 */
	const openPane = (ctx: ExtensionContext, focus: boolean, show = true): Promise<string | null> => {
		if (shared.bridge) return Promise.resolve(null);
		shared.opening ??= startPane(ctx, focus, show).finally(() => {
			shared.opening = null;
		});
		return shared.opening;
	};

	const restartPane = async (ctx: ExtensionContext) => {
		if (!shared.bridge) return;
		const shown = shared.view !== null;
		const pane = shared.launched;
		await dropBridge();
		// A Herdr or Orca pane closes itself once its program sees the socket close, which may be after the next split:
		// that split would then land between omp and it (and Herdr would not shrink it). Close it by its id first.
		const close = pane?.id ? closePaneArgv(pane.host, pane.id, deps.env) : null;
		if (close) await deps.run(close, path.resolve(ctx.cwd));
		const err = await openPane(ctx, false, shown);
		if (err) notify(err, "warning");
		else if (shown) showView(ctx);
	};

	const filetreeCommand = async (args: string, ctx: ExtensionCommandContext) => {
		shared.ctx = ctx;
		const settings = await settingsOf();
		const refused = refusal(ctx, settings);
		if (refused) return notify(refused, "warning");
		const fresh = !shared.bridge && !shared.opening;
		const err = await openPane(ctx, true);
		if (err) return notify(err, "error");
		const bridge = shared.bridge as Bridge | null;
		if (!bridge) return;
		if (shared.inline) showView(ctx);
		else if (!fresh) send({ t: "focus" });
		const id = shared.nextReply++;
		const { promise: text, resolve } = Promise.withResolvers<string>();
		shared.replies.set(id, resolve);
		send({ t: "command", args: args.trim(), columns: deps.columns(), id });
		const reply = await text;
		// An empty reply means the pane went away before answering.
		if (reply) notify(reply);
	};

	const settingValues = (key: string): string[] =>
		key in ENUM_VALUES ? [...(ENUM_VALUES[key as keyof typeof ENUM_VALUES] as readonly string[])] : [];

	/** Ask for the value of `key` (a list for enumerated keys, else a text input); undefined when dismissed. */
	const askValue = async (key: string, ctx: ExtensionCommandContext): Promise<string | undefined> => {
		const settings = await settingsOf();
		const options = settingValues(key);
		const title = `${key}: ${SETTING_HELP[key as keyof Settings]}`;
		return options.length > 0
			? ctx.ui.select(title, options)
			: ctx.ui.input(title, String(settings[key as keyof Settings]));
	};

	/** Why a shortcut on `id` would not work as asked: an error (refused) or a warning (saved anyway). */
	const shortcutCheck = (id: string): { error: string } | { warning: string } | null => {
		const conflictOf = shared.keys?.conflictOf;
		if (id === "off" || !conflictOf) return null;
		let conflict: ShortcutConflict | undefined;
		try {
			conflict = conflictOf(id);
		} catch {
			return null;
		}
		if (!conflict) return null;
		const label = chordLabel(id);
		if (conflict.kind === "reserved") return { error: `${label} is reserved by omp; pick another key.` };
		if (conflict.kind === "keybinding")
			return { warning: `${label} is also bound to ${conflict.keybindings.join(", ")} in omp.` };
		return { warning: `${label} is also a shortcut of ${conflict.extensionPath}; only one of them runs.` };
	};

	/**
	 * Validate and save one setting. On success, `text` says what was saved (and that a shortcut takes effect at the next
	 * start) and `restart` whether a running pane must restart to apply it (a setting the pane reads).
	 */
	const saveSetting = async (
		key: string,
		value: string,
	): Promise<{ ok: true; text: string; level: Level; restart: boolean } | { ok: false; error: string }> => {
		// The dialog may have been open a while: apply the answer to the settings as they are now (a `column` or `width`
		// message from the pane may have changed them meanwhile).
		const result = setSetting(await settingsOf(), key, value);
		if (!result.ok) return result;
		const k = key as keyof Settings;
		const shortcut = SHORTCUT_KEYS.includes(k);
		const check = shortcut ? shortcutCheck(String(result.settings[k])) : null;
		if (check && "error" in check) return { ok: false, error: check.error };
		shared.settings = result.settings;
		await saveSettings(result.settings, deps.settingsFile);
		const saved = `filetree ${key} = ${JSON.stringify(result.settings[k])}`;
		if (!shortcut) return { ok: true, text: saved, level: "info", restart: !GLUE_KEYS.includes(k) };
		return {
			ok: true,
			text: `${saved}; it applies at the next omp start.${check ? ` ${check.warning}` : ""}`,
			level: check ? "warning" : "info",
			restart: false,
		};
	};

	/** Save one setting and say what was saved, or why not. Resolves whether a running pane must restart to apply it. */
	const applySetting = async (key: string, value: string): Promise<boolean> => {
		const saved = await saveSetting(key, value);
		if (!saved.ok) {
			notify(saved.error, "error");
			return false;
		}
		notify(saved.text, saved.level);
		return saved.restart;
	};

	/** How the settings panel edits each setting; the on/off settings flip. */
	const panelKind = (key: SettingKey): PanelSetting["kind"] => {
		if (SHORTCUT_KEYS.includes(key)) return "key";
		if (key === "open" || key === "edit" || key === "launch") return "text";
		if (key in ENUM_VALUES) return settingValues(key).join(" ") === "on off" ? "toggle" : "choice";
		return "number";
	};

	/** A setting as the panel shows it: an on/off setting as a toggle's true or false. */
	const panelValue = (key: SettingKey, value: Settings[SettingKey]): PanelSetting["value"] =>
		panelKind(key) === "toggle" ? value === "on" : value;

	/**
	 * The settings for the settings panel. `set` and `reset` save through the same path as `/sidebar <key> <value>`
	 * (a refused value is an error the panel shows); `restart()` says whether a setting the pane reads changed.
	 */
	const settingsModel = (): SettingsModel & { restart(): boolean } => {
		let restart = false;
		const save = async (key: string, value: string): Promise<string> => {
			const saved = await saveSetting(key, value);
			if (!saved.ok) throw new Error(saved.error);
			if (saved.restart) restart = true;
			return saved.text;
		};
		return {
			title: "Sidebar settings",
			file: shownPath(deps.settingsFile),
			// Read again after every change; the pane may also have changed `column` meanwhile.
			settings: () => {
				const settings = shared.settings ?? DEFAULT_SETTINGS;
				return SETTING_KEYS.map(key => ({
					key,
					kind: panelKind(key),
					value: panelValue(key, settings[key]),
					fallback: panelValue(key, DEFAULT_SETTINGS[key]),
					...(panelKind(key) === "choice" ? { choices: settingValues(key) } : {}),
					summary: SETTING_HELP[key],
					...(SHORTCUT_KEYS.includes(key) ? { restart: true } : {}),
				}));
			},
			set: (key, value) => save(key, typeof value === "boolean" ? (value ? "on" : "off") : String(value)),
			reset: key => save(key, String(DEFAULT_SETTINGS[key as SettingKey])),
			restart: () => restart,
		};
	};

	/**
	 * Where omp cannot show the settings panel: a menu of every key with its value, asking for a value and returning to
	 * the list until dismissed. Resolves whether a setting a running pane reads changed.
	 */
	const settingsMenu = async (ctx: ExtensionCommandContext): Promise<boolean> => {
		let restart = false;
		for (;;) {
			const settings = await settingsOf();
			const picked = await ctx.ui.select(
				"sidebar settings",
				SETTING_KEYS.map(k => `${k}: ${JSON.stringify(settings[k])}`),
			);
			const key = picked?.split(":")[0];
			if (!key) return restart;
			const value = await askValue(key, ctx);
			if (value !== undefined && (await applySetting(key, value))) restart = true;
		}
	};

	/**
	 * `/sidebar` (and its old name `/filetree-config`): no arguments opens the settings panel, where every change is
	 * saved at once (a running pane restarts once, when the panel closes, if a setting it reads changed), or where omp
	 * cannot show the panel the menu, which restarts it the same way when it closes; `<key> [value]` sets one; `toggle`
	 * does what the toggle key does.
	 */
	const settingsCommand = async (args: string, ctx: ExtensionCommandContext, toggle: () => Promise<void>) => {
		shared.ctx = ctx;
		const trimmed = args.trim();
		if (trimmed === "toggle") return toggle();
		let restart = false;
		if (!trimmed) {
			await settingsOf();
			const model = settingsModel();
			restart = (await openSettingsPanel(ctx, model)) ? model.restart() : await settingsMenu(ctx);
		} else {
			const space = trimmed.search(/\s/);
			const key = space < 0 ? trimmed : trimmed.slice(0, space);
			if (!(SETTING_KEYS as string[]).includes(key))
				return notify(`Unknown setting "${key}". Keys: ${SETTING_KEYS.join(", ")}`, "error");
			const value = space < 0 ? await askValue(key, ctx) : trimmed.slice(space + 1).trim();
			if (value !== undefined) restart = await applySetting(key, value);
		}
		if (restart) {
			// A setting change gives a Herdr, cmux or Orca pane that never connected another try.
			shared.hostFailed = false;
			await restartPane(ctx);
		}
	};

	/** Tab completion of `/sidebar` and `/filetree-config`: `toggle`, the keys, then a key's values. */
	const completions = (prefix: string) => {
		const [first = "", ...rest] = prefix.split(/\s+/);
		if (rest.length === 0) {
			const words = ["toggle", ...SETTING_KEYS].filter(k => k.startsWith(first));
			return words.length ? words.map(k => ({ label: k, value: k })) : null;
		}
		const typed = rest.join(" ");
		const values = settingValues(first).filter(v => v.startsWith(typed));
		return values.length ? values.map(v => ({ label: v, value: `${first} ${v}` })) : null;
	};

	return async function sidebarExtension(pi: ExtensionAPI): Promise<void> {
		// Shortcuts are registered now, while omp loads the extension, so they come from the settings as saved now.
		// The first load in this process decides them: a subagent session loading the extension later (same process)
		// must not change the hide key or hint of the shortcuts the main session registered.
		if (!shared.keys) {
			const atLoad = await loadSettings(deps.settingsFile);
			const toggleKey = atLoad.toggleKey;
			const parsed = toggleKey === "off" ? null : parseChord(toggleKey);
			shared.keys ??= {
				toggle: toggleKey,
				focus: atLoad.focusKey === toggleKey ? "off" : atLoad.focusKey,
				toggleChord: parsed && "chord" in parsed ? parsed.chord : null,
				conflictOf: typeof pi.getShortcutConflict === "function" ? id => pi.getShortcutConflict(id as KeyId) : null,
			};
		}
		const bound = shared.keys;
		const isMain = (ctx: ExtensionContext) => ctx.agent?.kind !== "sub";
		const active = (ctx: ExtensionContext) => ctx.mode === "tui";
		const label = bound.toggle === "off" ? "" : chordLabel(bound.toggle);
		const tip = `${label}  Toggle sidebar`;
		const showToggleTip = (ctx: ExtensionContext) => {
			if (!label) return;
			ctx.ui.setWidget(
				TIP_KEY,
				ui => {
					terminalUi = ui;
					return {
						render(width) {
							const text = width >= tip.length ? tip : label;
							if (width < text.length) return [];
							return [" ".repeat(Math.max(0, width - text.length - 1)) + ctx.ui.theme.fg("muted", text)];
						},
					};
				},
				{ placement: "belowEditor" },
			);
		};

		/** The toggle key's action: show the inline view, or close a split pane, or start the sidebar. */
		const toggle = async (ctx: ExtensionContext) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			const settings = await settingsOf();
			if (shared.opening) await shared.opening;
			if (shared.bridge) return shared.inline ? showView(ctx) : dropBridge();
			const refused = refusal(ctx, settings);
			if (refused) return notify(refused, "warning");
			const err = await openPane(ctx, false);
			if (err) notify(err, "warning");
			else showView(ctx);
		};

		/** The focus key's action: open the sidebar with focus (a split pane takes it; the inline view shows). */
		const focusSidebar = async (ctx: ExtensionContext) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			const settings = await settingsOf();
			if (shared.opening) await shared.opening;
			if (!shared.bridge) {
				const refused = refusal(ctx, settings);
				if (refused) return notify(refused, "warning");
				const err = await openPane(ctx, true);
				if (err) return notify(err, "warning");
			} else if (!shared.inline) send({ t: "focus" });
			showView(ctx);
		};

		if (bound.toggle !== "off")
			pi.registerShortcut(bound.toggle as KeyId, {
				description: "Toggle the file tree sidebar",
				handler: toggle,
			});
		if (bound.focus !== "off")
			pi.registerShortcut(bound.focus as KeyId, {
				description: "Open the file tree sidebar with focus",
				handler: focusSidebar,
			});

		pi.on("session_start", async (_event, ctx) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			// The sidebar never opens by itself: loading the settings here only drops a removed `start` key from the file.
			await settingsOf();
			showToggleTip(ctx);
			shared.unsubTheme?.();
			shared.unsubTheme = deps.onThemeChange(
				safe(() => {
					const c = shared.ctx;
					if (c && shared.bridge) send({ t: "light", light: !c.ui.theme.dark });
				}),
			);
		});

		pi.on("tool_call", (event, ctx) => {
			if (!shared.bridge) return;
			try {
				const calls = mapToolCall(event, ctx.cwd, mapOpts());
				if (calls.length === 0) return;
				shared.inflight.set(event.toolCallId, calls);
				if (isMain(ctx)) sendCwd(ctx.cwd);
				for (const call of calls) send({ t: "toolStart", call, cwd: ctx.cwd });
			} catch {}
		});

		pi.on("tool_result", (event, ctx) => {
			if (!shared.bridge) return;
			try {
				const started = shared.inflight.get(event.toolCallId) ?? [];
				shared.inflight.delete(event.toolCallId);
				for (const m of mapToolResult(event, ctx.cwd, started, mapOpts())) {
					if (m.call) send({ t: "toolStart", call: m.call, cwd: ctx.cwd });
					send({ t: "toolEnd", id: m.id, result: m.result, cwd: ctx.cwd });
				}
			} catch {}
		});

		// A denied, blocked or throwing call produces no `tool_result`, only `tool_execution_end`
		// (pi-agent-core agent-loop.ts emitToolResult). Whatever is still in flight then failed.
		pi.on("tool_execution_end", event => {
			if (!shared.bridge) return;
			const calls = shared.inflight.get(event.toolCallId);
			if (!calls) return;
			shared.inflight.delete(event.toolCallId);
			for (const call of calls) send({ t: "toolFailed", id: call.id });
		});

		pi.on("before_agent_start", async (event, ctx) => {
			if (!active(ctx) || !isMain(ctx) || event.reason !== "prompt" || !shared.bridge) return;
			shared.ctx = ctx;
			send({ t: "prompt", text: event.prompt, cwd: ctx.cwd });
			const file = shared.selected;
			if (!file || !(await deps.exists(file))) return;
			return { message: { customType: SELECTION_TYPE, content: selectionSentence(file), display: false } };
		});

		pi.on("session_switch", (event, ctx) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			showToggleTip(ctx);
			send({ t: "restart", source: RESTART_SOURCE[event.reason], cwd: ctx.cwd });
		});
		pi.on("session_clear", (_event, ctx) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			send({ t: "restart", source: "clear", cwd: ctx.cwd });
		});
		pi.on("session_branch", (_event, ctx) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			send({ t: "restart", source: "fork", cwd: ctx.cwd });
		});

		pi.on("session_shutdown", async (_event, ctx) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.unsubTheme?.();
			shared.unsubTheme = null;
			const pendingSave = shared.saveTimer !== null;
			clearTimers(ctx);
			if (pendingSave && shared.settings) await saveSettings(shared.settings, deps.settingsFile).catch(() => {});
			await dropBridge();
			// A hung inline pane is killed before omp exits (`killGrace` stays under the shutdown handler budget).
			await shared.stopping;
			shared.ctx = null;
		});

		pi.registerCommand("filetree", {
			description: "Show the file tree; args: [path] (no path = cwd)",
			handler: async (args, ctx) => {
				if (!active(ctx)) return;
				await filetreeCommand(args, ctx);
			},
		});

		for (const [name, description] of [
			["sidebar", "Sidebar settings; args: [key] [value] | toggle (no args: a settings menu)"],
			["filetree-config", "Sidebar settings (old name of /sidebar); args: [key] [value] | toggle"],
		] as const)
			pi.registerCommand(name, {
				description,
				getArgumentCompletions: completions,
				handler: async (args, ctx) => {
					if (!active(ctx)) return;
					await settingsCommand(args, ctx, () => toggle(ctx));
				},
			});
	};
}

export default createExtension();
