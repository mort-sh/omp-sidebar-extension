// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler): the `World` harness
// of tests/surfaces.test.tsx, rebuilt as a fake `Host` plus a manual clock.
import { NEWEST_SH } from "../src/constants";
import { FileTreeController, type ToolCall, type ToolResult } from "../src/controller";
import {
	DEFAULT_OPTIONS,
	type FocusKey,
	type Host,
	type HostEntry,
	type HostStat,
	type Options,
	type RunResult,
	type Timer,
} from "../src/host";
import type { PaneView, TreeView } from "../src/view";
import { view } from "../src/view";

export type World = {
	os: "darwin" | "linux" | "win32";
	env: Record<string, string>;
	cwd: string;
	top: string;
	dirs: Record<string, [string, "file" | "dir"][]>;
	status: string;
	numstat: string;
	exits?: Record<string, [number, string]>;
	delays?: Record<string, number[]>;
	/** Milliseconds each successive read of a file waits before returning (the text it read before waiting). */
	readDelays?: Record<string, number[]>;
	denied?: string[];
	heads?: string[];
	tool?: (e: any) => unknown;
	find?: string;
	theme?: { toml: string; mtimeMs: number };
	du?: Record<string, string>;
	duDelays?: number[];
	links?: string[];
	files?: Record<string, string>;
	mtimes?: Record<string, number>;
	/** Exit code of every newest-file scan (`sh -c NEWEST_SH`); absent = the scan works over `dirs` and `mtimes`. */
	newestExit?: number;
	/** Line and file count scans (`find <dir>/. ...`) throw this many times first, as a timed-out run does. */
	countThrows?: number;
	/** Milliseconds each successive line or file count scan takes. */
	countDelays?: number[];
	/** Folders whose line and file count scans always throw. */
	countFail?: string[];
	/** The host's saved state (`loadState` / `updateState`); worlds that share this object share it across sessions. */
	state?: Record<string, unknown>;
	/** `zoxide query --list --score` output; absent = zoxide is not installed (the run throws). */
	zoxide?: string;
	/** Milliseconds each zoxide run takes. */
	zoxideDelay?: number;
};

export type Ran = string[][];

type Scheduled = { due: number; fn: () => void; every: number; dead: boolean; wake?: () => void };

/** Manual clock: `advance(ms)` runs due `after`/`every` timers in order; `settle()` flushes pending promises. */
export class FakeClock {
	t = 1_800_000_000_000;
	private timers: Scheduled[] = [];

	now = () => this.t;

	after(ms: number, fn: () => void): Timer {
		const s: Scheduled = { due: this.t + ms, fn, every: 0, dead: false };
		this.timers.push(s);
		return {
			cancel: () => {
				s.dead = true;
			},
		};
	}

	every(ms: number, fn: () => void): Timer {
		const s: Scheduled = { due: this.t + ms, fn, every: ms, dead: false };
		this.timers.push(s);
		return {
			cancel: () => {
				s.dead = true;
			},
		};
	}

	sleep(ms: number): Promise<void> {
		return new Promise(resolve => {
			this.timers.push({ due: this.t + ms, fn: resolve, every: 0, dead: false });
		});
	}

	async settle(rounds = 25): Promise<void> {
		for (let i = 0; i < rounds; i++) await new Promise(r => setImmediate(r));
	}

	async advance(ms: number): Promise<void> {
		const target = this.t + ms;
		for (;;) {
			this.timers = this.timers.filter(s => !s.dead);
			const next = this.timers.filter(s => s.due <= target).sort((a, b) => a.due - b.due)[0];
			if (!next) break;
			this.t = Math.max(this.t, next.due);
			if (next.every) next.due += next.every;
			else next.dead = true;
			next.fn();
			await this.settle(6);
		}
		this.t = target;
		await this.settle();
	}
}

/** Fake host over a {@link World}; records everything the controller asks for. */
export class TestHost implements Host {
	readonly platform: "win32" | "darwin" | "linux";
	opens: { title: string; focus?: boolean }[] = [];
	closes = 0;
	focuses: FocusKey[] = [];
	copied: string[] = [];
	/** Every `saveColumn` call, in order. */
	savedColumns: Options["column"][] = [];
	envs: Record<string, string>[] = [];
	watches: { paths: string[]; onChange: (p: string) => void }[] = [];
	invalidations = 0;
	/** Set by `mount`: repaint hook, called on every `invalidate()`. */
	onInvalidate: (() => void) | null = null;
	light = false;

