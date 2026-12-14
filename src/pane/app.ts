// The pane program's logic, written against small injectable interfaces so it runs without a real TTY or socket.
import { FIT_MIN_COLUMNS, FIT_MS, JUMP_BLUR_MS, MIN_COLUMNS } from "../constants";
import { FileTreeController } from "../controller";
import { DEFAULT_OPTIONS, type FocusKey, type Options } from "../host";
import type { OmpMessage, PaneMessage } from "../protocol";
import { TICK_MS } from "../rows";
import { view as makeView, type PaneView } from "../view";
import { type Fitted, fitGoal, fittedAfter, fittedLanding } from "./fit";
import { type InputEvent, InputParser, type KeyEvent, type MouseEvent } from "./input";
import { type HostHooks, NodeHost, type PaneHost, type PaneSizer, type PaneWindow, paneSizers } from "./node-host";
import { defaultUi, detectColor, type Frame, hasShimmer, type PaneUi, renderPane } from "./render";

/** The terminal the pane draws on. */
export interface Terminal {
	write(s: string): void;
	readonly columns: number;
	readonly rows: number;
	/** Subscribe to size changes; returns the unsubscribe function. */
	onResize(cb: () => void): () => void;
	/** Subscribe to raw input; returns the unsubscribe function. */
	onInput(cb: (data: string | Uint8Array) => void): () => void;
	/** Called once on exit, after the leave sequence was written (restore raw mode, stop reading). */
	dispose?(): void;
	/**
	 * Inline (`--inline`): takes each finished frame that changed instead of escape sequences; `write` then only gets the
	 * enter/leave, title and OSC 52 sequences, which go nowhere.
	 */
	present?(lines: string[], cursor: { x: number; y: number } | null): void;
	/** Inline: the view is hidden, so the app neither paints nor ticks. */
	readonly hidden?: boolean;
}

/** One connection to the omp extension. */
export interface Transport {
	send(msg: PaneMessage): void;
	onMessage(cb: (msg: OmpMessage) => void): void;
	/** The peer went away. */
	onClose(cb: () => void): void;
	close(): void;
}

/** `hello.autosize`: the fraction of the window and the optional column limits. */
export type AutosizeLimits = { size: number; min?: number; max?: number };

export interface AppOptions {
	terminal: Terminal;
	/** `null`/absent = demo mode (no IPC). */
	transport?: Transport | null;
	/** Build the host; default `NodeHost`. Tests pass a fake. */
	makeHost?: (hooks: HostHooks) => PaneHost;
	onExit?: (code: number) => void;
	/** Demo mode: show this directory with default options (and auto-sizing at `autosize.size`, where possible). */
	demo?: { dir: string; options?: Partial<Options>; autosize?: AutosizeLimits };
	/** Wait for the rest of an escape sequence before reporting a lone ESC (ms). */
	escMs?: number;
	/** Quiet time after the last resize before `{t:"width"}` is sent (ms). */
	resizeMs?: number;
	env?: Record<string, string | undefined>;
	/** Build the pane resizers that may be this pane's; default: from the tmux and Zellij variables in `env`. */
	makeSizers?: (host: PaneHost) => PaneSizer[];
	/**
	 * Drawn by omp inside its own screen (`--inline`): no pane to resize, no `width` reports (omp's view size is not
	 * the user's `size`), and `/filetree` is never refused as narrow (nothing is split off).
	 */
	inline?: boolean;
}

/** Alternate screen, hidden cursor, SGR mouse with any-motion, bracketed paste, focus reporting. */
export const ENTER = "\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[?1004h";
/** Undo everything `ENTER` did. */
export const LEAVE =
	"\x1b[?1004l\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?2026l\x1b[0m\x1b[?25h\x1b[?1049l";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const graphemeEdges = (s: string): number[] => {
	const edges = [0];
	for (const { index, segment } of segmenter.segment(s)) edges.push(index + segment.length);
	return edges;
};

const isPrintable = (k: string): boolean => [...k].length === 1 && k.length <= 2 && !/^[\u0000-\u001f\u007f]$/.test(k);

