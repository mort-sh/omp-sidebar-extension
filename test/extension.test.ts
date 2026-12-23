import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createTerminalLauncher } from "@oh-my-pi/pi-coding-agent/subprocess/terminal-launch";
import { createTestTerminal, type TestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { Bridge, BridgeEvents } from "../src/bridge";
import { NARROW_TEXT } from "../src/constants";
import {
	createExtension,
	type Deps,
	defaultDeps,
	NO_BUN_TEXT,
	newShared,
	type Shared,
	selectionSentence,
} from "../src/extension";
import { INLINE_HINT, INLINE_NARROW_TEXT } from "../src/inline";
import type { OmpMessage, PaneMessage } from "../src/protocol";
import { loadSettings } from "../src/settings";
import {
	CMUX_ENV,
	CMUX_PANE,
	CMUX_SURFACE,
	HERDR_ENV,
	HERDR_LAYOUT,
	ORCA_ENV,
	ORCA_NEW,
	ORCA_OWN,
	recordedCli,
} from "./mux-fixtures";

type Handler = (event: any, ctx: any) => unknown;

interface Rig {
	handlers: Map<string, Handler>;
	commands: Map<string, any>;
	shortcuts: Map<string, { handler(ctx: unknown): Promise<void> }>;
	widgets: Map<string, { placement: string; render(width: number): readonly string[] }>;
	sent: OmpMessage[];
	notes: string[];
	spawned: string[][];
	/** Commands run through `deps.run` (Herdr's layout and resize). */
	ran: string[][];
	/** What `deps.run` answers (default: exit 1, no output). */
	answer?: (argv: string[]) => { exitCode: number | null; stdout: string };
	opened: any[];
	/** What `ctx.ui.openTerminal` does after recording the request (default: resolves `{ id: "%1" }`). */
	launcher?: (req: any) => Promise<any>;
	events: BridgeEvents[];
	closed: number;
	terminalColumns?: number;
	deps: Deps;
	settingsFile: string;
	ctx(kind?: "main" | "sub"): any;
	emit(name: string, event: any, ctx?: any): Promise<any>;
	pane(m: PaneMessage): void;
	selectAnswers: string[];
	inputAnswers: string[];
	/** Views opened with `ctx.ui.custom`, newest last. */
	views: View[];
	/** Terminal size `ui.size()` reports to views. */
	screen: { columns: number; rows: number };
	shared: Shared;
	/** Timers the glue started with `ctx.setTimeout` (they also run for real). */
	timers: { fn: () => void; ms: number }[];
	/** Inline pane processes the glue started (fakes); `killed` counts kills. */
	children: { killed: number; exit(): void }[];
	/** Resolves with the first message of type `t` the glue sent (already sent, or the next one). */
	message(t: OmpMessage["t"]): Promise<OmpMessage>;
}

interface View {
	options: unknown;
	rows: { render(width: number): readonly string[]; handleInput(data: string): void; dispose?(): void };
	closed: boolean;
	repaints: number;
	/** What omp does when another dialog takes the composer's place: drop the view without settling `custom()`. */
	unmount(): void;
}

const dirs: string[] = [];
afterEach(async () => {
	for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

/**
 * A test extension. `open` ("on", the default): the user opens the sidebar with `Ctrl+B` (or the saved `toggleKey`) right
 * after each main `session_start`, which is how most tests start a pane.
 */
async function rig(
	over: Partial<Deps> = {},
	open: "on" | "default" = "on",
	saved: Record<string, unknown> = {},
	conflicts: Record<string, unknown> | null = {},
	shared: Shared = newShared(),
): Promise<Rig> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ft-ext-"));
	dirs.push(dir);
	const r = {
		handlers: new Map<string, Handler>(),
		commands: new Map<string, any>(),
		shortcuts: new Map(),
		widgets: new Map(),
		sent: [] as OmpMessage[],
		notes: [] as string[],
		spawned: [] as string[][],
		ran: [] as string[][],
		opened: [] as any[],
		events: [] as BridgeEvents[],
		closed: 0,
		selectAnswers: [] as string[],
		inputAnswers: [] as string[],
		views: [] as View[],
		screen: { columns: 140, rows: 40 },
		settingsFile: path.join(dir, "sidebar-extension.json"),
		shared,
		timers: [],
		children: [],
	} as unknown as Rig;
	const waiters: { t: string; resolve(m: OmpMessage): void }[] = [];
	const sent = (m: OmpMessage) => {
		r.sent.push(m);
		for (const w of waiters.splice(0)) {
			if (w.t === m.t) w.resolve(m);
			else waiters.push(w);
		}
	};
	r.message = t => {
		const found = r.sent.find(m => m.t === t);
		if (found) return Promise.resolve(found);
		const { promise, resolve } = Promise.withResolvers<OmpMessage>();
		waiters.push({ t, resolve });
		return promise;
	};
	if (Object.keys(saved).length) await fs.writeFile(r.settingsFile, JSON.stringify(saved));
	const deps: Deps = {
		env: { WT_SESSION: "x", LOCALAPPDATA: "C:\\L" },
		platform: "win32",
		columns: () => 140,
		mainTs: "/ext/main.ts",
		settingsFile: r.settingsFile,
		bun: () => "bun",
		async startBridge(events) {
			r.events.push(events);
			await Bun.sleep(5); // the bridge is not assigned until it listens: widens the open race
			const bridge: Bridge = {
				address: "pipe",
				token: "tok",
				ready: true,
				connected: true,
				send: sent,
				close: async () => void r.closed++,
			};
			return bridge;
		},
		spawn: async argv => {
			r.spawned.push(argv);
			return { ok: true };
		},
		run: async argv => {
			r.ran.push(argv);
			return r.answer?.(argv) ?? { exitCode: 1, stdout: "" };
		},
		spawnInline: async argv => {
			r.spawned.push(argv);
			const { promise, resolve } = Promise.withResolvers<void>();
			const child = {
				killed: 0,
				exit: () => resolve(),
			};
			r.children.push(child);
			return {
				ok: true,
				child: {
					pid: 0,
					exited: promise,
					kill() {
						child.killed++;
						resolve();
					},
				},
			};
		},
		exists: async f => f.endsWith("exists.ts"),
		onThemeChange: () => () => {},
		connectTimeout: 60_000,
		saveDelay: 5,
		killGrace: 5,
		...over,
	};
	r.deps = deps;
	await createExtension(
		deps,
		shared,
	)({
		...(conflicts ? { getShortcutConflict: (id: string) => conflicts[id] } : {}),
		on: (name: string, h: Handler) => void r.handlers.set(name, h),
		registerCommand: (name: string, c: unknown) => void r.commands.set(name, c),
		registerShortcut: (key: string, shortcut: { handler(ctx: unknown): Promise<void> }) =>
			void r.shortcuts.set(key, shortcut),
	} as never);
	r.ctx = (kind = "main") => ({
		// Subagent sessions are initialised without a mode, so omp reports "print" (runtime-init.ts:62-67).
		mode: kind === "sub" ? "print" : "tui",
		// No settings panel (it needs omp's TUI): `/sidebar` shows its menu. `panelCtx` turns the panel on.
		hasUI: false,
		cwd: "C:/w",
		agent: { kind },
		sessionManager: { getSessionId: () => "sess" },
		setTimeout: (fn: () => void, ms: number) => {
			r.timers.push({ fn, ms });
			return setTimeout(fn, ms);
		},
		clearTimer: (t: any) => clearTimeout(t),
		ui: {
			notify: (t: string) => void r.notes.push(t),
			theme: { dark: true, symbols: { preset: "nerd" }, fg: (_color: string, text: string) => text },
			setWidget: (
				key: string,
				factory: (ui: { size(): { columns: number } }) => { render(width: number): readonly string[] },
				{ placement }: { placement: string },
			) =>
				void r.widgets.set(key, {
					placement,
					...factory({ size: () => ({ columns: r.terminalColumns ?? deps.columns() }) }),
				}),
			select: async () => r.selectAnswers.shift(),
			input: async () => r.inputAnswers.shift(),
			openTerminal: async (req: unknown) => {
				r.opened.push(req);
				return r.launcher ? r.launcher(req) : { id: "%1" };
			},
			custom: (factory: any, options: unknown) => {
				const { promise, resolve } = Promise.withResolvers<unknown>();
				const view = { options, closed: false, repaints: 0 } as View;
				const ui = { requestRender: () => void view.repaints++, size: () => r.screen, suspend: async () => {} };
				const theme = { fg: (_c: string, t: string) => t };
				// Like omp: settling closes the view, and dropping the view calls the rows' `dispose`.
				view.unmount = () => {
					if (view.closed) return;
					view.closed = true;
					view.rows.dispose?.();
				};
				view.rows = factory(ui, theme, {}, (v: unknown) => {
					view.unmount();
					resolve(v);
				});
				r.views.push(view);
				return promise;
			},
		},
	});
	r.emit = async (name, event, ctx = r.ctx()) => {
		const result = await r.handlers.get(name)?.(event, ctx);
		if (open !== "on" || name !== "session_start" || ctx.agent?.kind === "sub") return result;
		const key = (await loadSettings(r.settingsFile)).toggleKey;
		await r.shortcuts.get(key)?.handler(ctx);
		return result;
	};
	r.pane = m => r.events.at(-1)?.onMessage(m);
	return r;
}

test("by default a session shows the bottom-right tip but opens no pane until Ctrl+B", async () => {
	const r = await rig({ env: { TMUX: "1" }, platform: "linux" }, "default");
	await r.emit("session_start", {});
	expect(r.opened).toHaveLength(0);
	const [tip] = r.widgets.values();
	expect(tip?.placement).toBe("belowEditor");
	expect(tip?.render(40)).toEqual(["                 Ctrl+B  Toggle sidebar"]);
	expect(tip?.render(8)).toEqual([" Ctrl+B"]);

	const shortcut = r.shortcuts.get("ctrl+b")!;
	await shortcut.handler(r.ctx());
	expect(r.opened).toEqual([expect.objectContaining({ multiplexer: "tmux", focus: false })]);
	expect(r.sent[0]).toMatchObject({ t: "hello", options: { start: "on" } });
	await shortcut.handler(r.ctx());
	expect(r.closed).toBe(1);
	r.terminalColumns = 40;
	await shortcut.handler(r.ctx());
	expect(r.opened).toHaveLength(1);
	expect(r.notes).toEqual([NARROW_TEXT]);
	r.terminalColumns = 140;
	await shortcut.handler(r.ctx());
	r.events[0]?.onDisconnect?.();
	expect(r.opened).toHaveLength(2);
	expect(r.closed).toBe(1);
	await r.emit("session_shutdown", {});
});

test("a second Ctrl+B while opening closes the new pane", async () => {
	const r = await rig({}, "default");
	await r.emit("session_start", {});
	const shortcut = r.shortcuts.get("ctrl+b")!;
	await Promise.all([shortcut.handler(r.ctx()), shortcut.handler(r.ctx())]);
	expect(r.spawned).toHaveLength(1);
	expect(r.closed).toBe(1);
});

test("Ctrl+B launches the pane without focus", async () => {
	const r = await rig({}, "default");
	await r.emit("session_start", {});
	expect(r.spawned).toHaveLength(0);
	await toggle(r);
	expect(r.spawned).toHaveLength(1);
	expect(r.spawned[0]?.slice(-3)).toEqual([";", "move-focus", "left"]);
	expect(r.sent[0]).toMatchObject({ t: "hello", cwd: "C:/w", sessionId: "sess", light: false, columns: 140 });
	expect((r.sent[0] as any).options.nerdHint).toBe(true);
});

test("a session start never opens the sidebar and drops a saved start setting", async () => {
	for (const over of [{}, { columns: () => 100 }] as Partial<Deps>[]) {
		const r = await rig(over, "default", { start: "on", glyphs: "plain" });
		await r.emit("session_start", {});
		expect(r.spawned).toHaveLength(0);
		expect(r.opened).toHaveLength(0);
		expect(r.notes).toEqual([]);
		expect(JSON.parse(await fs.readFile(r.settingsFile, "utf8"))).toMatchObject({ glyphs: "plain" });
		expect(JSON.parse(await fs.readFile(r.settingsFile, "utf8"))).not.toHaveProperty("start");
	}
});

test("tool events reach the pane in order, with subagents forwarded and denied calls failed", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.sent.length = 0;
	const sub = r.ctx("sub");
	await r.emit("tool_call", { toolCallId: "a", toolName: "read", input: { path: "src/x.ts:1-5" } });
	await r.emit("tool_call", { toolCallId: "b", toolName: "bash", input: { command: "ls" } }, sub);
	await r.emit("tool_result", {
		toolCallId: "a",
		toolName: "read",
		input: {},
		content: [],
		details: undefined,
		isError: false,
	});
	await r.emit("tool_call", { toolCallId: "d", toolName: "write", input: { path: "n.ts", content: "" } });
	await r.emit("tool_execution_end", { toolCallId: "d", toolName: "write", result: {}, isError: true });
	await r.emit("tool_execution_end", { toolCallId: "a", toolName: "read", result: {}, isError: false });
	expect(
		r.sent.map(m =>
			m.t === "toolStart"
				? `start ${m.call.id}`
				: m.t === "toolEnd"
					? `end ${m.id}`
					: m.t === "toolFailed"
						? `fail ${m.id}`
						: m.t,
		),
	).toEqual(["start a", "start b", "end a", "start d", "fail d"]);
	expect(r.sent[0]).toMatchObject({ call: { kind: "read", path: "C:/w/src/x.ts" }, cwd: "C:/w" });
});

test("a changed cwd is announced before the tool start", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.sent.length = 0;
	const ctx = { ...r.ctx(), cwd: "C:/other" };
	await r.emit("tool_call", { toolCallId: "a", toolName: "glob", input: {} }, ctx);
	expect(r.sent.map(m => m.t)).toEqual(["cwd", "toolStart"]);
});

