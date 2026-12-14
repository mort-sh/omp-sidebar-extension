// The `loc` and `files` right columns (upstream v0.10.1 hooks/loc.ts, hooks/sizes.ts `pumpLoc`/`pumpCounts`,
// hooks/cells.ts, hooks/order.ts, hooks/layout.ts:70-77).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEL_COLOR } from "../src/constants";
import type { Options } from "../src/host";
import { countArgv, counted, countFiles, formatLoc, locArgv, longFile, parseLoc, scanned, sumDirs } from "../src/loc";
import { NodeHost, realClock } from "../src/pane/node-host";
import { DEFAULT_SETTINGS, normalizeSettings, setSetting } from "../src/settings";
import { frameOf, plain } from "./scenes";
import { hasColor, makeWorld, mount, type Pane, start, texts, tool, type World } from "./world";

describe("pure", () => {
	test("formatLoc: whole numbers, then k and M with fewer decimals as they grow, nothing below 0", () => {
		expect(formatLoc(0)).toBe("0");
		expect(formatLoc(999)).toBe("999");
		expect(formatLoc(1234)).toBe("1.23k");
		expect(formatLoc(12_345)).toBe("12.3k");
		expect(formatLoc(123_456)).toBe("123k");
		expect(formatLoc(1_234_567)).toBe("1.23M");
		expect(formatLoc(123_456_789)).toBe("123M");
		expect(formatLoc(-1)).toBe("");
	});

	test("counted: minified bundles and lock files are left out, in any case", () => {
		for (const name of ["app.min.js", "a.MIN.CSS", "package-lock.json", "bun.lock", "Cargo.lock", "pnpm-lock.yaml"])
			expect(counted(name)).toBe(false);
		for (const name of ["app.js", "lock.ts", "README.md", "min.js"]) expect(counted(name)).toBe(true);
	});

	test("the scans start at dir/. so a pruned name never prunes the folder itself; shallow stops at depth 1", () => {
		const prune = ["(", "-name", "node_modules", ")", "-prune", "-o"];
		expect(locArgv("/r/node_modules/", prune).slice(0, 2)).toEqual(["find", "/r/node_modules/."]);
		expect(locArgv("/r", prune, true).slice(0, 5)).toEqual(["find", "/r/.", "-xdev", "-maxdepth", "1"]);
		expect(locArgv("/r", prune).slice(-8)).toEqual([
			"-exec",
			"grep",
			"-cvIH",
			"-e",
			"^[[:space:]]*$",
			"--",
			"{}",
			"+",
		]);
		expect(countArgv("/r", prune)).toEqual(["find", "/r/.", "-xdev", ...prune, "-type", "f", "-print"]);
		expect(scanned("/r/./a/b\n/r/./c", "/r/")).toBe("/r/a/b\n/r/c");
	});

	test("parseLoc keeps files with a counted line, also when the name has a colon", () => {
		const out = parseLoc("/r/./a.ts:12\n/r/./b.bin:0\n/r/./odd:name.md:3\n\nnoise\n", "/r");
		expect([...out]).toEqual([
			["/r/a.ts", 12],
			["/r/odd:name.md", 3],
		]);
	});

	test("sumDirs and countFiles roll every file up to each folder down from the scanned one", () => {
		const files = new Map([
			["/r/src/a.ts", 10],
			["/r/src/lib/b.ts", 5],
			["/r/c.md", 2],
		]);
		expect(Object.fromEntries(sumDirs(files, "/r"))).toEqual({ "/r": 17, "/r/src": 15, "/r/src/lib": 5 });
		expect(Object.fromEntries(sumDirs(new Map(), "/r/empty"))).toEqual({ "/r/empty": 0 });
		expect(Object.fromEntries(countFiles("/r/./src/a.ts\n/r/./src/lib/b.ts\n/r/./c.md\n", "/r"))).toEqual({
			"/r": 3,
			"/r/src": 2,
			"/r/src/lib": 1,
		});
		expect(Object.fromEntries(countFiles("", "/r/empty"))).toEqual({ "/r/empty": 0 });
	});

	test("long: a number of lines, off, or 500 for anything else", () => {
		expect(longFile("500")).toBe(500);
		expect(longFile(" 80 ")).toBe(80);
		expect(longFile("off")).toBe(0);
		expect(longFile("lots")).toBe(500);
	});

	test("the long setting takes a whole number or off, and an old settings file gets 500", () => {
		expect(DEFAULT_SETTINGS.long).toBe("500");
		expect(normalizeSettings({ column: "age" }).long).toBe("500");
		expect(normalizeSettings({ long: "off" }).long).toBe("off");
		expect(normalizeSettings({ long: "-3" }).long).toBe("500");
		const r = setSetting(DEFAULT_SETTINGS, "long", "800");
		expect(r.ok && r.settings.long).toBe("800");
		const bad = setSetting(DEFAULT_SETTINGS, "long", "1.5");
		expect(bad.ok ? "" : bad.error).toBe("long must be a whole number of lines or off.");
		expect(setSetting(DEFAULT_SETTINGS, "column", "files").ok).toBe(true);
	});
});