export class PaneApp {
	readonly ui: PaneUi = defaultUi();
	readonly host: PaneHost;
	ctl: FileTreeController | null = null;
	/** The last frame written (for hit testing). */
	frame: Frame | null = null;
	private view: PaneView | null = null;
	private rowIndex = new Map<string, number>();
	private prevLines: string[] | null = null;
	private prevCursor = "";
	private parser = new InputParser();
	private tick: { cancel(): void } | null = null;
	private escTimer: { cancel(): void } | null = null;
	private resizeTimer: { cancel(): void } | null = null;
	private lastSelected: string | null = null;
	/** Closes the z list once the pane has been without focus for `JUMP_BLUR_MS` (upstream `ui.jumpBlur`). */
	private jumpBlur: { cancel(): void } | null = null;
	private ompColumns = 0;
	/** Columns when the last resize settled: a resize that keeps them changed only the height. */
	private settledColumns = 0;
	/** The last request that settled short of where it asked (asked, got); a clamp holds until the window changes. */
	private clamped: { asked: number; got: number } | null = null;
	private closed = false;
	private queue: Promise<void> = Promise.resolve();
	private unsub: (() => void)[] = [];
	private readonly term: Terminal;
	private readonly transport: Transport | null;
	private readonly opts: AppOptions;
	private painting = false;
	/** Sizers whose variables the pane has; `sizer` is the one whose pane holds it, once a window read found it. */
	private readonly sizers: PaneSizer[];
	private sizer: PaneSizer | null = null;
	/** Auto-sizing is on for this pane: the `size` limit from `hello`. Null when off, stopped or impossible. */
	private fit: AutosizeLimits | null = null;
	/** Auto-sizing (`hello`) whose start found no window: tried once more on a settle before `until` (`startFit`). */
	private unstarted: { limits: AutosizeLimits; until: number } | null = null;
	private windowColumns = 0;
	/** Columns one resize request moves the pane by: 1 in tmux, 5% of the window in Zellij. */
	private step = 1;
	/** The last fit decision in this window (`fitGoal`). */
	private fitted: Fitted | null = null;
	/** Columns the tree wants (from the last view). */
	private want = 0;
	/**
	 * The pane's own resize request until its resize settles: where it lands (asked, or once known the width the sizer
	 * read back, `readBack`), the width when asked, and when; while the sizer carries it out, the last width seen, how far
	 * its steps so far reach (`onStep`), and whether a move by someone else stopped it (also through `abort`): a move
	 * against it (`withdrawn`) or further its own way than its steps reach (`overrun`). `again`: it landed well under its
	 * target, so the pane decides again from there once the landing settles (`fittedLanding`).
	 */
	private pending: {
		columns: number;
		from: number;
		at: number;
		readBack: boolean;
		seen: number;
		reach: number;
		withdrawn: boolean;
		overrun: boolean;
		again: boolean;
		abort: AbortController;
	} | null = null;
	/** The sizer is still carrying out the pending request (Zellij steps, then reads the landing back). */
	private asking: Promise<void> | null = null;
	/** Until then the next settle is the pane's own move: a request that ended without a landing may have moved it. */
	private ownUntil = 0;
	/** A settle is being judged (`resized`). */
	private judging = false;
	/** Resize events so far, and how many of them had settled at the last settle and at the last judgement. */
	private resizes = 0;
	private settledAt = 0;
	private judged = 0;
	private fitTimer: { cancel(): void } | null = null;

	constructor(opts: AppOptions) {
		this.opts = opts;
		this.term = opts.terminal;
		this.transport = opts.transport ?? null;
		const hooks: HostHooks = {
			repaint: () => this.paint(),
			toast: text => this.send({ t: "toast", text }),
			openPane: o => this.onOpenPane(o),
			closePane: () => this.close(true),
			focusPane: k => this.onFocusPane(k),
			// The inline pane has no terminal of its own: its OSC 52 would go nowhere, so only the clipboard program counts.
			writeTerminal: s => {
				if (this.opts.inline) return false;
				this.term.write(s);
				return true;
			},
			saveColumn: column => this.send({ t: "column", column }),
		};
		this.host = opts.makeHost ? opts.makeHost(hooks) : new NodeHost(hooks, undefined, opts.env ?? process.env);
		const host = this.host;
		this.sizers = opts.inline
			? []
			: opts.makeSizers
				? opts.makeSizers(host)
				: paneSizers(opts.env ?? process.env, (argv, init) => host.run(argv, init));
	}

	/** Paint the whole frame again (inline: the view was shown, so the next frame goes out even if unchanged). */
	refresh(): void {
		this.prevLines = null;
		this.host.invalidate();
	}

	/** Enter the alternate screen, start listening and (demo) load the directory. */
	async start(): Promise<void> {
		this.term.write(ENTER);
		this.unsub.push(this.term.onInput(d => this.onInput(d)));
		this.settledColumns = this.term.columns;
		this.unsub.push(this.term.onResize(() => this.onResize()));
		if (this.transport) {
			this.transport.onMessage(m => {
				this.queue = this.queue.then(() => this.onMessage(m)).catch(err => this.fail(err));
			});
			this.transport.onClose(() => this.close(false));
		} else if (this.opts.demo) {
			await this.onHello({
				t: "hello",
				options: { ...DEFAULT_OPTIONS, ...this.opts.demo.options },
				cwd: this.opts.demo.dir,
				sessionId: "demo",
				light: false,
				columns: 0,
				...(this.opts.demo.autosize ? { autosize: this.opts.demo.autosize } : {}),
			});
		}
	}

	/** Leave the terminal as it was found. `user` = the user closed the pane (tells omp with `closed`). */
	close(user: boolean): void {
		if (this.closed) return;
		this.closed = true;
		if (user) this.send({ t: "closed" });
		this.tick?.cancel();
		this.escTimer?.cancel();
		this.jumpBlur?.cancel();
		this.resizeTimer?.cancel();
		this.fitTimer?.cancel();
		this.pending?.abort.abort();
		this.ctl?.dispose();
		(this.host as { dispose?: () => void }).dispose?.();
		for (const u of this.unsub) u();
		this.term.write(LEAVE);
		this.transport?.close();
		this.term.dispose?.();
		this.opts.onExit?.(0);
	}