	constructor(
		public w: World,
		public ran: Ran,
		public clock: FakeClock,
	) {
		this.platform = w.os;
	}

	private norm = (p: string) => p.replace(/\\/g, "/").replace(/^.*?(?=[A-Za-z]:\/)/, "");
	private isTheme = (p: string) => p.replace(/\\/g, "/").endsWith("/.local/state/omarchy/current/theme/colors.toml");
	private dirOf = (p: string) => this.w.dirs[p] ?? this.w.dirs[p.replace(/^[A-Za-z]:/, "")];

	async list(dir: string): Promise<HostEntry[]> {
		const w = this.w;
		const path = this.norm(dir);
		const bare = path.replace(/^[A-Za-z]:/, "");
		if (w.denied?.includes(bare)) throw new Error(`EACCES: permission denied, scandir '${path}'`);
		const kids = this.dirOf(path);
		if (!kids) throw new Error(`ENOENT ${dir}`);
		const value: HostEntry[] = kids.map(([name, kind]) => ({
			name,
			kind,
			size: 1,
			mtimeMs: w.mtimes?.[`${bare}/${name}`] ?? 1_700_000_000_000,
			isLink: w.links?.includes(`${bare}/${name}`) ?? false,
		}));
		const delay = w.delays?.[bare]?.shift();
		if (delay) await this.clock.sleep(delay);
		return value;
	}

	async stat(path: string): Promise<HostStat> {
		const w = this.w;
		if (this.isTheme(path)) {
			this.ran.push(["theme-stat"]);
			if (!w.theme) throw new Error(`ENOENT ${path}`);
			return { kind: "file", size: w.theme.toml.length, mtimeMs: w.theme.mtimeMs, isLink: false };
		}
		const p = this.norm(path);
		const parent = p.slice(0, p.lastIndexOf("/")) || "/";
		const name = p.slice(p.lastIndexOf("/") + 1);
		const hit = this.dirOf(p) ? "dir" : this.dirOf(parent)?.find(([n]) => n === name)?.[1];
		if (!hit) throw new Error(`ENOENT ${path}`);
		return { kind: hit, size: 1, mtimeMs: name === "a.ts" ? 1_800_000_000_500 : 1_700_000_000_000, isLink: false };
	}

	async read(path: string): Promise<string> {
		const w = this.w;
		if (w.theme && this.isTheme(path)) return w.theme.toml;
		const file = this.norm(path).replace(/^[A-Za-z]:/, "");
		if (w.files && file in w.files) {
			// The text is read now; a delay only holds it back, as a slow disk read returns what it read.
			const text = w.files[file] as string;
			const delay = w.readDelays?.[file]?.shift();
			if (delay) await this.clock.sleep(delay);
			return text;
		}
		throw new Error("no theme file");
	}

