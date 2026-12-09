// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
// Pure data types and helpers of upstream's rows client module (hooks/rows.tsx). Drawing, hover and hit-testing
// are the renderer's job; this file only holds what both sides must agree on.

/** One styled run of text. `sh` names a shimmer tone, `dim` picks its dim palette, `one` shimmers as a single colour. */
export type Seg = {
	t: string;
	c?: string;
	b?: boolean;
	s?: boolean;
	i?: boolean;
	sh?: string;
	dim?: boolean;
	one?: boolean;
	spin?: boolean;
	bg?: string;
	tab?: string;
};

/** A tree row: `id` is the node path ("" = not clickable), `left` clips, `right` is right-aligned. */
export type RowSpec = { id: string; left: Seg[]; right: Seg[] };

/** Scrollbar: `pos`/`size` in rows; glyphs are `┃` (thumb) and `│` (track), one cell at the end of every row. */
export type Bar = { pos: number; size: number; thumb: string; track: string };

/** Data of upstream's rows client element. */
export type RowsData = {
	rows: RowSpec[];
	/** Cursor row id (highlighted with `activeBg`). */
	active: string;
	activeBg: string;
	hoverBg: string;
	tones: Record<string, { bright: string[]; dim: string[] }>;
	spinner?: string[];
	/** False disables per-cell pointer handling. */
	pointer?: boolean;
	bar?: Bar;
	preview?: { text: string; path: string; startLine: number; markdown: boolean };
};

export const TICK_MS = 90;
export const TREE_BUDGET = 70_000;
export const MAX_ROWS = 1_500;
export const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Shimmer colour of character `i` (of `len`) at animation `phase`; `palette` is a tone's bright or dim list. */
export function shimmer(i: number, phase: number, len: number, palette: string[]): string {
	const band = ((phase * 1.6) % (len + 8)) - 4;
	const d = Math.abs(i - band);
	return palette[d < 0.8 ? 3 : d < 1.8 ? 2 : d < 2.8 ? 1 : 0] ?? palette[0] ?? "#f97316";
}

/** Text of the last row when a tree is cut. */
export function moreRowsText(hidden: number): string {
	return `  … ${hidden} more rows, collapse folders or use search`;
}

/**
 * Upstream's cut rule: rows are kept until their cumulative cost would exceed `TREE_BUDGET` or `MAX_ROWS` rows are
 * kept. `cost` is the size of one rendered row (upstream: `JSON.stringify(element).length`, 1000 when it throws).
 * Returns how many rows to draw; when that is less than `rows.length` the renderer appends
 * `moreRowsText(rows.length - kept)`. Pointer events beyond the kept rows are ignored.
 */
export function cutRows<T>(rows: T[], cost: (row: T) => number): number {
	let size = 0;
	for (let i = 0; i < rows.length; i++) {
		const c = cost(rows[i] as T);
		if (size + c > TREE_BUDGET || i >= MAX_ROWS) return i;
		size += c;
	}
	return rows.length;
}

/** Blend a `#rrggbb` colour 70% of the way to `#262626` (hover background from the selection colour). */
export function faint(hex: string): string {
	const v = Number.parseInt(hex.slice(1), 16);
	const ch = (shift: number) => Math.round(0x26 + (((v >> shift) & 255) - 0x26) * 0.3);
	return `#${[16, 8, 0].map(x => ch(x).toString(16).padStart(2, "0")).join("")}`;
}