	get isClosed(): boolean {
		return this.closed;
	}

	private send(msg: PaneMessage): void {
		if (!this.closed || msg.t === "closed") this.transport?.send(msg);
	}

	private fail(err: unknown): void {
		this.send({ t: "toast", text: `sidebar error: ${err instanceof Error ? err.message : String(err)}` });
	}

	private run(p: Promise<unknown> | undefined): void {
		if (p) void p.catch(err => this.fail(err));
	}

	// ---------------------------------------------------------------- IPC

	private async onHello(m: Extract<OmpMessage, { t: "hello" }>): Promise<void> {
		this.ctl?.dispose();
		this.host.setCwd(m.cwd);
		this.host.setSessionId(m.sessionId);
		this.host.setStateFile(m.stateFile);
		this.host.setLight(m.light);
		this.ompColumns = m.columns;
		this.lastSelected = null;
		this.stopFit();
		this.want = 0;
		const ctl = new FileTreeController(this.host, m.options);
		this.ctl = ctl;
		await ctl.sessionStart();
		await ctl.sessionRestart("startup", m.cwd);
		this.send({ t: "ready" });
		this.host.invalidate();
		if (m.autosize) await this.startFit(m.autosize);
	}

	private async onMessage(m: OmpMessage): Promise<void> {
		if (this.closed) return;
		if (m.t === "hello") return this.onHello(m);
		if (m.t === "bye") return this.close(false);
		const ctl = this.ctl;
		if (!ctl) return;
		switch (m.t) {
			case "toolStart":
				this.host.setCwd(m.cwd);
				return ctl.toolStart(m.call);
			case "toolEnd":
				this.host.setCwd(m.cwd);
				return ctl.toolEnd(m.id, m.result);
			case "toolFailed":
				return ctl.toolFailed(m.id);
			case "prompt":
				this.host.setCwd(m.cwd);
				await ctl.promptSubmit(m.text);
				return;
			case "cwd":
				this.host.setCwd(m.cwd);
				return ctl.cwdChanged();
			case "restart":
				this.host.setCwd(m.cwd);
				return ctl.sessionRestart(m.source, m.cwd);
			case "command": {
				this.ompColumns = m.columns;
				const text = await ctl.command(m.args, this.opts.inline ? Math.max(m.columns, MIN_COLUMNS) : m.columns);
				this.send({ t: "reply", id: m.id, text });
				return;
			}
			case "light":
				this.host.setLight(m.light);
				return ctl.themeChanged();
			case "focus":
				return ctl.paneFocused();
		}
	}

	// ---------------------------------------------------------------- pane state (host hooks)

	private onOpenPane(o: { title: string; focus?: boolean }): void {
		// The pane is its own terminal pane: opening only sets the title and, when asked, the focus.
		this.term.write(`\x1b]2;${o.title.replace(/[\u0000-\u001f]/g, "")}\x07`);
		if (o.focus) this.ui.focus = "nav";
	}

	private onFocusPane(key: FocusKey): void {
		if (key === "q" || key === "jump") {
			this.ui.focus = "search";
			this.ui.caret = this.fieldText().length;
		} else if (key === "nav-o") this.ui.focus = "nav";
		else this.ui.focus = "preview";
		this.host.invalidate();
	}

	/** What the search row edits: the z list's query while it is open, else the tree search. */
	private fieldText(): string {
		const ctl = this.ctl;
		return !ctl ? "" : ctl.zjump.on ? ctl.zjump.query : ctl.tree.query;
	}

	// ---------------------------------------------------------------- painting

	private effectiveFocus(): PaneUi["focus"] {
		if (this.ctl?.tree.preview) return "preview";
		// The z list keeps the keyboard in its input while it is open (upstream focuses its input).
		if (this.ctl?.zjump.on) return "search";
		return this.ui.focus === "preview" ? "nav" : this.ui.focus;
	}

	private checkSelected(): void {
		const sel = this.ctl?.tree.selected || null;
		if (sel !== this.lastSelected) {
			this.lastSelected = sel;
			this.send({ t: "selected", path: sel });
		}
	}

	/** Compute and draw a frame (`cached`: reuse the last view, e.g. for shimmer ticks). */
	private paint(cached = false): void {
		const ctl = this.ctl;
		if (!ctl || this.closed || this.painting) return;
		if (this.term.hidden) {
			this.updateTick(false);
			return;
		}
		this.painting = true;
		try {
			this.checkSelected();
			const size = { columns: Math.max(1, this.term.columns), rows: Math.max(1, this.term.rows) };
			const v =
				cached && this.view
					? this.view
					: makeView(ctl, { columns: size.columns, rows: Math.max(1, size.rows - 1) });
			this.view = v;
			this.rowIndex = new Map(v.rows.rows.map((r, i) => [r.id, i]));
			this.ui.caret = Math.max(0, Math.min(this.ui.caret, this.fieldText().length));
			const color = detectColor(this.opts.env ?? process.env);
			const frame = renderPane(v, { ...this.ui, focus: this.effectiveFocus() }, size, { color });
			this.frame = frame;
			this.write(frame, size);
			this.updateTick(hasShimmer(v));
			// While the z list is open the pane keeps its width: the hidden tree has no say, and nothing resizes under
			// the user typing; fitting resumes with the tree when the list closes.
			if (!cached && v.mode === "tree" && !ctl.zjump.on && v.want !== this.want) {
				this.want = v.want;
				if (this.fit) this.scheduleFit();
			}
		} finally {
			this.painting = false;
		}
	}

