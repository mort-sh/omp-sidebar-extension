// The real `Host` on Bun/Node for the standalone pane program.
import { watch as fsWatch } from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FocusKey, Host, HostEntry, HostStat, Options, RunResult, Timer } from "../host";

/** What the pane app provides to the host (pane state, terminal output, IPC toasts). */
export interface HostHooks {
	/** The controller's state changed: paint a frame. Already coalesced to one call per tick by `NodeHost`. */
	repaint(): void;
	toast(text: string): void;
	/** Show the pane (it already is one; this only updates title/focus). */
	openPane(opts: { title: string; focus?: boolean }): void;
	/** Exit the program (after sending `closed`). */
	closePane(): void;
	/** Move the in-pane focus target. */
	focusPane(key: FocusKey): void;
	/**
	 * Write raw bytes to the terminal (OSC 52 clipboard); false when there is no terminal to write to (the inline pane,
	 * whose frames omp draws), so the write cannot count as a copy.
	 */
	writeTerminal(s: string): boolean;
	/** The right column the user stopped on: tell omp to keep it (`column` message). */
	saveColumn(column: Options["column"]): void;
}

/** A `Host` the app can feed with what it learns over IPC. */
export interface PaneHost extends Host {
	setCwd(cwd: string): void;
	setLight(light: boolean): void;
	setSessionId(id: string): void;
	/** Where `updateState` keeps state across sessions (`hello.stateFile`); undefined keeps it in memory. */
	setStateFile(file: string | undefined): void;
}

/** The window a pane sits in, as a `PaneSizer` reads it. */
export interface PaneWindow {
	/** Columns of the window (Zellij: of the tab's pane area). */
	columns: number;
	/** Columns one resize request moves the pane by: 1 where any width can be asked (tmux), 5% of the window (Zellij). */
	step: number;
	/**
	 * Columns of the pane the sizer's variables name, as the multiplexer reports them. Equal to the terminal's only when
	 * that pane holds this program: variables inherited from a pane around (or inside) it name another one.
	 */
	pane: number;
}

/** Where a resize request leaves the pane. */
export interface PaneLanding {
	columns: number;
	/** Read back once the request was done, so final (Zellij); otherwise the width asked, which may still fall short (tmux). */
	readBack: boolean;
}

/** Resizes the pane's own terminal pane while auto-sizing: tmux and Zellij can (see docs/omp19-findings.md). */
export interface PaneSizer {
	/** The window the pane is in; null when it cannot be read or the pane cannot be resized there. */
	window(): Promise<PaneWindow | null>;
	/**
	 * Move the pane as close to `columns` columns as its steps allow. Resolves to where it lands; to null when the
	 * request failed before it moved the pane; rejects when it failed after it may have moved it (a timed-out command, a
	 * failed read-back). `signal` withdraws the request (the user resized the pane, `hello`, closing): a sizer that steps
	 * takes no further step, reads nothing back and resolves to null. `onStep` hears, before each command that may move
	 * the pane, where the pane should be once the commands so far ran (unrounded): a width further along than that was
	 * moved by someone else.
	 */
	resize(columns: number, signal?: AbortSignal, onStep?: (reach: number) => void): Promise<PaneLanding | null>;
}

/**
 * Sizers for the multiplexers whose variables the pane has, tmux first like the glue's host detection. Zellij hands its
 * client's `TMUX`/`TMUX_PANE` to its panes (seen on 0.44.0), and a tmux started in a Zellij pane can pass `ZELLIJ*` on:
 * with both, the pane uses the one whose pane is as wide as its terminal (`PaneWindow.pane`).
 */
export function paneSizers(env: Record<string, string | undefined>, run: Host["run"]): PaneSizer[] {
	return [tmuxSizer(env, run), zellijSizer(env, run)].filter((s): s is PaneSizer => s !== null);
}

/** The tmux sizer for the pane `TMUX_PANE` names, or null outside tmux. One `tmux` call per question. */
export function tmuxSizer(env: Record<string, string | undefined>, run: Host["run"]): PaneSizer | null {
	const pane = env.TMUX_PANE;
	if (!env.TMUX || !pane) return null;
	return {
		async window() {
			const r = await run(["tmux", "display-message", "-p", "-t", pane, "#{window_width} #{pane_width}"], {
				timeoutMs: 3_000,
			});
			const [columns, width] = r.stdout.trim().split(" ").map(Number);
			const ok = (n: number | undefined): n is number => Number.isInteger(n) && (n ?? 0) > 0;
			return r.exitCode === 0 && ok(columns) && ok(width) ? { columns, step: 1, pane: width } : null;
		},
		async resize(columns, _signal, onStep) {
			onStep?.(columns);
			const r = await run(["tmux", "resize-pane", "-t", pane, "-x", String(columns)], { timeoutMs: 3_000 });
			return r.exitCode === 0 ? { columns, readBack: false } : null;
		},
	};
}

