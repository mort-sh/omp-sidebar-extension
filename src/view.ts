// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
// Pure-data equivalent of upstream's `ui.render` for the terminal surface (hooks/register.tsx:1364-1663).
import {
	ACTIVITY_TTL_MS,
	ADD_COLOR,
	BRANCH_ROW,
	DEL_COLOR,
	JUMP_COLOR,
	LIGHT_ADD_COLOR,
	LIGHT_DEL_COLOR,
	LIGHT_HOVER,
	LIGHT_JUMP_COLOR,
	RUNNING_MAX_MS,
} from "./constants";
import type { FileTreeController, Previewed } from "./controller";
import { previewLines } from "./controller";
import { CHEVRON_CLOSED, CHEVRON_OPEN, fileIcon, GIT_COLOR, LIGHT_GIT_COLOR } from "./icons";
import { counted, formatLoc } from "./loc";
import { dirname, inside, relative } from "./paths";
import { type Bar, faint, type RowSpec, type RowsData, type Seg } from "./rows";
import { BRANCH_ICON, LIGHT_TONES, TONES } from "./shell";
import { type Activity, type FileNode, formatSize, LIGHT_THEME, type PaneTheme, underAny, whenText } from "./tree";

/** Upstream v0.8.3 grid columns right of a name: git line and file counts, then the date, age or size. */
const GIT_COLS = ["+", "-", "?", "M", "D"] as const;
const COLS = [...GIT_COLS, "metric"] as const;
type Col = (typeof COLS)[number];
type Cells = Partial<Record<Col, Seg>>;
/** Names keep at least this many columns: the value column, then the git columns give way first (upstream). */
const NAME_MIN = 10;

/**
 * The column header row above the tree rows (upstream v0.8.3 `headers`): `Name` after a four-column indent, then the
 * git and value labels right-aligned in boxes `width` wide, then `badge` blank columns over the git mark. A box is
 * at least its label plus three columns, so the sort mark fits without moving the box.
 */
export type ColumnHeaders = {
	name: HeaderCell;
	git: (HeaderCell & { width: number }) | null;
	metric: (HeaderCell & { width: number }) | null;
	badge: number;
	color: string;
	/** Colour of the sorted column's label. */
	accent: string;
};

/**
 * A clickable column header (upstream `sortCell`, hooks/register.tsx:4134-4152): `key` is `button-sort-<col>`;
 * the sorted column has `active` and a `mark`, ` ▾` descending or ` ▴` ascending.
 */
export type HeaderCell = { key: string; label: string; mark: string; active: boolean };

/** A header button. `key` is `button-<id>`; `hint` is what the header says while it is hovered. */
export type HeaderButton = { id: string; key: string; label: string; dim: boolean; hint: string };

/** A plain button with an optional hotkey. */
export type PaneButton = { key: string; hotkey?: string; label: string; dim?: boolean; autoFocus?: boolean };

/** Branch row (repo with a branch only). Colours are `""` for the terminal default. */
export type BranchRow = {
	key: string;
	icon: string;
	iconColor: string;
	head: string;
	headColor: string;
	ahead: { text: string; color: string } | null;
	behind: { text: string; color: string } | null;
	upstream: { text: string; color: string } | null;
	add: { text: string; color: string } | null;
	del: { text: string; color: string } | null;
	/** `?:n`, `M:n`, `D:n` segments of the root folder. */
	counts: Seg[];
	/** ` clean` when nothing changed. */
	clean: { text: string; color: string } | null;
};

/** The latest activity chip of the footer. */
export type Chip = { icon: string; label: string; bold: boolean; color: string; hash: string; hashColor: string };

/** Shared by both modes. `backgroundColor` is `""` for the terminal's own background. */
type Common = {
	columns: number;
	bodyRows: number;
	backgroundColor: string;
	theme: PaneTheme;
	light: boolean;
	unicode: boolean;
};