	private write(frame: Frame, size: { columns: number; rows: number }): void {
		const full = !this.prevLines || this.prevLines.length !== size.rows;
		if (this.term.present) {
			const cursor = frame.cursor ? `${frame.cursor.x},${frame.cursor.y}` : "";
			if (full || cursor !== this.prevCursor || frame.lines.some((line, y) => this.prevLines?.[y] !== line))
				this.term.present(frame.lines, frame.cursor ?? null);
			this.prevCursor = cursor;
			this.prevLines = frame.lines;
			return;
		}
		let out = "";
		frame.lines.forEach((line, y) => {
			if (full || this.prevLines?.[y] !== line) out += `\x1b[${y + 1};1H${line}`;
		});
		const cursor = frame.cursor ? `\x1b[${frame.cursor.y + 1};${frame.cursor.x + 1}H\x1b[?25h` : "\x1b[?25l";
		if (out || cursor !== this.prevCursor || full) {
			this.term.write(`\x1b[?2026h${full ? "\x1b[2J" : ""}${out}${cursor}\x1b[?2026l`);
			this.prevCursor = cursor;
		}
		this.prevLines = frame.lines;
	}

	private updateTick(lit: boolean): void {
		if (lit && !this.tick) {
			this.tick = this.host.every(TICK_MS, () => {
				this.ui.phase++;
				this.paint(true);
			});
		} else if (!lit && this.tick) {
			this.tick.cancel();
			this.tick = null;
		}
	}

	private repaint(): void {
		this.host.invalidate();
	}

	// ---------------------------------------------------------------- resize

	private onResize(): void {
		this.resizes++;
		this.watchOwn();
		this.prevLines = null;
		this.paint();
		this.resizeTimer?.cancel();
		this.resizeTimer = this.host.after(this.opts.resizeMs ?? 150, () => {
			this.resizeTimer = null;
			this.run(this.resized());
		});
	}

	/**
	 * While the sizer carries out the pane's own request, its steps all move one way, towards where it goes, and never
	 * further than the steps it started so far reach. A width that moves the other way is someone else's: withdraw the
	 * request. One further its own way than that (by more than half a step, and more than a column: Zellij rounds) was
	 * moved the same way by someone else, and the remaining steps would take the pane past where it goes: stop them
	 * (`overrun`).
	 */
	private watchOwn(): void {
		const p = this.pending;
		if (!p || !this.asking || p.withdrawn || p.overrun) return;
		const columns = this.term.columns;
		const way = Math.sign(p.columns - p.from);
		const moved = Math.sign(columns - p.seen);
		p.seen = columns;
		if (moved !== 0 && moved === -way) p.withdrawn = true;
		else if ((columns - p.reach) * way > Math.max(1, this.step / 2)) p.overrun = true;
		else return;
		p.abort.abort();
	}