/** Zellij resizes a tiled pane by 5% of the tab's pane area per request (verified on 0.44.0 and 0.46.1). */
export const ZELLIJ_STEP = 0.05;
/** At most this many Zellij resize requests per fit: the whole window. */
export const ZELLIJ_MAX_STEPS = 20;
/** Every pane of the session with its geometry (Zellij 0.44.0+; older ones exit 2 on the unknown subcommand). */
export const ZELLIJ_LIST_PANES = ["zellij", "action", "list-panes", "--json"];
/** Every tab of the session with its pane area (Zellij 0.44.0+). */
export const ZELLIJ_LIST_TABS = ["zellij", "action", "list-tabs", "--json"];

/** A Zellij terminal pane as the sizer needs it: its tab, content columns and the border it can move. */
export interface ZellijPane {
	tab: number;
	/** Columns inside the frame: what the program in the pane sees. */
	columns: number;
	/** The vertical border shared with a tiled neighbour (left first), or null when nothing sits beside the pane. */
	side: "left" | "right" | null;
}

type ZellijListed = {
	id: number;
	is_plugin: boolean;
	is_floating?: boolean;
	is_suppressed?: boolean;
	is_selectable?: boolean;
	tab_id: number;
	pane_x: number;
	pane_y: number;
	pane_columns: number;
	pane_rows: number;
	pane_content_columns: number;
};

const isListed = (p: unknown): p is ZellijListed => {
	if (typeof p !== "object" || p === null) return false;
	const o = p as Record<string, unknown>;
	const numbers = ["id", "tab_id", "pane_x", "pane_y", "pane_columns", "pane_rows", "pane_content_columns"];
	return numbers.every(k => typeof o[k] === "number") && typeof o.is_plugin === "boolean";
};

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

/**
 * Terminal pane `id` in `zellij action list-panes --json` output; null when it is missing, floating, hidden, or the
 * output is not that JSON. A neighbour is a tiled, shown, selectable pane of the same tab touching its left or right edge.
 */
export function zellijPane(json: string, id: number): ZellijPane | null {
	const all = parseJson(json);
	if (!Array.isArray(all)) return null;
	const panes = all.filter(isListed);
	const own = panes.find(p => !p.is_plugin && p.id === id);
	if (!own || own.is_floating || own.is_suppressed) return null;
	const beside = (edge: (p: ZellijListed) => boolean) =>
		panes.some(
			p =>
				p !== own &&
				p.tab_id === own.tab_id &&
				!p.is_floating &&
				!p.is_suppressed &&
				p.is_selectable !== false &&
				p.pane_y < own.pane_y + own.pane_rows &&
				own.pane_y < p.pane_y + p.pane_rows &&
				edge(p),
		);
	const side = beside(p => p.pane_x + p.pane_columns === own.pane_x)
		? "left"
		: beside(p => p.pane_x === own.pane_x + own.pane_columns)
			? "right"
			: null;
	return { tab: own.tab_id, columns: own.pane_content_columns, side };
}

/** Pane-area columns (`viewport_columns`) of tab `tab` in `zellij action list-tabs --json` output, or null. */
export function zellijTabColumns(json: string, tab: number): number | null {
	const all = parseJson(json);
	if (!Array.isArray(all)) return null;
	for (const t of all) {
		if (typeof t !== "object" || t === null || !("tab_id" in t) || t.tab_id !== tab) continue;
		const n = "viewport_columns" in t ? t.viewport_columns : null;
		return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
	}
	return null;
}

/** `zellij action resize` argv moving terminal pane `id`'s `side` border one step: outwards to grow, inwards to shrink. */
export function zellijResizeArgv(id: number, grow: boolean, side: "left" | "right"): string[] {
	return ["zellij", "action", "resize", grow ? "increase" : "decrease", side, "--pane-id", `terminal_${id}`];
}

/**
 * The Zellij sizer for the pane `ZELLIJ_PANE_ID` names, or null outside Zellij. Zellij resizes in steps and only says
 * where a pane landed when asked, so a resize is: read the pane, step its border, read it again. Never touches focus.
 */
