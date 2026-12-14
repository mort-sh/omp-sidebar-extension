/**
 * Pure helpers of the inline view: where no split pane can be opened, the pane program runs headless (`--inline`) and
 * omp draws its frames as a rows object in `ctx.ui.custom()`. This module decides the view's size, recognises the key
 * that hides it, marks the caret cell and writes the hint row. It imports no pane code.
 */

import { type Chord, chordLabel, isChordInput } from "./keys";

/** Narrowest omp window the inline view opens in (the pane's own floor for a usable tree row and header). */
export const INLINE_MIN_COLUMNS = 40;

/** Widest frame the inline view asks for unless `maxWidth` says otherwise; wider windows leave the rest of the row empty. */
export const INLINE_MAX_COLUMNS = 140;

/** What `/filetree` and Ctrl+B say in an omp window narrower than {@link INLINE_MIN_COLUMNS}. */
export const INLINE_NARROW_TEXT = `filetree needs a terminal at least ${INLINE_MIN_COLUMNS} columns wide. Widen it, then run /filetree.`;

/** The hint row under the frame for the default hide key. */
export const INLINE_HINT = "Ctrl+B back to the prompt · Ctrl+C close the tree";

const CTRL_B: Chord = { mods: new Set(["ctrl"]), key: "b" };

/** The hint row when the toggle key is `toggleKey` (`off` and `ctrl+b` both give {@link INLINE_HINT}). */
export function inlineHint(toggleKey: string): string {
	if (toggleKey === "off" || toggleKey === "ctrl+b") return INLINE_HINT;
	return `${chordLabel(toggleKey)} or Ctrl+B back to the prompt · Ctrl+C close the tree`;
}

/**
 * Whether a key the view got hides it: Ctrl+B always (the fixed way out, whatever the setting) in its legacy, kitty
 * CSI-u and modifyOtherKeys forms, and the configured toggle key in its forms.
 */
export function isHideKey(data: string, toggle: Chord | null = null): boolean {
	return isChordInput(data, CTRL_B) || (toggle !== null && isChordInput(data, toggle));
}

/**
 * Frame rows (the hint row comes on top) for a terminal `rows` high: `fraction` of it (default 60 %), at least 12 where
 * the screen allows, always leaving 6 rows for the transcript and status, never fewer than 4.
 */
export function inlineRows(rows: number, fraction = 0.6): number {
	return Math.max(4, Math.min(Math.max(12, Math.round(rows * fraction)), rows - 6) - 1);
}

/** Frame columns for a view `width` wide, at most `max`. */
export function inlineColumns(width: number, max = INLINE_MAX_COLUMNS): number {
	return Math.max(1, Math.min(width, max));
}

const SGR_OR_ESC = /^\x1b\[[0-9;:]*[A-Za-z]/;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `line` with the cell at column `x` drawn inverse (the caret of the search box); unchanged when `x` is past it. */
export function markCell(line: string, x: number): string {
	let col = 0;
	let i = 0;
	while (i < line.length) {
		const esc = SGR_OR_ESC.exec(line.slice(i));
		if (esc) {
			i += esc[0].length;
			continue;
		}
		const next = line.slice(i).search(/\x1b/);
		const text = next < 0 ? line.slice(i) : line.slice(i, i + next);
		for (const { segment, index } of segmenter.segment(text)) {
			if (col === x) {
				const at = i + index;
				return `${line.slice(0, at)}\x1b[7m${segment}\x1b[27m${line.slice(at + segment.length)}`;
			}
			col += Bun.stringWidth(segment);
			if (col > x) return line;
		}
		i += text.length;
	}
	return col === x ? `${line}\x1b[7m \x1b[27m` : line;
}

/** The frame rows to draw: `rows` lines (cut or padded), the caret marked, or a starting notice before any frame. */
export function frameRows(
	frame: { lines: string[]; cursor: { x: number; y: number } | null } | null,
	rows: number,
): string[] {
	if (!frame) return ["  starting the file tree…", ...Array<string>(Math.max(0, rows - 1)).fill("")].slice(0, rows);
	const out = frame.lines.slice(0, rows);
	while (out.length < rows) out.push("");
	const c = frame.cursor;
	if (c && c.y < out.length) out[c.y] = markCell(out[c.y] as string, c.x);
	return out;
}