	/**
	 * A resize settled. It is judged once the sizer finished the pending request (a Zellij resize is several steps and
	 * a read-back). The rules, in order:
	 * - Same column count as the last settle (height only): no width to save and `pending` stays, since the pane's own
	 *   request has not landed yet. While fitting, a new window width still refits.
	 * - Otherwise the settle consumes `pending`. Exactly where it lands, and not stopped by someone else's move: the
	 *   pane's own request (a clamp holds only while the pane stays where it was clamped). For Zellij that is the width
	 *   read back, whichever step it rounded to. A landing more than a column under its target fits again from there
	 *   (`again`), and a new window width refits.
	 * - Stopped because someone else moved the pane further its own way (`overrun`): not the user's either, since an own
	 *   step may still be landing and the final width is unknown. The pane fits again from where it is (in the new
	 *   window, if any).
	 * - Within a second of a request that ended without a landing after it may have moved the pane (a timed-out step, a
	 *   failed read-back; fitting stopped quietly then, `ownMove`): that move, not the user's.
	 * - Auto-sizing whose start found no window (`unstarted`), settling within a second of that start: this may be the
	 *   resize that start caught, so the start is tried once more with this settle's window read, and when it starts the
	 *   settle is not the user's. A later settle drops `unstarted` and is judged by the rules below.
	 * - While fitting, a new window width refits and forgets any clamp (the pane's own width follows the window).
	 * - While fitting, a settle within a second of a request the sizer did not read back that lands strictly between the
	 *   width at request time (`from`) and the asked width is tmux falling short (a clamp): remembered, so that way is
	 *   not asked again until the window changes. tmux never overshoots or goes the other way, so anything else is the
	 *   user's. A landing that was read back is final, and a withdrawn request lands nowhere: anything else is the user's.
	 * - The user's resize while fitting stops fitting for good; with or without fitting it is reported once (`width`),
	 *   unless the pane has a sizer that reads no window here.
	 * The pane never asks while a resize is settling or being judged, so a drag is never fought once it is seen. While
	 * the sizer is still carrying out the pane's request (a Zellij `resize` or `list-panes` takes 25-35 ms on 0.46.1, and
	 * `list-panes` 0.2-0.35 s on 0.44.0: a six-step fit runs for about 0.25 s, or 0.5-0.8 s), `watchOwn` stops it when
	 * the width moves against it (withdrawn: the settle is the user's, or the window's when the window changed) or more
	 * than half a step (tmux: a column) further its own way than the steps it started reach (overrun, above). The cases
	 * it cannot tell apart, none of them reported:
	 * - In tmux, a drag that ends within a second of a request, strictly between the old and the asked width, reads as a
	 *   clamp; fitting continues, without asking that way again until the window changes.
	 * - A move the pane's own way while its request runs (until `resize-pane` returns, or in Zellij until the read-back)
	 *   is the pane's own: within half a step (tmux: a column) of the reach of its steps it is taken for its landing,
	 *   further than that it is an overrun. Fitting continues from where the pane is (the next refit may move it).
	 * - A move within a second of a request that failed after it may have moved the pane, and a move as auto-sizing
	 *   starts (the settle an unmatched start is tried again with, or one still settling when a start finds the width it
	 *   brought), are taken for the multiplexer's.
	 * `hello` again stops fitting, drops `pending` and stops the sizer; what the old request moved is the pane's own, as
	 * above. The new `autosize` starts afresh (window read, clamp forgotten).
	 * Settles are judged one at a time, and no fit starts while one is judged (it may be the user's). Settles that queued
	 * up behind the sizer's request are judged together, once it is done; a resize still settling waits for its own.
	 */
	private async resized(): Promise<void> {
		this.settledAt = this.resizes;
		if (this.judging) return;
		this.judging = true;
		try {
			for (;;) {
				if (this.asking) await this.asking;
				if (this.settledAt === this.judged || this.resizes !== this.settledAt) return;
				this.judged = this.settledAt;
				await this.judge();
			}
		} finally {
			this.judging = false;
		}
	}

	private async judge(): Promise<void> {
		const columns = this.term.columns;
		const changed = columns !== this.settledColumns;
		this.settledColumns = columns;
		if (!changed) {
			if (this.fit) await this.refitOnWindowChange();
			return;
		}
		const asked = this.pending;
		this.pending = null;
		if (asked && !asked.withdrawn && !asked.overrun && asked.columns === columns) {
			if (this.clamped?.got !== columns) this.clamped = null;
			// One window read per own resize: a window change landing in the same settle must still refit.
			if (this.fit) await this.refitOnWindowChange(asked.again);
			return;
		}
		if (asked?.overrun) {
			if (this.fit) await this.refitOnWindowChange(true);
			return;
		}
		if (this.host.now() <= this.ownUntil) {
			this.ownUntil = 0;
			if (this.fit) await this.refitOnWindowChange();
			return;
		}
		const window = await this.readWindow();
		const unstarted = this.unstarted;
		this.unstarted = null;
		if (unstarted && window !== null && this.host.now() <= unstarted.until) {
			return this.beginFit(unstarted.limits, window);
		}
		if (this.fit) {
			if (window !== null && window.columns !== this.windowColumns) {
				this.useWindow(window);
				this.scheduleFit(0);
				return;
			}
			const short =
				asked !== null &&
				!asked.readBack &&
				!asked.withdrawn &&
				this.host.now() - asked.at <= 1_000 &&
				Math.min(asked.from, asked.columns) < columns &&
				columns < Math.max(asked.from, asked.columns);
			if (asked && short) {
				this.clamped = { asked: asked.columns, got: columns };
				return;
			}
			this.stopFit();
		}
		// A sizer that reads no window here (a floating pane, one alone in its tab, variables that name another pane)
		// leaves no width worth a fraction: omp's window is not the pane's. Without a sizer (Windows Terminal, a `launch`
		// command) omp's window is the best there is.
		if (this.opts.inline || (window === null && this.sizers.length > 0)) return;
		this.send({ t: "width", columns, of: window?.columns ?? this.ompColumns });
	}

	/** Fit again when the window changed since it was read, or (`again`) in any case. */
	private async refitOnWindowChange(again = false): Promise<void> {
		const window = await this.readWindow();
		if (!this.fit || window === null) return;
		if (window.columns !== this.windowColumns) {
			this.useWindow(window);
			// A request tmux never applied belonged to the old window: let the new one ask for that width again.
			this.pending = null;
		} else if (!again) return;
		this.scheduleFit(0);
	}

