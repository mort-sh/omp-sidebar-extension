#!/usr/bin/env bun
// Regenerates the README pictures in docs/images/ (`bun run screenshots`); `--check` writes nothing and fails when a
// picture on disk differs from what the code draws now.
//
// Every pane row comes from the real pane program: a `PaneApp` runs on an @xterm/headless terminal
// (test/pane-harness.ts) with a fake host on a manual clock, and scripts/term-svg.ts converts the xterm buffer cells
// to SVG. The script itself draws only the window frame, the omp stand-in on the left of the hero and the one-column
// divider between it and the pane, the omp transcript above the inline view and that view's hint row (drawn by the
// extension itself, from the same text). Nothing reads the wall clock, so two runs give identical files.
// The pane runs with `glyphs: "nerd"`; its Nerd Font icons are drawn as vector outlines from scripts/nerd-glyphs.json
// (GitHub shows README SVGs without web fonts, so icon characters in <text> would be tofu).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IBufferCell } from "@xterm/headless";
import { ADD_COLOR, DEL_COLOR, FLASH_MS } from "../src/constants";
import { DEFAULT_OPTIONS, type HostEntry, type HostStat, type Options } from "../src/host";
import { INLINE_HINT } from "../src/inline";
import { formatLoc } from "../src/loc";
import { PaneApp } from "../src/pane/app";
import { TONES } from "../src/shell";
import { FakeTerminal, MemTransport, mouse, PaneTestHost } from "../test/pane-harness";
import { FakeClock, type Ran, type World } from "../test/world";
import { glyphFile } from "./nerd-glyphs";
import {
	beside,
	blank,
	check,
	emptyGrid,
	expectColors,
	expectOnRow,
	FRAME,
	type Grid,
	glyphsFromJson,
	gridSvg,
	isPua,
	locate,
	once,
	palette,
	promptBox,
	put,
	rgb,
	rowText,
	type Style,
	stack,
	wrap,
} from "./term-svg";

// The date column prints local time: pin the zone so the files do not depend on the machine.
process.env.TZ = "UTC";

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
		makeSizers: () => [],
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
const tonePalette = (tone: keyof typeof TONES): Set<string> =>
	new Set([...TONES[tone].bright, ...TONES[tone].dim].map(c => c.toLowerCase()));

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

	return beside(left, pane);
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
	check(!grid.some(row => row.some(c => isPua(c.ch.codePointAt(0) ?? 0))), "the plain scene draws a Nerd Font icon");
	// The alt text: triangles, squares and dots instead of icons.
	once(grid, "▾ ■ src");
	once(grid, "▸ ■ test");
	once(grid, "· users.ts");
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
	expectOnRow(grid, "health.ts", "412 B");
	expectOnRow(grid, "users.ts", "427 B");
	return grid;
}

/** Non-blank lines of the fixture's other files for the loc picture; cli.ts is over the `long` default of 500. */
const LINES: Record<string, number> = {
	".gitignore": 4,
	"README.md": 48,
	"package.json": 31,
	"tsconfig.json": 18,
	"src/cli.ts": 612,
	"src/config.ts": 52,
	"src/routes/health.ts": 14,
	"test/server.test.ts": 88,
};

/** The project with text in every file, for the scans the `loc` and `files` columns run. */
const COUNTED: World = {
	...PROJECT,
	files: {
		...PROJECT.files,
		...Object.fromEntries(Object.entries(LINES).map(([p, n]) => [`${ROOT}/${p}`, "line\n".repeat(n)])),
	},
};

const nonBlank = (text: string) => text.split("\n").filter(l => l.trim()).length;

async function columnLoc(): Promise<Grid> {
	const shot = await bootShot(COUNTED, { columns: 56, rows: 18, options: { column: "loc" } });
	await clickRow(shot, "src");
	await clickRow(shot, "routes");
	const grid = await capture(shot);
	const header = rowText(grid, once(grid, "Name").y).s;
	check(/Git \(LOC\) +LOC\s*$/.test(header), `the header row does not end with LOC: ${header}`);
	const routes = (LINES["src/routes/health.ts"] ?? 0) + nonBlank(USERS_TS);
	const src = routes + (LINES["src/cli.ts"] ?? 0) + (LINES["src/config.ts"] ?? 0) + nonBlank(SERVER_TS);
	expectOnRow(grid, "src", ` ${formatLoc(src)}`);
	expectOnRow(grid, "routes", ` ${routes}`);
	expectOnRow(grid, "users.ts", ` ${nonBlank(USERS_TS)}`);
	expectOnRow(grid, "README.md", " 48");
	const long = once(grid, " 612");
	check(grid[long.y]?.[long.x + 1]?.fg === DEL_COLOR, "cli.ts, over 500 lines, is not in the delete colour");
	return grid;
}

