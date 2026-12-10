// Pane renderer: PaneView (pure data from the controller) + pane-local UI state → terminal lines and hit rectangles.
// Replaces what Claude Code's host drew for upstream's hooks/register.tsx and rows.tsx (Box/Text/Button/Input).
import { cutRows, FRAMES, moreRowsText, type RowSpec, type RowsData, type Seg, shimmer } from "../rows";
import type {
	BranchRow,
	Chip,
	HeaderButton,
	HeaderCell,
	PaneButton,
	PaneView,
	PreviewView,
	SplitView,
	TreeView,
} from "../view";

/** A clickable rectangle: columns `x0` (inclusive) to `x1` (exclusive) on row `y`. First match wins. */
export type Hit = { x0: number; x1: number; y: number; target: string };

/** Pane-local state the controller never had. */
export type PaneUi = {
	/** Index into `view.rows.rows` of the hovered tree row, -1 for none. */
	hoverRow: number;
	/** Hit target under the pointer (`button-refresh`, `nav-j`, `close`, ...), "" for none. */
	hoveredElement: string;
	/** Shimmer animation phase (incremented every `TICK_MS`). */
	phase: number;
	focus: "nav" | "search" | "preview" | "none";
	/** Caret offset (UTF-16 units) in the search query. */
	caret: number;
	/** A scrollbar drag is in progress. */
	drag: boolean;
	/** Terminal focus reporting: false while another terminal pane has the focus. */
	paneFocused: boolean;
};

export type ColorMode = "truecolor" | "256" | "none";

export type Frame = {
	/** Exactly `size.rows` lines of exactly `size.columns` cells (with SGR codes). */
	lines: string[];
	hits: Hit[];
	/** Caret cell while the search input is focused. */
	cursor?: { x: number; y: number };
	/** First tree/preview text row and how many are on screen (for scrollbar maths). */
	rowsTop: number;
	rowsCount: number;
};

export const defaultUi = (): PaneUi => ({
	hoverRow: -1,
	hoveredElement: "",
	phase: 0,
	focus: "nav",
	caret: 0,
	drag: false,
	paneFocused: true,
});

/** `NO_COLOR` → none; `COLORTERM=truecolor|24bit` → 24-bit; otherwise the 256-colour palette. */
export function detectColor(env: Record<string, string | undefined>): ColorMode {
	if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
	const ct = (env.COLORTERM ?? "").toLowerCase();
	return ct === "truecolor" || ct === "24bit" ? "truecolor" : "256";
}

/** True when any visible segment animates (the app runs its 90 ms tick only then). */
export function hasShimmer(view: PaneView): boolean {
	return view.rows.rows.some(r => r.left.some(s => s.sh || s.spin) || r.right.some(s => s.sh || s.spin));
}

/** Remove SGR colour/attribute codes (for tests and logs). */
export const stripSgr = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

// ---------------------------------------------------------------- cells

type Style = {
	fg?: string;
	bg?: string;
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	strike?: boolean;
	underline?: boolean;
	reverse?: boolean;
};
type Cell = { g: string; w: number; st: Style };

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const sanitize = (t: string) => t.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");

function cellsOf(text: string, st: Style = {}): Cell[] {
	const out: Cell[] = [];
	for (const { segment } of segmenter.segment(sanitize(text)))
		out.push({ g: segment, w: Bun.stringWidth(segment), st });
	return out;
}

const width = (cells: Cell[]) => cells.reduce((n, c) => n + c.w, 0);
const spaces = (n: number, st: Style = {}): Cell[] => (n > 0 ? cellsOf(" ".repeat(n), st) : []);
const pad = (cells: Cell[], w: number): Cell[] => [...cells, ...spaces(w - width(cells))];

