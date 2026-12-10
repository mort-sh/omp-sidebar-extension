#!/usr/bin/env bun
// Regenerates docs/images/*.svg. Every pane row comes from the real pane program: a `PaneApp` runs on an
// @xterm/headless terminal (test/pane-harness.ts) with a fake host on a manual clock, and each picture is drawn
// from the xterm buffer cells. The script itself draws only the window frame, the omp stand-in on the left of the
// hero and the `/filetree` prompt line. Nothing reads the wall clock, so two runs give identical files.
// The pane runs with `glyphs: "nerd"`; its Nerd Font icons are drawn as vector outlines from scripts/nerd-glyphs.json
// (GitHub shows README SVGs without web fonts, so icon characters in <text> would be tofu).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IBufferCell } from "@xterm/headless";
import { ADD_COLOR, DEL_COLOR, FLASH_MS } from "../src/constants";
import { NO_HOST_TEXT } from "../src/extension";
import { DEFAULT_OPTIONS, type HostEntry, type HostStat, type Options } from "../src/host";
import { PaneApp } from "../src/pane/app";
import { TONES } from "../src/shell";
import { FakeTerminal, MemTransport, mouse, PaneTestHost } from "../test/pane-harness";
import { FakeClock, type Ran, type World } from "../test/world";
import { glyphFile, isPua, outline } from "./nerd-glyphs";

// The date column prints local time: pin the zone so the files do not depend on the machine.
process.env.TZ = "UTC";

const CELL_WIDTH = 8.4;
const LINE_HEIGHT = 20;
const FONT_SIZE = 14;
const PADDING = 18;
const TITLE_BAR = 34;
const FONT_FAMILY = "ui-monospace, SFMono-Regular, 'Cascadia Mono', 'JetBrains Mono', Menlo, Consolas, monospace";

/** Colors of omp's `dark` theme that the frame and the omp stand-in need; the pane rows carry their own. */
const FRAME = {
	page: "#18181e",
	titleBar: "#121212",
	border: "#3d424a",
	text: "#d7dae0",
	dim: "#8f97a5",
	accent: "#febc38",
	toolOk: "#161a1f",
	userMessage: "#1f2329",
};

const round = (n: number): number => Math.round(n * 10) / 10;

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

function box(g: Grid, x: number, y: number, width: number, height: number, colour: string): void {
	put(g, x, y, `╭${"─".repeat(width - 2)}╮`, { fg: colour });
	put(g, x, y + height - 1, `╰${"─".repeat(width - 2)}╯`, { fg: colour });
	for (let i = 1; i < height - 1; i++) {
		put(g, x, y + i, "│", { fg: colour });
		put(g, x + width - 1, y + i, "│", { fg: colour });
	}
}

/** Stand-in for omp's prompt editor, as in the worktrunk README: a rounded box with an accent `›`. */
function promptBox(g: Grid, x: number, y: number, width: number, text: string): void {
	box(g, x, y, width, 3, FRAME.border);
	put(g, x + 2, y + 1, "›", { fg: FRAME.accent });
	put(g, x + 4, y + 1, text, { fg: FRAME.dim });
}

/** Stand-in for one omp tool block: rounded border, the title in the top rule, one background. */
function toolBlock(
	g: Grid,
	x: number,
	y: number,
	width: number,
	title: string,
	lines: [string, string, Partial<Style>][],
) {
	const bg = FRAME.toolOk;
	for (let i = 0; i < lines.length + 2; i++) put(g, x, y + i, " ".repeat(width), { bg });
	put(g, x, y, "╭─ ", { fg: FRAME.border, bg });
	put(g, x + 3, y, title, { fg: FRAME.text, bg, bold: true });
	put(g, x + 3 + title.length, y, ` ${"─".repeat(width - title.length - 6)}╮`, { fg: FRAME.border, bg });
	lines.forEach(([gutter, code, over], i) => {
		put(g, x, y + 1 + i, "│", { fg: FRAME.border, bg });
		put(g, x + 1, y + 1 + i, gutter, { fg: FRAME.dim, bg });
		put(g, x + 1 + gutter.length, y + 1 + i, code, { fg: FRAME.text, bg, ...over });
		put(g, x + width - 1, y + 1 + i, "│", { fg: FRAME.border, bg });
	});
	put(g, x, y + lines.length + 1, `╰${"─".repeat(width - 2)}╯`, { fg: FRAME.border, bg });
}

