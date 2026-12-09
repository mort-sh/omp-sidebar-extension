#!/usr/bin/env bun
// Regenerates docs/images/*.svg. Every pane picture is the xterm buffer the real PaneApp draws into
// (test/pane-harness.ts, fake host on a manual clock), so the pictures are deterministic and truthful.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IBufferCell } from "@xterm/headless";
import { NO_HOST_TEXT } from "../src/extension";
import { type Booted, boot, mouse } from "../test/pane-harness";
import type { World } from "../test/world";

const CELL_WIDTH = 8.4;
const LINE_HEIGHT = 20;
const FONT_SIZE = 14;
const PADDING = 18;
const TITLE_BAR = 34;
const FONT_FAMILY = "ui-monospace, SFMono-Regular, 'Cascadia Mono', 'JetBrains Mono', Menlo, Consolas, monospace";

/** Colors of omp's `dark` theme that the frame needs; the rows carry their own. */
const FRAME = {
	page: "#18181e",
	titleBar: "#121212",
	border: "#3d424a",
	text: "#d7dae0",
	dim: "#8f97a5",
	accent: "#febc38",
	toolOk: "#161a1f",
	toolError: "#291d1d",
};

type Style = { fg: string | null; bg: string | null; bold: boolean; dim: boolean; italic: boolean; underline: boolean };
type Cell = Style & { ch: string };
type Grid = Cell[][];

const PLAIN: Style = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false };
const style = (over: Partial<Style> = {}): Style => ({ ...PLAIN, ...over });
const blank = (): Cell => ({ ...PLAIN, ch: " " });
const emptyGrid = (cols: number, rows: number): Grid =>
	Array.from({ length: rows }, () => Array.from({ length: cols }, blank));

function put(g: Grid, x: number, y: number, text: string, over: Partial<Style> = {}): void {
	const s = style(over);
	[...text].forEach((ch, i) => {
		const row = g[y];
		if (row && x + i < row.length) row[x + i] = { ...s, ch };
	});
}

function fill(g: Grid, x: number, y: number, width: number, bg: string): void {
	put(g, x, y, " ".repeat(width), { bg });
}