/** Fit `cells` into `max` columns: hard clip, or with `…` at the end / at the start (never splits a grapheme). */
function clip(cells: Cell[], max: number, mode: "none" | "end" | "start"): Cell[] {
	if (max <= 0) return [];
	if (width(cells) <= max) return cells;
	if (mode === "none") {
		const out: Cell[] = [];
		let w = 0;
		for (const c of cells) {
			if (w + c.w > max) break;
			out.push(c);
			w += c.w;
		}
		return out;
	}
	const ell = (st: Style): Cell => ({ g: "…", w: 1, st });
	const room = max - 1;
	if (mode === "end") {
		const out: Cell[] = [];
		let w = 0;
		for (const c of cells) {
			if (w + c.w > room) break;
			out.push(c);
			w += c.w;
		}
		return [...out, ell(out.at(-1)?.st ?? cells[0]?.st ?? {})];
	}
	const out: Cell[] = [];
	let w = 0;
	for (let i = cells.length - 1; i >= 0; i--) {
		const c = cells[i] as Cell;
		if (w + c.w > room) break;
		out.unshift(c);
		w += c.w;
	}
	return [ell(out[0]?.st ?? cells.at(-1)?.st ?? {}), ...out];
}

const hex = /^#[0-9a-f]{6}$/i;