const wrap = (text: string, width: number): string[] => {
	const out: string[] = [];
	for (const word of text.split(" ")) {
		const last = out.at(-1);
		if (last !== undefined && last.length + 1 + word.length <= width) out[out.length - 1] = `${last} ${word}`;
		else out.push(word);
	}
	return out;
};

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => v.toString(16).padStart(2, "0")).join("")}`;
const rgb = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
const BASIC = [
	"#000000",
	"#cd0000",
	"#00cd00",
	"#cdcd00",
	"#0000ee",
	"#cd00cd",
	"#00cdcd",
	"#e5e5e5",
	"#7f7f7f",
	"#ff0000",
	"#00ff00",
	"#ffff00",
	"#5c5cff",
	"#ff00ff",
	"#00ffff",
	"#ffffff",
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

// ---------------------------------------------------------------------------------------------- the real pane

/** 2026-12-08 15:00 UTC. The fake clock starts here and fixture mtimes are offsets before it. */
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const ROOT = "/home/dev/code/acme";

const SERVER_TS = `import express from "express";
import { loadConfig } from "./config";
import { health } from "./routes/health";
import { users } from "./routes/users";

const config = loadConfig();
const app = express();

app.use(express.json());
app.use((req, _res, next) => {
  console.log(\`\${req.method} \${req.url}\`);
  next();
});

app.use("/health", health);
app.use("/users", users);

app.use((_req, res) => {
  res.status(404).json({ error: "not found" });
});

const server = app.listen(config.port, () => {
  console.log(\`listening on :\${config.port}\`);
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
`;

const USERS_TS = `import { Router } from "express";
export type User = { id: number; name: string };
export const users = Router();
const store = new Map<number, User>([[1, { id: 1, name: "Ada" }]]);

users.get("/", (_req, res) => {
  res.json([...store.values()]);
});

users.get("/:id", (req, res) => {
  const user = store.get(Number(req.params.id));
  if (!user) return res.status(404).json({ error: "no such user" });
  res.json(user);
});
`;

/** Per-path size (bytes) and age. Files with content take their size from it. */
const FIXTURE: Record<string, { size: number; ago: number }> = {
	".gitignore": { size: 38, ago: 6 * DAY },
	"README.md": { size: 1843, ago: 3 * DAY },
	"package.json": { size: 712, ago: 5 * HOUR },
	"tsconfig.json": { size: 436, ago: 6 * DAY },
	"src/cli.ts": { size: 2210, ago: DAY + 2 * HOUR },
	"src/config.ts": { size: 1480, ago: 40 * MIN },
	"src/server.ts": { size: Buffer.byteLength(SERVER_TS), ago: 20_000 },
	"src/routes/health.ts": { size: 412, ago: 2 * DAY },
	"src/routes/users.ts": { size: Buffer.byteLength(USERS_TS), ago: 8 * MIN },
	"test/server.test.ts": { size: 2650, ago: 3 * HOUR },
	src: { size: 0, ago: 40 * MIN },
	"src/routes": { size: 0, ago: 8 * MIN },
	test: { size: 0, ago: 3 * HOUR },
	node_modules: { size: 0, ago: 2 * DAY },
};

const metaOf = (path: string): { size: number; mtimeMs: number } | undefined => {
	const norm = path.replace(/\\/g, "/");
	const hit = norm.startsWith(`${ROOT}/`) ? FIXTURE[norm.slice(ROOT.length + 1)] : undefined;
	return hit && { size: hit.size, mtimeMs: NOW - hit.ago };
};

const PROJECT: World = {
	os: "linux",
	env: { HOME: "/home/dev" },
	cwd: ROOT,
	top: ROOT,
	dirs: {
		[ROOT]: [
			["src", "dir"],
			["test", "dir"],
			["node_modules", "dir"],
			[".gitignore", "file"],
			["README.md", "file"],
			["package.json", "file"],
			["tsconfig.json", "file"],
		],
		[`${ROOT}/src`]: [
			["cli.ts", "file"],
			["config.ts", "file"],
			["server.ts", "file"],
			["routes", "dir"],
		],
		[`${ROOT}/src/routes`]: [
			["health.ts", "file"],
			["users.ts", "file"],
		],
		[`${ROOT}/test`]: [["server.test.ts", "file"]],
	},
	// Formats exactly as `git status --porcelain=v1 -b -z --ignored=traditional` and `git diff HEAD --numstat -z` print.
	status:
		"## main...origin/main [ahead 1]\0 M src/server.ts\0 M src/config.ts\0?? test/server.test.ts\0!! node_modules/\0",
	numstat: "14\t3\tsrc/server.ts\x006\t2\tsrc/config.ts\0",
	heads: ["3f9c2d1e8a7b4c06d5e1f2a3b4c5d6e7f8091a2b"],
	du: {
		[`${ROOT}/src`]: `24\t${ROOT}/src\n`,
		[`${ROOT}/src/routes`]: `8\t${ROOT}/src/routes\n`,
		[`${ROOT}/test`]: `8\t${ROOT}/test\n`,
		[`${ROOT}/node_modules`]: `41984\t${ROOT}/node_modules\n`,
	},
	files: { [`${ROOT}/src/server.ts`]: SERVER_TS, [`${ROOT}/src/routes/users.ts`]: USERS_TS },
	// Folder dates come from the newest-file scan (`sh -c NEWEST_SH`), which the test host answers from these.
	mtimes: Object.fromEntries(Object.entries(FIXTURE).map(([p, m]) => [`${ROOT}/${p}`, NOW - m.ago])),
};

/** The test host with per-path sizes and mtimes from {@link FIXTURE} instead of the harness's constants. */
class ShotHost extends PaneTestHost {
	override async list(dir: string): Promise<HostEntry[]> {
		const kids = await super.list(dir);
		return kids.map(k => ({ ...k, ...metaOf(`${dir.replace(/\\/g, "/")}/${k.name}`) }));
	}

	override async stat(path: string): Promise<HostStat> {
		return { ...(await super.stat(path)), ...metaOf(path) };
	}
}

type Shot = { term: FakeTerminal; transport: MemTransport; clock: FakeClock; w: World };

/** `boot()` of test/pane-harness.ts with a host that has real-looking data and a clock that starts at {@link NOW}. */
async function bootShot(
	w: World,
	opts: { columns: number; rows: number; options?: Partial<Options>; ompColumns?: number },
): Promise<Shot> {
	const clock = new FakeClock();
	clock.t = NOW;
	const ran: Ran = [];
	const term = new FakeTerminal(opts.columns, opts.rows);
	const transport = new MemTransport();
	const app = new PaneApp({
		terminal: term,
		transport,
		makeHost: hooks => new ShotHost(w, ran, clock, hooks),
		onExit: () => {},
		env: { COLORTERM: "truecolor" },
		// No tmux auto-sizing: the pictures never resize (or spawn) anything, even when run inside tmux.
		makeSizer: () => null,
	});
	await app.start();
	transport.emit({
		t: "hello",
		options: { ...DEFAULT_OPTIONS, glyphs: "nerd", ...opts.options },
		cwd: w.cwd,
		sessionId: "s1",
		light: false,
		columns: opts.ompColumns ?? 200,
	});
	await clock.settle();
	return { term, transport, clock, w };
}

/** The pane as the app drew it: every cell of the xterm buffer, colours resolved. */
async function capture(shot: Shot): Promise<Grid> {
	await shot.term.screen();
	const buf = shot.term.x.buffer.active;
	return Array.from({ length: shot.term.rows }, (_, y) => {
		const line = buf.getLine(y);
		return Array.from({ length: shot.term.columns }, (_, x) => {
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

// ---------------------------------------------------------------------------------------------- assertions

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`screenshots: ${message}`);
}

/** The text of a grid row and the column of each of its characters. */
function rowText(g: Grid, y: number): { s: string; cols: number[] } {
	let s = "";
	const cols: number[] = [];
	g[y]?.forEach((c, x) => {
		for (const _ of c.ch) cols.push(x);
		s += c.ch;
	});
	return { s, cols };
}

/** Every place `needle` occurs in the grid, as the column of its first character and the row. */
function locate(g: Grid, needle: string): { x: number; y: number }[] {
	const hits: { x: number; y: number }[] = [];
	for (let y = 0; y < g.length; y++) {
		const { s, cols } = rowText(g, y);
		for (let i = s.indexOf(needle); i >= 0; i = s.indexOf(needle, i + 1)) hits.push({ x: cols[i] ?? 0, y });
	}
	return hits;
}

function once(g: Grid, needle: string): { x: number; y: number } {
	const hits = locate(g, needle);
	check(hits.length === 1, `expected "${needle}" exactly once in the grid, found ${hits.length}`);
	return hits[0] as { x: number; y: number };
}

/** Every cell of `text` (found once) has a foreground from `colors`. */
function expectColors(g: Grid, text: string, colors: Set<string>, what: string): void {
	const { x, y } = once(g, text);
	for (let i = 0; i < text.length; i++) {
		const fg = g[y]?.[x + i]?.fg;
		check(fg && colors.has(fg), `${what}: "${text}" cell ${i} has fg ${fg}, outside its palette`);
	}
}

const tonePalette = (tone: keyof typeof TONES): Set<string> =>
	new Set([...TONES[tone].bright, ...TONES[tone].dim].map(c => c.toLowerCase()));

/** The row of `text` also contains `also`. */
function expectOnRow(g: Grid, text: string, also: string): void {
	const { y } = once(g, text);
	check(rowText(g, y).s.includes(also), `the "${text}" row lacks "${also}": ${rowText(g, y).s.trimEnd()}`);
}

/** `nerd`: the pane ran with `glyphs: "nerd"`, so the branch and ignored marks are Nerd Font icons. */
function expectActivity(g: Grid, nerd = true): void {
	expectColors(g, "users.ts", tonePalette("purple"), "read tone");
	expectColors(g, "server.ts", tonePalette("orange"), "write tone");
	check(locate(g, "committed").length === 1, "footer chip text `committed` is missing");
	check(locate(g, "a41be09").length === 1, "the commit hash is missing from the footer chip");
	check(locate(g, "selected: README.md").length === 1, "footer lacks `selected: README.md`");
	const branch = once(g, `${nerd ? "\u{f418}" : "⑂"} main`);
	const git = rowText(g, branch.y).s;
	check(
		git.includes("origin/main") && git.includes("↑1") && git.includes("+20 -5") && git.includes("M:2"),
		`git line: ${git}`,
	);
	check(git.includes("?:1"), `git line lacks the untracked count: ${git}`);
	expectOnRow(g, "server.ts", "+14 -3");
	expectOnRow(g, "server.ts", " M");
	expectOnRow(g, "config.ts", " M");
	expectOnRow(g, "node_modules", nerd ? "\u{f05e}" : "⊘");
	const plus = locate(g, "+14")[0];
	const minus = locate(g, "-3")[0];
	check(plus && g[plus.y]?.[plus.x]?.fg === ADD_COLOR, "the +14 count is not in the add colour");
	check(minus && g[minus.y]?.[minus.x]?.fg === DEL_COLOR, "the -3 count is not in the delete colour");
}

// ---------------------------------------------------------------------------------------------- driving it

async function click(shot: Shot, x: number, y: number, times = 1): Promise<void> {
	for (let i = 0; i < times; i++) {
		shot.term.send(mouse.down(x, y));
		shot.term.send(mouse.up(x, y));
		await shot.clock.settle();
	}
}

/** Clicks the tree row that shows `needle` (once, or twice for a double click). */
async function clickRow(shot: Shot, needle: string, times = 1): Promise<void> {
	const lines = await shot.term.screen();
	const y = lines.findIndex(l => l.includes(needle));
	check(y >= 0, `no row shows "${needle}"`);
	await click(shot, (lines[y] ?? "").indexOf(needle), y, times);
}

const call = (shot: Shot, id: string, call: object, result: object = { isError: false }) => ({
	start: () => shot.transport.emit({ t: "toolStart", call: { id, ...call }, cwd: ROOT } as never),
	end: () => shot.transport.emit({ t: "toolEnd", id, result, cwd: ROOT } as never),
});

/** The agent reads users.ts, writes server.ts, commits; the user then selects README.md. Ends inside FLASH_MS. */
async function withActivity(shot: Shot): Promise<void> {
	const read = call(shot, "r1", { kind: "read", path: `${ROOT}/src/routes/users.ts` });
	read.start();
	read.end();
	await shot.clock.advance(300);
	const write = call(shot, "w1", { kind: "write", path: `${ROOT}/src/server.ts` });
	write.start();
	write.end();
	await shot.clock.advance(300);
	// The commit is proven the way the glue proves it: HEAD moved between the start and the end of the call.
	shot.w.heads = ["3f9c2d1e8a7b4c06d5e1f2a3b4c5d6e7f8091a2b", "a41be09c5d2f7a8b9c0d1e2f3a4b5c6d7e8f9012"];
	const commit = call(shot, "c1", { kind: "shell", command: 'git commit -m "Add users route"' });
	commit.start();
	await shot.clock.advance(100);
	commit.end();
	await shot.clock.advance(300);
	await clickRow(shot, "README.md");
	const shown = 400;
	check(shown + 300 + 300 + 100 + 300 < FLASH_MS, "the capture would fall outside the flash window");
	await shot.clock.advance(shown);
}

// ---------------------------------------------------------------------------------------------- scenes

async function hero(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 46, rows: 26, ompColumns: 110 });
	await withActivity(shot);
	const pane = await capture(shot);
	expectActivity(pane);

	const left = emptyGrid(63, 26);
	put(left, 1, 1, " ".repeat(62), { bg: FRAME.userMessage });
	put(left, 3, 1, "add a /users route and commit it", { fg: FRAME.text, bg: FRAME.userMessage });
	const serverLines = SERVER_TS.split("\n");
	const edited = serverLines.findIndex(l => l.includes('app.use("/users"'));
	const usersLines = USERS_TS.split("\n");
	const numbered = (n: number) => `${String(n).padStart(3)} `;
	toolBlock(
		left,
		1,
		3,
		62,
		"Read src/routes/users.ts",
		usersLines.slice(0, 3).map((l, i) => [numbered(i + 1), l, {}]),
	);
	toolBlock(left, 1, 9, 62, "Edit src/server.ts", [
		[numbered(edited), serverLines[edited - 1] ?? "", {}],
		[`${numbered(edited + 1).trimEnd()}+`, ` ${serverLines[edited] ?? ""}`, { fg: ADD_COLOR }],
	]);
	const summary = wrap("Added src/routes/users.ts, registered it in src/server.ts and committed it.", 60);
	for (const [i, l] of summary.entries()) put(left, 2, 14 + i, l, { fg: FRAME.text });
	promptBox(left, 1, 23, 62, "add tests for the users route");

	const grid = emptyGrid(110, 26);
	grid.forEach((row, y) => {
		row.splice(0, 63, ...(left[y] ?? []));
		row[63] = { ...blank(), ch: "│", fg: FRAME.border };
		row.splice(64, 46, ...(pane[y] ?? []));
	});
	return grid;
}

async function treeActivity(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 60, rows: 26 });
	await withActivity(shot);
	const grid = await capture(shot);
	expectActivity(grid);
	return grid;
}

/** The tree-activity scene with `glyphs: "plain"`: what terminals without a Nerd Font show. */
async function treeActivityPlain(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 60, rows: 26, options: { glyphs: "plain" } });
	await withActivity(shot);
	const grid = await capture(shot);
	expectActivity(grid, false);
	check(!grid.some(row => row.some(c => isIcon(c))), "the plain scene draws a Nerd Font icon");
	return grid;
}

