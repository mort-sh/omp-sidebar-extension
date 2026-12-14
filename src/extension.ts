/**
 * File Tree Sidebar: omp 19 extensions cannot draw a sidebar, so the file tree runs as a separate pane program
 * (`src/pane/main.ts`) in a terminal split pane (Windows Terminal, tmux, Zellij or a user `launch` command). Where none
 * of those exists the same program runs headless (`--inline`) and sends its finished frames, which this module draws
 * in an omp view (`ctx.ui.custom`) that Ctrl+B shows and hides. This module launches it, feeds it omp's tool activity
 * over a local socket (`bridge.ts`) and relays its answers.
 *
 * One bridge + pane per omp process, owned by the main agent's session. Subagent sessions (same process) load this
 * extension too; they only forward their tool events. All state therefore lives in one object on `globalThis`.
 * Subagent sessions report `ctx.mode === "print"` (the executor initialises their runner without a mode), so tool
 * events are forwarded whenever a bridge exists, whatever the mode. Every callback that can run outside a dispatched handler is wrapped so a throw never reaches omp.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	onThemeChange,
	unwrapHashlineHeaderPath,
} from "@oh-my-pi/pi-coding-agent";
import { type Bridge, startBridge } from "./bridge";
import { MIN_COLUMNS, NARROW_TEXT } from "./constants";
import type { ToolCall } from "./controller";
import {
	frameRows,
	INLINE_HINT,
	INLINE_MIN_COLUMNS,
	INLINE_NARROW_TEXT,
	inlineColumns,
	inlineRows,
	isToggleKey,
} from "./inline";
import {
	customArgv,
	detectPaneHost,
	type Env,
	findBun,
	paneCommand,
	tmuxRequest,
	tmuxResizeArgv,
	wtArgv,
	wtExePath,
	zellijRequest,
} from "./launch";
import type { OmpMessage, PaneMessage } from "./protocol";
import {
	clampSize,
	defaultSettingsPath,
	ENUM_VALUES,
	loadSettings,
	SETTING_HELP,
	SETTING_KEYS,
	type Settings,
	saveSettings,
	setSetting,
	toOptions,
} from "./settings";
import { type MapOptions, mapToolCall, mapToolResult } from "./tool-map";

export const NO_VIEW_TEXT = "filetree needs a split pane (Windows Terminal, tmux or Zellij) or omp's interactive view.";
export const NO_BUN_TEXT = "filetree needs bun on PATH to run its pane; it was not found.";
export const SELECTION_TYPE = "com.mort-sh.filetree.selection";

/** Byte-identical to upstream's sentence. */
export const selectionSentence = (file: string): string =>
	`The user has this file selected in the file tree; "this" or "it" in the prompt likely refers to it: ${file}`;

type Level = "info" | "warning" | "error";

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
	exists(file: string): Promise<boolean>;
	onThemeChange(listener: () => void): () => void;
	/** Milliseconds a launched pane may take to connect. */
	connectTimeout: number;
	/** Debounce for saving the remembered pane width. */
	saveDelay: number;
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
});

interface Shared {
	bridge: Bridge | null;
	/** The open that is in flight (the bridge is assigned only after it starts listening). */
	opening: Promise<string | null> | null;
	settings: Settings | null;
	selected: string | null;
	lastCwd: string;
	inflight: Map<string, ToolCall[]>;
	replies: Map<number, (text: string) => void>;
	nextReply: number;
	bunWarned: boolean;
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
}