/** Tree mode: rows top to bottom are header, branch/hint, search, nav buttons, column headers, tree rows, footer. */
export type TreeView = Common & {
	mode: "tree";
	header: {
		title: string;
		titleColor: string;
		/** Hover explanation drawn left of the buttons (already with its trailing space), when it fits. */
		hint: { text: string; color: string } | null;
		gap: 1;
		buttons: HeaderButton[];
	};
	branch: BranchRow | null;
	/** `no git repo · …` hint line (outside a repo with `hints` on). */
	gitHint: { icon: string; text: string; color: string } | null;
	search: {
		key: "q";
		label: "/ ";
		/** Coloured word after the label: `jump` while the z list is open. */
		chip: { text: string; color: string } | null;
		/** `search`, or `folder name…` in the z list. */
		placeholder: string;
		submitLabel: "jump";
		value: string;
		clear: PaneButton | null;
	};
	nav: { gap: 2; buttons: PaneButton[] };
	/** Column header row between the key hints and the tree rows (`headers` on). */
	headerRow: ColumnHeaders | null;
	rows: RowsData;
	footer: { selected: string | null; selectedDim: boolean; selectedColor: string; chip: Chip | null } | null;
	/** Split preview of the file under the cursor (`p`), or null when hidden. */
	split: SplitView | null;
	/**
	 * Columns that show every visible name whole beside all of its columns, and every header button (auto-sizing).
	 * Names count one column per code point.
	 */
	want: number;
};

/**
 * The split preview: a rule, a title row (`name`, `status` = shown lines / total, ` partial` when cut) and `rows` body
 * rows of `text` numbered from `startLine`, or `note` instead of text. `at`: under the header or above the footer.
 */
export type SplitView = {
	at: "top" | "bottom";
	rows: number;
	name: string;
	status: string;
	partial: boolean;
	text: string;
	startLine: number;
	note: string | null;
	color: string;
	bar?: Bar;
};

/** Preview mode (a file shown in the pane). */
export type PreviewView = Common & {
	mode: "preview";
	back: PaneButton;
	/** Relative (or `~`) path of the file; truncated from the start by the renderer. */
	name: string;
	hint: { text: string; color: string } | null;
	external: HeaderButton;
	scroll: { gap: 2; buttons: PaneButton[] };
	edit: PaneButton | null;
	note: { text: string; dim: boolean; color: string } | null;
	rows: RowsData;
};

export type PaneView = TreeView | PreviewView;

type Tones = typeof TONES;

/**
 * Compute what the pane shows. Synchronous and cheap; side effects are limited to kicking off background work
 * (preview load, folder sizes) that ends in `host.invalidate()`, and to recording the viewport/preview geometry
 * the controller needs to interpret scroll and key messages.
 */