async function columnDate(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 56, rows: 18, options: { column: "date" } });
	await clickRow(shot, "src");
	await clickRow(shot, "routes");
	const grid = await capture(shot);
	expectOnRow(grid, "users.ts", "2026-12-08 14:52");
	expectOnRow(grid, "package.json", "2026-12-08 10:00");
	// A folder shows its newest file (the background scan has settled).
	expectOnRow(grid, "src", "2026-12-08 14:59");
	return grid;
}

async function columnSize(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 56, rows: 18, options: { column: "size" } });
	await clickRow(shot, "src");
	await clickRow(shot, "routes");
	const grid = await capture(shot);
	expectOnRow(grid, "cli.ts", "2.2 K");
	expectOnRow(grid, "package.json", "712 B");
	expectOnRow(grid, "node_modules", "41.0 M");
	return grid;
}

/** A click on the `Modified` header sorts newest first at every level: the mark shows which way. */
async function sort(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 56, rows: 18 });
	await clickRow(shot, "src");
	await clickRow(shot, "routes");
	const header = once(await capture(shot), "Modified");
	await click(shot, header.x, header.y);
	const grid = await capture(shot);
	once(grid, "Modified ▾");
	const y = (name: string) => once(grid, name).y;
	check(y("src") < y("test") && y("test") < y("node_modules"), "folders are not newest first");
	check(y("server.ts") < y("config.ts") && y("config.ts") < y("cli.ts"), "src is not newest first");
	check(y("package.json") < y("README.md") && y("README.md") < y(".gitignore"), "files are not newest first");
	return grid;
}