	async run(argv: string[], init?: { timeoutMs?: number; env?: Record<string, string> }): Promise<RunResult> {
		const w = this.w;
		this.ran.push([...argv]);
		if (init?.env) this.envs.push(init.env);
		const ok = (stdout: string): RunResult => ({ exitCode: 0, stdout, stderr: "", isStdoutTruncated: false });
		const exit = w.exits?.[argv[0] ?? ""];
		if (exit) return { exitCode: exit[0], stdout: "", stderr: exit[1], isStdoutTruncated: false };
		if (argv[0] === "find" && argv[1]?.endsWith("/.")) {
			const delay = w.countDelays?.shift();
			if (delay) await this.clock.sleep(delay);
			if (w.countFail?.some(d => argv[1] === `${d}/.`)) throw new Error("find timed out after 15000 ms");
			if (w.countThrows) {
				w.countThrows--;
				throw new Error("find timed out after 15000 ms");
			}
			return ok(this.counted(argv));
		}
		if (argv[0] === "find" && w.find !== undefined) return ok(w.find);
		if (argv[0] === "du") {
			const delay = w.duDelays?.shift();
			if (delay) await this.clock.sleep(delay);
			return ok(w.du?.[argv.at(-1) ?? ""] ?? "");
		}
		if (argv[0] === "uname") return ok(w.os === "darwin" ? "Darwin\n" : "Linux\n");
		if (argv[0] === "zoxide") {
			if (w.zoxideDelay) await this.clock.sleep(w.zoxideDelay);
			if (w.zoxide === undefined) throw new Error("spawn zoxide ENOENT");
			return ok(w.zoxide);
		}
		if (argv[0] === "sh" && argv[2] === NEWEST_SH) {
			if (w.newestExit)
				return { exitCode: w.newestExit, stdout: "", stderr: "find failed", isStdoutTruncated: false };
			return ok(this.newest(argv[4] ?? "", argv.slice(6)));
		}
		if (argv[0] === "sh") return ok("missing\n");
		if (argv[0] === "git") {
			const verb = argv.slice(4).find(a => !a.startsWith("-"));
			if (verb === "rev-parse" && argv.at(-1) === "HEAD")
				return ok(`${(w.heads && w.heads.length > 1 ? w.heads.shift() : w.heads?.[0]) ?? ""}\n`);
			if (verb === "rev-parse")
				return w.top
					? ok(`\n${w.top}\n`)
					: { exitCode: 128, stdout: "", stderr: "not a git repository", isStdoutTruncated: false };
			if (verb === "status") return ok(w.status);
			if (verb === "diff") return ok(w.numstat);
			if (verb === "ls-files") {
				const files: string[] = [];
				for (const [dir, kids] of Object.entries(w.dirs))
					for (const [name, kind] of kids)
						if (kind === "file" && dir.startsWith(w.top)) files.push(`${dir}/${name}`.slice(w.top.length + 1));
				return ok(files.join("\0"));
			}
			return ok("");
		}
		return ok("");
	}

	/** What `NEWEST_SH` prints for this world: `<secs> <folder>` per folder with files below it. */
	private newest(dir: string, args: string[]): string {
		const shallow = args[0] === "-maxdepth";
		const pruned = new Set(args.filter((_, i) => args[i - 1] === "-name"));
		const newest = new Map<string, number>();
		const walk = (d: string, chain: string[]) => {
			for (const [name, kind] of this.dirOf(d) ?? []) {
				const path = `${d}/${name}`;
				if (kind === "dir") {
					if (!shallow && !pruned.has(name)) walk(path, [...chain, path]);
					continue;
				}
				const secs = Math.floor((this.w.mtimes?.[path] ?? 1_700_000_000_000) / 1000);
				for (const c of chain) newest.set(c, Math.max(newest.get(c) ?? 0, secs));
			}
		};
		walk(dir, [dir]);
		return [...newest].map(([d, secs]) => `${secs} ${d}`).join("\n");
	}

	/**
	 * What `find <dir>/. [-maxdepth 1] <prune> -type f ...` prints for this world: `path:count` per file for the `loc`
	 * scan (`grep -cvIH` of the file's text in `files`: non-blank lines, 0 for a binary file with a NUL byte or a file
	 * with no text), or one path per file for the `files` scan. Links are not followed (`find` without `-L`).
	 */
	private counted(argv: string[]): string {
		const dir = (argv[1] ?? "").slice(0, -2);
		const shallow = argv.includes("-maxdepth");
		const pruned = new Set(argv.filter((_, i) => argv[i - 1] === "-name"));
		const skip = argv
			.filter((_, i) => argv[i - 1] === "-iname")
			.map(g => new RegExp(`^${g.replace(/[.]/g, "\\.").replace(/\*/g, ".*")}$`, "i"));
		const loc = argv.includes("-exec");
		const out: string[] = [];
		const walk = (d: string, rel: string) => {
			for (const [name, kind] of this.dirOf(d) ?? []) {
				const path = `${d}/${name}`;
				if (this.w.links?.includes(path)) continue;
				if (kind === "dir") {
					if (!shallow && !pruned.has(name)) walk(path, `${rel}${name}/`);
					continue;
				}
				const shown = `${dir}/./${rel}${name}`;
				if (!loc) out.push(shown);
				else if (!skip.some(r => r.test(name))) {
					const text = this.w.files?.[path] ?? "";
					const lines = text.includes("\0") ? 0 : text.split("\n").filter(l => l.trim() !== "").length;
					out.push(`${shown}:${lines}`);
				}
			}
		};
		walk(dir, "");
		return out.length ? `${out.join("\n")}\n` : "";
	}

