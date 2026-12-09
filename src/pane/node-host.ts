// The real `Host` on Bun/Node for the standalone pane program.
import { watch as fsWatch } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FocusKey, Host, HostEntry, HostStat, RunResult, Timer } from "../host";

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
	/** Write raw bytes to the terminal (OSC 52 clipboard). */
	writeTerminal(s: string): void;
}

/** A `Host` the app can feed with what it learns over IPC. */
export interface PaneHost extends Host {
	setCwd(cwd: string): void;
	setLight(light: boolean): void;
	setSessionId(id: string): void;
}

/** Resizes the pane's own terminal pane while auto-sizing. Only tmux can (see docs/omp19-findings.md). */
export interface PaneSizer {
	/** Columns of the window the pane is in; null when it cannot be read. */
	windowColumns(): Promise<number | null>;
	/** Ask for `columns` columns; false when the request failed. */
	resize(columns: number): Promise<boolean>;
}

/** The tmux sizer for the pane `TMUX_PANE` names, or null outside tmux. One `tmux` call per question. */
export function tmuxSizer(env: Record<string, string | undefined>, run: Host["run"]): PaneSizer | null {
	const pane = env.TMUX_PANE;
	if (!env.TMUX || !pane) return null;
	return {
		async windowColumns() {
			const r = await run(["tmux", "display-message", "-p", "-t", pane, "#{window_width}"], { timeoutMs: 3_000 });
			const n = Number(r.stdout.trim());
			return r.exitCode === 0 && Number.isInteger(n) && n > 0 ? n : null;
		},
		async resize(columns) {
			const r = await run(["tmux", "resize-pane", "-t", pane, "-x", String(columns)], { timeoutMs: 3_000 });
			return r.exitCode === 0;
		},
	};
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

export class NodeHost implements PaneHost {
	readonly platform: "win32" | "darwin" | "linux";
	private cwdValue: string;
	private sessionValue = "pane";
	private light = false;
	private repaintQueued = false;
	private disposed = false;
	/** Output cap per stream; lowered by tests. */
	outputCap = OUTPUT_CAP;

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

	/** Stop scheduling repaints. */
	dispose(): void {
		this.disposed = true;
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

	/** Spawn without a shell. Rejects when the program cannot be started or `timeoutMs` elapsed (it is then killed). */
	async run(argv: string[], init?: { timeoutMs?: number; env?: Record<string, string> }): Promise<RunResult> {
		const proc = Bun.spawn(argv, {
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, ...init?.env },
			windowsHide: true,
		});
		let timedOut = false;
		const timer = init?.timeoutMs
			? setTimeout(() => {
					timedOut = true;
					proc.kill();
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

	/** OSC 52 to the terminal plus the platform clipboard program; true when either worked. */
	async copy(text: string): Promise<boolean> {
		let ok = false;
		try {
			this.hooks.writeTerminal(`\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`);
			ok = true;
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
}