async function search(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 46, rows: 16 });
	shot.term.send("s");
	await shot.clock.settle();
	for (const ch of "route") {
		shot.term.send(ch);
		await shot.clock.settle();
	}
	const grid = await capture(shot);
	check(locate(grid, "route").length >= 1, "the search query is not shown");
	expectOnRow(grid, "users.ts", "users.ts");
	check(locate(grid, "health.ts").length === 1, "the second match, health.ts, is not shown");
	return grid;
}

async function preview(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 46, rows: 16, options: { open: "preview" } });
	await clickRow(shot, "src");
	await clickRow(shot, "server.ts", 2);
	const grid = await capture(shot);
	check(locate(grid, "import express").length === 1, "the file text is not shown in the preview");
	check(
		locate(grid, "node_modules").length === 0 && locate(grid, "tsconfig.json").length === 0,
		"tree rows are still visible",
	);
	return grid;
}

/** omp prints the notice as a warning line under the command. omp draws that, so the script does. */
function noHost(): Grid {
	const lines = wrap(`Warning: ${NO_HOST_TEXT}`, 88);
	const g = emptyGrid(92, lines.length + 3);
	put(g, 2, 1, "›", { fg: FRAME.accent });
	put(g, 4, 1, "/filetree", { fg: FRAME.text });
	for (const [i, line] of lines.entries()) put(g, 2, 3 + i, line, { fg: FRAME.accent });
	return g;
}

