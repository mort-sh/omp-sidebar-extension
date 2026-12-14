/**
 * Pure helpers of the inline view: where no split pane can be opened, the pane program runs headless (`--inline`) and
 * omp draws its frames as a rows object in `ctx.ui.custom()`. This module decides the view's size, recognises the key
 * that hides it, marks the caret cell and writes the hint row. It imports no pane code.
 */

/** Narrowest omp window the inline view opens in (the pane's own floor for a usable tree row and header). */
export const INLINE_MIN_COLUMNS = 40;
/** Widest frame the inline view asks for; wider windows leave the rest of the row empty. */
export const INLINE_MAX_COLUMNS = 140;

/** What `/filetree` and Ctrl+B say in an omp window narrower than {@link INLINE_MIN_COLUMNS}. */
export const INLINE_NARROW_TEXT = `filetree needs a terminal at least ${INLINE_MIN_COLUMNS} columns wide. Widen it, then run /filetree.`;

/** The hint row under the frame. */
export const INLINE_HINT = "Ctrl+B back to the prompt · Ctrl+C close the tree";

/** Ctrl+B as legacy byte, kitty CSI-u (with or without event type / alternate keys) or modifyOtherKeys. */
export function isToggleKey(data: string): boolean {
	if (data === "\x02") return true;
	const u = /^\x1b\[98(?::\d*)*;(\d+)(?::(\d+))?u$/.exec(data);
	if (u) return Number(u[1]) - 1 === 4 && u[2] !== "3";
	return /^\x1b\[27;5;98~$/.test(data);
}

/** Frame rows (the hint row comes on top) for a terminal `rows` high: about 60 %, keeping some transcript above. */
export function inlineRows(rows: number): number {
	return Math.max(4, Math.min(Math.max(12, Math.round(rows * 0.6)), rows - 6) - 1);
}

/** Frame columns for a view `width` wide. */
export function inlineColumns(width: number): number {
	return Math.max(1, Math.min(width, INLINE_MAX_COLUMNS));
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