test("before_agent_start sends the prompt and adds the selection sentence only for an existing file", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.sent.length = 0;
	expect(await r.emit("before_agent_start", { reason: "prompt", prompt: "fix it" })).toBeUndefined();
	expect(r.sent[0]).toEqual({ t: "prompt", text: "fix it", cwd: "C:/w" });
	r.pane({ t: "selected", path: "C:/w/gone.ts" });
	expect(await r.emit("before_agent_start", { reason: "prompt", prompt: "p" })).toBeUndefined();
	r.pane({ t: "selected", path: "C:/w/exists.ts" });
	const out = await r.emit("before_agent_start", { reason: "prompt", prompt: "p" });
	expect(out).toEqual({
		message: {
			customType: "com.mort-sh.filetree.selection",
			content:
				'The user has this file selected in the file tree; "this" or "it" in the prompt likely refers to it: C:/w/exists.ts',
			display: false,
		},
	});
	expect(out.message.content).toBe(selectionSentence("C:/w/exists.ts"));
	expect(await r.emit("before_agent_start", { reason: "revive", prompt: "p" })).toBeUndefined();
});

test("session lifecycle events become restart messages", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.sent.length = 0;
	await r.emit("session_switch", { reason: "new" });
	await r.emit("session_switch", { reason: "resume" });
	await r.emit("session_clear", {});
	await r.emit("session_branch", { reason: "fork" });
	expect(r.sent.map(m => (m.t === "restart" ? m.source : m.t))).toEqual(["clear", "resume", "clear", "fork"]);
});

test("/filetree refuses on terminals too narrow for a split pane", async () => {
	const narrow = await rig({ columns: () => 109 });
	await narrow.commands.get("filetree").handler("", narrow.ctx());
	expect(narrow.notes).toEqual([NARROW_TEXT]);
});

test("/filetree opens the pane with focus, sends the command and shows the reply", async () => {
	const r = await rig();
	const done = r.commands.get("filetree").handler("src", r.ctx());
	const cmd = await r.message("command");
	expect(cmd).toMatchObject({ t: "command", args: "src", columns: 140 });
	expect(r.spawned[0]).not.toContain(";");
	r.pane({ t: "reply", id: (cmd as any).id, text: "File tree on ~/src." });
	await done;
	expect(r.notes).toEqual(["File tree on ~/src."]);
});