async function columnFiles(): Promise<Grid> {
	const shot = await bootShot(COUNTED, { columns: 56, rows: 18, options: { column: "files" } });
	await clickRow(shot, "src");
	await clickRow(shot, "routes");
	const grid = await capture(shot);
	once(grid, "# Files");
	expectOnRow(grid, "src", " 5");
	expectOnRow(grid, "routes", " 2");
	expectOnRow(grid, "test", " 1");
	check(!rowText(grid, once(grid, "README.md").y).s.match(/\d\s*$/), "a file row shows a count");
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
	check(y("routes") < y("server.ts") && y("cli.ts") < y("test"), "folders are not above files");
	check(y("users.ts") < y("health.ts"), "routes is not newest first");
	for (const [name, age] of [
		["users.ts", "8m"],
		["health.ts", "2d"],
		["server.ts", "now"],
		["config.ts", "40m"],
		["cli.ts", "1d"],
		["package.json", "5h"],
		["README.md", "3d"],
	])
		expectOnRow(grid, name, ` ${age}`);
	return grid;
}

/** `p` on users.ts: the split preview under the tree, the size of the sort scene so the two pair up. */
async function split(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 56, rows: 18 });
	await clickRow(shot, "src");
	await clickRow(shot, "routes");
	await clickRow(shot, "users.ts");
	shot.term.send("p");
	await shot.clock.settle();
	const grid = await capture(shot);
	const range = once(grid, `1–4/${USERS_TS.split("\n").length}`);
	expectOnRow(grid, "1–4/", "src/routes/users.ts");
	once(grid, "1 import { Router }");
	once(grid, "4 const store");
	check(once(grid, "health.ts").y < range.y, "the tree is not above the split");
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
	once(grid, "/ : route");
	check(once(grid, "src").y < once(grid, "routes").y, "the src and routes folders are not shown");
	check(locate(grid, "health.ts").length === 1 && locate(grid, "users.ts").length === 1, "a match is missing");
	check(
		["server.ts", "config.ts", "cli.ts", "test", "README.md"].every(n => locate(grid, n).length === 0),
		"a file that does not match route is shown",
	);
	return grid;
}

async function preview(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 46, rows: 16, options: { open: "preview" } });
	await clickRow(shot, "src");
	await clickRow(shot, "server.ts", 2);
	const grid = await capture(shot);
	once(grid, "files src/server.ts");
	expectOnRow(grid, "import express", "1 import express");
	check(
		locate(grid, "node_modules").length === 0 && locate(grid, "tsconfig.json").length === 0,
		"tree rows are still visible",
	);
	return grid;
}

/**
 * Without a split pane: omp's transcript (drawn by the script) above the inline view, whose rows are the real pane
 * program's frame at the view's width, then the extension's hint row.
 */
async function inline(): Promise<Grid> {
	const shot = await bootShot(PROJECT, { columns: 92, rows: 20 });
	await withActivity(shot);
	const tree = await capture(shot);
	expectActivity(tree);

	const top = emptyGrid(92, 8);
	put(top, 1, 1, " ".repeat(90), { bg: FRAME.userMessage });
	put(top, 3, 1, "add a /users route and commit it", { fg: FRAME.text, bg: FRAME.userMessage });
	const usersLines = USERS_TS.split("\n");
	toolBlock(
		top,
		1,
		3,
		90,
		"Read src/routes/users.ts",
		usersLines.slice(0, 2).map((l, i) => [`${String(i + 1).padStart(3)} `, l, {}]),
	);
	const hint = emptyGrid(92, 1);
	put(hint, 1, 0, INLINE_HINT, { fg: FRAME.dim });
	const grid = stack(stack(top, tree), hint);
	once(grid, INLINE_HINT);
	return grid;
}

const SCENES: { name: string; title: string; build: () => Promise<Grid> | Grid }[] = [
	{ name: "hero", title: "omp — acme", build: hero },
	{ name: "tree-activity", title: "File Tree", build: treeActivity },
	{ name: "tree-activity-plain", title: "File Tree", build: treeActivityPlain },
	{ name: "column-date", title: "File Tree", build: columnDate },
	{ name: "column-size", title: "File Tree", build: columnSize },
	{ name: "column-loc", title: "File Tree", build: columnLoc },
	{ name: "column-files", title: "File Tree", build: columnFiles },
	{ name: "sort", title: "File Tree", build: sort },
	{ name: "split", title: "File Tree", build: split },
	{ name: "search", title: "File Tree", build: search },
	{ name: "preview", title: "File Tree", build: preview },
	{ name: "inline", title: "omp — acme", build: inline },
];

// ---------------------------------------------------------------------------------------------- write or check

const outDir = join(import.meta.dir, "..", "docs", "images");
const checkOnly = process.argv.includes("--check");
const glyphs = glyphsFromJson(glyphFile());
const stale: string[] = [];
if (!checkOnly) mkdirSync(outDir, { recursive: true });
for (const scene of SCENES) {
	const svg = gridSvg(scene.title, await scene.build(), { glyphs });
	const file = join(outDir, `${scene.name}.svg`);
	if (checkOnly) {
		if (!existsSync(file) || readFileSync(file, "utf8") !== svg) stale.push(`docs/images/${scene.name}.svg`);
	} else {
		writeFileSync(file, svg);
		console.log(`wrote docs/images/${scene.name}.svg`);
	}
}
if (stale.length) {
	console.error(`out of date (run \`bun run screenshots\`): ${stale.join(", ")}`);
	process.exit(1);
}