	env(name: string): string | undefined {
		return this.w.env[name];
	}
	cwd(): string {
		return this.w.cwd;
	}
	sessionId(): string {
		return "test-session";
	}
	now(): number {
		return this.clock.t;
	}
	after(ms: number, fn: () => void): Timer {
		return this.clock.after(ms, fn);
	}
	every(ms: number, fn: () => void): Timer {
		return this.clock.every(ms, fn);
	}
	toast(text: string): void {
		this.ran.push(["toast", text]);
	}
	async copy(text: string): Promise<boolean> {
		this.copied.push(text);
		return true;
	}
	invalidate(): void {
		this.invalidations++;
		this.onInvalidate?.();
	}
	isLight(): boolean {
		return this.light;
	}
	watch(paths: string[], onChange: (p: string) => void): () => void {
		const entry = { paths, onChange };
		this.watches.push(entry);
		return () => {
			this.watches = this.watches.filter(x => x !== entry);
		};
	}
	async openPane(opts: { title: string; focus?: boolean }): Promise<void> {
		this.opens.push(opts);
	}
	async closePane(): Promise<void> {
		this.closes++;
	}
	async focusPane(key: FocusKey): Promise<void> {
		this.focuses.push(key);
	}
	async loadState(key: "visits"): Promise<unknown> {
		return this.w.state?.[key];
	}
	async updateState(key: "visits", update: (stored: unknown) => unknown): Promise<unknown> {
		this.w.state ??= {};
		this.w.state[key] = update(this.w.state[key]);
		return this.w.state[key];
	}
	saveColumn(column: Options["column"]): void {
		this.savedColumns.push(column);
	}
}

export type Size = { columns: number; rows: number };
export const paneSize = (columns: number, rows = 40): Size => ({ columns, rows });

/** Build host + controller for a world; `options` override the upstream defaults. */
export function makeWorld(w: World, options: Partial<Options> = {}, ran: Ran = []) {
	const clock = new FakeClock();
	const host = new TestHost(w, ran, clock);
	const ctl = new FileTreeController(host, { ...DEFAULT_OPTIONS, ...options });
	return { w, ran, clock, host, ctl };
}

/** Start a session like upstream's `$.session.start` and wait for the first load. */
export async function start(world: ReturnType<typeof makeWorld>): Promise<void> {
	await world.ctl.sessionStart();
	await world.clock.settle();
}

const HEADER_IDS = ["up", "cwd", "refresh", "hidden", "size", "collapse", "autocollapse", "unselect"];

/** The mounted pane: stands in for upstream's `ui.mount` handle (draw, press, input, post, pointer, find). */
export class Pane {
	constructor(
		readonly world: ReturnType<typeof makeWorld>,
		public size: Size,
	) {
		// A mounted pane repaints on every state change, which also keeps the controller's viewport bookkeeping current.
		world.host.onInvalidate = () => {
			try {
				view(world.ctl, this.size);
			} catch (err) {
				this.errors.push(err);
			}
		};
		world.host.onInvalidate();
	}

	drawn(): PaneView {
		if (this.errors.length) throw this.errors[0];
		return view(this.world.ctl, this.size);
	}

	/** The tree view; throws in preview mode. */
	tree(): TreeView {
		const v = this.drawn();
		if (v.mode !== "tree") throw new Error("pane shows a preview");
		return v;
	}

	/** Rows client data of the current view (upstream: the `Client` element's props). */
	rowsOf() {
		return this.drawn().rows;
	}

	errors: unknown[] = [];

	private async fire(p: Promise<unknown>): Promise<void> {
		p.catch(err => this.errors.push(err));
		await this.world.clock.settle(3);
	}

	/** A button press by element key (header ids, `clear`, `back`, `edit`, `external`, `pv-*`, `nav-*`). */
	async press({ key }: { key: string }): Promise<void> {
		const c = this.world.ctl;
		if (HEADER_IDS.includes(key)) return this.fire(c.pressHeader(key));
		if (key === "clear") return this.fire(c.searchClear());
		if (key === "back" || key === "edit" || key === "external" || key.startsWith("pv-"))
			return this.fire(c.previewButton(key as "back"));
		if (key.startsWith("nav-")) return this.fire(c.navButton(key.slice(4) as "j"));
		throw new Error(`no button ${key}`);
	}