test("tmux uses omp's openTerminal; the pane sizes itself unless autosize is off", async () => {
	const r = await rig({ env: { TMUX: "1" }, platform: "linux" });
	await r.emit("session_start", {});
	expect(r.opened[0]).toMatchObject({ multiplexer: "tmux", placement: "pane", focus: false });
	expect(r.opened[0].command.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
	expect(r.opened[0].command).toContain("/ext/main.ts");
	expect(r.spawned).toEqual([]);
	expect(r.sent.find(m => m.t === "hello")).toMatchObject({ autosize: { size: 0.25 } });
	const off = await rig({ env: { TMUX: "1" }, platform: "linux" });
	await fs.writeFile(off.settingsFile, JSON.stringify({ start: "on", autosize: "off", size: 0.3 }));
	await off.emit("session_start", {});
	expect(off.spawned[0]?.slice(0, 3)).toEqual(["tmux", "resize-pane", "-t"]);
	expect(off.sent.find(m => m.t === "hello")).not.toHaveProperty("autosize");
	const windows = await rig({ env: { TMUX: "1" } });
	await windows.emit("session_start", {});
	expect(windows.opened[0].command[0]).toBe("bun");
});

test("Zellij uses omp's openTerminal; the pane it opens sizes itself unless autosize is off", async () => {
	const r = await rig({ env: { ZELLIJ: "0", ZELLIJ_PANE_ID: "0" }, platform: "darwin" });
	await r.emit("session_start", {});
	expect(r.opened[0]).toMatchObject({ multiplexer: "zellij", placement: "pane", direction: "right", focus: false });
	expect(r.spawned).toEqual([]);
	expect(r.sent.find(m => m.t === "hello")).toMatchObject({ autosize: { size: 0.25 } });
	const off = await rig({ env: { ZELLIJ: "0", ZELLIJ_PANE_ID: "0" }, platform: "darwin" });
	await fs.writeFile(off.settingsFile, JSON.stringify({ start: "on", autosize: "off", size: 0.3 }));
	await off.emit("session_start", {});
	expect(off.opened[0]).toMatchObject({ multiplexer: "zellij" });
	expect(off.sent.find(m => m.t === "hello")).not.toHaveProperty("autosize");
});

test("only a pane the glue splits off with tmux or Zellij auto-sizes: not wt, or a custom launch inside either", async () => {
	const hello = (r: Rig) => r.sent.find(m => m.t === "hello");
	const wt = await rig();
	await wt.emit("session_start", {});
	expect(hello(wt)).not.toHaveProperty("autosize");
	for (const env of [
		{ TMUX: "1", TMUX_PANE: "%0" },
		{ ZELLIJ: "0", ZELLIJ_PANE_ID: "0" },
	]) {
		const custom = await rig({ env, platform: "linux" });
		await fs.writeFile(
			custom.settingsFile,
			JSON.stringify({ start: "on", launch: "wezterm cli split-pane -- {command}" }),
		);
		await custom.emit("session_start", {});
		expect(custom.spawned).toHaveLength(1);
		expect(custom.spawned[0]?.[0]).toBe("wezterm");
		expect(custom.opened).toEqual([]);
		expect(hello(custom)).not.toHaveProperty("autosize");
	}
});

test("/filetree-config persists a value and restarts a running pane", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	await r.commands.get("filetree-config").handler("glyphs plain", r.ctx());
	expect((await loadSettings(r.settingsFile)).glyphs).toBe("plain");
	expect(r.closed).toBe(1);
	expect(r.spawned).toHaveLength(2);
	expect(r.sent.filter(m => m.t === "hello")).toHaveLength(2);
	await r.commands.get("filetree-config").handler("glyphs nope", r.ctx());
	expect(r.notes.at(-1)).toContain("glyphs must be one of");
	r.selectAnswers.push("size: 0.25");
	r.inputAnswers.push("0.4");
	await r.commands.get("filetree-config").handler("", r.ctx());
	expect((await loadSettings(r.settingsFile)).size).toBe(0.4);
	const completions = r.commands.get("filetree-config").getArgumentCompletions("gl");
	expect(completions).toEqual([{ label: "glyphs", value: "glyphs" }]);
	expect(
		r.commands
			.get("filetree-config")
			.getArgumentCompletions("glyphs n")
			.map((c: any) => c.value),
	).toEqual(["glyphs nerd"]);
});

test("the pane's width is remembered as a clamped fraction and saved", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.pane({ t: "width", columns: 70, of: 140 });
	r.pane({ t: "width", columns: 30, of: 0 });
	await Bun.sleep(60);
	expect((await loadSettings(r.settingsFile)).size).toBe(0.5);
});

test("the right column the pane stops on is saved as the column setting; an unknown value is ignored", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.pane({ t: "column", column: "size" });
	await Bun.sleep(60);
	expect((await loadSettings(r.settingsFile)).column).toBe("size");
	r.pane({ t: "column", column: "lines" as never });
	await Bun.sleep(60);
	expect((await loadSettings(r.settingsFile)).column).toBe("size");
});

test("toast notifies; closed lets /filetree reopen; shutdown says bye", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.pane({ t: "toast", text: "hi" });
	expect(r.notes).toEqual(["hi"]);
	r.pane({ t: "closed" });
	expect(r.closed).toBe(1);
	const open = r.commands.get("filetree").handler("", r.ctx());
	await r.message("command");
	expect(r.spawned).toHaveLength(2);
	r.pane({ t: "reply", id: 1, text: "ok" });
	await open;
	await r.emit("session_shutdown", {});
	expect(r.closed).toBe(2);
});

test("subagent sessions do not open or close the pane", async () => {
	const r = await rig();
	await r.emit("session_start", {}, r.ctx("sub"));
	expect(r.spawned).toHaveLength(0);
	await r.emit("session_start", {});
	await r.emit("session_shutdown", {}, r.ctx("sub"));
	expect(r.closed).toBe(0);
});

test("a missing bun is reported on each open and the pane stays closed", async () => {
	const r = await rig({ bun: () => null }, "default");
	await r.emit("session_start", {});
	expect(r.notes).toEqual([]);
	await r.commands.get("filetree").handler("", r.ctx());
	await toggle(r);
	expect(r.notes.filter(n => n.includes("bun"))).toHaveLength(2);
	expect(r.spawned).toHaveLength(0);
});

test("a throwing pane callback never escapes", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	const ctx = r.ctx();
	ctx.ui.notify = () => {
		throw new Error("boom");
	};
	await r.emit("session_start", {}, ctx);
	expect(() => r.pane({ t: "toast", text: "x" })).not.toThrow();
});

test("concurrent opens (session_start and an early /filetree) launch one pane", async () => {
	const r = await rig();
	const start = r.emit("session_start", {});
	const command = r.commands.get("filetree").handler("", r.ctx());
	const cmd = await r.message("command");
	r.pane({ t: "reply", id: (cmd as any).id, text: "ok" });
	await Promise.all([start, command]);
	expect(r.spawned).toHaveLength(1);
	expect(r.events).toHaveLength(1);
	expect(r.sent.filter(m => m.t === "hello")).toHaveLength(1);
	// Whichever call opened the pane, the user ends up with focus: either it launched focused (no move-focus tail)
	// or /filetree asked the running pane for focus.
	const launchedFocused = !r.spawned[0]?.includes(";");
	expect(launchedFocused || r.sent.some(m => m.t === "focus")).toBe(true);
});

test("/filetree shows nothing when the pane goes away before it answers", async () => {
	const r = await rig();
	const done = r.commands.get("filetree").handler("", r.ctx());
	await r.message("command");
	r.pane({ t: "closed" });
	await done;
	expect(r.notes).toEqual([]);
});

test("session_clear and session_branch refresh the context used by later callbacks", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	const fresh = r.ctx();
	fresh.ui.notify = (t: string) => void r.notes.push(`fresh:${t}`);
	await r.emit("session_clear", {}, fresh);
	r.pane({ t: "toast", text: "a" });
	const fresher = r.ctx();
	fresher.ui.notify = (t: string) => void r.notes.push(`fresher:${t}`);
	await r.emit("session_branch", { reason: "fork" }, fresher);
	r.pane({ t: "toast", text: "b" });
	expect(r.notes).toEqual(["fresh:a", "fresher:b"]);
});

test("subagent sessions report mode print and still forward their tool events", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	r.sent.length = 0;
	const sub = r.ctx("sub");
	expect(sub.mode).toBe("print");
	await r.emit("tool_call", { toolCallId: "s1", toolName: "read", input: { path: "deep.ts" } }, sub);
	await r.emit(
		"tool_result",
		{ toolCallId: "s1", toolName: "read", input: {}, content: [], details: undefined, isError: false },
		sub,
	);
	expect(r.sent.map(m => m.t)).toEqual(["toolStart", "toolEnd"]);
});

test("/filetree-config applies its answer to the settings as they are after the dialog, keeping a column the pane sent meanwhile", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	const ctx = r.ctx();
	ctx.ui.select = async () => {
		r.pane({ t: "column", column: "files" });
		return "words";
	};
	await r.commands.get("filetree-config").handler("ageStyle", ctx);
	expect(await loadSettings(r.settingsFile)).toMatchObject({ column: "files", ageStyle: "words" });
});