function nearest256(r: number, g: number, b: number): number {
	const levels = [0, 95, 135, 175, 215, 255];
	const near = (v: number) =>
		levels.reduce((best, l, i) => (Math.abs(l - v) < Math.abs((levels[best] as number) - v) ? i : best), 0);
	const ri = near(r);
	const gi = near(g);
	const bi = near(b);
	const dist = (cr: number, cg: number, cb: number) => (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2;
	const cube = dist(levels[ri] as number, levels[gi] as number, levels[bi] as number);
	const gray = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
	const gv = 8 + gray * 10;
	return dist(gv, gv, gv) < cube ? 232 + gray : 16 + 36 * ri + 6 * gi + bi;
}

function colorCode(color: string | undefined, kind: "fg" | "bg", mode: ColorMode): string {
	if (!color || mode === "none" || !hex.test(color)) return "";
	const r = Number.parseInt(color.slice(1, 3), 16);
	const g = Number.parseInt(color.slice(3, 5), 16);
	const b = Number.parseInt(color.slice(5, 7), 16);
	const base = kind === "fg" ? 38 : 48;
	return mode === "truecolor" ? `${base};2;${r};${g};${b}` : `${base};5;${nearest256(r, g, b)}`;
}

type RowFill = { bg?: string; reverse?: boolean };

function sgr(st: Style, fill: RowFill, base: string, mode: ColorMode): string {
	const codes = ["0"];
	if (st.bold) codes.push("1");
	if (st.dim) codes.push("2");
	if (st.italic) codes.push("3");
	if (st.underline) codes.push("4");
	if (st.reverse || fill.reverse) codes.push("7");
	if (st.strike) codes.push("9");
	const fg = colorCode(st.fg, "fg", mode);
	if (fg) codes.push(fg);
	const bg = colorCode(st.bg ?? fill.bg ?? (base || undefined), "bg", mode);
	if (bg) codes.push(bg);
	return `\x1b[${codes.join(";")}m`;
}

function emit(cells: Cell[], fill: RowFill, base: string, mode: ColorMode): string {
	let out = "";
	let prev = "";
	for (const c of cells) {
		const code = sgr(c.st, fill, base, mode);
		if (code !== prev) {
			out += code;
			prev = code;
		}
		out += c.g;
	}
	return `${out}\x1b[0m`;
}

// ---------------------------------------------------------------- rows (upstream rows.tsx)

function segCells(s: Seg, ui: PaneUi, rows: RowsData): Cell[] {
	if (s.spin) {
		const frames = rows.spinner?.length ? rows.spinner : FRAMES;
		return cellsOf(s.t + (frames[ui.phase % frames.length] ?? ""), { fg: s.c, bold: s.b });
	}
	const tone = s.sh ? rows.tones[s.sh] : undefined;
	const palette = tone ? (s.dim ? tone.dim : tone.bright) : undefined;
	if (!palette) return cellsOf(s.t, { fg: s.c, bg: s.bg, bold: s.b, strike: s.s, italic: s.i });
	if (s.one) return cellsOf(s.t, { fg: shimmer(-1, ui.phase, s.t.length, palette) });
	const chars = [...segmenter.segment(sanitize(s.t))].map(x => x.segment);
	const out: Cell[] = [];
	chars.forEach((ch, i) => {
		out.push(...cellsOf(ch, { fg: shimmer(i, ui.phase, chars.length, palette), bold: s.b }));
	});
	return out;
}

const btnStyle = (dim: boolean, hovered: boolean): Style => ({ dim: dim && !hovered, bold: hovered });
const costOf = (r: RowSpec) => {
	try {
		return JSON.stringify(r).length;
	} catch {
		return 1_000;
	}
};

// ---------------------------------------------------------------- renderer

export type RenderOptions = { color?: ColorMode };

/**
 * Render a view into `size.rows` lines of `size.columns` cells. Layout (tree mode): close row, header, branch row or
 * git hint, search input, key hints, column headers, tree rows (last column = scrollbar), blank fill, footer on the
 * last row.
 * `view()` must have been computed for `rows - 1` body rows (the close row belongs to the renderer).
 */
export function renderPane(
	view: PaneView,
	ui: PaneUi,
	size: { columns: number; rows: number },
	opts: RenderOptions = {},
): Frame {
	const mode = opts.color ?? detectColor(process.env);
	const { columns, rows: totalRows } = size;
	const theme = view.theme;
	const hits: Hit[] = [];
	const lines: { cells: Cell[]; fill: RowFill }[] = [];
	const hit = (x0: number, x1: number, y: number, target: string) => {
		const e = Math.min(x1, columns);
		if (e > x0 && x0 < columns) hits.push({ x0, x1: e, y, target });
	};
	const push = (cells: Cell[], fill: RowFill = {}) => lines.push({ cells: clip(cells, columns, "none"), fill });
	const hovered = (target: string) => ui.hoveredElement === target;

	// Chrome row: close button, right-aligned (upstream: host pane chrome).
	{
		const y = lines.length;
		const h = hovered("close");
		push([...spaces(Math.max(0, columns - 3)), ...cellsOf(" X ", { fg: h ? theme.urgent : theme.muted, bold: h })]);
		hit(columns - 3, columns, y, "close");
	}

	const button = (label: string, dim: boolean, target: string): Cell[] =>
		cellsOf(label, btnStyle(dim, hovered(target)));
	const hotButton = (b: PaneButton): Cell[] =>
		button(b.hotkey ? `${b.hotkey}: ${b.label}` : b.label, b.dim ?? false, b.key);

	/** Buttons side by side with `gap` blanks; registers a hit per button at row `y`, starting at column `x`. */
	const buttonRow = (items: PaneButton[], gap: number, y: number, x = 0): Cell[] => {
		let out: Cell[] = [];
		let at = x;
		items.forEach((b, i) => {
			const cells = hotButton(b);
			if (i > 0) {
				out = [...out, ...spaces(gap)];
				at += gap;
			}
			hit(at, at + width(cells), y, b.key);
			out = [...out, ...cells];
			at += width(cells);
		});
		return out;
	};

	let rowsTop = lines.length;
	let rowsCount = 0;
	let cursor: Frame["cursor"];
	let footer: Cell[] | null = null;

	const headerButtons = (items: HeaderButton[], y: number): { cells: Cell[]; w: number } => {
		const labelled = items.map(b => button(b.label, b.dim, b.key));
		const w = labelled.reduce((n, c) => n + width(c), 0) + Math.max(0, items.length - 1) + 2;
		let x = columns - w;
		let cells: Cell[] = [];
		items.forEach((b, i) => {
			const c = labelled[i] as Cell[];
			hit(x, x + width(c), y, b.key);
			cells = [...cells, ...c, ...spaces(i < items.length - 1 ? 1 : 0)];
			x += width(c) + 1;
		});
		return { cells: [...cells, ...spaces(2)], w };
	};

	/** The split preview (upstream v0.8.3): rule, title and body at the bottom; title, body and rule at the top. */
	const pushSplit = (s: SplitView) => {
		const rule = () => push(cellsOf("─".repeat(columns), { fg: s.color }));
		const title = () => {
			const y = lines.length;
			const tail = [
				...(s.status ? cellsOf(` ${s.status}`, { fg: s.color }) : []),
				...(s.partial ? cellsOf(" partial", { fg: s.color }) : []),
			];
			const nameMax = Math.max(0, columns - width(tail));
			push([...pad(clip(cellsOf(s.name, { bold: true }), nameMax, "start"), nameMax), ...tail]);
			hit(0, columns, y, "split");
		};
		const body = () => {
			const text = s.note === null ? s.text.split("\n") : [];
			const gutterW = String(s.startLine + Math.max(0, text.length - 1)).length;
			const w = columns - (s.bar ? 1 : 0);
			for (let i = 0; i < s.rows; i++) {
				const y = lines.length;
				const line = text[i];
				let cells: Cell[] = [];
				if (s.note !== null && i === 0) cells = clip(cellsOf(s.note, { fg: s.color }), w, "end");
				else if (line !== undefined) {
					const gutter = cellsOf(`${String(s.startLine + i).padStart(gutterW)} `, { dim: true, fg: s.color });
					cells = [
						...gutter,
						...clip(cellsOf(line.replace(/\t/g, "    ")), Math.max(0, w - width(gutter)), "end"),
					];
				}
				cells = pad(clip(cells, w, "none"), w);
				if (s.bar) {
					const inThumb = i >= s.bar.pos && i < s.bar.pos + s.bar.size;
					cells = [...cells, ...cellsOf(inThumb ? "┃" : "│", { fg: inThumb ? s.bar.thumb : s.bar.track })];
				}
				push(cells);
				hit(0, columns, y, "split");
			}
		};
		if (s.at === "top") {
			title();
			body();
			rule();
		} else {
			rule();
			title();
			body();
		}
	};

	if (view.mode === "tree") {
		const v: TreeView = view;
		// Header: bold accent title (truncate-start), spacer, hover hint, buttons gap 1 + trailing space.
		{
			const y = lines.length;
			const right = headerButtons(v.header.buttons, y);
			const hint = v.header.hint ? cellsOf(v.header.hint.text, { fg: v.header.hint.color }) : [];
			const titleMax = Math.max(0, columns - right.w - width(hint));
			const title = clip(cellsOf(v.header.title, { bold: true, fg: v.header.titleColor }), titleMax, "start");
			push([...pad(title, titleMax), ...hint, ...right.cells]);
		}
		if (v.split?.at === "top") pushSplit(v.split);
		if (v.branch) {
			const y = lines.length;
			push(branchLine(v.branch, columns));
			hit(0, columns, y, v.branch.key);
		} else if (v.gitHint) {
			push(
				clip(
					[
						...cellsOf(v.gitHint.icon, { fg: v.gitHint.color }),
						...cellsOf(v.gitHint.text, { fg: v.gitHint.color }),
					],
					columns,
					"end",
				),
			);
		}
		// Search input: "/ " + chip + ": " + value or placeholder, clear button at the right.
		{
			const y = lines.length;
			const s = v.search;
			const focused = ui.focus === "search";
			const prefix = [
				...cellsOf(s.label, focused ? { fg: theme.accent, bold: true } : {}),
				...(s.chip ? cellsOf(s.chip.text, { fg: s.chip.color, bold: true }) : []),
				...cellsOf(": ", { dim: true }),
			];
			const prefixW = width(prefix);
			const clear = s.clear ? button(s.clear.label, s.clear.dim ?? true, s.clear.key) : [];
			const clearW = width(clear);
			const fieldEnd = s.clear ? Math.max(prefixW, columns - clearW - 2) : columns;
			const fieldW = Math.max(0, fieldEnd - prefixW);
			let field: Cell[];
			if (!s.value) {
				field = clip(cellsOf(s.placeholder, { dim: true, fg: theme.muted }), fieldW, "end");
				if (focused) cursor = { x: prefixW, y };
			} else {
				const gs = [...segmenter.segment(sanitize(s.value))];
				const caretG = [...segmenter.segment(sanitize(s.value.slice(0, Math.max(0, ui.caret))))].length;
				let startG = 0;
				const wOf = (a: number, b: number) => gs.slice(a, b).reduce((n, g) => n + Bun.stringWidth(g.segment), 0);
				if (focused) while (startG < caretG && wOf(startG, caretG) > fieldW - 1) startG++;
				const shown = clip(
					cellsOf(
						gs
							.slice(startG)
							.map(g => g.segment)
							.join(""),
					),
					fieldW,
					"none",
				);
				field = shown;
				if (focused) cursor = { x: prefixW + wOf(startG, caretG), y };
			}
			hit(0, fieldEnd, y, s.key);
			if (s.clear) hit(fieldEnd + 1, fieldEnd + 1 + clearW, y, s.clear.key);
			push([...prefix, ...pad(field, fieldW), ...(s.clear ? [...spaces(1), ...clear, ...spaces(1)] : [])]);
		}
		// Key hints.
		{
			const y = lines.length;
			push(buttonRow(v.nav.buttons, v.nav.gap, y));
		}
		const rd = v.rows;
		const hasBar = Boolean(rd.bar);
		const contentW = columns - (hasBar ? 1 : 0);
		// Column headers: "    Name", then the git and value labels right-aligned in their boxes over their columns.
		// Each label (with its sort mark) is a button; the blanks between them are not.
		if (v.headerRow) {
			const h = v.headerRow;
			const y = lines.length;
			const label = (cell: HeaderCell): Cell[] => {
				const over = hovered(cell.key);
				return [
					...cellsOf(
						cell.label,
						cell.active ? { fg: h.accent, bold: over } : { fg: h.color, ...btnStyle(true, over) },
					),
					...cellsOf(cell.mark, { dim: true }),
				];
			};
			const boxes = [h.git, h.metric].flatMap(b => (b ? [{ cell: b, cells: label(b), width: b.width }] : []));
			const rightW = boxes.reduce((n, b) => n + b.width, 0) + h.badge;
			const name = label(h.name);
			// Upstream indents `Name` over the names (4 columns). A narrow pane gives up indent before anything else,
			// keeping room for a mark whether or not `Name` has one, so sorting never moves a label.
			const indent = Math.max(0, Math.min(4, contentW - rightW - h.name.label.length - 2));
			const leftW = Math.max(0, contentW - rightW);
			const shownName = clip(name, Math.max(0, leftW - indent), "none");
			if (shownName.length && h.name.key) hit(indent, indent + width(shownName), y, h.name.key);
			let x = leftW;
			const right: Cell[] = [];
			for (const b of boxes) {
				const blank = b.width - width(b.cells);
				if (b.cell.key) hit(x + blank, x + b.width, y, b.cell.key);
				right.push(...spaces(blank), ...b.cells);
				x += b.width;
			}
			push([...spaces(indent), ...pad(shownName, leftW - indent), ...right, ...spaces(h.badge)]);
		}
		rowsTop = lines.length;
		const kept = cutRows(rd.rows, costOf);
		const specs: RowSpec[] = rd.rows.slice(0, kept);
		if (kept < rd.rows.length)
			specs.push({
				id: "",
				left: [{ t: moreRowsText(rd.rows.length - kept), c: theme.muted, dim: true }],
				right: [],
			});
		const footerRows = v.footer ? 1 : 0;
		const splitH = v.split?.at === "bottom" ? v.split.rows + 2 : 0;
		const avail = Math.max(0, totalRows - lines.length - footerRows - splitH);
		specs.slice(0, avail).forEach((spec, i) => {
			const y = lines.length;
			const left = spec.left.flatMap(s => segCells(s, ui, rd));
			const right = spec.right.flatMap(s => segCells(s, ui, rd));
			const rightW = Math.min(width(right), contentW);
			const leftW = Math.max(0, contentW - rightW);
			let x = 0;
			for (const s of spec.left) {
				const w = width(segCells(s, ui, rd));
				if (s.tab && x < leftW) hit(x, Math.min(x + w, leftW), y, `tab:${s.tab}`);
				x += w;
			}
			let cells = [...pad(clip(left, leftW, "none"), leftW), ...clip(right, rightW, "none")];
			if (hasBar && rd.bar) {
				const inThumb = i >= rd.bar.pos && i < rd.bar.pos + rd.bar.size;
				cells = [...cells, ...cellsOf(inThumb ? "┃" : "│", { fg: inThumb ? rd.bar.thumb : rd.bar.track })];
			}
			const isActive = Boolean(spec.id) && spec.id === rd.active;
			const isHover = Boolean(spec.id) && i === ui.hoverRow;
			const bg = isActive ? (ui.paneFocused ? rd.activeBg : rd.hoverBg) : isHover ? rd.hoverBg : undefined;
			push(cells, { bg, reverse: isActive && mode === "none" });
			if (spec.id && rd.pointer !== false) hit(0, contentW, y, spec.id);
			if (hasBar && rd.pointer !== false) hit(columns - 1, columns, y, "bar");
		});
		rowsCount = Math.min(specs.length, avail);
		if (v.split?.at === "bottom") {
			while (lines.length < totalRows - footerRows - splitH) push([]);
			pushSplit(v.split);
		}
		if (v.footer) {
			const f = v.footer;
			const chip = f.chip ? chipCells(f.chip) : [];
			const chipW = chip.length ? width(chip) + 2 : 0;
			const sel =
				f.selected !== null
					? clip(
							cellsOf(`selected: ${f.selected}`, { dim: f.selectedDim, fg: f.selectedColor }),
							Math.max(0, columns - chipW),
							"start",
						)
					: [];
			footer = [...pad(sel, Math.max(0, columns - chipW)), ...(chipW ? [...spaces(2), ...chip] : [])];
		}
	} else {
		const v: PreviewView = view;
		const y1 = lines.length;
		const back = hotButton(v.back);
		const extLabel = button(v.external.label, v.external.dim, v.external.key);
		const hint = v.hint ? cellsOf(v.hint.text, { fg: v.hint.color }) : [];
		const left = [...back, ...spaces(1)];
		const titleMax = Math.max(0, columns - width(left) - width(hint) - width(extLabel));
		const title = clip(cellsOf(v.name, { bold: true }), titleMax, "start");
		hit(0, width(back), y1, v.back.key);
		hit(columns - width(extLabel), columns, y1, v.external.key);
		push([...left, ...pad(title, titleMax), ...hint, ...extLabel]);
		const y2 = lines.length;
		push(buttonRow([...v.scroll.buttons, ...(v.edit ? [v.edit] : [])], v.scroll.gap, y2));
		if (v.note) push(clip(cellsOf(v.note.text, { dim: v.note.dim, fg: v.note.color }), columns, "end"));
		// No host Markdown/Code component exists in a terminal pane: markdown files are shown as plain source text.
		rowsTop = lines.length;
		const p = v.rows.preview;
		const text = (p?.text ?? "").split("\n");
		const startLine = p?.startLine ?? 1;
		const gutterW = String(startLine + Math.max(0, text.length - 1)).length;
		const avail = Math.max(0, totalRows - lines.length);
		text.slice(0, avail).forEach((line, i) => {
			const gutter = cellsOf(`${String(startLine + i).padStart(gutterW)} `, { dim: true, fg: theme.muted });
			push([...gutter, ...clip(cellsOf(line.replace(/\t/g, "    ")), Math.max(0, columns - width(gutter)), "end")]);
		});
		rowsCount = Math.min(text.length, avail);
	}

	// Fill, footer on the last row, exact size.
	const blank = { cells: [] as Cell[], fill: {} as RowFill };
	const body = lines.slice(0, footer ? totalRows - 1 : totalRows);
	while (body.length < (footer ? totalRows - 1 : totalRows)) body.push(blank);
	if (footer) body.push({ cells: clip(footer, columns, "none"), fill: {} });
	const base = view.backgroundColor;
	const out = body.slice(0, totalRows).map(l => emit(pad(l.cells, columns), l.fill, base, mode));
	const frame: Frame = { lines: out, hits: hits.filter(h => h.y < totalRows), rowsTop, rowsCount };
	if (cursor && cursor.y < totalRows) frame.cursor = cursor;
	return frame;
}

function branchLine(b: BranchRow, columns: number): Cell[] {
	const left = [
		...cellsOf(b.icon, { fg: b.iconColor }),
		...cellsOf(b.head, { bold: true, fg: b.headColor }),
		...(b.ahead ? cellsOf(b.ahead.text, { fg: b.ahead.color }) : []),
		...(b.behind ? cellsOf(b.behind.text, { fg: b.behind.color }) : []),
	];
	const right = [
		...(b.add ? cellsOf(b.add.text, { fg: b.add.color }) : []),
		...(b.del ? cellsOf(b.del.text, { fg: b.del.color }) : []),
		...b.counts.flatMap(c => cellsOf(c.t, { fg: c.c })),
		...(b.clean ? cellsOf(b.clean.text, { fg: b.clean.color }) : []),
	];
	const room = Math.max(0, columns - width(left) - width(right));
	const upstream = b.upstream ? clip(cellsOf(b.upstream.text, { fg: b.upstream.color }), room, "end") : [];
	return [...left, ...pad(upstream, room), ...right];
}

function chipCells(c: Chip): Cell[] {
	return [
		...cellsOf(c.icon, { fg: c.color }),
		...cellsOf(c.label, { fg: c.color, bold: c.bold }),
		...(c.hash ? cellsOf(` ${c.hash}`, { fg: c.hashColor }) : []),
	];
}