export function zellijSizer(env: Record<string, string | undefined>, run: Host["run"]): PaneSizer | null {
	const raw = env.ZELLIJ_PANE_ID;
	if (env.ZELLIJ === undefined || !raw || !/^\d+$/.test(raw)) return null;
	const id = Number(raw);
	const ask = async <T>(argv: string[], parse: (stdout: string) => T | null): Promise<T | null> => {
		const r = await run(argv, { timeoutMs: 3_000 });
		return r.exitCode === 0 ? parse(r.stdout) : null;
	};
	const pane = () => ask(ZELLIJ_LIST_PANES, out => zellijPane(out, id));
	let step = 0;
	const sizer: PaneSizer = {
		async window() {
			const p = await pane();
			if (!p?.side) return null;
			const columns = await ask(ZELLIJ_LIST_TABS, out => zellijTabColumns(out, p.tab));
			if (columns === null) return null;
			step = columns * ZELLIJ_STEP;
			return { columns, step, pane: p.columns };
		},
		async resize(columns, signal, onStep) {
			if (!step && !(await sizer.window().catch(() => null))) return null;
			const p = await pane().catch(() => null);
			if (!p?.side) return null;
			const n = Math.max(-ZELLIJ_MAX_STEPS, Math.min(ZELLIJ_MAX_STEPS, Math.round((columns - p.columns) / step)));
			for (let i = 0; i < Math.abs(n); i++) {
				if (signal?.aborted) return null;
				onStep?.(p.columns + (i + 1) * Math.sign(n) * step);
				// A step that timed out may still have moved the pane: like a refused later step, it ends the steps.
				const r = await run(zellijResizeArgv(id, n > 0, p.side), { timeoutMs: 3_000 }).catch(() => null);
				if (r?.exitCode === 0) continue;
				if (i === 0 && r) return null;
				break;
			}
			if (signal?.aborted) return null;
			if (n === 0) return { columns: p.columns, readBack: true };
			const landed = await pane();
			if (!landed) throw new Error("zellij action list-panes failed after resizing the pane");
			return { columns: landed.columns, readBack: true };
		},
	};
	return sizer;
}

/** Timer primitives, injectable for tests. */
export interface Clock {
	now(): number;
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	setInterval(fn: () => void, ms: number): unknown;
	clearInterval(handle: unknown): void;
}

export const realClock: Clock = {
	now: () => Date.now(),
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>),
	setInterval: (fn, ms) => setInterval(fn, ms),
	clearInterval: h => clearInterval(h as ReturnType<typeof setInterval>),
};

/** Output cap per stream of a spawned program. */
export const OUTPUT_CAP = 8 * 1024 * 1024;

/** Clipboard program for a platform: `which` tells whether an executable exists. Pure, for tests. */
export function clipboardCommand(
	platform: "win32" | "darwin" | "linux",
	which: (cmd: string) => string | null,
	env: (name: string) => string | undefined,
): { argv: string[]; encode: (text: string) => Uint8Array } | null {
	const utf8 = (t: string) => new TextEncoder().encode(t);
	if (platform === "win32") {
		// clip.exe reads UTF-16LE when the input starts with a BOM.
		return {
			argv: ["clip.exe"],
			encode: t => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, "utf16le")])),
		};
	}
	if (platform === "darwin") return which("pbcopy") ? { argv: ["pbcopy"], encode: utf8 } : null;
	if (env("WAYLAND_DISPLAY") && which("wl-copy")) return { argv: ["wl-copy"], encode: utf8 };
	if (which("xclip")) return { argv: ["xclip", "-selection", "clipboard", "-in"], encode: utf8 };
	if (which("wl-copy")) return { argv: ["wl-copy"], encode: utf8 };
	return null;
}

async function readCapped(
	stream: ReadableStream<Uint8Array> | undefined,
	cap: number,
): Promise<{ text: string; truncated: boolean }> {
	if (!stream) return { text: "", truncated: false };
	const chunks: Uint8Array[] = [];
	let size = 0;
	let truncated = false;
	const reader = stream.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (truncated) continue;
		if (size + value.length > cap) {
			chunks.push(value.slice(0, cap - size));
			size = cap;
			truncated = true;
		} else {
			chunks.push(value);
			size += value.length;
		}
	}
	return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
}

/** State file updates in this process, one chain per file (two hosts on one file wait for each other). */
const stateWrites = new Map<string, Promise<unknown>>();

/**
 * Take `lock` (created exclusively) for a state file update across processes; resolves with its release. Waits up to
 * 2 s; a lock older than 10 s is left over from a crash and taken over; after 2 s the update goes ahead anyway.
 */
async function lockFile(lock: string): Promise<() => Promise<void>> {
	for (let i = 0; i < 80; i++) {
		try {
			await (await open(lock, "wx", 0o600)).close();
			return () => unlink(lock).catch(() => {});
		} catch {
			const age = await stat(lock).then(
				s => Date.now() - s.mtimeMs,
				() => 0,
			);
			if (age > 10_000) await unlink(lock).catch(() => {});
			else await new Promise(r => setTimeout(r, 25));
		}
	}
	return async () => {};
}