function box(g: Grid, x: number, y: number, width: number, height: number, colour: string): void {
	put(g, x, y, `╭${"─".repeat(width - 2)}╮`, { fg: colour });
	put(g, x, y + height - 1, `╰${"─".repeat(width - 2)}╯`, { fg: colour });
	for (let i = 1; i < height - 1; i++) {
		put(g, x, y + i, "│", { fg: colour });
		put(g, x + width - 1, y + i, "│", { fg: colour });
	}
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => v.toString(16).padStart(2, "0")).join("")}`;
const rgb = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
const BASIC = [
	"#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd", "#e5e5e5",
	"#7f7f7f", "#ff0000", "#00ff00", "#ffff00", "#5c5cff", "#ff00ff", "#00ffff", "#ffffff",
];
const LEVELS = [0, 95, 135, 175, 215, 255];
function palette(n: number): string {
	if (n < 16) return BASIC[n] ?? "#000000";
	if (n < 232) {
		const i = n - 16;
		return hex(LEVELS[Math.floor(i / 36)] ?? 0, LEVELS[Math.floor(i / 6) % 6] ?? 0, LEVELS[i % 6] ?? 0);
	}
	const v = 8 + (n - 232) * 10;
	return hex(v, v, v);
}

/** The pane as the app drew it: every cell of the xterm buffer, colours resolved. */
function capture(b: Booted): Grid {
	const buf = b.term.x.buffer.active;
	return Array.from({ length: b.term.rows }, (_, y) => {
		const line = buf.getLine(y);
		return Array.from({ length: b.term.columns }, (_, x) => {
			const c: IBufferCell | undefined = line?.getCell(x);
			if (!c) return blank();
			let s: Style = {
				fg: c.isFgRGB() ? rgb(c.getFgColor()) : c.isFgPalette() ? palette(c.getFgColor()) : null,
				bg: c.isBgRGB() ? rgb(c.getBgColor()) : c.isBgPalette() ? palette(c.getBgColor()) : null,
				bold: c.isBold() === 1,
				dim: c.isDim() === 1,
				italic: c.isItalic() === 1,
				underline: c.isUnderline() === 1,
			};
			if (c.isInverse()) s = { ...s, fg: s.bg ?? FRAME.page, bg: s.fg ?? FRAME.text };
			// Width 0 is the right half of a wide character: keep the column, draw nothing.
			return { ...s, ch: c.getWidth() === 0 ? "" : c.getChars() || " " };
		});
	});
}

function beside(left: Grid, right: Grid, divider: string): Grid {
	return left.map((row, y) => [...row, blank(), ...(right[y] ?? [])].map((c, x) => (x === row.length ? { ...blank(), ch: divider } : c)));
}

type Run = { x: number; len: number; text: string; s: Style };
function runs(row: Cell[]): Run[] {
	const out: Run[] = [];
	row.forEach((c, x) => {
		const { ch, ...s } = c;
		const last = out.at(-1);
		if (last && JSON.stringify(last.s) === JSON.stringify(s)) {
			last.text += ch;
			last.len++;
		} else out.push({ x, len: 1, text: ch, s });
	});
	return out;
}

const escapeXml = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function attrs(s: Style): string {
	const a: string[] = [`fill="${s.fg ?? FRAME.text}"`];
	if (s.dim) a.push('opacity="0.6"');
	if (s.bold) a.push('font-weight="700"');
	if (s.italic) a.push('font-style="italic"');
	if (s.underline) a.push('text-decoration="underline"');
	return a.join(" ");
}

function gridSvg(title: string, g: Grid): string {
	const cols = g[0]?.length ?? 0;
	const width = Math.ceil(cols * CELL_WIDTH + PADDING * 2);
	const height = Math.ceil(TITLE_BAR + PADDING * 2 + g.length * LINE_HEIGHT);
	const bgs: string[] = [];
	const texts: string[] = [];
	g.forEach((row, y) => {
		const top = TITLE_BAR + PADDING + y * LINE_HEIGHT;
		for (const run of runs(row)) {
			const x = PADDING + run.x * CELL_WIDTH;
			if (run.s.bg) {
				bgs.push(`<rect x="${x}" y="${top}" width="${run.len * CELL_WIDTH}" height="${LINE_HEIGHT}" fill="${run.s.bg}"/>`);
			}
			if (run.text.trim() !== "") {
				texts.push(`<text x="${x}" y="${top + FONT_SIZE}" xml:space="preserve" ${attrs(run.s)}>${escapeXml(run.text)}</text>`);
			}
		}
	});
	const dots = ["#ff5f57", "#febc2e", "#28c840"]
		.map((fill, i) => `<circle cx="${20 + i * 18}" cy="${TITLE_BAR / 2}" r="5.5" fill="${fill}"/>`)
		.join("");
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">`,
		`<rect width="${width}" height="${height}" rx="10" fill="${FRAME.page}"/>`,
		`<path d="M0 10a10 10 0 0 1 10-10h${width - 20}a10 10 0 0 1 10 10v${TITLE_BAR - 10}H0z" fill="${FRAME.titleBar}"/>`,
		dots,
		`<text x="${width / 2}" y="${TITLE_BAR / 2 + 4}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="12" fill="${FRAME.dim}">${escapeXml(title)}</text>`,
		`<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">`,
		...bgs,
		...texts,
		"</g>",
		`<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="${FRAME.border}"/>`,
		"</svg>",
		"",
	].join("\n");
}

const ROOT = "/w/sidebar";
const SIZES: Record<string, string> = {
	[`${ROOT}/AGENTS.md`]: "x".repeat(2340),
	[`${ROOT}/README.md`]: "x".repeat(5120),
	[`${ROOT}/package.json`]: "x".repeat(812),
	[`${ROOT}/src/tree.ts`]: "x".repeat(14336),
	[`${ROOT}/src/view.ts`]: "x".repeat(9216),
};
const project: World = {
	os: "linux",
	env: { HOME: "/home/dev" },
	cwd: ROOT,
	top: ROOT,
	dirs: {
		[ROOT]: [
			["src", "dir"],
			["test", "dir"],
			["AGENTS.md", "file"],
			["README.md", "file"],
			["package.json", "file"],
		],
		[`${ROOT}/src`]: [
			["app.ts", "file"],
			["extension.ts", "file"],
			["tree.ts", "file"],
			["view.ts", "file"],
		],
	},
	status: "",
	numstat: "",
	find: [`${ROOT}/src/app.ts`, `${ROOT}/src/extension.ts`, `${ROOT}/src/tree.ts`, `${ROOT}/src/view.ts`, `${ROOT}/test/world.ts`].join("\n"),
	files: SIZES,
};

/** Reads a file so the activity marker shows, then lets the shimmer run one frame. */
async function reading(b: Booted, path: string): Promise<void> {
	b.transport.emit({ t: "toolStart", call: { id: "1", kind: "read", path }, cwd: ROOT });
	await b.clock.advance(90);
	await b.clock.settle();
	await b.term.screen();
}

async function click(b: Booted, x: number, y: number): Promise<void> {
	b.term.send(mouse.down(x, y));
	b.term.send(mouse.up(x, y));
	await b.clock.settle();
	await b.term.screen();
}

