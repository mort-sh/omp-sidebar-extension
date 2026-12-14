// Harness for app tests: xterm-headless terminal, in-memory IPC and a fake host on the manual clock.
import { Terminal as XTerm } from "@xterm/headless";
import { DEFAULT_OPTIONS, type Options } from "../src/host";
import { PaneApp, type Terminal, type Transport } from "../src/pane/app";
import type { HostHooks, PaneHost, PaneLanding, PaneSizer, PaneWindow } from "../src/pane/node-host";
import { stripSgr } from "../src/pane/render";
import type { OmpMessage, PaneMessage } from "../src/protocol";
import { FakeClock, type Ran, TestHost, type World } from "./world";

export class FakeTerminal implements Terminal {
	x: XTerm;
	writes: string[] = [];
	disposed = false;
	private pending: Promise<void> = Promise.resolve();
	private inputCb: ((d: string | Uint8Array) => void) | null = null;
	private resizeCb: (() => void) | null = null;

	constructor(
		public columns: number,
		public rows: number,
	) {
		this.x = new XTerm({ cols: columns, rows, allowProposedApi: true, scrollback: 0 });
	}

	write(s: string): void {
		this.writes.push(s);
		this.pending = this.pending.then(() => new Promise<void>(r => this.x.write(s, r)));
	}
	onResize(cb: () => void): () => void {
		this.resizeCb = cb;
		return () => {
			this.resizeCb = null;
		};
	}
	onInput(cb: (d: string | Uint8Array) => void): () => void {
		this.inputCb = cb;
		return () => {
			this.inputCb = null;
		};
	}
	dispose(): void {
		this.disposed = true;
	}

	/** Type/click: deliver raw input bytes to the app. */
	send(data: string | Uint8Array): void {
		this.inputCb?.(data);
	}
	/** Like a real terminal (and tmux), a resize to the same size reports nothing. */
	resize(columns: number, rows: number): void {
		if (columns === this.columns && rows === this.rows) return;
		this.columns = columns;
		this.rows = rows;
		this.x.resize(columns, rows);
		this.resizeCb?.();
	}
	/** The visible rows of the active buffer, right-trimmed. */
	async screen(): Promise<string[]> {
		await this.pending;
		const buf = this.x.buffer.active;
		return Array.from({ length: this.rows }, (_, y) => buf.getLine(y)?.translateToString(true) ?? "");
	}
	get alternate(): boolean {
		return this.x.buffer.active.type === "alternate";
	}
	get modes() {
		return this.x.modes;
	}
}

export class MemTransport implements Transport {
	sent: PaneMessage[] = [];
	closed = false;
	private onMsg: ((m: OmpMessage) => void) | null = null;
	private onCloseCb: (() => void) | null = null;
	send(msg: PaneMessage): void {
		this.sent.push(msg);
	}
	onMessage(cb: (m: OmpMessage) => void): void {
		this.onMsg = cb;
	}
	onClose(cb: () => void): void {
		this.onCloseCb = cb;
	}
	close(): void {
		this.closed = true;
	}
	/** The omp side sends a message. */
	emit(m: OmpMessage): void {
		this.onMsg?.(m);
	}
	disconnect(): void {
		this.onCloseCb?.();
	}
	of<T extends PaneMessage["t"]>(t: T): Extract<PaneMessage, { t: T }>[] {
		return this.sent.filter(m => m.t === t) as Extract<PaneMessage, { t: T }>[];
	}
}

/** TestHost wired to the app's hooks like NodeHost: coalesced repaint, pane control, toasts. */
export class PaneTestHost extends TestHost implements PaneHost {
	private queued = false;
	constructor(
		w: World,
		ran: Ran,
		clock: FakeClock,
		private hooks: HostHooks,
	) {
		super(w, ran, clock);
	}
	setCwd(cwd: string): void {
		this.w.cwd = cwd;
	}
	setLight(light: boolean): void {
		this.light = light;
	}
	setSessionId(): void {}
	setStateFile(): void {}
	override invalidate(): void {
		if (this.queued) return;
		this.queued = true;
		queueMicrotask(() => {
			this.queued = false;
			this.hooks.repaint();
		});
	}
	override toast(text: string): void {
		super.toast(text);
		this.hooks.toast(text);
	}
	override async openPane(o: { title: string; focus?: boolean }): Promise<void> {
		await super.openPane(o);
		this.hooks.openPane(o);
	}
	override async closePane(): Promise<void> {
		await super.closePane();
		this.hooks.closePane();
	}
	override async focusPane(key: "nav-o" | "q" | "edit" | "back"): Promise<void> {
		await super.focusPane(key);
		this.hooks.focusPane(key);
	}
	override saveColumn(column: Options["column"]): void {
		super.saveColumn(column);
		this.hooks.saveColumn(column);
	}
}