export class NodeHost implements PaneHost {
	readonly platform: "win32" | "darwin" | "linux";
	private cwdValue: string;
	private sessionValue = "pane";
	private light = false;
	private repaintQueued = false;
	private disposed = false;
	/** Output cap per stream; lowered by tests. */
	outputCap = OUTPUT_CAP;
	private stateFile: string | undefined;
	/** State without a file (the demo pane, or a `hello` without `stateFile`). */
	private memory: Record<string, unknown> = {};

	constructor(
		private hooks: HostHooks,
		private clock: Clock = realClock,
		private environment: Record<string, string | undefined> = process.env,
		platform: NodeJS.Platform = process.platform,
		cwd: string = process.cwd(),
	) {
		this.platform = platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux";
		this.cwdValue = cwd;
	}

	setCwd(cwd: string): void {
		this.cwdValue = cwd;
	}
	setLight(light: boolean): void {
		this.light = light;
	}
	setSessionId(id: string): void {
		this.sessionValue = id;
	}
	setStateFile(file: string | undefined): void {
		this.stateFile = file;
	}

	/** The state file's object; {} when it is missing or not a JSON object. */
	private async readState(file: string): Promise<Record<string, unknown>> {
		try {
			const value: unknown = JSON.parse(await readFile(file, "utf8"));
			return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
		} catch {
			return {};
		}
	}

	async loadState(key: "visits"): Promise<unknown> {
		return this.stateFile ? (await this.readState(this.stateFile))[key] : this.memory[key];
	}

	/**
	 * Read the file, apply `update` to the key's stored value, write a temp file (mode 0600: it lists visited folders)
	 * and rename it over the file. Updates of one file run one at a time in this process, and under a lock file
	 * (`<file>.lock`) across processes, so two panes never lose each other's change. A symlinked state file is written
	 * through to its target; a failed rename leaves no temp file behind.
	 */
	updateState(key: "visits", update: (stored: unknown) => unknown): Promise<unknown> {
		const file = this.stateFile;
		if (!file) {
			this.memory[key] = update(this.memory[key]);
			return Promise.resolve(this.memory[key]);
		}
		const write = async () => {
			const target = await realpath(file).catch(() => file);
			await mkdir(dirname(target), { recursive: true });
			const unlock = await lockFile(`${target}.lock`);
			try {
				const all = await this.readState(target);
				all[key] = update(all[key]);
				const tmp = `${target}.${process.pid}.tmp`;
				try {
					await writeFile(tmp, `${JSON.stringify(all, null, "\t")}\n`, { encoding: "utf8", mode: 0o600 });
					await chmod(tmp, 0o600);
					await rename(tmp, target);
				} catch (err) {
					await unlink(tmp).catch(() => {});
					throw err;
				}
				return all[key];
			} finally {
				await unlock();
			}
		};
		const done = (stateWrites.get(file) ?? Promise.resolve()).then(write);
		stateWrites.set(
			file,
			done.catch(() => {}),
		);
		return done;
	}

	/** Stop scheduling repaints. */
	dispose(): void {
		this.disposed = true;
		for (const child of this.children) this.killTree(child);
		this.children.clear();
	}

	async list(dir: string): Promise<HostEntry[]> {
		const dirents = await readdir(dir, { withFileTypes: true });
		return Promise.all(
			dirents.map(async (d): Promise<HostEntry> => {
				const isLink = d.isSymbolicLink();
				let mtimeMs = 0;
				let size = 0;
				try {
					const st = await lstat(join(dir, d.name));
					mtimeMs = st.mtimeMs;
					size = st.size;
				} catch {}
				return {
					name: d.name,
					kind: d.isDirectory() ? "dir" : d.isFile() || isLink ? "file" : "other",
					mtimeMs,
					size,
					isLink,
				};
			}),
		);
	}

	async stat(path: string): Promise<HostStat> {
		const st = await stat(path);
		return {
			kind: st.isDirectory() ? "dir" : st.isFile() ? "file" : "other",
			size: st.size,
			mtimeMs: st.mtimeMs,
			isLink: false,
		};
	}

	read(path: string): Promise<string> {
		return readFile(path, "utf8");
	}

	/** Processes `run` started that are still running (each the leader of its own process group on POSIX). */
	private children = new Set<{ pid: number; kill(): void }>();