	/**
	 * The window, from the sizer whose pane holds this program: found on the first read, as the first one whose pane is
	 * exactly as wide as the terminal. Variables inherited from a pane around or inside this one (Zellij in tmux, tmux in
	 * Zellij, a stale `TMUX_PANE`) name a pane of another width, and that sizer is never used.
	 */
	private async readWindow(): Promise<PaneWindow | null> {
		if (this.sizer) return this.sizer.window().catch(() => null);
		for (const sizer of this.sizers) {
			const window = await sizer.window().catch(() => null);
			if (window?.pane !== this.term.columns) continue;
			this.sizer = sizer;
			return window;
		}
		return null;
	}

	/** Fit against a newly read window; a clamp and the decisions made belonged to the old one. */
	private useWindow(window: PaneWindow): void {
		this.windowColumns = window.columns;
		this.step = Math.max(1, window.step);
		this.clamped = null;
		this.fitted = null;
	}

	// ---------------------------------------------------------------- auto-sizing (tmux, Zellij)

	/**
	 * Start auto-sizing from a window read. A multiplexer reports a resize before the program in the pane has seen it, so
	 * a read that finds no pane as wide as the terminal may have caught the pane being resized as it starts: the start is
	 * tried once more with the read that the next settle of a new width makes anyway (`judge`) when that settle comes
	 * within a second of the start, and then that settle is not the user's. A later one is judged as any other. Likewise
	 * a resize still settling when fitting starts at the width it brought is not the user's.
	 */
	private async startFit(limits: AutosizeLimits): Promise<void> {
		const until = this.host.now() + 1_000;
		const window = await this.readWindow();
		if (this.closed) return;
		if (window === null) this.unstarted = { limits, until };
		else this.beginFit(limits, window);
	}

	private beginFit(limits: AutosizeLimits, window: PaneWindow): void {
		this.fit = { ...limits };
		this.useWindow(window);
		this.settledColumns = this.term.columns;
		this.scheduleFit(0);
	}

	private stopFit(): void {
		this.fit = null;
		this.unstarted = null;
		this.fitTimer?.cancel();
		this.fitTimer = null;
		this.pending?.abort.abort();
		this.pending = null;
	}

	private scheduleFit(ms = FIT_MS): void {
		this.fitTimer?.cancel();
		this.fitTimer = this.host.after(ms, () => {
			this.fitTimer = null;
			this.run(this.applyFit());
		});
	}

	/**
	 * Ask for the width the tree wants, within `[min(min, cap), cap]` (`cap`: `size` of the window, at most `max`), or where a step sizer should land for
	 * it (`fitGoal`); nothing when it would not change. Zellij lands where its steps round to, so the landing it reads
	 * back becomes `pending`; a landing that did not move, or stopped well short, is a clamp.
	 */
	private async applyFit(): Promise<void> {
		const sizer = this.sizer;
		if (!this.fit || !sizer || !this.want || this.closed) return;
		if (this.ctl?.zjump.on) {
			this.scheduleFit();
			return;
		}
		// Never resize in the middle of a resize (the user may be dragging), of its judgement or of the pane's own
		// request: try again later.
		if (this.resizeTimer || this.judging || this.asking) {
			this.scheduleFit();
			return;
		}
		const { size, min, max } = this.fit;
		const cap = Math.max(1, Math.min(Math.round(this.windowColumns * size), max ?? Number.POSITIVE_INFINITY));
		const low = Math.min(min ?? FIT_MIN_COLUMNS, cap);
		const columns = this.term.columns;
		const { target, goal } = fitGoal({
			columns,
			want: this.want,
			step: this.step,
			low,
			high: cap,
			fitted: this.fitted,
		});
		if (goal === columns) {
			this.fitted = fittedAfter(this.fitted, target, columns);
			return;
		}
		if (goal === this.pending?.columns) return;
		// The multiplexer settled an earlier request short of it: it cannot go further that way until the window changes.
		const c = this.clamped;
		if (c && c.got === columns && Math.sign(goal - columns) === Math.sign(c.asked - columns)) return;
		const pending = {
			columns: goal,
			from: columns,
			at: this.host.now(),
			readBack: false,
			seen: columns,
			reach: columns,
			withdrawn: false,
			overrun: false,
			again: false,
			abort: new AbortController(),
		};
		this.pending = pending;
		const onStep = (reach: number) => {
			pending.reach = reach;
		};
		const asking = sizer.resize(goal, pending.abort.signal, onStep).then(
			landed => {
				// Stopped by someone else's move: the settle says what it was.
				if (pending.withdrawn || pending.overrun) return;
				// Replaced (`hello`) or stopped while the sizer worked: whatever it moved is not the user's doing.
				if (this.pending !== pending) return this.ownMove();
				if (landed === null) return this.stopFit();
				pending.columns = landed.columns;
				pending.readBack = landed.readBack;
				if (landed.columns === columns) {
					// Nothing moved, so no resize will settle: the pane is at a limit that way.
					this.fitted = fittedAfter(this.fitted, target, columns);
					this.pending = null;
					this.clamped = { asked: goal, got: columns };
					return;
				}
				this.fitted = fittedLanding(this.fitted, target, landed.columns);
				pending.again = this.fitted === null;
				if (
					Math.abs(goal - landed.columns) >= this.step / 2 &&
					Math.sign(goal - landed.columns) === Math.sign(goal - columns)
				)
					this.clamped = { asked: goal, got: landed.columns };
			},
			() => {
				if (pending.withdrawn || pending.overrun) return;
				// Failed after it may have moved the pane: stop quietly; that move is the pane's own.
				if (this.pending === pending) this.stopFit();
				this.ownMove();
			},
		);
		this.asking = asking;
		await asking;
		if (this.asking === asking) this.asking = null;
	}