export type Booted = Awaited<ReturnType<typeof boot>>;

/** Start an app on a world; sends `hello` and waits for the first frame. */
export async function boot(
	w: World,
	opts: {
		options?: Partial<Options>;
		columns?: number;
		rows?: number;
		ompColumns?: number;
		env?: Record<string, string | undefined>;
		/**
		 * Auto-sizing: `hello` carries `autosize`, and the pane gets a fake sizer over this window (or none): tmux-like, or
		 * Zellij-like with `zellij`. `stale`: the pane also inherited the variables of a tmux or Zellij pane around (or
		 * inside) its own, 200 columns wide; tmux sizers come first, as `paneSizers` lists them.
		 */
		autosize?: {
			size: number;
			window: number | null;
			zellij?: ZellijOpts;
			stale?: "tmux" | "zellij";
			limits?: { min?: number; max?: number };
		} & SizerOpts;
	} = {},
) {
	const clock = new FakeClock();
	const ran: Ran = [];
	const term = new FakeTerminal(opts.columns ?? 48, opts.rows ?? 30);
	const transport = new MemTransport();
	const a = opts.autosize;
	const sizer = a?.window && !a.zellij ? new FakeSizer(term, clock, a.window, a) : null;
	const zellij = a?.window && a.zellij ? new FakeZellijSizer(term, clock, a.window, a.zellij) : null;
	const stale =
		a?.stale === "tmux"
			? new FakeSizer(term, clock, 240, { pane: 200 })
			: a?.stale === "zellij"
				? new FakeZellijSizer(term, clock, 240, { pane: 200 })
				: null;
	const sizers = [a?.stale === "tmux" ? stale : null, sizer, zellij, a?.stale === "zellij" ? stale : null].filter(
		(s): s is FakeSizer | FakeZellijSizer => s !== null,
	);
	let host!: PaneTestHost;
	let exitCode: number | null = null;
	const app = new PaneApp({
		terminal: term,
		transport,
		makeHost: hooks => {
			host = new PaneTestHost(w, ran, clock, hooks);
			return host;
		},
		makeSizers: () => sizers,
		onExit: c => {
			exitCode = c;
		},
		env: { COLORTERM: "truecolor", ...opts.env },
	});
	await app.start();
	transport.emit({
		t: "hello",
		options: { ...DEFAULT_OPTIONS, ...opts.options },
		cwd: w.cwd,
		sessionId: "s1",
		light: false,
		columns: opts.ompColumns ?? 200,
		...(opts.autosize ? { autosize: { size: opts.autosize.size, ...opts.autosize.limits } } : {}),
	});
	await clock.settle();
	return { app, term, transport, clock, ran, host, w, sizer, zellij, stale, exit: () => exitCode };
}

/** How the fake tmux treats `resize-pane`. */
export type SizerOpts = {
	/** `resize-pane` exits non-zero. */
	failResize?: boolean;
	/** tmux grants at most this many columns (the other panes' minimum widths). */
	max?: number;
	/** tmux accepts the request and changes nothing. */
	ignore?: boolean;
	/** Milliseconds (manual clock) before tmux applies the request. */
	delay?: number;
	/** Milliseconds (manual clock) a window read takes. */
	windowMs?: number;
	/** The width tmux reports for the pane the variables name; default: this terminal's (it is the pane's own). */
	pane?: number;
};

/** A tmux pane in a window `windowWidth` columns wide: records what it is asked and resizes the fake terminal. */
export class FakeSizer implements PaneSizer {
	resizes: number[] = [];
	queries = 0;
	constructor(
		private term: FakeTerminal,
		private clock: FakeClock,
		public windowWidth: number,
		public opts: SizerOpts = {},
	) {}
	async window(): Promise<PaneWindow | null> {
		this.queries++;
		if (this.opts.windowMs) await this.clock.sleep(this.opts.windowMs);
		return { columns: this.windowWidth, step: 1, pane: this.opts.pane ?? this.term.columns };
	}
	async resize(columns: number, _signal?: AbortSignal, onStep?: (reach: number) => void): Promise<PaneLanding | null> {
		this.resizes.push(columns);
		const o = this.opts;
		if (o.failResize) return null;
		onStep?.(columns);
		const apply = () => {
			if (!o.ignore) this.term.resize(Math.min(columns, o.max ?? Number.POSITIVE_INFINITY), this.term.rows);
		};
		if (o.delay) void this.clock.sleep(o.delay).then(apply);
		else apply();
		return { columns, readBack: false };
	}
}