	/** Typing into the search box (`kind` change = live filter, submit = Enter). */
	async input({ text, kind = "submit" }: { key?: string; text: string; kind?: "change" | "submit" }): Promise<void> {
		const c = this.world.ctl;
		await this.fire(kind === "submit" ? c.searchSubmit(text) : c.searchInput(text));
	}

	/** A message from the rows client. */
	async post(data: {
		press?: string;
		key?: string;
		ctrl?: boolean;
		shift?: boolean;
		scrollTo?: number;
		copy?: string;
	}): Promise<void> {
		const c = this.world.ctl;
		if (typeof data.copy === "string") return this.fire(c.rowsCopy(data.copy, Boolean(data.shift)));
		if (typeof data.scrollTo === "number") return this.fire(Promise.resolve(c.rowsScrollTo(data.scrollTo)));
		if (typeof data.press === "string") return this.fire(c.rowsPress(data.press, data));
		if (typeof data.key === "string") return this.fire(c.rowsKey(data.key, data));
	}

	/** Pointer enter/leave on a header button (`button-<id>`). */
	async pointer({ type, in: key }: { type: "enter" | "leave"; in: string }): Promise<void> {
		this.world.ctl.headerHover(key.replace(/^button-/, ""), type === "enter");
		await this.world.clock.settle(3);
	}

	/** Find an element by key (only the ones the tests look for). */
	find({ key }: { key: string }): unknown {
		const v = this.drawn();
		if (v.mode === "preview") return key === "edit" ? (v.edit ?? undefined) : undefined;
		return key === "clear" ? (v.search.clear ?? undefined) : undefined;
	}

	unmount(): void {
		this.world.host.onInvalidate = null;
	}
}

export function mount(world: ReturnType<typeof makeWorld>, size: Size = paneSize(60)): Pane {
	return new Pane(world, size);
}

/** JSON of the drawn pane. Button `hint` tooltips are not drawn upstream, so they are left out. */
export function texts(pane: Pane): string {
	return JSON.stringify(pane.drawn(), function (this: { key?: string }, k, v) {
		if (k === "hint" && typeof this?.key === "string" && this.key.startsWith("button-")) return undefined;
		return v;
	});
}

/** Run a tool the way upstream's `$.tool.call({tool, ...})` did: toolStart, the world's scripted result, toolEnd. */
let toolId = 0;
export async function tool(world: ReturnType<typeof makeWorld>, e: any): Promise<void> {
	const id = `t${++toolId}`;
	const call: ToolCall =
		e.tool === "Bash" || e.tool === "PowerShell"
			? { id, kind: "shell", command: e.command }
			: e.tool === "Read"
				? { id, kind: "read", path: e.file_path }
				: e.tool === "Grep" || e.tool === "Glob"
					? { id, kind: "search" }
					: { id, kind: "write", path: e.file_path ?? e.notebook_path ?? "" };
	await world.ctl.toolStart(call);
	const r = (world.w.tool?.(e) ?? { result: { stdout: "", stderr: "" } }) as any;
	const out = r.result && typeof r.result === "object" ? r.result : {};
	const result: ToolResult = {
		isError: Boolean(r.isError),
		denied: Boolean(r.deny),
		stdout: typeof out.stdout === "string" ? out.stdout : undefined,
		filenames: out.filenames,
		backgroundTaskId: out.backgroundTaskId,
		gitOperation: out.gitOperation,
		isReadOnly: r.isReadOnly,
	};
	await world.ctl.toolEnd(id, result);
}

export const STAMP = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;
export const NERD = /[\u{e000}-\u{f8ff}\u{f0000}-\u{fffff}]/u;
export const shimmerText = (name: string, tone: string) => `"t":${JSON.stringify(name)},"sh":"${tone}"`;
/** A colour appears as a Seg `c` or as a `color` / `...Color` field (never as a bare palette entry). */
export const hasColor = (s: string, c: string) => new RegExp(`"(?:c|[a-zA-Z]*Color)":"${c}"`).test(s);