	/** The next settle, within a second from now, is the pane's own move though no landing says where (`judge`). */
	private ownMove(): void {
		this.ownUntil = this.host.now() + 1_000;
	}

	// ---------------------------------------------------------------- input

	private onInput(data: string | Uint8Array): void {
		if (this.closed) return;
		this.escTimer?.cancel();
		this.escTimer = null;
		for (const e of this.parser.feed(data)) this.handle(e);
		if (this.parser.pending && !this.closed) {
			this.escTimer = this.host.after(this.opts.escMs ?? 50, () => {
				this.escTimer = null;
				for (const e of this.parser.flush()) this.handle(e);
			});
		}
	}

	private handle(e: InputEvent): void {
		if (this.closed) return;
		if (e.type === "focus") {
			this.ui.paneFocused = e.focused;
			if (e.focused) this.ctl?.paneFocused();
			this.blurJump(e.focused);
			this.repaint();
		} else if (e.type === "key") this.onKey(e);
		else if (e.type === "paste") this.onPaste(e.text);
		else this.onMouse(e);
	}

	/** Upstream `pane.tsx`: the z list closes once the pane has stayed without focus for `JUMP_BLUR_MS`. */
	private blurJump(focused: boolean): void {
		this.jumpBlur?.cancel();
		this.jumpBlur = null;
		if (focused || !this.ctl?.zjump.on) return;
		this.jumpBlur = this.host.after(JUMP_BLUR_MS, () => {
			this.jumpBlur = null;
			if (this.ui.paneFocused || !this.ctl?.zjump.on) return;
			this.ui.focus = "nav";
			this.ctl.jumpClose();
		});
	}

	/**
	 * Caret editing shared by the search box and the z list's input: arrows/Home/End/Backspace/Delete edit, Ctrl+U
	 * clears, Ctrl+A / Ctrl+E go to the start / end, printable keys type. `set` gets the new text.
	 */
	private editText(e: KeyEvent, text: string, set: (text: string) => void): void {
		const caret = Math.max(0, Math.min(this.ui.caret, text.length));
		const edges = graphemeEdges(text);
		const prev = [...edges].reverse().find(x => x < caret) ?? 0;
		const next = edges.find(x => x > caret) ?? text.length;
		const put = (value: string, at: number) => {
			this.ui.caret = at;
			set(value);
		};
		switch (e.key) {
			case "backspace":
				if (caret > 0) put(text.slice(0, prev) + text.slice(caret), prev);
				break;
			case "delete":
				if (caret < text.length) put(text.slice(0, caret) + text.slice(next), caret);
				break;
			case "left":
				this.ui.caret = prev;
				break;
			case "right":
				this.ui.caret = next;
				break;
			case "home":
				this.ui.caret = 0;
				break;
			case "end":
				this.ui.caret = text.length;
				break;
			case "space":
				if (!e.ctrl && !e.alt) put(`${text.slice(0, caret)} ${text.slice(caret)}`, caret + 1);
				break;
			default:
				if (e.ctrl && e.key === "u") put("", 0);
				else if (e.ctrl && e.key === "a") this.ui.caret = 0;
				else if (e.ctrl && e.key === "e") this.ui.caret = text.length;
				else if (!e.ctrl && !e.alt && isPrintable(e.key))
					put(text.slice(0, caret) + e.key + text.slice(caret), caret + e.key.length);
		}
	}

	/** Search box editing. There is no upstream spec for the host Input: Enter jumps, Escape leaves it keeping the
	 * query, Tab or Down leave it, every other key edits (`editText`). */
	private editSearch(e: KeyEvent): void {
		const ctl = this.ctl;
		if (!ctl) return;
		const q = ctl.tree.query;
		if (e.key === "return") {
			this.ui.focus = "nav";
			this.run(ctl.searchSubmit(q));
			return;
		}
		if (e.key === "escape" || e.key === "tab" || e.key === "down") this.ui.focus = "nav";
		else this.editText(e, q, text => this.run(ctl.searchInput(text)));
		this.repaint();
	}

	/** The z list's input (upstream `jumpKey`): Esc closes, Enter jumps, Up and Down pick a row, other keys edit. */
	private editJump(e: KeyEvent): void {
		const ctl = this.ctl;
		if (!ctl) return;
		const k = e.key;
		if (k === "escape" || k === "return" || k === "up" || k === "down") {
			if (k !== "up" && k !== "down") this.ui.focus = "nav";
			this.run(ctl.jumpKey(k));
		} else if (k !== "tab") this.editText(e, ctl.zjump.query, text => this.run(ctl.jumpInput(text)));
		this.repaint();
	}