// ---------------------------------------------------------------- inline view (no split-pane host)

const inlineRig = (over: Partial<Deps> = {}, start: "on" | "default" = "default") =>
	rig({ env: {}, platform: "darwin", ...over }, start);
const toggle = (r: Rig) => r.shortcuts.get("ctrl+b")!.handler(r.ctx());
const shownMessages = (r: Rig) => r.sent.filter(m => m.t === "shown").map(m => (m as { shown: boolean }).shown);

test("without a pane host Ctrl+B starts the headless pane and shows it; Ctrl+B in the view hides it", async () => {
	const r = await inlineRig();
	await r.emit("session_start", {});
	await toggle(r);
	expect(r.spawned).toEqual([["bun", "/ext/main.ts", "--connect", "pipe", "--token", "tok", "--inline"]]);
	expect(r.opened).toEqual([]);
	expect(r.views).toHaveLength(1);
	expect(r.views[0]?.options).toBeUndefined();
	// The size goes out before `shown`, so the first frame already has the view's size.
	const kinds = r.sent.map(m => m.t);
	expect(kinds.indexOf("size")).toBeLessThan(kinds.indexOf("shown"));
	expect(r.sent.find(m => m.t === "size")).toEqual({ t: "size", columns: 140, rows: 23 });
	const view = r.views[0]!;
	expect(view.rows.render(140)[0]).toContain("starting the file tree");
	expect(view.rows.render(140).at(-1)).toBe(` ${INLINE_HINT}`);
	r.pane({ t: "frame", lines: ["tree", "row"], cursor: null });
	expect(view.repaints).toBe(1);
	expect(view.rows.render(140).slice(0, 3)).toEqual(["tree", "row", ""]);
	view.rows.handleInput("j");
	expect(r.sent.at(-1)).toEqual({ t: "input", data: "j" });
	for (const key of ["\x02", "\x1b[98;5u", "\x1b[27;5;98~"]) {
		const count = r.sent.length;
		view.rows.handleInput(key);
		expect(r.sent.slice(count).filter(m => m.t === "input")).toEqual([]);
	}
	expect(view.closed).toBe(true);
	expect(shownMessages(r)).toEqual([true, false]);
	await toggle(r);
	expect(r.views).toHaveLength(2);
	expect(r.spawned).toHaveLength(1);
	expect(r.closed).toBe(0);
	expect(shownMessages(r)).toEqual([true, false, true]);
});

test("a hidden inline view keeps the selection for the next prompt", async () => {
	const r = await inlineRig();
	await toggle(r);
	r.pane({ t: "selected", path: "/w/exists.ts" });
	r.views[0]!.rows.handleInput("\x02");
	const result = await r.emit("before_agent_start", { reason: "prompt", prompt: "explain it" });
	expect(result.message.content).toBe(selectionSentence("/w/exists.ts"));
});

test("the inline view closes and gives focus back when the pane closes, disconnects or never connects", async () => {
	const closed = await inlineRig();
	await toggle(closed);
	closed.pane({ t: "closed" });
	expect(closed.views[0]?.closed).toBe(true);

	const gone = await inlineRig();
	await toggle(gone);
	gone.events[0]?.onDisconnect?.();
	expect(gone.views[0]?.closed).toBe(true);

	const never = await inlineRig({
		async startBridge(events) {
			never.events.push(events);
			return {
				address: "pipe",
				token: "tok",
				ready: false,
				connected: false,
				send: () => {},
				close: async () => {},
			};
		},
	});
	await toggle(never);
	expect(never.views[0]?.closed).toBe(false);
	// The connect timeout, fired now rather than after 60 s.
	const timeout = never.timers.find(t => t.ms === never.deps.connectTimeout);
	timeout?.fn();
	expect(never.views[0]?.closed).toBe(true);
	expect(never.notes.at(-1)).toContain("did not start");
});

test("Ctrl+B starts and shows the inline pane; shutdown closes an open view", async () => {
	const r = await inlineRig();
	await r.emit("session_start", {});
	expect(r.spawned).toHaveLength(0);
	await toggle(r);
	expect(r.spawned).toHaveLength(1);
	expect(r.views).toHaveLength(1);
	await r.emit("session_shutdown", {});
	expect(r.views[0]?.closed).toBe(true);
	expect(r.closed).toBe(1);
});

test("/filetree shows the inline view and reports the reply", async () => {
	const r = await inlineRig();
	const done = r.commands.get("filetree").handler("src", r.ctx());
	const cmd = (await r.message("command")) as { id: number };
	expect(r.views).toHaveLength(1);
	r.pane({ t: "reply", id: cmd.id, text: "File tree on ~/src." });
	await done;
	expect(r.notes).toEqual(["File tree on ~/src."]);
});

test("an inline pane's width message leaves the size setting alone", async () => {
	const r = await inlineRig();
	await toggle(r);
	r.pane({ t: "width", columns: 140, of: 140 });
	expect(r.shared.settings?.size).toBe(0.25);
	expect(r.timers.filter(t => t.ms === r.deps.saveDelay)).toEqual([]);
});

test("the inline view opens under 110 columns, refuses under 40, and needs bun", async () => {
	const narrow = await inlineRig({ columns: () => 80 });
	await toggle(narrow);
	expect(narrow.views).toHaveLength(1);
	expect(narrow.notes).toEqual([]);
	const tiny = await inlineRig({ columns: () => 39 });
	await toggle(tiny);
	expect(tiny.views).toEqual([]);
	expect(tiny.notes).toEqual([INLINE_NARROW_TEXT]);
	const noBun = await inlineRig({ bun: () => null });
	await toggle(noBun);
	expect(noBun.views).toEqual([]);
	expect(noBun.notes).toEqual([NO_BUN_TEXT]);
});

test("a launch command and tmux each still beat the inline view", async () => {
	const tmux = await inlineRig({ env: { TMUX: "1" } });
	await toggle(tmux);
	expect(tmux.opened).toHaveLength(1);
	expect(tmux.views).toEqual([]);
	const custom = await inlineRig();
	await fs.writeFile(custom.settingsFile, JSON.stringify({ launch: "wezterm cli split-pane -- {command}" }));
	await toggle(custom);
	expect(custom.spawned[0]?.[0]).toBe("wezterm");
	expect(custom.spawned[0]).not.toContain("--inline");
	expect(custom.views).toEqual([]);
});

test("/filetree-config restarts the inline pane and keeps the view as it was", async () => {
	const r = await inlineRig();
	await toggle(r);
	r.views[0]!.rows.handleInput("\x02");
	await r.commands.get("filetree-config").handler("hints off", r.ctx());
	expect(r.spawned).toHaveLength(2);
	expect(r.views).toHaveLength(1);
	await toggle(r);
	const cmd = r.commands.get("filetree-config").handler("hints on", r.ctx());
	await cmd;
	expect(r.spawned).toHaveLength(3);
	expect(r.views).toHaveLength(3);
	expect(r.views[1]?.closed).toBe(true);
	expect(r.views[2]?.closed).toBe(false);
});

// ---------------------------------------------------------------------------------------------- /sidebar settings

test("without the settings panel /sidebar without arguments is a menu that returns to the list until dismissed; /filetree-config is the same", async () => {
	for (const name of ["sidebar", "filetree-config"]) {
		const r = await rig();
		r.selectAnswers.push('glyphs: "auto"', "plain", 'follow: "on"', "off");
		await r.commands.get(name).handler("", r.ctx());
		const saved = await loadSettings(r.settingsFile);
		expect([name, saved.glyphs, saved.follow]).toEqual([name, "plain", "off"]);
		expect(r.selectAnswers).toEqual([]);
	}
});

test("/sidebar <key> <value> sets directly, completes like /filetree-config, and /sidebar toggle toggles", async () => {
	const r = await inlineRig();
	await r.commands.get("sidebar").handler("headers off", r.ctx());
	expect((await loadSettings(r.settingsFile)).headers).toBe("off");
	const sidebar = r.commands.get("sidebar");
	expect(sidebar.getArgumentCompletions("to").map((c: any) => c.value)).toEqual(["toggle", "toggleKey"]);
	expect(sidebar.getArgumentCompletions("glyphs n")).toEqual(
		r.commands.get("filetree-config").getArgumentCompletions("glyphs n"),
	);
	await sidebar.handler("toggle", r.ctx());
	expect(r.views).toHaveLength(1);
	r.views[0]!.rows.handleInput("\x02");
	await sidebar.handler("toggle", r.ctx());
	expect(r.views).toHaveLength(2);
	expect(r.spawned).toHaveLength(1);
});