const rowOf = async (b: Booted, text: string): Promise<number> => (await b.term.screen()).findIndex(l => l.includes(text));

async function hero(): Promise<Grid> {
	const pane = await boot(project, { columns: 35, rows: 26 });
	await reading(pane, `${ROOT}/src/tree.ts`);
	const left = emptyGrid(56, 26);
	put(left, 2, 0, "omp", { fg: FRAME.accent, bold: true });
	put(left, 7, 0, "~/projects/sidebar", { fg: FRAME.dim });
	put(left, 2, 2, "you", { fg: FRAME.dim });
	put(left, 8, 2, "Give the file tree a live activity marker.");
	put(left, 2, 4, "omp", { fg: FRAME.accent, bold: true });
	put(left, 8, 4, "I'll read the tree module first.");
	fill(left, 2, 6, 50, FRAME.toolOk);
	put(left, 4, 6, "✓ read  src/tree.ts", { bg: FRAME.toolOk });
	fill(left, 2, 7, 50, FRAME.toolOk);
	put(left, 4, 7, "412 lines · 14 KB", { bg: FRAME.toolOk, dim: true });
	put(left, 8, 9, "The tree is built from readdir; the");
	put(left, 8, 10, "activity marker follows tool events.");
	put(left, 2, 12, "omp", { fg: FRAME.accent, bold: true });
	put(left, 8, 12, "Adding a marker for each file in flight.");
	fill(left, 2, 14, 50, FRAME.toolOk);
	put(left, 4, 14, "✓ edit  src/tree.ts", { bg: FRAME.toolOk });
	box(left, 2, 21, 52, 3, FRAME.border);
	put(left, 4, 22, "Ask omp…", { fg: FRAME.dim });
	put(left, 2, 24, "? for help · ctrl+c quit", { fg: FRAME.dim });
	return beside(left, capture(pane), "│");
}

async function treeActivity(): Promise<Grid> {
	const pane = await boot(project, { columns: 60, rows: 26 });
	await reading(pane, `${ROOT}/src/tree.ts`);
	return capture(pane);
}

async function columnSize(): Promise<Grid> {
	const pane = await boot(project, { columns: 44, rows: 20 });
	const x = (await pane.term.screen())[1]?.indexOf("Σ") ?? 0;
	await click(pane, x, 1);
	return capture(pane);
}

async function search(): Promise<Grid> {
	const pane = await boot(project, { columns: 44, rows: 20 });
	pane.term.send("s");
	await pane.clock.settle();
	for (const ch of "view") {
		pane.term.send(ch);
		await pane.clock.settle();
	}
	await pane.term.screen();
	return capture(pane);
}

async function preview(): Promise<Grid> {
	const doc = Array.from({ length: 80 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n");
	const pane = await boot(
		{ ...project, dirs: { [ROOT]: [["tree.ts", "file"]] }, files: { [`${ROOT}/tree.ts`]: doc } },
		{ columns: 60, rows: 20, options: { open: "preview" } },
	);
	const y = await rowOf(pane, "tree.ts");
	await click(pane, 4, y);
	await click(pane, 4, y);
	return capture(pane);
}

/** The warning omp shows when the pane cannot open. omp draws the box, so this one is drawn by the script. */
function noHost(): Grid {
	const words = NO_HOST_TEXT.split(" ");
	const lines: string[] = [];
	for (const word of words) {
		const last = lines.at(-1);
		if (last !== undefined && last.length + 1 + word.length <= 58) lines[lines.length - 1] = `${last} ${word}`;
		else lines.push(word);
	}
	const g = emptyGrid(64, lines.length + 4);
	box(g, 0, 0, 64, lines.length + 4, FRAME.border);
	put(g, 2, 1, "warning", { fg: FRAME.accent, bold: true });
	lines.forEach((line, i) => put(g, 2, 2 + i, line, { fg: FRAME.text }));
	return g;
}

const SCENES: { name: string; title: string; build: () => Promise<Grid> | Grid }[] = [
	{ name: "hero", title: "omp with the sidebar", build: hero },
	{ name: "tree-activity", title: "tree: reading a file", build: treeActivity },
	{ name: "search", title: "search", build: search },
	{ name: "preview", title: "preview", build: preview },
	{ name: "no-host", title: "no host", build: noHost },
];

const outDir = join(import.meta.dir, "..", "docs", "images");
mkdirSync(outDir, { recursive: true });
for (const scene of SCENES) {
	const grid = await scene.build();
	writeFileSync(join(outDir, `${scene.name}.svg`), gridSvg(scene.title, grid));
	console.log(`wrote docs/images/${scene.name}.svg`);
}
