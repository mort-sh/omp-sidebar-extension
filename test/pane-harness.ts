// Harness for app tests: xterm-headless terminal, in-memory IPC and a fake host on the manual clock.
import { Terminal as XTerm } from "@xterm/headless";
import { DEFAULT_OPTIONS, type Options } from "../src/host";
import { PaneApp, type Terminal, type Transport } from "../src/pane/app";
import type { HostHooks, PaneHost, PaneSizer } from "../src/pane/node-host";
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
		/** Auto-sizing: `hello` carries `autosize`, and the pane gets a fake tmux sizer over this window (or none). */
		autosize?: { size: number; window: number | null } & SizerOpts;
	} = {},
) {
	const clock = new FakeClock();
	const ran: Ran = [];
	const term = new FakeTerminal(opts.columns ?? 48, opts.rows ?? 30);
	const transport = new MemTransport();
	const a = opts.autosize;
	const sizer = a?.window ? new FakeSizer(term, clock, a.window, a) : null;
	let host!: PaneTestHost;
	let exitCode: number | null = null;
	const app = new PaneApp({
		terminal: term,
		transport,
		makeHost: hooks => {
			host = new PaneTestHost(w, ran, clock, hooks);
			return host;
		},
		makeSizer: () => sizer,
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
		...(opts.autosize ? { autosize: { size: opts.autosize.size } } : {}),
	});
	await clock.settle();
	return { app, term, transport, clock, ran, host, w, sizer, exit: () => exitCode };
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
};

/** A tmux pane in a window `window` columns wide: records what it is asked and resizes the fake terminal. */
export class FakeSizer implements PaneSizer {
	resizes: number[] = [];
	queries = 0;
	constructor(
		private term: FakeTerminal,
		private clock: FakeClock,
		public window: number,
		public opts: SizerOpts = {},
	) {}
	async windowColumns(): Promise<number | null> {
		this.queries++;
		return this.window;
	}
	async resize(columns: number): Promise<boolean> {
		this.resizes.push(columns);
		const o = this.opts;
		if (o.failResize) return false;
		const apply = () => {
			if (!o.ignore) this.term.resize(Math.min(columns, o.max ?? Number.POSITIVE_INFINITY), this.term.rows);
		};
		if (o.delay) void this.clock.sleep(o.delay).then(apply);
		else apply();
		return true;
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