describe.skipIf(process.platform === "win32")("the real find and grep", () => {
	let dir = "";
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ft-loc-")).replace(/\\/g, "/");
		writeFileSync(join(dir, "a.ts"), "one\n\n  \ntwo\nthree\n");
		writeFileSync(join(dir, "with space.md"), "x\ny");
		writeFileSync(join(dir, "bin.dat"), Buffer.from([0, 1, 2, 10, 65, 10, 0]));
		writeFileSync(join(dir, "package-lock.json"), "{\n}\n");
		mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
		writeFileSync(join(dir, "node_modules", "top.js"), "a\nb\n");
		writeFileSync(join(dir, "node_modules", "pkg", "deep.js"), "a\n");
		mkdirSync(join(dir, "sub", "empty"), { recursive: true });
		writeFileSync(join(dir, "sub", "b.md"), "b\n");
		symlinkSync("..", join(dir, "sub", "loop"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const host = () =>
		new NodeHost(
			{
				repaint() {},
				toast() {},
				openPane() {},
				closePane() {},
				focusPane() {},
				writeTerminal: () => true,
				saveColumn() {},
			},
			realClock,
		);
	const prune = ["(", "-name", "node_modules", ")", "-prune", "-o"];

	test("loc: non-blank lines of text files; binaries, lock files, pruned folders and links are left out", async () => {
		const run = await host().run(locArgv(dir, prune), { timeoutMs: 15_000 });
		const files = parseLoc(run.stdout, dir);
		expect(Object.fromEntries(files)).toEqual({
			[`${dir}/a.ts`]: 3,
			[`${dir}/with space.md`]: 2,
			[`${dir}/sub/b.md`]: 1,
		});
		expect(Object.fromEntries(sumDirs(files, dir))).toEqual({ [dir]: 6, [`${dir}/sub`]: 1 });
	});

	test("a pruned folder scanned itself counts its own files; shallow stops there", async () => {
		const nm = `${dir}/node_modules`;
		const deep = parseLoc((await host().run(locArgv(nm, prune), { timeoutMs: 15_000 })).stdout, nm);
		expect(Object.fromEntries(deep)).toEqual({ [`${nm}/top.js`]: 2, [`${nm}/pkg/deep.js`]: 1 });
		const shallow = parseLoc((await host().run(locArgv(nm, prune, true), { timeoutMs: 15_000 })).stdout, nm);
		expect(Object.fromEntries(shallow)).toEqual({ [`${nm}/top.js`]: 2 });
	});

	test("files: every file, binaries and lock files included, pruned folders and links not", async () => {
		const run = await host().run(countArgv(dir, prune), { timeoutMs: 15_000 });
		expect(Object.fromEntries(countFiles(run.stdout, dir))).toEqual({ [dir]: 5, [`${dir}/sub`]: 1 });
	});
});

// ------------------------------------------------------------------------------------------------ the pane

const ROOT = "/home/k/proj";
const world = (over: Partial<World> = {}): World => ({
	os: "linux",
	env: { HOME: "/home/k" },
	cwd: ROOT,
	top: "",
	dirs: {
		[ROOT]: [
			["empty", "dir"],
			["node_modules", "dir"],
			["src", "dir"],
			["bun.lock", "file"],
			["logo.png", "file"],
			["README.md", "file"],
		],
		[`${ROOT}/empty`]: [],
		[`${ROOT}/node_modules`]: [
			["pkg", "dir"],
			["index.js", "file"],
		],
		[`${ROOT}/node_modules/pkg`]: [["deep.js", "file"]],
		[`${ROOT}/src`]: [
			["lib", "dir"],
			["big.ts", "file"],
			["main.ts", "file"],
		],
		[`${ROOT}/src/lib`]: [["util.ts", "file"]],
	},
	files: {
		[`${ROOT}/README.md`]: "# proj\n\nhello\n",
		[`${ROOT}/bun.lock`]: "{}\n",
		[`${ROOT}/logo.png`]: "\u0089PNG\0\0data",
		[`${ROOT}/node_modules/index.js`]: "a\nb\nc\n",
		[`${ROOT}/node_modules/pkg/deep.js`]: "x\n".repeat(40),
		[`${ROOT}/src/big.ts`]: "x\n".repeat(1200),
		[`${ROOT}/src/main.ts`]: "a\n\nb\n",
		[`${ROOT}/src/lib/util.ts`]: "u\n".repeat(7),
	},
	status: "",
	numstat: "",
	...over,
});

const scene = async (options: Partial<Options> = {}, over: Partial<World> = {}) => {
	const w = makeWorld(world(over), { column: "loc", ...options });
	await start(w);
	const ui = mount(w);
	await w.clock.settle();
	return { ...w, ui };
};
const scans = (ran: string[][]) => ran.filter(a => a[0] === "find" && a[1]?.endsWith("/."));
const rowOf = (ui: Pane, name: string) => ui.tree().rows.rows.find(r => r.left.some(s => s.t === name));
const metricOf = (ui: Pane, name: string) =>
	(rowOf(ui, name)?.right ?? [])
		.map(s => s.t)
		.join("")
		.trim();

describe("loc column", () => {
	test("files show their non-blank lines, folders the sum below them; no text, binaries and lock files show nothing", async () => {
		const { ui } = await scene();
		expect(ui.tree().headerRow?.metric?.label).toBe("LOC");
		expect(metricOf(ui, "README.md")).toBe("2");
		expect(metricOf(ui, "src")).toBe("1.21k");
		expect(metricOf(ui, "empty")).toBe("0");
		expect(metricOf(ui, "logo.png")).toBe("");
		expect(metricOf(ui, "bun.lock")).toBe("");
	});

	test("only rows on screen are counted: folders deep, the files' folders shallow, pruned folders shallow", async () => {
		const { ran } = await scene();
		expect(
			scans(ran)
				.map(a => [a[1], a.includes("-maxdepth")])
				.sort(),
		).toEqual([
			[`${ROOT}/.`, true],
			[`${ROOT}/empty/.`, false],
			[`${ROOT}/node_modules/.`, true],
			[`${ROOT}/src/.`, false],
		]);
	});

	test("a pruned folder counts only the files directly in it", async () => {
		const { ui } = await scene();
		expect(metricOf(ui, "node_modules")).toBe("3");
	});

	test("an opened folder is already counted by its parent's scan, so it is not scanned again", async () => {
		const s = await scene();
		const before = scans(s.ran).length;
		await s.ui.post({ key: "down" });
		await s.ui.post({ key: "down" });
		await s.ui.post({ key: "l" });
		await s.clock.settle();
		expect(metricOf(s.ui, "lib")).toBe("7");
		expect(metricOf(s.ui, "main.ts")).toBe("2");
		expect(scans(s.ran).length).toBe(before);
	});

	test("a file over long lines is red; long off never; the git colour does not cover it", async () => {
		const { ui } = await scene({}, { top: ROOT, status: "## main\0 M src/big.ts\0 M README.md\0" });
		await ui.post({ key: "down" });
		await ui.post({ key: "down" });
		await ui.post({ key: "l" });
		const big = rowOf(ui, "big.ts")?.right.find(s => s.t.trim() === "1.20k");
		expect(big?.c).toBe(DEL_COLOR);
		expect(rowOf(ui, "README.md")?.right.find(s => s.t.trim() === "2")?.c).not.toBe(DEL_COLOR);
		const off = await scene({ long: "off" });
		await off.ui.post({ key: "down" });
		await off.ui.post({ key: "down" });
		await off.ui.post({ key: "l" });
		expect(hasColor(JSON.stringify(rowOf(off.ui, "big.ts")), DEL_COLOR)).toBe(false);
	});

	test("… while a count is on its way, and painting does not wait for it", async () => {
		const s = await scene({}, { countDelays: [5_000, 5_000, 5_000, 5_000] });
		expect(metricOf(s.ui, "src")).toBe("…");
		expect(metricOf(s.ui, "README.md")).toBe("…");
		await s.clock.advance(5_000);
		await s.clock.advance(5_000);
		expect(metricOf(s.ui, "src")).toBe("1.21k");
		expect(metricOf(s.ui, "README.md")).toBe("2");
	});

	test("a scan that throws is tried three times, then the folder and its files show nothing", async () => {
		const again = await scene({}, { countThrows: 2 });
		expect(metricOf(again.ui, "README.md")).toBe("2");
		const gaveUp = await scene({}, { countThrows: 99 });
		expect(metricOf(gaveUp.ui, "src")).toBe("");
		expect(metricOf(gaveUp.ui, "README.md")).toBe("");
		expect(scans(gaveUp.ran).filter(a => a[1] === `${ROOT}/src/.`)).toHaveLength(3);
	});

	test("on Windows nothing is run and the column stays blank", async () => {
		const { ui, ran } = await scene({}, { os: "win32" });
		expect(scans(ran)).toEqual([]);
		expect(metricOf(ui, "src")).toBe("");
		expect(metricOf(ui, "README.md")).toBe("");
	});

	test("an edit counts the file and the folders above it again", async () => {
		const s = await scene();
		s.w.files = { ...s.w.files, [`${ROOT}/README.md`]: "a\nb\nc\nd\n" };
		await tool(s, { tool: "Edit", file_path: `${ROOT}/README.md`, old_string: "a", new_string: "b" });
		await s.clock.settle();
		expect(metricOf(s.ui, "README.md")).toBe("4");
	});

	test("m sorts by lines, most first, folders above files, a folder with no value after the rest", async () => {
		const s = await scene();
		await s.ui.post({ key: "m" });
		const names = s.ui.tree().rows.rows.map(r => r.left.at(-1)?.t);
		expect(names).toEqual(["src", "node_modules", "empty", "README.md", "bun.lock", "logo.png"]);
	});

	test("a 24-column pane drops the column before a name gets too narrow, and no line overflows", async () => {
		const s = await scene();
		for (const columns of [24, 40]) {
			const f = frameOf(s, { columns, rows: 16 }, {}, "none");
			for (const l of f.lines) expect(Bun.stringWidth(l)).toBe(columns);
		}
		expect(plain(frameOf(s, { columns: 40, rows: 16 }, {}, "none").lines)).toContain("1.21k");
	});
});

describe("files column", () => {
	test("folders show how many files are below them, pruned folders their own; files show nothing", async () => {
		const { ui, ran } = await scene({ column: "files" });
		expect(ui.tree().headerRow?.metric?.label).toBe("# Files");
		expect(metricOf(ui, "src")).toBe("3");
		expect(metricOf(ui, "empty")).toBe("0");
		expect(metricOf(ui, "node_modules")).toBe("1");
		expect(metricOf(ui, "README.md")).toBe("");
		expect(scans(ran).every(a => a.at(-1) === "-print")).toBe(true);
		expect(texts(ui)).not.toContain("…");
	});

	test("on Windows, or after three failed tries, a folder shows nothing", async () => {
		const win = await scene({ column: "files" }, { os: "win32" });
		expect(metricOf(win.ui, "src")).toBe("");
		const failed = await scene({ column: "files" }, { countThrows: 99 });
		expect(metricOf(failed.ui, "src")).toBe("");
		expect(scans(failed.ran).filter(a => a[1] === `${ROOT}/src/.`)).toHaveLength(3);
	});

	test("m sorts folders by their file count", async () => {
		const s = await scene({ column: "files" });
		await s.ui.post({ key: "m" });
		expect(
			s.ui
				.tree()
				.rows.rows.map(r => r.left.at(-1)?.t)
				.slice(0, 3),
		).toEqual(["src", "node_modules", "empty"]);
		await s.ui.post({ key: "m" });
		expect(
			s.ui
				.tree()
				.rows.rows.map(r => r.left.at(-1)?.t)
				.slice(0, 3),
		).toEqual(["empty", "node_modules", "src"]);
	});
});

describe("review fixes", () => {
	test("at the home folder Library is skipped like search skips it: a row of its own counts only its own files", async () => {
		const home = "/home/k";
		const w = makeWorld(
			{
				os: "darwin",
				env: { HOME: home },
				cwd: home,
				top: "",
				dirs: {
					[home]: [
						["Library", "dir"],
						["code", "dir"],
					],
					[`${home}/Library`]: [
						["Caches", "dir"],
						["a.plist", "file"],
					],
					[`${home}/Library/Caches`]: [["big.db", "file"]],
					[`${home}/code`]: [["x.ts", "file"]],
				},
				files: { [`${home}/Library/a.plist`]: "a\nb\n", [`${home}/Library/Caches/big.db`]: "x\n".repeat(9) },
				status: "",
				numstat: "",
			},
			{ column: "files" },
		);
		await start(w);
		const ui = mount(w);
		await w.clock.settle();
		const lib = scans(w.ran).find(a => a[1] === `${home}/Library/.`) ?? [];
		expect(lib).toContain("-maxdepth");
		expect(lib).toContain("-xdev");
		expect(metricOf(ui, "Library")).toBe("1");
		const code = scans(w.ran).find(a => a[1] === `${home}/code/.`) ?? [];
		expect(code.filter((_, i) => code[i - 1] === "-name")).toContain("Library");
	});

	const failing = () => scene({ column: "files" }, { countFail: [`${ROOT}/src`] });
	const srcScans = (ran: string[][]) => scans(ran).filter(a => a[1] === `${ROOT}/src/.`).length;

	test("a failed count stays blank after an unrelated bash write, and is tried again after a change under it or ↻", async () => {
		const s = await failing();
		expect(metricOf(s.ui, "src")).toBe("");
		expect(srcScans(s.ran)).toBe(3);
		s.w.find = `${ROOT}/README.md\0`;
		await tool(s, { tool: "Bash", command: "echo x >> README.md" });
		await s.clock.settle();
		expect(srcScans(s.ran)).toBe(3);
		expect(metricOf(s.ui, "empty")).toBe("0");
		s.w.find = `${ROOT}/src/new.ts\0`;
		await tool(s, { tool: "Bash", command: "touch src/new.ts" });
		await s.clock.settle();
		expect(srcScans(s.ran)).toBe(6);
		await s.ui.press({ key: "refresh" });
		await s.clock.settle();
		expect(srcScans(s.ran)).toBe(9);
	});

	test("an edit drops only the running scans over it: an unrelated one still lands", async () => {
		const s = await scene({ column: "files" }, { countDelays: [5_000, 5_000, 5_000, 5_000] });
		const before = scans(s.ran).length;
		await tool(s, { tool: "Edit", file_path: `${ROOT}/src/main.ts`, old_string: "a", new_string: "b" });
		await s.clock.advance(5_000);
		expect(metricOf(s.ui, "empty")).toBe("0");
		await s.clock.advance(15_000);
		expect(metricOf(s.ui, "src")).toBe("3");
		expect(scans(s.ran).filter(a => a[1] === `${ROOT}/empty/.`)).toHaveLength(1);
		expect(scans(s.ran).length).toBeGreaterThan(before);
	});

	test("a count from the old root is dropped after a re-root", async () => {
		const s = await scene({ column: "files" }, { countDelays: [5_000, 5_000] });
		await s.ctl.command("src", 200);
		await s.clock.advance(5_000);
		expect(s.ctl.fileCount(ROOT)).toBeUndefined();
		expect(s.ctl.fileCount(`${ROOT}/empty`)).toBeUndefined();
	});

	test("at most two count scans run at once", async () => {
		const s = await scene({ column: "files" }, { countDelays: [5_000, 5_000, 5_000, 5_000] });
		expect(scans(s.ran)).toHaveLength(2);
		await s.clock.advance(5_000);
		expect(scans(s.ran)).toHaveLength(3);
	});
});