/** How the fake Zellij treats its panes. */
export type ZellijOpts = {
	/** The pane has no tiled neighbour, or `list-panes` is missing (before 0.44.0): the sizer reads no window. */
	noWindow?: boolean;
	/** `zellij action resize` exits non-zero. */
	failResize?: boolean;
	/** The neighbour cannot shrink further: the pane gets at most this many columns. */
	max?: number;
	/** Zellij rounds its layout its own way: lands at `round(width + skew)` where the sizer's arithmetic says `width`. */
	skew?: number;
	/** Milliseconds (manual clock) each `resize` step takes to run. */
	stepMs?: number;
	/** Milliseconds (manual clock) a window read takes (`list-panes` + `list-tabs`). */
	windowMs?: number;
	/** The step with this index moves the pane, then its command fails the way a timed-out one does. */
	throwAt?: number;
	/** The read-back `list-panes` after the steps fails. */
	failReadBack?: boolean;
	/** The width Zellij reports for the pane the variables name; default: this terminal's (it is the pane's own). */
	pane?: number;
};

/**
 * A Zellij pane beside another in a tab `windowWidth` columns wide: each step moves it by 5% of the tab (one terminal
 * resize per step, nothing at a limit), and the sizer reads the landing back afterwards, like `zellijSizer`.
 */
export class FakeZellijSizer implements PaneSizer {
	/** Widths asked, one per request. */
	requests: number[] = [];
	/** `zellij action resize` steps run. */
	steps = 0;
	/** Window reads. */
	queries = 0;
	/** Zellij's own (unrounded) width of the pane. */
	private exact: number;
	constructor(
		private term: FakeTerminal,
		private clock: FakeClock,
		public windowWidth: number,
		public opts: ZellijOpts = {},
	) {
		this.exact = term.columns;
	}
	get step(): number {
		return this.windowWidth * 0.05;
	}
	async window(): Promise<PaneWindow | null> {
		this.queries++;
		if (this.opts.windowMs) await this.clock.sleep(this.opts.windowMs);
		return this.opts.noWindow
			? null
			: { columns: this.windowWidth, step: this.step, pane: this.opts.pane ?? this.term.columns };
	}
	async resize(columns: number, signal?: AbortSignal, onStep?: (reach: number) => void): Promise<PaneLanding | null> {
		this.requests.push(columns);
		const o = this.opts;
		const from = this.term.columns;
		const n = Math.max(-20, Math.min(20, Math.round((columns - from) / this.step)));
		for (let i = 0; i < Math.abs(n); i++) {
			// Withdrawn: no more steps and no read-back.
			if (signal?.aborted) return null;
			if (o.failResize) return i === 0 ? null : this.readBack();
			onStep?.(from + (i + 1) * Math.sign(n) * this.step);
			this.steps++;
			// Someone else (the user, the window) moved the pane since: Zellij steps from where it is now.
			if (Math.abs(this.exact + (o.skew ?? 0) - this.term.columns) >= 1) this.exact = this.term.columns;
			const next = this.exact + Math.sign(n) * this.step;
			if (!(n > 0 ? next > (o.max ?? this.windowWidth - 5) : next < 5)) {
				this.exact = next;
				this.term.resize(Math.round(next + (o.skew ?? 0)), this.term.rows);
			}
			// The step is applied; the command takes this long to return.
			if (o.stepMs) await this.clock.sleep(o.stepMs);
			// Like `zellijSizer`: a step that failed after it may have moved the pane ends the steps; the read-back says.
			if (o.throwAt === i) break;
		}
		if (signal?.aborted) return null;
		return this.readBack();
	}
	private readBack(): PaneLanding {
		if (this.opts.failReadBack) throw new Error("zellij action list-panes timed out after 3000 ms");
		return { columns: this.term.columns, readBack: true };
	}
}

/** SGR mouse report strings (0-based cell coordinates). */
export const mouse = {
	down: (x: number, y: number, b = 0) => `\x1b[<${b};${x + 1};${y + 1}M`,
	up: (x: number, y: number, b = 0) => `\x1b[<${b};${x + 1};${y + 1}m`,
	move: (x: number, y: number, b = 35) => `\x1b[<${b};${x + 1};${y + 1}M`,
	wheel: (x: number, y: number, down = true) => `\x1b[<${down ? 65 : 64};${x + 1};${y + 1}M`,
};

/** Plain text lines of the app's last frame. */
export const frameText = (b: Booted): string[] => (b.app.frame?.lines ?? []).map(stripSgr);
/** Row index on the last frame whose plain text contains `needle`. */
export const rowWith = (b: Booted, needle: string): number => frameText(b).findIndex(l => l.includes(needle));