	private onKey(e: KeyEvent): void {
		const ctl = this.ctl;
		if (e.ctrl && e.key === "c") return this.close(true);
		if (!ctl) return;
		const focus = this.effectiveFocus();
		if (ctl.zjump.on && focus === "search") return this.editJump(e);
		if (focus === "search") return this.editSearch(e);
		if (e.alt) return;
		const k = e.key;
		if (focus === "preview") {
			if (k === "h") this.run(ctl.previewButton("back"));
			else if (k === "j" || k === "k" || k === "f" || k === "b") this.run(ctl.previewButton(`pv-${k}`));
			else this.run(ctl.rowsKey(k, e));
			return;
		}
		// Tree focus: the hint hotkeys act like their buttons; every other key goes to the rows.
		if (k === "j" || k === "k" || k === "h" || k === "l" || k === "o" || k === "s") this.run(ctl.navButton(k));
		else this.run(ctl.rowsKey(k, e));
	}

	private onPaste(text: string): void {
		const ctl = this.ctl;
		if (this.effectiveFocus() !== "search" || !ctl) return;
		const value = this.fieldText();
		const caret = Math.max(0, Math.min(this.ui.caret, value.length));
		const clean = text.replace(/[\r\n]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");
		this.ui.caret = caret + clean.length;
		const next = value.slice(0, caret) + clean + value.slice(caret);
		this.run(ctl.zjump.on ? ctl.jumpInput(next) : ctl.searchInput(next));
		this.repaint();
	}

	private targetAt(x: number, y: number): string | undefined {
		return this.frame?.hits.find(h => h.y === y && x >= h.x0 && x < h.x1)?.target;
	}

	private scrollBarTo(y: number): void {
		const frame = this.frame;
		const v = this.view;
		if (!frame || !v || !this.ctl) return;
		const span = Math.max(1, v.rows.rows.length - 1);
		this.ctl.rowsScrollTo(Math.max(0, Math.min(1, (y - frame.rowsTop) / span)));
	}

	private hover(target: string | undefined, y: number): void {
		const ctl = this.ctl;
		const frame = this.frame;
		if (!ctl || !frame) return;
		const isRow = target !== undefined && this.rowIndex.has(target);
		const element =
			target &&
			!isRow &&
			target !== "q" &&
			target !== "bar" &&
			target !== "split" &&
			target !== "#branch" &&
			!target.startsWith("tab:")
				? target
				: "";
		const row = isRow ? y - frame.rowsTop : -1;
		const prev = this.ui.hoveredElement;
		if (element === prev && row === this.ui.hoverRow) return;
		if (prev.startsWith("button-") && prev !== element) ctl.headerHover(prev.slice(7), false);
		if (element.startsWith("button-") && prev !== element) ctl.headerHover(element.slice(7), true);
		this.ui.hoveredElement = element;
		this.ui.hoverRow = row;
		this.repaint();
	}

	private onMouse(e: MouseEvent): void {
		const ctl = this.ctl;
		if (!ctl || !this.frame) return;
		if (e.kind === "wheel") {
			this.run(ctl.scroll(e.by ?? 0, this.targetAt(e.x, e.y) === "split"));
			return;
		}
		if (e.kind === "up") {
			if (this.ui.drag) {
				this.ui.drag = false;
				this.repaint();
			}
			return;
		}
		if (e.kind === "move") {
			if (this.ui.drag && e.button === "left") {
				this.scrollBarTo(e.y);
				return;
			}
			if (!e.button) this.hover(this.targetAt(e.x, e.y), e.y);
			return;
		}
		const target = this.targetAt(e.x, e.y);
		if (e.button === "right") {
			if (target && this.rowIndex.has(target)) this.run(ctl.rowsCopy(target, e.shift));
			return;
		}
		if (e.button !== "left") return;
		if (this.ui.focus === "search" && target !== "q" && target !== "clear") this.ui.focus = "nav";
		if (!target) return this.repaint();
		if (target === "close") return this.close(true);
		if (target === "q") {
			this.ui.focus = "search";
			this.ui.caret = this.fieldText().length;
			return this.repaint();
		}
		if (target === "clear") {
			this.ui.caret = 0;
			return this.run(ctl.searchClear());
		}
		if (target.startsWith("button-")) {
			const id = target.slice(7);
			return this.run(id === "external" ? ctl.previewButton("external") : ctl.pressHeader(id));
		}
		if (target.startsWith("nav-")) return this.run(ctl.navButton(target.slice(4) as "j"));
		if (target === "back" || target === "edit" || target.startsWith("pv-"))
			return this.run(ctl.previewButton(target as "back"));
		if (target === "bar") {
			this.ui.drag = true;
			this.ui.hoverRow = -1;
			this.scrollBarTo(e.y);
			return;
		}
		if (target.startsWith("tab:") && !this.rowIndex.has(target)) return ctl.rowsTab(target.slice(4));
		if (this.rowIndex.has(target)) {
			this.ui.focus = "nav";
			this.run(ctl.rowsPress(target, e));
		}
	}
}