	/** Stop a `run` child and, on POSIX, everything it started (its process group): `find` and its `grep` batch. */
	private killTree(proc: { pid: number; kill(): void }): void {
		try {
			if (this.platform === "win32") proc.kill();
			else process.kill(-proc.pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}

	/**
	 * Spawn without a shell, in a process group of its own on POSIX (`detached`: setsid). Rejects when the program
	 * cannot be started or `timeoutMs` elapsed; the child and every process it started are then killed, and so are the
	 * ones still running when the host is disposed. Openers that must outlive the pane leave the group themselves
	 * (`setsid -f`, `open`, a tmux window), so they survive.
	 */
	async run(argv: string[], init?: { timeoutMs?: number; env?: Record<string, string> }): Promise<RunResult> {
		const proc = Bun.spawn(argv, {
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, ...init?.env },
			windowsHide: true,
			detached: this.platform !== "win32",
		});
		this.children.add(proc);
		let timedOut = false;
		const timer = init?.timeoutMs
			? setTimeout(() => {
					timedOut = true;
					this.killTree(proc);
				}, init.timeoutMs)
			: null;
		try {
			const [out, err, exitCode] = await Promise.all([
				readCapped(proc.stdout as ReadableStream<Uint8Array>, this.outputCap),
				readCapped(proc.stderr as ReadableStream<Uint8Array>, this.outputCap),
				proc.exited,
			]);
			if (timedOut) throw new Error(`${argv[0]} timed out after ${init?.timeoutMs} ms`);
			return { exitCode, stdout: out.text, stderr: err.text, isStdoutTruncated: out.truncated };
		} finally {
			if (timer) clearTimeout(timer);
			this.children.delete(proc);
		}
	}

	env(name: string): string | undefined {
		return this.environment[name];
	}
	cwd(): string {
		return this.cwdValue;
	}
	sessionId(): string {
		return this.sessionValue;
	}
	now(): number {
		return this.clock.now();
	}
	after(ms: number, fn: () => void): Timer {
		const h = this.clock.setTimeout(fn, ms);
		return { cancel: () => this.clock.clearTimeout(h) };
	}
	every(ms: number, fn: () => void): Timer {
		const h = this.clock.setInterval(fn, ms);
		return { cancel: () => this.clock.clearInterval(h) };
	}
	toast(text: string): void {
		this.hooks.toast(text);
	}

	/** OSC 52 to the terminal (where there is one) plus the platform clipboard program; true when either worked. */
	async copy(text: string): Promise<boolean> {
		let ok = false;
		try {
			ok = this.hooks.writeTerminal(`\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`);
		} catch {}
		const cmd = clipboardCommand(
			this.platform,
			c => Bun.which(c),
			n => this.env(n),
		);
		if (cmd) {
			try {
				const p = Bun.spawn(cmd.argv, { stdin: "pipe", stdout: "ignore", stderr: "ignore", windowsHide: true });
				p.stdin.write(cmd.encode(text));
				await p.stdin.end();
				if ((await p.exited) === 0) ok = true;
			} catch {}
		}
		return ok;
	}

	/** Coalesced: any number of calls within a tick give one `repaint`. */
	invalidate(): void {
		if (this.repaintQueued || this.disposed) return;
		this.repaintQueued = true;
		this.clock.setTimeout(() => {
			this.repaintQueued = false;
			if (!this.disposed) this.hooks.repaint();
		}, 0);
	}

	isLight(): boolean {
		return this.light;
	}

	/** `fs.watch` on each file's directory, filtered to the wanted names. */
	watch(paths: string[], onChange: (path: string) => void): () => void {
		const byDir = new Map<string, Set<string>>();
		for (const p of paths) {
			const dir = dirname(p);
			const names = byDir.get(dir) ?? new Set<string>();
			names.add(p.slice(dir.length + 1));
			byDir.set(dir, names);
		}
		const watchers: ReturnType<typeof fsWatch>[] = [];
		for (const [dir, names] of byDir) {
			try {
				const w = fsWatch(dir, (_event, filename) => {
					const name = filename === null ? "" : String(filename);
					if (names.has(name)) onChange(join(dir, name).replace(/\\/g, "/"));
				});
				w.on("error", () => {});
				watchers.push(w);
			} catch {}
		}
		return () => {
			for (const w of watchers) w.close();
		};
	}

	async openPane(opts: { title: string; focus?: boolean }): Promise<void> {
		this.hooks.openPane(opts);
	}
	async closePane(): Promise<void> {
		this.hooks.closePane();
	}
	async focusPane(key: FocusKey): Promise<void> {
		this.hooks.focusPane(key);
	}
	saveColumn(column: Options["column"]): void {
		this.hooks.saveColumn(column);
	}
}