test("toggleKey is read when omp loads the extension: shortcut, tip and the inline view's hide key follow it", async () => {
	const r = await inlineRig({}, "default");
	expect([...r.shortcuts.keys()]).toEqual(["ctrl+b"]);
	const alt = await rig({ env: {}, platform: "darwin" }, "default", { toggleKey: "alt+t" });
	expect([...alt.shortcuts.keys()]).toEqual(["alt+t"]);
	await alt.emit("session_start", {});
	expect(alt.widgets.get("filetree:toggle-tip")?.render(40)).toEqual(["                  Alt+T  Toggle sidebar"]);
	await alt.shortcuts.get("alt+t")!.handler(alt.ctx());
	const view = alt.views[0]!;
	expect(view.rows.render(140).at(-1)).toContain("Alt+T or Ctrl+B back to the prompt");
	view.rows.handleInput("\x1b[116;3u");
	expect(view.closed).toBe(true);
	await alt.shortcuts.get("alt+t")!.handler(alt.ctx());
	alt.views[1]!.rows.handleInput("\x02");
	expect(alt.views[1]?.closed).toBe(true);

	const off = await rig({ env: {}, platform: "darwin" }, "default", { toggleKey: "off" });
	await off.emit("session_start", {});
	expect(off.shortcuts.size).toBe(0);
	expect(off.widgets.size).toBe(0);
	await off.commands.get("sidebar").handler("toggle", off.ctx());
	off.views[0]!.rows.handleInput("\x02");
	expect(off.views[0]?.closed).toBe(true);
});

test("focusKey opens the sidebar with focus: a focused split pane, or the shown inline view", async () => {
	const wt = await rig({}, "default", { focusKey: "alt+f" });
	expect([...wt.shortcuts.keys()]).toEqual(["ctrl+b", "alt+f"]);
	await wt.shortcuts.get("alt+f")!.handler(wt.ctx());
	expect(wt.spawned[0]).not.toContain("move-focus");
	await wt.shortcuts.get("alt+f")!.handler(wt.ctx());
	expect(wt.sent.at(-1)).toEqual({ t: "focus" });
	const inline = await rig({ env: {}, platform: "darwin" }, "default", { focusKey: "alt+f" });
	await inline.shortcuts.get("alt+f")!.handler(inline.ctx());
	expect(inline.views).toHaveLength(1);
});

test("a new shortcut is checked with getShortcutConflict and applies at the next start, without restarting the pane", async () => {
	const conflicts = {
		"ctrl+c": { kind: "reserved" },
		"ctrl+g": { kind: "keybinding", keybindings: ["app.editor.external"] },
		"alt+x": { kind: "extension", extensionPath: "/ext/other.ts" },
	};
	const r = await rig({}, "on", {}, conflicts);
	await r.emit("session_start", {});
	await r.commands.get("sidebar").handler("toggleKey ctrl+c", r.ctx());
	expect(r.notes.at(-1)).toBe("Ctrl+C is reserved by omp; pick another key.");
	expect((await loadSettings(r.settingsFile)).toggleKey).toBe("ctrl+b");
	await r.commands.get("sidebar").handler("toggleKey Ctrl+G", r.ctx());
	expect(r.notes.at(-1)).toBe(
		'filetree toggleKey = "ctrl+g"; it applies at the next omp start. Ctrl+G is also bound to app.editor.external in omp.',
	);
	await r.commands.get("sidebar").handler("focusKey alt+x", r.ctx());
	expect(r.notes.at(-1)).toContain("Alt+X is also a shortcut of /ext/other.ts");
	await r.commands.get("sidebar").handler("toggleKey alt+b", r.ctx());
	expect(r.notes.at(-1)).toBe('filetree toggleKey = "alt+b"; it applies at the next omp start.');
	await r.commands.get("sidebar").handler("toggleKey b", r.ctx());
	expect(r.notes.at(-1)).toContain("needs ctrl, alt or super");
	expect(r.closed).toBe(0);
	expect([...r.shortcuts.keys()]).toEqual(["ctrl+b"]);

	const old = await rig({}, "on", {}, null);
	await old.commands.get("sidebar").handler("toggleKey ctrl+c", old.ctx());
	expect((await loadSettings(old.settingsFile)).toggleKey).toBe("ctrl+c");
});

test("maxWidth and minWidth go to the pane with autosize; off leaves only size", async () => {
	const limited = await rig({ env: { TMUX: "1" }, platform: "linux" }, "on", { maxWidth: "50", minWidth: "24" });
	await limited.emit("session_start", {});
	expect((limited.sent[0] as any).autosize).toEqual({ size: 0.25, min: 24, max: 50 });
	const plain = await rig({ env: { TMUX: "1" }, platform: "linux" }, "on", { maxWidth: "off" });
	await plain.emit("session_start", {});
	expect((plain.sent[0] as any).autosize).toEqual({ size: 0.25, min: 30 });
});

test("viewHeight and maxWidth size the inline view", async () => {
	const r = await rig({ env: {}, platform: "darwin" }, "default", { viewHeight: 0.4, maxWidth: "90" });
	await toggle(r);
	expect(r.sent.find(m => m.t === "size")).toEqual({ t: "size", columns: 90, rows: 15 });
	expect(r.views[0]?.rows.render(140)).toHaveLength(16);
});

// ---------------------------------------------------------------------------------------------- hardening

test("when omp drops the inline view without settling it (another dialog took its place), Ctrl+B shows it again", async () => {
	const r = await inlineRig();
	await toggle(r);
	r.views[0]!.unmount();
	expect(shownMessages(r)).toEqual([true, false]);
	expect(r.shared.view).toBeNull();
	await toggle(r);
	expect(r.views).toHaveLength(2);
	expect(r.views[1]?.closed).toBe(false);
	expect(shownMessages(r)).toEqual([true, false, true]);
});

test("a dropped inline pane that does not exit is killed after the grace period; one that exits is left alone", async () => {
	const r = await inlineRig();
	await toggle(r);
	r.pane({ t: "closed" });
	await r.shared.stopping;
	expect(r.children[0]?.killed).toBe(1);
	await toggle(r);
	r.children[1]?.exit();
	await r.emit("session_shutdown", {});
	expect(r.children[1]?.killed).toBe(0);
});

test("a subagent loading the extension later does not change the main session's shortcuts", async () => {
	const main = await rig({ env: {}, platform: "darwin" }, "default");
	await fs.writeFile(main.settingsFile, JSON.stringify({ toggleKey: "f5" }));
	const sub = await rig(
		{ env: {}, platform: "darwin", settingsFile: main.settingsFile },
		"default",
		{},
		{},
		main.shared,
	);
	expect([...sub.shortcuts.keys()]).toEqual(["ctrl+b"]);
	await toggle(main);
	expect(main.views[0]?.rows.render(140).at(-1)).toBe(` ${INLINE_HINT}`);
	main.views[0]!.rows.handleInput("\x1b[15~");
	expect(main.views[0]?.closed).toBe(false);
	main.views[0]!.rows.handleInput("\x02");
	expect(main.views[0]?.closed).toBe(true);
});

test("settings only omp reads do not restart the pane; the menu (no settings panel) restarts it once, when it closes", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	for (const args of ["viewHeight 0.5", "toggleKey alt+t", "focusKey alt+f"])
		await r.commands.get("sidebar").handler(args, r.ctx());
	expect(r.closed).toBe(0);
	r.selectAnswers.push('glyphs: "auto"', "plain", 'follow: "on"', "off");
	await r.commands.get("sidebar").handler("", r.ctx());
	expect(r.closed).toBe(1);
	expect(r.sent.filter(m => m.t === "hello")).toHaveLength(2);
	r.selectAnswers.push("viewHeight: 0.5", "0.7");
	await r.commands.get("sidebar").handler("", r.ctx());
	expect(r.closed).toBe(1);
});

/**
 * A context whose omp shows the settings panel: `custom` draws it on pi-tui's test terminal, and the menu must not
 * open. `screen()` is what the panel shows now.
 */