export function view(c: FileTreeController, size: { columns: number; rows: number }): PaneView {
	const t = c.tree;
	const unicode = c.unicode;
	const light = c.light;
	const theme: PaneTheme = light ? LIGHT_THEME : c.theme;
	const tones: Tones = light ? LIGHT_TONES : TONES;
	const gitColors = light ? LIGHT_GIT_COLOR : GIT_COLOR;
	const addColor = light ? LIGHT_ADD_COLOR : ADD_COLOR;
	const delColor = light ? LIGHT_DEL_COLOR : DEL_COLOR;
	const bodyRows = size.rows;
	const rowColors = {
		activeBg: theme.selection,
		hoverBg: light ? LIGHT_HOVER : faint(theme.selection),
		tones: Object.fromEntries(Object.entries(tones).map(([k, v]) => [k, { bright: v.bright, dim: v.dim }])),
	};
	const common: Common = { columns: size.columns, bodyRows, backgroundColor: theme.bg, theme, light, unicode };

	// What the hovered header button does, left of the buttons, when it fits beside a title that long.
	const hint = (buttons: { id: string; hint: string }[], title: number) => {
		const text = buttons.find(b => b.id === c.hovered)?.hint;
		if (!text) return null;
		const room = size.columns - title - buttons.length * 2 - 2;
		return text.length <= room ? { text: `${text} `, color: theme.muted } : null;
	};
	const headerButton = (b: { id: string; label: string; dim: boolean; hint: string }): HeaderButton => ({
		id: b.id,
		key: `button-${b.id}`,
		label: b.label,
		dim: b.dim,
		hint: b.hint,
	});

	if (t.preview) {
		c.ensurePreview(t.preview);
		const p: Previewed | null = c.previewed?.path === t.preview ? c.previewed : null;
		const all = (p?.text ?? "").split("\n").length;
		c.previewRows = Math.max(4, bodyRows - (p?.note ? 3 : 2));
		const win = previewLines(p?.text ?? "", Math.min(t.previewTop, Math.max(0, all - c.previewRows)), c.previewRows);
		c.previewLine = win.top + 1;
		const name =
			t.preview !== t.root && inside(t.root, t.preview) ? relative(t.root, t.preview) : c.shortPath(t.preview);
		const external = { id: "external", label: unicode ? "↗" : "\u{f08e}", dim: true, hint: "open in default app" };
		const canEdit = Boolean(c.editWithSetting || c.inTmux);
		const pv = [
			["j", "↓", "\u{f0045}"],
			["k", "↑", "\u{f005d}"],
			["f", "page ↓", "\u{f0045} page"],
			["b", "page ↑", "\u{f005d} page"],
		] as const;
		return {
			...common,
			mode: "preview",
			back: {
				key: "back",
				hotkey: "h",
				label: unicode ? "← files" : "\u{f004d} files",
				autoFocus: canEdit ? undefined : true,
			},
			name,
			hint: hint([external], 8 + name.length),
			external: headerButton(external),
			scroll: {
				gap: 2,
				buttons: pv.map(([k, plain, nerd]) => ({
					key: `pv-${k}`,
					hotkey: k,
					label: unicode ? plain : nerd,
					dim: true,
				})),
			},
			edit: canEdit
				? {
						key: "edit",
						hotkey: "e",
						label: `${unicode ? "edit" : "\u{f03eb} edit"} :${c.previewLine}`,
						dim: true,
						autoFocus: true,
					}
				: null,
			note: p?.note ? { text: p.note, dim: !light, color: light ? theme.muted : "" } : null,
			rows: {
				rows: [],
				active: "",
				...rowColors,
				pointer: false,
				preview: { text: win.text, path: t.preview, startLine: win.top + 1 },
			},
		};
	}

	const now = c.host.now();
	const live = c.activity.filter(a => now - a.at < (a.state === "running" ? RUNNING_MAX_MS : ACTIVITY_TTL_MS));
	const latest = [...live].reverse().find(a => a.state === "running") ?? live[live.length - 1];
	const bright = new Set(t.flashOn ? t.flash : []);
	const dimmed = new Set(t.flashOn ? t.flashDim : []);
	const ignored = new Set(t.ignored);
	const untracked = new Set(t.untrackedDirs);
	const width = Math.max(24, size.columns);
	// The z list replaces the tree: its rows, cells and sort are not built while it is open.
	const rows = c.zjump.on ? [] : c.rows();
	const fixed =
		3 + (c.showHeaders ? 1 : 0) + (t.top ? (t.branch ? 1 : 0) : c.showHints ? 1 : 0) + (t.selected || latest ? 1 : 0);
	// Upstream v0.8.3 split preview: about 45% of the body, at least 6 rows, only while the tree keeps 5 rows plus
	// the chrome, and only on a file (this port has no treemap for folders).
	// The z list takes the tree's place, so the split hides while it is open.
	const target = t.split && !c.zjump.on ? c.peekTarget() : "";
	const spare = bodyRows - fixed - 5;
	const splitRows = target && spare >= 6 ? Math.min(Math.max(6, Math.floor(bodyRows * 0.45)), spare) : 0;
	c.splitShown = splitRows > 0;
	const room = Math.max(5, bodyRows - fixed - splitRows);
	const isLit = (id: string) => bright.has(id) || dimmed.has(id);
	const focus =
		c.followClaude && t.flashOn ? ([...t.flash].reverse().find(id => id !== BRANCH_ROW) ?? t.cursor) : t.cursor;
	const at = Math.max(
		0,
		rows.findIndex(r => r.node.id === focus),
	);
	const lit = c.followClaude && t.flashOn ? rows.findIndex(r => isLit(r.node.id)) : -1;
	const cap = Math.max(1, Math.floor(room / 3));
	let from = Math.max(
		0,
		Math.min(lit >= 0 && at - lit < room - 2 ? Math.max(0, lit - 1) : at - Math.floor(room / 2), rows.length - room),
	);
	let pinned =
		c.followClaude && t.flashOn
			? rows
					.slice(0, from)
					.filter(r => isLit(r.node.id))
					.slice(-cap)
			: [];
	if (pinned.length) {
		const rest = Math.max(3, room - pinned.length);
		from = Math.max(0, Math.min(at - Math.floor(rest / 2), rows.length - rest));
		pinned = rows
			.slice(0, from)
			.filter(r => isLit(r.node.id))
			.slice(-cap);
	}
	const max = Math.max(0, rows.length - room);
	if (t.scroll !== null) {
		from = Math.max(0, Math.min(t.scroll, max));
		pinned = [];
	}
	if (!c.zjump.on) c.viewport = { from, max };
	const shown = rows.slice(from, from + room - pinned.length);
	// Upstream v0.10.1 `layoutOf` (hooks/layout.ts:70-77): only the rows on screen ask for their column's values (none
	// while the z list hides the tree).
	const onScreen = c.zjump.on ? [] : [...pinned, ...shown].map(r => r.node);
	const onScreenDirs = onScreen.filter(n => n.kind === "dir").map(n => n.id);
	if (t.column === "size") c.wantSizes(onScreenDirs.filter(id => !(id in t.dirSizes)));
	else if (t.column === "files") c.wantCounts(onScreenDirs.filter(id => c.fileCount(id) === undefined));
	else if (t.column === "loc") {
		c.wantLoc(
			onScreenDirs.filter(id => c.lines(id) === undefined),
			true,
		);
		const parents = onScreen.filter(n => n.kind === "file" && counted(n.name) && !c.linesListed(n.parent));
		c.wantLoc([...new Set(parents.map(n => n.parent))], false);
	} else c.wantTimes(onScreenDirs);
	const totals: [number, number] = t.top ? (t.diff[t.root] ?? [0, 0]) : [0, 0];
	const countSegs = (n: [number, number, number] | undefined): Seg[] => {
		if (!n) return [];
		const out: Seg[] = [];
		if (n[0] > 0) out.push({ t: ` ?:${n[0]}`, c: gitColors["?"] ?? addColor });
		if (n[1] > 0) out.push({ t: ` M:${n[1]}`, c: gitColors.M ?? "#e5c07b" });
		if (n[2] > 0) out.push({ t: ` D:${n[2]}`, c: theme.urgent });
		return out;
	};
	const rootCounts = t.top ? countSegs(t.counts[t.root]) : [];
	// Upstream v0.8.3 order: [unselect], up, cwd, hidden, size, collapse, autocollapse, ..., refresh.
	const buttons = [
		...(t.selected
			? [{ id: "unselect", label: unicode ? "⊘" : "\u{f0777}", dim: false, hint: "clear selection" }]
			: []),
		{ id: "up", label: unicode ? "↑" : "\u{f005d}", dim: true, hint: "parent folder" },
		{ id: "cwd", label: unicode ? "⌂" : "\u{f02dc}", dim: !c.follow, hint: "follow the cwd" },
		{
			id: "hidden",
			label: unicode ? (t.showHidden ? "◉" : "○") : t.showHidden ? "\u{f0208}" : "\u{f0209}",
			dim: !t.showHidden,
			hint: t.showHidden ? "hide hidden files" : "show hidden files",
		},
		// Upstream v0.10.1 toolbar `size` (hooks/toolbar.tsx:31): cycles the right column, lit past date and age.
		{
			id: "size",
			label: unicode ? "Σ" : "\u{f02ca}",
			dim: t.column === "date",
			hint:
				t.column === "date"
					? c.showAge
						? "show sizes"
						: "show ages"
					: t.column === "size"
						? "show lines of code"
						: t.column === "loc"
							? "show file counts"
							: "show dates",
		},
		{ id: "collapse", label: unicode ? "⊟" : "\u{eac5}", dim: true, hint: "collapse all" },
		{
			id: "autocollapse",
			label: unicode ? "◷" : "\u{ea82}",
			dim: !c.autoCollapseOn,
			hint: "auto-collapse opened folders",
		},
		{
			id: "split",
			label: unicode ? "⊡" : "\u{eb57}",
			dim: !t.split,
			hint: t.split ? "hide preview" : "show preview",
		},
		{ id: "refresh", label: unicode ? "↻" : "\u{f0450}", dim: true, hint: "reload tree and git" },
	];
	const header = t.top
		? [t.top.split("/").pop() ?? t.top, t.prefix.replace(/\/$/, "")].filter(Boolean).join("/")
		: t.root.split("/").pop() || t.root;
	// Too little room beside the title: drop buttons in upstream's order until the rest fits.
	const toolRoom = size.columns - header.length - 4;
	const toolWidth = (list: typeof buttons) =>
		list.reduce((w, b) => w + [...b.label].length, 0) + Math.max(0, list.length - 1) + 1;
	let toolButtons = buttons;
	for (const drop of ["autocollapse", "size", "collapse", "refresh"]) {
		if (toolWidth(toolButtons) <= toolRoom) break;
		toolButtons = toolButtons.filter(b => b.id !== drop);
	}

	// Upstream v0.8.3 column grid: git counts and the value each get a right-aligned column as wide as their widest
	// cell on screen; the value goes first, then the git columns, when names would get narrower than NAME_MIN.
	const drawnRows = [...pinned, ...shown];
	const when = c.when;
	const long = c.longFile;
	// Upstream v0.10.1 `isLong` (hooks/cells.ts:29): a file over the `long` line count, in the loc column.
	const isLong = (n: FileNode) => long > 0 && t.column === "loc" && n.kind === "file" && (c.lines(n.id) ?? 0) > long;
	/** Upstream v0.10.1 `cellsOf` metric (hooks/cells.ts:30-55): "…" while a value is on its way, "" for none. */
	const metricOf = (n: FileNode): string => {
		if (t.column === "loc") {
			const lines = c.lines(n.id);
			if (n.kind === "dir") return lines === undefined ? "…" : formatLoc(lines);
			if (n.kind !== "file" || !counted(n.name)) return "";
			return lines !== undefined ? formatLoc(lines) : c.linesListed(n.parent) ? "" : "…";
		}
		if (t.column === "files") {
			if (n.kind !== "dir") return "";
			const files = c.fileCount(n.id);
			return files === undefined ? "…" : formatLoc(files);
		}
		if (t.column === "size")
			return n.kind === "dir"
				? n.id in t.dirSizes
					? formatSize(t.dirSizes[n.id] ?? -1)
					: "…"
				: n.kind === "file" || (n.kind === "link" && n.size > 0)
					? formatSize(n.size)
					: "";
		return n.kind === "file" || n.kind === "dir"
			? whenText(n.kind === "dir" ? c.dirTime(n.id) : n.mtime, now, when)
			: "";
	};
	const cellsOf = (n: FileNode): Cells => {
		const loc = t.diff[n.id];
		const counts = n.kind === "dir" ? t.counts[n.id] : undefined;
		const metric = metricOf(n);
		const cells: Cells = {};
		if (loc && loc[0] > 0) cells["+"] = { t: `+${loc[0]}`, c: addColor };
		if (loc && loc[1] > 0) cells["-"] = { t: `-${loc[1]}`, c: delColor };
		if (counts && counts[0] > 0) cells["?"] = { t: `?:${counts[0]}`, c: gitColors["?"] ?? addColor };
		if (counts && counts[1] > 0) cells.M = { t: `M:${counts[1]}`, c: gitColors.M ?? "#e5c07b" };
		if (counts && counts[2] > 0) cells.D = { t: `D:${counts[2]}`, c: theme.urgent };
		if (metric) cells.metric = { t: metric, c: isLong(n) ? delColor : theme.muted };
		return cells;
	};
	const allCells = new Map(drawnRows.map(r => [r.node.id, cellsOf(r.node)]));
	const widths: Partial<Record<Col, number>> = {};
	for (const cells of allCells.values())
		for (const col of COLS) {
			const cell = cells[col];
			if (cell) widths[col] = Math.max(widths[col] ?? 0, [...cell.t].length);
		}
	const maxDepth = drawnRows.reduce((m, r) => Math.max(m, r.depth), 0);
	const tailSum = () => COLS.reduce((w, col) => w + (widths[col] ? (widths[col] ?? 0) + 1 : 0), 0);
	const fullTail = tailSum();
	if (width - 6 - maxDepth * 2 - tailSum() - 2 < NAME_MIN) delete widths.metric;
	if (width - 6 - maxDepth * 2 - tailSum() - 2 < NAME_MIN) for (const col of GIT_COLS) delete widths[col];
	const tailCells = tailSum();

	const rowSpec = (r: (typeof rows)[number]): RowSpec => {
		const n = r.node;
		const own = t.git[n.id];
		const status = own ?? (underAny(dirname(n.id), untracked, t.root) ? "?" : undefined);
		const isIgnored = !status && underAny(n.id, ignored, t.root);
		const gitColor =
			status === "D" || status === "U" ? theme.urgent : status ? (gitColors[status] ?? theme.muted) : undefined;
		const isBright = bright.has(n.id);
		const isDim = !isBright && dimmed.has(n.id);
		const tone = t.flashTones[n.id] ?? "orange";
		const iconColor = isIgnored
			? theme.muted
			: (gitColor ?? (n.hidden ? theme.muted : n.kind === "dir" ? theme.accent : theme.muted));
		const nameColor = isIgnored ? theme.muted : (gitColor ?? (n.hidden ? theme.muted : theme.fg || undefined));
		const cells = allCells.get(n.id) ?? cellsOf(n);
		if (cells.metric && gitColor && !isIgnored && !isLong(n)) cells.metric = { ...cells.metric, c: gitColor };
		const hasCounts = Boolean(cells["?"] || cells.M || cells.D);
		const badge = hasCounts ? "  " : status ? ` ${status}` : isIgnored ? (unicode ? " ⊘" : " \u{f05e}") : "  ";
		const cols = Math.max(4, width - r.depth * 2 - 6 - tailCells - badge.length);
		const name = n.name.length > cols ? `${n.name.slice(0, cols - 1)}…` : n.name;
		const caret = `${n.kind === "dir" ? (unicode ? (r.open ? "▾" : "▸") : r.open ? CHEVRON_OPEN : CHEVRON_CLOSED) : " "} `;
		const isRepo = n.kind === "dir" && n.id === t.top;
		const glyph = unicode ? (n.kind === "dir" ? "■" : "·") : fileIcon(n, r.open, isRepo);
		const isLitRow = isBright || isDim;
		const left: Seg[] = [
			{ t: "  ".repeat(r.depth) },
			{ t: caret, c: theme.muted },
			isLitRow ? { t: `${glyph} `, sh: tone, dim: isDim, one: true } : { t: `${glyph} `, c: iconColor },
			isLitRow
				? { t: name, sh: tone, dim: isDim, b: isBright }
				: { t: name, c: nameColor, b: n.id === t.selected, s: status === "D" && n.kind !== "dir" },
		];
		const right: Seg[] = COLS.filter(col => widths[col]).map(col => {
			const cell = cells[col];
			const text = ` ${(cell?.t ?? "").padStart(widths[col] ?? 0)}`;
			return cell ? { t: text, c: cell.c } : { t: text };
		});
		right.push({ t: badge, c: status && !hasCounts ? gitColor : theme.muted, b: true });
		return { id: n.id, left: clean(left), right: clean(right) };
	};
	const gitSpan = GIT_COLS.reduce((w, col) => w + (widths[col] ? (widths[col] ?? 0) + 1 : 0), 0);
	const metricSpan = widths.metric ? widths.metric + 1 : 0;
	const gitLabel = size.columns - Math.max(metricSpan, 11) - 20 >= 12 ? "Git (LOC)" : "Git";
	const metricLabel =
		t.column === "size" ? "Size" : t.column === "loc" ? "LOC" : t.column === "files" ? "# Files" : "Modified";
	const headCell = (col: "name" | "git" | "metric", label: string): HeaderCell => {
		const active = t.sortCol === col;
		return { key: `button-sort-${col}`, label, mark: active ? (t.sortDir === "desc" ? " ▾" : " ▴") : "", active };
	};
	const columnHeaders: ColumnHeaders | null = c.showHeaders
		? {
				name: headCell("name", "Name"),
				git: gitSpan ? { ...headCell("git", gitLabel), width: Math.max(gitSpan, gitLabel.length + 3) } : null,
				metric: metricSpan
					? { ...headCell("metric", metricLabel), width: Math.max(metricSpan, metricLabel.length + 3) }
					: null,
				badge: 2,
				color: theme.muted,
				accent: theme.accent,
			}
		: null;

	const note = (text: string): RowSpec => ({ id: "", left: [{ t: text, c: theme.muted }], right: [] });
	const specs: RowSpec[] = [
		...(rows.length === 0 ? [note("empty")] : []),
		...pinned.map(rowSpec),
		...(pinned.length > 0 ? [note("  ⋮")] : []),
		...shown.map(rowSpec),
	];
	const barSize = Math.max(1, Math.round((specs.length * shown.length) / Math.max(1, rows.length)));
	const bar: Bar | undefined =
		rows.length > shown.length + pinned.length
			? {
					pos: max ? Math.round((from / max) * (specs.length - barSize)) : 0,
					size: barSize,
					thumb: theme.accent,
					track: theme.muted,
				}
			: undefined;

	// Upstream v0.10.1 z list (hooks/specs.ts:19-21, hooks/columns.tsx:50-56): a folder icon, the folder's name and
	// where it is, and when the tree was last rooted there under "Last accessed"; the headers do not sort.
	const jumpColor = light ? LIGHT_JUMP_COLOR : JUMP_COLOR;
	let jumpRows: RowsData | null = null;
	let jumpHeaders: ColumnHeaders | null = null;
	if (c.zjump.on) {
		const j = c.zjump;
		const whens = new Map(j.rows.map(dir => [dir, whenText(j.when[dir] ?? 0, now, when)]));
		const dateW = j.rows.reduce((m, dir) => Math.max(m, [...(whens.get(dir) ?? "")].length), 0);
		// As in the tree, names keep NAME_MIN columns: in a narrow pane the date gives way.
		const dated = dateW > 0 && width - 4 - (dateW + 1) - 2 >= NAME_MIN;
		const all: RowSpec[] = j.rows.length
			? j.rows.map(dir => ({
					id: dir,
					left: clean([
						{ t: unicode ? "■ " : "\u{e5ff} ", c: jumpColor },
						{ t: dir.split("/").filter(Boolean).pop() ?? dir, c: theme.fg || undefined },
						{ t: `  ${c.shortPath(dirname(dir))}`, c: theme.muted },
					]),
					right: dated && whens.get(dir) ? [{ t: ` ${whens.get(dir)}`, c: theme.muted }, { t: "  " }] : [],
				}))
			: [note("no matching folder")];
		const top = Math.max(0, Math.min(j.sel - Math.floor(room / 2), all.length - room));
		const visible = all.slice(top, top + room);
		const thumb = Math.max(1, Math.round((visible.length * visible.length) / all.length));
		jumpRows = {
			rows: visible,
			active: j.rows[j.sel] ?? "",
			...rowColors,
			pointer: c.pointer,
			...(all.length > room
				? {
						bar: {
							pos: Math.round((top / (all.length - room)) * (visible.length - thumb)),
							size: thumb,
							thumb: theme.accent,
							track: theme.muted,
						},
					}
				: {}),
		};
		const plainCell = (label: string): HeaderCell => ({ key: "", label, mark: "", active: false });
		const accessed = "Last accessed";
		jumpHeaders = c.showHeaders
			? {
					name: plainCell("Name"),
					git: null,
					metric: dated ? { ...plainCell(accessed), width: Math.max(dateW + 1, accessed.length + 3) } : null,
					badge: 2,
					color: theme.muted,
					accent: theme.accent,
				}
			: null;
	}

	let split: SplitView | null = null;
	if (splitRows) {
		const rowsShown = splitRows - 2;
		c.peekRows = rowsShown;
		c.ensurePeek(target);
		const p = c.peeked;
		const text = p?.text ?? "";
		const lines = text.split("\n");
		const last = Math.max(0, lines.length - rowsShown);
		const start = Math.min(c.peekTop, last);
		const win = previewLines(text, start, rowsShown);
		const thumb = Math.max(1, Math.round((rowsShown * rowsShown) / Math.max(1, lines.length)));
		split = {
			at: c.options.split === "top" ? "top" : "bottom",
			rows: rowsShown,
			name: inside(t.root, target) ? relative(t.root, target) : c.shortPath(target),
			status: text ? `${start + 1}–${Math.min(lines.length, start + rowsShown)}/${lines.length}` : "",
			partial: Boolean(p?.note && p.text),
			text: win.text,
			startLine: win.top + 1,
			note: !p ? "reading…" : p.text ? null : p.note || "empty file",
			color: theme.muted,
			...(lines.length > rowsShown
				? {
						bar: {
							pos: last ? Math.round((start / last) * (rowsShown - thumb)) : 0,
							size: thumb,
							thumb: theme.accent,
							track: theme.muted,
						},
					}
				: {}),
		};
	}

	let branch: BranchRow | null = null;
	if (t.top && t.branch) {
		const b = t.branch;
		const isFlash = bright.has(BRANCH_ROW);
		const tone = t.flashTones[BRANCH_ROW] ?? "teal";
		branch = {
			key: BRANCH_ROW,
			icon: `${unicode ? BRANCH_ICON.plain : BRANCH_ICON.nerd} `,
			iconColor: isFlash ? (tones[tone]?.solid ?? theme.accent) : theme.accent,
			head: b.head,
			headColor: isFlash ? (tones[tone]?.solid ?? (theme.fg || "")) : theme.fg || "",
			ahead: b.ahead > 0 ? { text: ` ↑${b.ahead}`, color: tones.teal?.solid ?? "" } : null,
			behind: b.behind > 0 ? { text: ` ↓${b.behind}`, color: tones.blue?.solid ?? "" } : null,
			upstream: b.upstream ? { text: ` ${b.upstream}`, color: theme.muted } : null,
			add: totals[0] > 0 ? { text: ` +${totals[0]}`, color: addColor } : null,
			del: totals[1] > 0 ? { text: ` -${totals[1]}`, color: delColor } : null,
			counts: rootCounts,
			clean:
				rootCounts.length === 0 && totals[0] === 0 && totals[1] === 0
					? { text: " clean", color: theme.muted }
					: null,
		};
	}

	const chip = (a: Activity): Chip => {
		const tone = a.state === "failed" ? "red" : a.tone;
		const color = tones[tone]?.solid ?? theme.accent;
		return {
			icon: `${unicode ? a.plain : a.nerd} `,
			label: a.state === "running" ? `${a.label}…` : a.label,
			bold: a.state === "running",
			color,
			hash: a.state === "done" && a.kind === "git commit" ? (a.detail.split(" ")[0] ?? "") : "",
			hashColor: theme.muted,
		};
	};

	const navs = [
		["j", "↓", "\u{f0045}"],
		["k", "↑", "\u{f005d}"],
		["h", "←", "\u{f004d}"],
		["l", "→", "\u{f0054}"],
	] as const;

	return {
		...common,
		mode: "tree",
		header: {
			title: header,
			titleColor: theme.accent,
			hint: hint(toolButtons, header.length),
			gap: 1,
			buttons: toolButtons.map(headerButton),
		},
		branch,
		gitHint:
			!t.top && c.showHints
				? {
						icon: unicode ? "± " : "\u{e702} ",
						text: "no git repo · git status starts after git init",
						color: theme.muted,
					}
				: null,
		search: c.zjump.on
			? {
					key: "q",
					label: "/ ",
					chip: { text: "jump", color: jumpColor },
					placeholder: "folder name…",
					submitLabel: "jump",
					value: c.zjump.query,
					clear: null,
				}
			: {
					key: "q",
					label: "/ ",
					chip: null,
					placeholder: "search",
					submitLabel: "jump",
					value: t.query,
					clear: t.query ? { key: "clear", label: unicode ? "×" : "\u{f0156}", dim: true } : null,
				},
		nav: {
			gap: 2,
			// Upstream hides the tree's hotkeys while the z list is open.
			buttons: c.zjump.on
				? []
				: [
						...navs.map(([k, plain, nerd]) => ({
							key: `nav-${k}`,
							hotkey: k,
							label: unicode ? plain : nerd,
							dim: true,
						})),
						{ key: "nav-o", hotkey: "o", label: unicode ? "open" : "\u{f03cb} open", dim: true, autoFocus: true },
						{ key: "nav-s", hotkey: "s", label: unicode ? "search" : "\u{f0349} search", dim: true },
					],
		},
		headerRow: c.zjump.on ? jumpHeaders : columnHeaders,
		rows: jumpRows ?? { rows: specs, active: t.cursor, ...rowColors, pointer: c.pointer, ...(bar ? { bar } : {}) },
		split,
		want: Math.max(
			24,
			header.length + 4 + toolWidth(buttons),
			rows.reduce((m, r) => Math.max(m, r.depth * 2 + 8 + fullTail + [...r.node.name].length), 0) + (bar ? 1 : 0),
		),
		footer:
			t.selected || latest
				? {
						selected: t.selected
							? t.selected !== t.root && inside(t.root, t.selected)
								? t.selected.slice(t.root.endsWith("/") ? t.root.length : t.root.length + 1)
								: c.shortPath(t.selected)
							: null,
						selectedDim: !light,
						selectedColor: light ? theme.muted : "",
						chip: latest ? chip(latest) : null,
					}
				: null,
	};
}

/** Drop `undefined` keys from segments (upstream `clean`). */
function clean(segs: Seg[]): Seg[] {
	for (const seg of segs) for (const k of Object.keys(seg) as (keyof Seg)[]) if (seg[k] === undefined) delete seg[k];
	return segs;
}
