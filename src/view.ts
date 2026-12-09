// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
// Pure-data equivalent of upstream's `ui.render` for the terminal surface (hooks/register.tsx:1364-1663).
import {
	ACTIVITY_TTL_MS,
	ADD_COLOR,
	BRANCH_ROW,
	DEL_COLOR,
	LIGHT_ADD_COLOR,
	LIGHT_DEL_COLOR,
	LIGHT_HOVER,
	RUNNING_MAX_MS,
} from "./constants";
import type { FileTreeController, Previewed } from "./controller";
import { previewLines } from "./controller";
import { CHEVRON_CLOSED, CHEVRON_OPEN, fileIcon, GIT_COLOR, LIGHT_GIT_COLOR } from "./icons";
import { dirname, inside, relative } from "./paths";
import { type Bar, faint, type RowSpec, type RowsData, type Seg } from "./rows";
import { BRANCH_ICON, LIGHT_TONES, TONES } from "./shell";
import { type Activity, age, formatSize, LIGHT_THEME, type PaneTheme, stamp, underAny, visibleRows } from "./tree";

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

/** Tree mode: rows top to bottom are header, branch/hint, search, nav buttons, tree rows, footer. */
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
		placeholder: "search";
		submitLabel: "jump";
		value: string;
		clear: PaneButton | null;
	};
	nav: { gap: 2; buttons: PaneButton[] };
	rows: RowsData;
	footer: { selected: string | null; selectedDim: boolean; selectedColor: string; chip: Chip | null } | null;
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
		const markdown = /\.(md|markdown|mdx)$/i.test(t.preview);
		const all = (p?.text ?? "").split("\n").length;
		c.previewRows = Math.max(4, bodyRows - (p?.note ? 3 : 2));
		const win = previewLines(
			p?.text ?? "",
			Math.min(t.previewTop, Math.max(0, all - c.previewRows)),
			c.previewRows,
			markdown,
		);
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
				preview: { text: win.text, path: t.preview, startLine: win.top + 1, markdown },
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
	const rows = visibleRows(t);
	const fixed = 3 + (t.top ? (t.branch ? 1 : 0) : c.showHints ? 1 : 0) + (t.selected || latest ? 1 : 0);
	const room = Math.max(5, bodyRows - fixed);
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
	c.viewport = { from, max };
	const shown = rows.slice(from, from + room - pinned.length);
	const onScreenDirs = [...pinned, ...shown].filter(r => r.node.kind === "dir").map(r => r.node.id);
	if (t.showSize) c.wantSizes(onScreenDirs.filter(id => !(id in t.dirSizes)));
	else c.wantTimes(onScreenDirs);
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
	const buttons = [
		{ id: "up", label: unicode ? "↑" : "\u{f005d}", dim: true, hint: "parent folder" },
		{ id: "cwd", label: unicode ? "⌂" : "\u{f02dc}", dim: !c.follow, hint: "follow the cwd" },
		{ id: "refresh", label: unicode ? "↻" : "\u{f0450}", dim: true, hint: "reload tree and git" },
		{
			id: "hidden",
			label: unicode ? (t.showHidden ? "◉" : "○") : t.showHidden ? "\u{f0208}" : "\u{f0209}",
			dim: !t.showHidden,
			hint: t.showHidden ? "hide hidden files" : "show hidden files",
		},
		{
			id: "size",
			label: unicode ? "Σ" : "\u{f02ca}",
			dim: !t.showSize,
			hint: t.showSize ? "show dates" : "show sizes",
		},
		{ id: "collapse", label: unicode ? "⊟" : "\u{eac5}", dim: true, hint: "collapse all" },
		...(t.selected
			? [{ id: "unselect", label: unicode ? "⊘" : "\u{f0777}", dim: false, hint: "clear selection" }]
			: []),
	];
	const header = t.top
		? [t.top.split("/").pop() ?? t.top, t.prefix.replace(/\/$/, "")].filter(Boolean).join("/")
		: t.root.split("/").pop() || t.root;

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
		const loc = t.diff[n.id];
		const changed = n.kind === "dir" ? c.dirTime(n.id) : n.mtime;
		const meta = t.showSize
			? n.kind === "dir"
				? n.id in t.dirSizes
					? formatSize(t.dirSizes[n.id] ?? -1)
					: "…"
				: n.kind === "file" || (n.kind === "link" && n.size > 0)
					? formatSize(n.size)
					: ""
			: n.kind === "file" || n.kind === "dir"
				? c.showAge
					? age(changed, now)
					: stamp(changed)
				: "";
		const locText = loc ? `${loc[0] ? ` +${loc[0]}` : ""}${loc[1] ? ` -${loc[1]}` : ""}` : "";
		const dirCounts = n.kind === "dir" ? countSegs(t.counts[n.id]) : [];
		const badge = dirCounts.length ? "" : status ? ` ${status}` : isIgnored ? (unicode ? " ⊘" : " \u{f05e}") : "  ";
		const countsText = dirCounts.map(x => x.t).join("");
		const cols = Math.max(
			4,
			width - r.depth * 2 - 6 - (meta ? meta.length + 1 : 0) - locText.length - badge.length - countsText.length,
		);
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
		const right: Seg[] = [];
		if (meta) right.push({ t: ` ${meta}`, c: theme.muted });
		if (loc && loc[0] > 0) right.push({ t: ` +${loc[0]}`, c: addColor });
		if (loc && loc[1] > 0) right.push({ t: ` -${loc[1]}`, c: delColor });
		right.push(...dirCounts);
		if (badge) right.push({ t: badge, c: status ? gitColor : theme.muted, b: true });
		return { id: n.id, left: clean(left), right: clean(right) };
	};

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
			hint: hint(buttons, header.length),
			gap: 1,
			buttons: buttons.map(headerButton),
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
		search: {
			key: "q",
			label: "/ ",
			placeholder: "search",
			submitLabel: "jump",
			value: t.query,
			clear: t.query ? { key: "clear", label: unicode ? "×" : "\u{f0156}", dim: true } : null,
		},
		nav: {
			gap: 2,
			buttons: [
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
		rows: { rows: specs, active: t.cursor, ...rowColors, pointer: c.pointer, ...(bar ? { bar } : {}) },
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