const SCENES: { name: string; title: string; build: () => Promise<Grid> | Grid }[] = [
	{ name: "hero", title: "omp — acme", build: hero },
	{ name: "tree-activity", title: "File Tree", build: treeActivity },
	{ name: "tree-activity-plain", title: "File Tree", build: treeActivityPlain },
	{ name: "column-date", title: "File Tree", build: columnDate },
	{ name: "column-size", title: "File Tree", build: columnSize },
	{ name: "sort", title: "File Tree", build: sort },
	{ name: "search", title: "File Tree", build: search },
	{ name: "preview", title: "File Tree", build: preview },
	{ name: "no-host", title: "omp — /filetree", build: noHost },
];

// ---------------------------------------------------------------------------------------------- SVG

type Run = { x: number; cells: Cell[]; s: Style };

function runs(row: Cell[]): Run[] {
	const out: Run[] = [];
	row.forEach((c, x) => {
		const { ch, ...s } = c;
		const last = out.at(-1);
		if (last && JSON.stringify(last.s) === JSON.stringify(s)) last.cells.push(c);
		else out.push({ x, cells: [c], s });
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

/** Vertical frame rules are drawn as lines, so they join up whatever font draws the rest. */
const isRule = (c: Cell): boolean => c.ch === "│" && c.fg === FRAME.border;

/** A Nerd Font icon cell: one Private Use Area character. */
const isIcon = (c: Cell): boolean => c.ch !== "" && isPua(c.ch.codePointAt(0) ?? 0);

/**
 * How wide an icon followed by a blank cell is drawn, in cells. The pane counts an icon as one cell (`Bun.stringWidth`
 * in src/pane/render.ts `cellsOf`) and always writes it before a space; kitty, Ghostty, WezTerm and Windows Terminal
 * with a regular Nerd Font let the icon overflow into that blank cell, so the pictures do the same.
 */
const ICON_GROW = 1.3;

/**
 * The `<defs>` entry of one icon, normalised to an advance of 1 with its em box centred on y = 0, so a `<use>` places
 * it with one translate and one scale (the drawn width in px).
 */
function iconDef(cp: number): string {
	const { ascender, descender } = glyphFile();
	const g = outline(cp);
	const s = 1 / g.advance;
	return `<path id="nf-${cp.toString(16)}" transform="matrix(${s} 0 0 ${s} 0 ${((ascender + descender) / 2) * s})" d="${g.d}"/>`;
}

/** Drawn width in px of the icon at column `x`: grown into a following blank cell, else one cell; never taller than the row. */
function iconWidth(row: Cell[], x: number): number {
	const c = row[x];
	const next = row[x + 1];
	const room = next && next.ch === " " && next.bg === c?.bg;
	const { unitsPerEm, ascender, descender } = glyphFile();
	const maxWidth = (LINE_HEIGHT * unitsPerEm) / (ascender - descender);
	return round(Math.min(room ? ICON_GROW * CELL_WIDTH : CELL_WIDTH, maxWidth));
}

function gridSvg(title: string, g: Grid): string {
	const cols = g[0]?.length ?? 0;
	const width = Math.ceil(cols * CELL_WIDTH + PADDING * 2);
	const height = Math.ceil(TITLE_BAR + PADDING * 2 + g.length * LINE_HEIGHT);
	const bgs: string[] = [];
	const rules: string[] = [];
	const texts: string[] = [];
	const icons: string[] = [];
	const used = new Set<number>();
	g.forEach((row, y) => {
		const top = TITLE_BAR + PADDING + y * LINE_HEIGHT;
		row.forEach((c, x) => {
			if (isRule(c))
				rules.push(
					`<rect x="${round(PADDING + (x + 0.5) * CELL_WIDTH - 0.5)}" y="${top}" width="1" height="${LINE_HEIGHT}" fill="${FRAME.border}"/>`,
				);
			if (isIcon(c)) {
				const cp = c.ch.codePointAt(0) ?? 0;
				used.add(cp);
				icons.push(
					`<use href="#nf-${cp.toString(16)}" transform="translate(${round(PADDING + x * CELL_WIDTH)} ${top + LINE_HEIGHT / 2}) scale(${iconWidth(row, x)})" fill="${c.fg ?? FRAME.text}"${c.dim ? ' opacity="0.6"' : ""}/>`,
				);
			}
		});
		for (const run of runs(row.map(c => (isRule(c) ? { ...c, ch: " " } : c)))) {
			if (run.s.bg) {
				bgs.push(
					`<rect x="${round(PADDING + run.x * CELL_WIDTH)}" y="${top}" width="${round(run.cells.length * CELL_WIDTH)}" height="${LINE_HEIGHT}" fill="${run.s.bg}"/>`,
				);
			}
			// Each word is its own <text>, pinned to its column: a font that draws a glyph wider than the cell
			// (arrows, box drawing) cannot push the rest of the run out of line, and spaces draw nothing.
			let word = 0;
			for (let i = 0; i <= run.cells.length; i++) {
				// Icons are drawn as outlines (below), so they end a word like a space and keep its column.
				const cell = run.cells[i];
				if (i < run.cells.length && cell && cell.ch !== " " && !isIcon(cell)) continue;
				if (i > word) {
					const text = run.cells
						.slice(word, i)
						.map(c => c.ch)
						.join("");
					check(![...text].some(ch => isPua(ch.codePointAt(0) ?? 0)), `a Nerd Font icon in <text>: ${text}`);
					texts.push(
						`<text x="${round(PADDING + (run.x + word) * CELL_WIDTH)}" y="${top + FONT_SIZE}" textLength="${round((i - word) * CELL_WIDTH)}" ${attrs(run.s)}>${escapeXml(text)}</text>`,
					);
				}
				word = i + 1;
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
		...(used.size
			? [
					`<defs>${[...used]
						.sort((a, b) => a - b)
						.map(iconDef)
						.join("")}</defs>`,
				]
			: []),
		`<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">`,
		...bgs,
		...rules,
		...texts,
		...icons,
		"</g>",
		`<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="${FRAME.border}"/>`,
		"</svg>",
		"",
	].join("\n");
}

const outDir = join(import.meta.dir, "..", "docs", "images");
mkdirSync(outDir, { recursive: true });
for (const scene of SCENES) {
	const grid = await scene.build();
	writeFileSync(join(outDir, `${scene.name}.svg`), gridSvg(scene.title, grid));
	console.log(`wrote docs/images/${scene.name}.svg`);
}