const newShared = (): Shared => ({
	bridge: null,
	opening: null,
	settings: null,
	selected: null,
	lastCwd: "",
	inflight: new Map(),
	replies: new Map(),
	nextReply: 1,
	bunWarned: false,
	unsubTheme: null,
	ctx: null,
	saveTimer: null,
	connectTimer: null,
	generation: 0,
	inline: false,
	frame: null,
	view: null,
	viewSize: null,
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
const TOGGLE_TIP = "Ctrl+B  Toggle sidebar";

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
		if (bridge) await bridge.close().catch(() => {});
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
				case "width":
					// The inline view's size is omp's, not a width the user gave the pane.
					if (!shared.inline && m.of > 0 && m.columns > 0 && shared.settings) {
						const size = clampSize(m.columns / m.of);
						if (Math.abs(size - shared.settings.size) >= 0.005) {
							shared.settings = { ...shared.settings, size };
							saveSoon();
						}
					}
					break;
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

	/** No `launch` command and no split-pane host: the pane runs headless and omp draws it. */
	const inlineMode = (settings: Settings) =>
		!settings.launch.trim() && detectPaneHost(deps.env, deps.platform) === null;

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
		// The view went away without `hideView` (omp dropped it): the pane stops painting too.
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
				const size = ui.size();
				sendSize(inlineColumns(size.columns), inlineRows(size.rows));
				send({ t: "shown", shown: true });
				return {
					render(width: number): readonly string[] {
						const rows = inlineRows(ui.size().rows);
						if (generation === shared.generation) sendSize(inlineColumns(width), rows);
						const hint = width >= INLINE_HINT.length + 1 ? INLINE_HINT : "Ctrl+B prompt · Ctrl+C close";
						return [...frameRows(shared.frame, rows), theme.fg("muted", ` ${hint}`)];
					},
					handleInput(data: string): void {
						// Handled here, before anything reaches the pane: a hung or dead pane cannot keep the focus.
						if (isToggleKey(data)) hideView();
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

	type Launched = { ok: true } | { ok: false; error: string };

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
		if (shared.inline) return deps.spawn([...command, "--inline"], cwd);
		if (settings.launch.trim()) {
			const argv = customArgv(settings.launch, command, cwd);
			if (!argv) return { ok: false, error: "the launch command is empty" };
			return deps.spawn(argv, cwd);
		}
		const host = detectPaneHost(deps.env, deps.platform);
		if (host === "wt") {
			const wtPath = wtExePath(deps.env);
			if (!wtPath) return { ok: false, error: "LOCALAPPDATA is not set, cannot find wt.exe" };
			return deps.spawn(wtArgv({ wtPath, size: settings.size, title: "File Tree", cwd, command, focus }), cwd);
		}
		if (host === "tmux" || host === "zellij") {
			if (!ctx.ui.openTerminal) return { ok: false, error: "this omp cannot open a terminal pane" };
			const request =
				host === "tmux" ? tmuxRequest({ command, cwd, focus }) : zellijRequest({ command, cwd, focus });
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
		if (!inlineMode(settings)) return columns() < MIN_COLUMNS ? NARROW_TEXT : null;
		if (typeof ctx.ui.custom !== "function") return NO_VIEW_TEXT;
		return columns() < INLINE_MIN_COLUMNS ? INLINE_NARROW_TEXT : null;
	};

	const startPane = async (ctx: ExtensionContext, focus: boolean): Promise<string | null> => {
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
		shared.inline = inlineMode(settings);
		shared.lastCwd = ctx.cwd;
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
			...(fits ? { autosize: { size: settings.size } } : {}),
			// The z list's visits, beside the settings file.
			stateFile: path.join(path.dirname(deps.settingsFile), "sidebar-extension-state.json"),
		});
		const launched = await launch(ctx, settings, bridge, focus);
		if (!launched.ok) {
			if (generation === shared.generation) await dropBridge();
			return launched.error;
		}
		shared.connectTimer = ctx.setTimeout(
			safe(() => {
				shared.connectTimer = null;
				if (generation === shared.generation && shared.bridge && !shared.bridge.connected) {
					void dropBridge();
					notify("filetree: the pane did not start. Run /filetree to try again.", "warning");
				}
			}),
			deps.connectTimeout,
		);
		return null;
	};

	/**
	 * Open the pane (no-op when one is running). Concurrent callers share one in-flight open.
	 * Resolves to an error text, or null on success.
	 */
	const openPane = (ctx: ExtensionContext, focus: boolean): Promise<string | null> => {
		if (shared.bridge) return Promise.resolve(null);
		shared.opening ??= startPane(ctx, focus).finally(() => {
			shared.opening = null;
		});
		return shared.opening;
	};

	const restartPane = async (ctx: ExtensionContext) => {
		if (!shared.bridge) return;
		const shown = shared.view !== null;
		await dropBridge();
		const err = await openPane(ctx, false);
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

	const configCommand = async (args: string, ctx: ExtensionCommandContext) => {
		shared.ctx = ctx;
		let settings = await settingsOf();
		const trimmed = args.trim();
		let key: string | undefined;
		let value: string | undefined;
		if (trimmed) {
			const space = trimmed.search(/\s/);
			key = space < 0 ? trimmed : trimmed.slice(0, space);
			value = space < 0 ? undefined : trimmed.slice(space + 1).trim();
		} else {
			key = await ctx.ui.select(
				"filetree setting",
				SETTING_KEYS.map(k => `${k}: ${JSON.stringify(settings[k])}`),
			);
			key = key?.split(":")[0];
		}
		if (!key) return;
		if (!(SETTING_KEYS as string[]).includes(key))
			return notify(`Unknown setting "${key}". Keys: ${SETTING_KEYS.join(", ")}`, "error");
		if (value === undefined) {
			const options = settingValues(key);
			value =
				options.length > 0
					? await ctx.ui.select(`${key}: ${SETTING_HELP[key as keyof Settings]}`, options)
					: await ctx.ui.input(
							`${key}: ${SETTING_HELP[key as keyof Settings]}`,
							String(settings[key as keyof Settings]),
						);
			if (value === undefined) return;
		}
		// The dialog may have been open a while: apply the answer to the settings as they are now (a `column` or `width`
		// message from the pane may have changed them meanwhile).
		const result = setSetting(await settingsOf(), key, value);
		if (!result.ok) return notify(result.error, "error");
		settings = result.settings;
		shared.settings = settings;
		await saveSettings(settings, deps.settingsFile);
		notify(`filetree ${key} = ${JSON.stringify(settings[key as keyof Settings])}`);
		await restartPane(ctx);
	};

	return function sidebarExtension(pi: ExtensionAPI): void {
		const isMain = (ctx: ExtensionContext) => ctx.agent?.kind !== "sub";
		const active = (ctx: ExtensionContext) => ctx.mode === "tui";
		const showToggleTip = (ctx: ExtensionContext) => {
			ctx.ui.setWidget(
				TIP_KEY,
				ui => {
					terminalUi = ui;
					return {
						render(width) {
							const text = width >= TOGGLE_TIP.length ? TOGGLE_TIP : "Ctrl+B";
							if (width < text.length) return [];
							return [" ".repeat(Math.max(0, width - text.length - 1)) + ctx.ui.theme.fg("muted", text)];
						},
					};
				},
				{ placement: "belowEditor" },
			);
		};

		pi.registerShortcut("ctrl+b", {
			description: "Toggle the file tree sidebar",
			handler: async ctx => {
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
			},
		});

		pi.on("session_start", async (_event, ctx) => {
			if (!active(ctx) || !isMain(ctx)) return;
			shared.ctx = ctx;
			const settings = await settingsOf();
			showToggleTip(ctx);
			shared.unsubTheme?.();
			shared.unsubTheme = deps.onThemeChange(
				safe(() => {
					const c = shared.ctx;
					if (c && shared.bridge) send({ t: "light", light: !c.ui.theme.dark });
				}),
			);
			if (settings.start !== "on" || refusal(ctx, settings) || shared.bridge) return;
			const err = await openPane(ctx, false);
			if (err && !(err === NO_BUN_TEXT && shared.bunWarned)) {
				shared.bunWarned ||= err === NO_BUN_TEXT;
				notify(err, "warning");
			}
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
			shared.ctx = null;
		});

		pi.registerCommand("filetree", {
			description: "Show the file tree; args: [path] (no path = cwd)",
			handler: async (args, ctx) => {
				if (!active(ctx)) return;
				await filetreeCommand(args, ctx);
			},
		});

		pi.registerCommand("filetree-config", {
			description: "Configure the file tree sidebar; args: [key] [value]",
			getArgumentCompletions: prefix => {
				const [first = "", ...rest] = prefix.split(/\s+/);
				if (rest.length === 0) {
					const keys = SETTING_KEYS.filter(k => k.startsWith(first));
					return keys.length ? keys.map(k => ({ label: k, value: k })) : null;
				}
				const typed = rest.join(" ");
				const values = settingValues(first).filter(v => v.startsWith(typed));
				return values.length ? values.map(v => ({ label: v, value: `${first} ${v}` })) : null;
			},
			handler: async (args, ctx) => {
				if (!active(ctx)) return;
				await configCommand(args, ctx);
			},
		});
	};
}

export default createExtension();