function panelCtx(r: Rig) {
	const panel = { term: null as TestTerminal | null, options: undefined as unknown, closed: false };
	const ctx = r.ctx();
	ctx.hasUI = true;
	ctx.ui.select = async () => {
		throw new Error("the menu opened");
	};
	ctx.ui.custom = (factory: any, options: unknown) => {
		const { promise, resolve } = Promise.withResolvers<unknown>();
		const size = { columns: 120, rows: 40 };
		const node = factory({ size: () => size }, {}, undefined, (value: unknown) => {
			panel.closed = true;
			resolve(value);
		});
		panel.options = options;
		panel.term = createTestTerminal(() => ({ dock: node }), { ...size, theme: currentTheme() });
		panel.term.focus(node);
		return promise;
	};
	const screen = () => {
		panel.term!.render();
		return panel.term!.screen().join("\n").replaceAll("\u00a0", " ");
	};
	/** Press `keys` in turn, then wait until the panel shows `text`. */
	const press = async (keys: string[], text: string) => {
		for (const key of keys) panel.term!.press(key);
		await until(`the panel to show ${text}`, () => screen().includes(text));
	};
	return { ctx, panel, screen, press };
}

test("/sidebar without arguments opens the settings panel; its changes save like /sidebar <key> <value>, and the pane restarts once, when it closes", async () => {
	for (const name of ["sidebar", "filetree-config"]) {
		const r = await rig();
		await r.emit("session_start", {});
		const { ctx, panel, screen, press } = panelCtx(r);
		const done = r.commands.get(name).handler("", ctx);
		await until("the panel", () => panel.term);
		expect(panel.options).toEqual({ overlay: true });
		expect(screen()).toContain("Sidebar settings");
		expect(screen()).toContain("reads and writes");
		// `activity` is the first row: Enter steps the choice; `follow` (an on/off setting) flips; `r` resets it.
		await press(["enter"], 'filetree activity = "writes"');
		await press(["down", "down", "space"], 'filetree follow = "off"');
		expect((await loadSettings(r.settingsFile)).follow).toBe("off");
		panel.term!.type("r");
		await press([], 'filetree follow = "on"');
		// A number is typed in place; a value `/sidebar minWidth 5` refuses is refused here with the same words.
		await press(["end", "enter", "backspace"], "viewHeight:");
		panel.term!.type("7");
		await press(["enter"], "filetree viewHeight = 0.7");
		await press(["up", "up", "up", "up", "enter", "backspace", "backspace"], "minWidth:");
		panel.term!.type("5");
		await press(["enter"], "minWidth must be a whole number of columns from 10 to 999.");
		panel.term!.press("escape");
		expect(r.closed).toBe(0);
		panel.term!.press("escape");
		await done;
		expect(panel.closed).toBe(true);
		expect(await loadSettings(r.settingsFile)).toMatchObject({
			activity: "writes",
			follow: "on",
			viewHeight: 0.7,
			minWidth: "30",
		});
		// The panel says what it saved; it posts no notices of its own.
		expect(r.notes.filter(note => note.startsWith("filetree ") || note.includes("must be"))).toEqual([]);
		expect([name, r.closed]).toEqual([name, 1]);
		expect(r.sent.filter(m => m.t === "hello")).toHaveLength(2);
		panel.term!.dispose();
	}
});

test("a settings panel that changes only settings omp reads leaves the pane running; a shortcut applies at the next start", async () => {
	const r = await rig();
	await r.emit("session_start", {});
	const { ctx, panel, press } = panelCtx(r);
	const done = r.commands.get("sidebar").handler("", ctx);
	await until("the panel", () => panel.term);
	await press(["end", "up", "up", "enter"], "toggleKey:");
	for (let i = 0; i < "ctrl+b".length; i++) panel.term!.press("backspace");
	panel.term!.type("alt+t");
	await press(["enter"], 'filetree toggleKey = "alt+t"; it applies at the next omp start.');
	await press([], "Takes effect after omp restarts.");
	await press(["end", "enter", "backspace"], "viewHeight:");
	panel.term!.type("5");
	await press(["enter"], "filetree viewHeight = 0.5");
	panel.term!.press("escape");
	await done;
	expect(await loadSettings(r.settingsFile)).toMatchObject({ toggleKey: "alt+t", viewHeight: 0.5 });
	expect(r.closed).toBe(0);
	panel.term!.dispose();
});

test("where omp cannot show the settings panel (custom rejects it), /sidebar shows the menu", async () => {
	const r = await rig();
	const ctx = r.ctx();
	ctx.hasUI = true;
	ctx.ui.custom = async () => {
		throw new Error("no overlays here");
	};
	r.selectAnswers.push('glyphs: "auto"', "plain");
	await r.commands.get("sidebar").handler("", ctx);
	expect((await loadSettings(r.settingsFile)).glyphs).toBe("plain");
	expect(r.selectAnswers).toEqual([]);
});

test("maxWidth never makes the inline frame narrower than the inline floor; out-of-range widths are refused", async () => {
	const r = await rig({ env: {}, platform: "darwin" }, "default", { maxWidth: "12" });
	await toggle(r);
	expect(r.sent.find(m => m.t === "size")).toMatchObject({ columns: 40 });
	await r.commands.get("sidebar").handler("maxWidth 5", r.ctx());
	expect(r.notes.at(-1)).toBe("maxWidth must be off or a whole number of columns from 10 to 999.");
	await r.commands.get("sidebar").handler("minWidth 1000", r.ctx());
	expect(r.notes.at(-1)).toBe("minWidth must be a whole number of columns from 10 to 999.");
	expect(await loadSettings(r.settingsFile)).toMatchObject({ maxWidth: "12", minWidth: "30" });
});

test("the real inline spawn runs in its own process group, and a pane that ignores its socket is killed", async () => {
	if (process.platform === "win32") return;
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ft-hung-"));
	dirs.push(dir);
	// A pane that never connects and ignores SIGTERM and SIGHUP: only a kill ends it.
	const hung = path.join(dir, "hung.ts");
	await fs.writeFile(
		hung,
		'process.on("SIGTERM", () => {});\nprocess.on("SIGHUP", () => {});\nsetInterval(() => {}, 1000);\n',
	);
	const r = await inlineRig({ mainTs: hung, spawnInline: defaultDeps().spawnInline, killGrace: 300 });
	const ctx = r.ctx();
	ctx.cwd = dir;
	await r.shortcuts.get("ctrl+b")!.handler(ctx);
	const pid = r.shared.child?.pid ?? 0;
	expect(pid).toBeGreaterThan(0);
	const pgid = (p: number) =>
		new TextDecoder().decode(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(p)]).stdout).trim();
	expect(pgid(pid)).toBe(String(pid));
	expect(pgid(pid)).not.toBe(pgid(process.pid));
	const exited = r.shared.child?.exited;
	r.pane({ t: "closed" });
	await r.shared.stopping;
	await exited;
	expect(() => process.kill(pid, 0)).toThrow();
});

// ---------------------------------------------------------------- Herdr, cmux and Orca (omp's real launchers, recorded CLI)

/**
 * Resolves once `test` holds; fails after 2 s. For what the glue starts without handing back a promise (the
 * connect-timeout fallback runs from a timer, fire-and-forget), so there is no signal to await.
 */
async function until(what: string, test: () => unknown): Promise<void> {
	const end = Date.now() + 2_000;
	while (!test()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(2);
	}
}

/** A rig in `env` on macOS whose `openTerminal` is omp's own launcher answering from the recorded CLI runs. */
async function hostRig(env: Record<string, string>, saved: Record<string, unknown> = {}) {
	const r = await rig({ env, platform: "darwin" }, "default", saved);
	const cli: string[][] = [];
	r.launcher = createTerminalLauncher({ environment: () => env, platform: "darwin", runCli: recordedCli(cli) });
	r.answer = argv => ({ exitCode: 0, stdout: argv.includes("layout") ? HERDR_LAYOUT : "" });
	return { r, cli };
}

test.skipIf(process.platform === "win32")(
	"Herdr: Ctrl+B splits omp's pane without focus, sizes it to `size`, and the pane closes itself when it ends",
	async () => {
		const { r, cli } = await hostRig({ ...HERDR_ENV, SHELL: "/usr/bin/fish" });
		await r.emit("session_start", {});
		await toggle(r);
		expect(r.opened[0]).toMatchObject({ multiplexer: "herdr", placement: "pane", direction: "right", focus: false });
		// The pane program inside the wrapper that closes the pane it runs in (never omp's w1:p1).
		expect(r.opened[0].command.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
		expect(r.opened[0].command.slice(4)).toEqual([
			"w1:p1",
			"herdr",
			"bun",
			"/ext/main.ts",
			"--connect",
			"pipe",
			"--token",
			"tok",
		]);
		expect(cli[0]?.at(-1)).toBe("--no-focus");
		// Herdr split the 134-column tab in half: one resize brings the pane to 0.25 of it, whatever autosize says.
		expect(r.ran).toEqual([
			["herdr", "pane", "layout", "--pane", "w1:p2"],
			["herdr", "pane", "resize", "--pane", "w1:p2", "--direction", "right", "--amount", "0.246269"],
		]);
		expect(r.shared.launched).toEqual({ host: "herdr", id: "w1:p2" });
		expect(r.sent.find(m => m.t === "hello")).not.toHaveProperty("autosize");
		// fish is no reason to refuse Herdr: it types `/bin/sh <script>`.
		expect(r.notes).toEqual([]);
		expect(r.views).toEqual([]);
		await toggle(r);
		expect(r.closed).toBe(1);
		expect(r.shared.launched).toBeNull();
	},
);

test.skipIf(process.platform === "win32")(
	"Herdr: /filetree opens the pane with the focus; maxWidth caps its size",
	async () => {
		const { r, cli } = await hostRig(HERDR_ENV, { size: 0.6, maxWidth: "40" });
		const done = r.commands.get("filetree").handler("", r.ctx());
		const cmd = await r.message("command");
		expect(r.opened[0]).toMatchObject({ multiplexer: "herdr", focus: true });
		expect(cli[0]?.at(-1)).toBe("--focus");
		expect(r.ran[1]?.slice(-3)).toEqual(["right", "--amount", "0.201493"]);
		r.pane({ t: "reply", id: (cmd as any).id, text: "File tree on ~." });
		await done;
	},
);

test.skipIf(process.platform === "win32")(
	"Herdr: a layout that cannot be read leaves Herdr's split as it is",
	async () => {
		const { r } = await hostRig(HERDR_ENV);
		r.answer = () => ({ exitCode: 1, stdout: "" });
		await toggle(r);
		expect(r.ran).toHaveLength(1);
		expect(r.notes).toEqual([]);
		// A result without an id: nothing to resize.
		const noId = await hostRig(HERDR_ENV);
		noId.r.launcher = async () => ({ multiplexer: "herdr", placement: "pane" });
		await toggle(noId.r);
		expect(noId.r.ran).toEqual([]);
		expect(noId.r.shared.launched).toEqual({ host: "herdr", id: null });
		expect(noId.r.views).toEqual([]);
	},
);

test.skipIf(process.platform === "win32")(
	"cmux: a split with or without focus, POSIX asserted, no resize",
	async () => {
		const { r, cli } = await hostRig({ ...CMUX_ENV, SHELL: "/bin/zsh" });
		await toggle(r);
		expect(r.opened[0]).toMatchObject({ multiplexer: "cmux", focus: false, shellGrammar: "posix" });
		expect(r.opened[0].command.slice(4, 6)).toEqual([CMUX_SURFACE, "cmux"]);
		expect(cli[0]?.slice(-2)).toEqual(["--focus", "false"]);
		expect(r.shared.launched).toEqual({ host: "cmux", id: CMUX_PANE });
		expect(r.ran).toEqual([]);
		const focused = await hostRig({ ...CMUX_ENV, SHELL: "/bin/zsh" });
		void focused.r.commands.get("filetree").handler("", focused.r.ctx());
		await focused.r.message("command");
		expect(focused.r.opened[0]).toMatchObject({ multiplexer: "cmux", focus: true });
		expect(focused.cli[0]?.slice(-2)).toEqual(["--focus", "true"]);
	},
);

test.skipIf(process.platform === "win32")(
	"Orca: a split without a focus option, in a POSIX login shell only",
	async () => {
		const { r, cli } = await hostRig({ ...ORCA_ENV, SHELL: "/bin/bash" });
		await toggle(r);
		expect(r.opened[0]).toMatchObject({ multiplexer: "orca", shellGrammar: "posix" });
		expect(r.opened[0]).not.toHaveProperty("focus");
		expect(r.opened[0].command.slice(4, 6)).toEqual([ORCA_OWN, ORCA_ENV.ORCA_CLI_COMMAND]);
		expect(cli.map(a => a[2])).toEqual(["list", "split"]);
		expect(r.shared.launched).toEqual({ host: "orca", id: ORCA_NEW });
		expect(r.views).toEqual([]);
	},
);

test("cmux and Orca without a POSIX login shell: the tree shows inside omp, and omp says why once", async () => {
	for (const [env, name] of [
		[{ ...ORCA_ENV, SHELL: "/opt/homebrew/bin/fish" }, "Orca"],
		[{ ...CMUX_ENV }, "cmux"],
	] as const) {
		const r = await rig({ env, platform: "darwin" }, "default");
		await toggle(r);
		expect(r.opened).toEqual([]);
		expect(r.spawned.at(-1)?.at(-1)).toBe("--inline");
		expect(r.views).toHaveLength(1);
		expect(r.notes).toHaveLength(1);
		expect(r.notes[0]).toStartWith(`filetree: ${name} types the sidebar's command into a new shell and your shell`);
		expect(r.notes[0]).toContain("is not a POSIX shell");
		r.pane({ t: "closed" });
		await toggle(r);
		expect(r.notes).toHaveLength(1);
	}
});

/** Each bridge the rig starts gets its own token (`tok1`, `tok2`, ...), so a pane's command says which bridge it has. */
const tokens = (r: () => Rig): Partial<Deps> => {
	let n = 0;
	return {
		async startBridge(events) {
			r().events.push(events);
			const token = `tok${++n}`;
			return {
				address: "pipe",
				token,
				ready: true,
				connected: true,
				send: m => r().sent.push(m),
				close: async () => void r().closed++,
			};
		},
	};
};

const SHELL_HOSTS = [
	["Herdr", HERDR_ENV],
	["cmux", { ...CMUX_ENV, SHELL: "/bin/sh" }],
	["Orca", { ...ORCA_ENV, SHELL: "/bin/sh" }],
] as const;

test.skipIf(process.platform === "win32")(
	"a launch that fails at once shows the tree inside omp for that open, on a fresh bridge; the next open tries again",
	async () => {
		for (const [name, env] of SHELL_HOSTS) {
			const r: Rig = await rig({ env, platform: "darwin", ...tokens(() => r) }, "default");
			r.launcher = async () => {
				throw new Error("pane split failed (exit 1).");
			};
			await toggle(r);
			expect(r.opened).toHaveLength(1);
			// The failed launch's bridge is closed and the inline pane gets a new one: a pane the host made anyway
			// holds tok1 and can no longer connect where the inline pane does.
			expect(r.opened[0].command).toContain("tok1");
			expect(r.closed).toBe(1);
			expect(r.spawned).toEqual([["bun", "/ext/main.ts", "--connect", "pipe", "--token", "tok2", "--inline"]]);
			expect(r.views).toHaveLength(1);
			expect(r.notes).toEqual([
				`filetree: ${name} could not open a pane (pane split failed (exit 1).); the tree shows inside omp until you close it, and the next open tries ${name} again.`,
			]);
			// Closed, then opened again: the split is tried again (and falls back again, saying so again).
			r.pane({ t: "closed" });
			await until("the inline pane to close", () => !r.shared.bridge);
			await toggle(r);
			expect(r.opened).toHaveLength(2);
			expect(r.notes).toHaveLength(2);
		}
		// omp without openTerminal (older than its launcher): the same fallback.
		const old = await rig({ env: HERDR_ENV, platform: "darwin" }, "default");
		const ctx = old.ctx();
		ctx.ui.openTerminal = undefined;
		await old.shortcuts.get("ctrl+b")!.handler(ctx);
		expect(old.notes[0]).toContain(
			"this omp cannot open a terminal pane; the tree shows inside omp until you close it",
		);
	},
);

test.skipIf(process.platform === "win32")(
	"Herdr, cmux and Orca narrower than a split: Ctrl+B, /filetree and start on show the tree inside omp, per open",
	async () => {
		for (const [, env] of SHELL_HOSTS) {
			let width = 100;
			const deps = { env, platform: "darwin" as const, columns: () => width };
			const r = await rig(deps, "default");
			await toggle(r);
			expect(r.opened).toEqual([]);
			expect(r.spawned.at(-1)?.at(-1)).toBe("--inline");
			expect(r.views).toHaveLength(1);
			expect(r.notes).toEqual([]);
			// Per open, not sticky: closed, widened, opened again, it is a split.
			r.pane({ t: "closed" });
			await until("the inline pane to close", () => !r.shared.bridge);
			width = 140;
			await toggle(r);
			expect(r.opened).toHaveLength(1);

			const command = await rig(deps, "default");
			width = 100;
			const done = command.commands.get("filetree").handler("src", command.ctx());
			const cmd = await command.message("command");
			expect(command.opened).toEqual([]);
			expect(command.views).toHaveLength(1);
			command.pane({ t: "reply", id: (cmd as any).id, text: "File tree on ~/src." });
			await done;
			expect(command.notes).toEqual(["File tree on ~/src."]);
		}
	},
);

test("tmux, Zellij and Windows Terminal narrower than 110 columns still say so", async () => {
	for (const over of [
		{ env: { TMUX: "1" }, platform: "linux" },
		{ env: { ZELLIJ: "0", ZELLIJ_PANE_ID: "0" }, platform: "darwin" },
		{},
	] as Partial<Deps>[]) {
		const r = await rig({ ...over, columns: () => 100 }, "default");
		await toggle(r);
		expect(r.notes).toEqual([NARROW_TEXT]);
		expect(r.spawned).toEqual([]);
		expect(r.views).toEqual([]);
	}
});

test.skipIf(process.platform === "win32")(
	"a pane dropped while omp is still opening it is not recorded as the running pane",
	async () => {
		const { r } = await hostRig(HERDR_ENV);
		const { promise, resolve } = Promise.withResolvers<unknown>();
		r.launcher = () => promise;
		const opening = toggle(r);
		await until("the launch to start", () => r.opened.length === 1);
		await r.emit("session_shutdown", {});
		resolve({ multiplexer: "herdr", placement: "pane", id: "w1:p2" });
		await opening;
		expect(r.shared.launched).toBeNull();
		expect(r.ran).toEqual([]);
	},
);

test.skipIf(process.platform === "win32")(
	"the glue's own Herdr resize is not saved as a width the user gave the pane; a later one is",
	async () => {
		const { r } = await hostRig(HERDR_ENV);
		await toggle(r);
		expect(r.ran.at(-1)?.slice(0, 3)).toEqual(["herdr", "pane", "resize"]);
		// The pane sees the resize the glue asked for (run: 44 of 174 columns came back as 42 of 173, saved as 0.243).
		r.pane({ t: "width", columns: 42, of: 173 });
		expect(r.shared.settings?.size).toBe(0.25);
		r.pane({ t: "width", columns: 60, of: 173 });
		expect(r.shared.settings?.size).toBeCloseTo(60 / 173, 3);
	},
);

test.skipIf(process.platform === "win32")(
	"a /sidebar restart closes the running Herdr or Orca pane by its id before it splits the next one",
	async () => {
		for (const [env, close] of [
			[HERDR_ENV, ["herdr", "pane", "close", "w1:p2"]],
			[
				{ ...ORCA_ENV, SHELL: "/bin/sh" },
				[ORCA_ENV.ORCA_CLI_COMMAND, "terminal", "close", `--terminal=${ORCA_NEW}`, "--json"],
			],
		] as const) {
			const { r } = await hostRig(env);
			const opensAtClose: number[] = [];
			r.answer = argv => {
				if (argv.includes("close")) opensAtClose.push(r.opened.length);
				return { exitCode: 0, stdout: argv.includes("layout") ? HERDR_LAYOUT : "" };
			};
			await toggle(r);
			await r.commands.get("sidebar").handler("size 0.3", r.ctx());
			expect(r.opened).toHaveLength(2);
			// Closed while only the first pane existed: the next split is beside omp alone, not between omp and the old pane.
			expect(r.ran).toContainEqual([...close]);
			expect(opensAtClose).toEqual([1]);
		}
	},
);

test.skipIf(process.platform === "win32")("a warning in the launch result is shown", async () => {
	const { r } = await hostRig(HERDR_ENV);
	r.launcher = async () => ({ multiplexer: "herdr", placement: "pane", id: "w1:p2", warning: "Herdr is busy." });
	await toggle(r);
	expect(r.notes).toEqual(["filetree: Herdr is busy."]);
});

test.skipIf(process.platform === "win32")(
	"a Herdr pane that never connects is closed by its id and the tree goes inside omp; no id, nothing is closed",
	async () => {
		for (const [env, id, close] of [
			[HERDR_ENV, "w1:p2", ["herdr", "pane", "close", "w1:p2"]],
			[
				{ ...ORCA_ENV, SHELL: "/bin/sh" },
				ORCA_NEW,
				[ORCA_ENV.ORCA_CLI_COMMAND, "terminal", "close", `--terminal=${ORCA_NEW}`, "--json"],
			],
			[{ ...CMUX_ENV, SHELL: "/bin/sh" }, undefined, undefined],
		] as const) {
			const never: Rig = await rig(
				{
					env,
					platform: "darwin",
					async startBridge(events) {
						never.events.push(events);
						return {
							address: "pipe",
							token: "tok",
							ready: false,
							connected: false,
							send: () => {},
							close: async () => {},
						};
					},
				},
				"default",
			);
			never.launcher = async req => ({ multiplexer: req.multiplexer, placement: "pane", ...(id ? { id } : {}) });
			await toggle(never);
			expect(never.spawned).toEqual([]);
			never.timers.find(t => t.ms === never.deps.connectTimeout)?.fn();
			await until("the inline pane", () => never.spawned.at(-1)?.at(-1) === "--inline");
			expect(never.spawned[0]).toEqual(
				close ? [...close] : ["bun", "/ext/main.ts", "--connect", "pipe", "--token", "tok", "--inline"],
			);
			expect(never.notes.at(-1)).toMatch(
				/^filetree: the (Herdr|Orca|cmux) pane did not start, so the tree shows inside omp from now on; change a setting with \/sidebar, or restart omp, to try (Herdr|Orca|cmux) again\.$/,
			);
			// Ctrl+B was the user's open: the inline view shows, as an inline Ctrl+B does.
			await until("the view", () => never.views.length === 1);
			expect(never.views[0]?.closed).toBe(false);
			expect(never.opened).toHaveLength(1);
		}
	},
);

/** A rig on macOS in `env` whose bridges never see their pane connect. */
async function neverRig(env: Record<string, string>, start: "on" | "default" = "default") {
	const never: Rig = await rig(
		{
			env,
			platform: "darwin",
			async startBridge(events) {
				never.events.push(events);
				return {
					address: "pipe",
					token: "tok",
					ready: false,
					connected: false,
					send: () => {},
					close: async () => {},
				};
			},
		},
		start,
	);
	never.launcher = async req => ({ multiplexer: req.multiplexer, placement: "pane", id: "w1:p2" });
	return never;
}
const fireConnectTimeout = (r: Rig) =>
	r.timers
		.filter(t => t.ms === r.deps.connectTimeout)
		.at(-1)
		?.fn();

test.skipIf(process.platform === "win32")(
	"after a pane that never connected the tree stays inside omp until a /sidebar setting restarts it",
	async () => {
		// Opened with Ctrl+B: the fallback shows the tree inside omp.
		const start = await neverRig(HERDR_ENV);
		await start.emit("session_start", {});
		await toggle(start);
		expect(start.opened).toHaveLength(1);
		fireConnectTimeout(start);
		await until("the inline pane", () => start.spawned.at(-1)?.at(-1) === "--inline");
		await until("the inline view", () => start.views.length === 1);
		// Sticky: the next open does not try Herdr.
		await toggle(start);
		expect(start.views).toHaveLength(1);
		start.pane({ t: "closed" });
		await until("the inline pane to close", () => !start.shared.bridge);
		await toggle(start);
		expect(start.opened).toHaveLength(1);
		// A setting that restarts the pane gives Herdr another try.
		await start.commands.get("sidebar").handler("size 0.3", start.ctx());
		expect(start.opened).toHaveLength(2);

		// No inline view to fall back to: the old message, and nothing sticks.
		const bare = await neverRig(HERDR_ENV);
		const ctx = bare.ctx();
		ctx.ui.custom = undefined;
		await bare.shortcuts.get("ctrl+b")!.handler(ctx);
		fireConnectTimeout(bare);
		await until("the close", () => bare.spawned.length === 1);
		expect(bare.spawned).toEqual([["herdr", "pane", "close", "w1:p2"]]);
		expect(bare.notes.at(-1)).toBe("filetree: the pane did not start. Run /filetree to try again.");
		expect(bare.shared.hostFailed).toBe(false);
	},
);
