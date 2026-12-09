import { describe, expect, test } from "bun:test";
import { defaultUi, detectColor, type Frame, hasShimmer, renderPane, stripSgr } from "../src/pane/render";
import { view } from "../src/view";
import { GRIDS } from "./grids";
import { frameOf, plain } from "./scenes";
import { bigScene, cjkScene, openedRepo, previewScene, ROOT, SCENES } from "./scenes2";
import { makeWorld, start, tool } from "./world";

const targetAt = (f: Frame, x: number, y: number) => f.hits.find(h => h.y === y && x >= h.x0 && x < h.x1)?.target;
const rowOf = (f: Frame, needle: string) =>
	plain(f.lines)
		.split("\n")
		.findIndex(l => l.includes(needle));
const colOf = (f: Frame, y: number, needle: string) => (plain(f.lines).split("\n")[y] ?? "").indexOf(needle);

describe("exact text grids", () => {
	for (const [name, grid] of Object.entries(GRIDS)) {
		test(`${name} at ${grid.size.columns}x${grid.size.rows}`, async () => {
			const built = await (SCENES[name] as () => ReturnType<(typeof SCENES)[string]>)();
			const f = frameOf(built.scene, built.size, built.ui);
			expect(plain(f.lines).split("\n")).toEqual(grid.lines);
			expect(f.cursor).toEqual(grid.cursor);
		});
	}
});

describe("sizes", () => {
	test("every line is exactly `columns` cells wide, also with CJK, emoji and combining marks", async () => {
		const scenes = [await openedRepo(), await cjkScene(), await bigScene(), await previewScene()];
		for (const scene of scenes) {
			for (const columns of [20, 24, 33, 48]) {
				const f = frameOf(scene, { columns, rows: 14 });
				expect(f.lines).toHaveLength(14);
				for (const line of f.lines) expect(Bun.stringWidth(stripSgr(line))).toBe(columns);
			}
		}
	});

	test("a file name is never split inside a grapheme when it is cut", async () => {
		const scene = await cjkScene();
		for (const columns of [18, 19, 20, 21, 22]) {
			const f = frameOf(scene, { columns, rows: 10 });
			for (const line of plain(f.lines).split("\n")) expect(line).not.toContain("\ufffd");
			for (const line of f.lines) expect(Bun.stringWidth(stripSgr(line))).toBe(columns);
		}
	});

	test("control characters in names cannot break the grid", async () => {
		const w = makeWorld({
			os: "linux",
			env: {},
			cwd: "/w",
			top: "",
			dirs: { "/w": [["a\nb\tc.ts", "file"]] },
			status: "",
			numstat: "",
		});
		await start(w);
		const f = frameOf(w, { columns: 30, rows: 8 });
		expect(f.lines).toHaveLength(8);
		expect(plain(f.lines)).toContain("a?b?");
	});
});

describe("hit rectangles", () => {
	test("header, search, nav, tree rows and close map to their targets", async () => {
		const scene = await openedRepo();
		const f = frameOf(scene, { columns: 48, rows: 30 });
		expect(targetAt(f, 46, 0)).toBe("close");
		expect(targetAt(f, 5, 0)).toBeUndefined();
		for (const [glyph, id] of [
			["↑", "up"],
			["⌂", "cwd"],
			["↻", "refresh"],
			["◉", "hidden"],
			["Σ", "size"],
			["⊟", "collapse"],
		] as const)
			expect(targetAt(f, colOf(f, 1, glyph), 1)).toBe(`button-${id}`);
		expect(targetAt(f, 10, 2)).toBe("#branch");
		expect(targetAt(f, 3, 3)).toBe("q");
		for (const [text, target] of [
			["j: ↓", "nav-j"],
			["k: ↑", "nav-k"],
			["h: ←", "nav-h"],
			["l: →", "nav-l"],
			["o: open", "nav-o"],
			["s: search", "nav-s"],
		] as const) {
			const x = colOf(f, 4, text);
			expect(targetAt(f, x, 4)).toBe(target);
			expect(targetAt(f, x + text.length - 1, 4)).toBe(target);
		}
		expect(targetAt(f, 20, rowOf(f, "render.ts"))).toBe(`${ROOT}/src/render.ts`);
		expect(targetAt(f, 20, rowOf(f, "agents"))).toBe(`${ROOT}/.claude/agents`);
		expect(targetAt(f, 20, 28)).toBeUndefined();
		expect(targetAt(f, 20, 5)).toBeUndefined();
		expect(f.rowsTop).toBe(6);
	});

	test("the column header row sits above the tree rows, its labels ending where their columns end", async () => {
		const scene = await openedRepo();
		const f = frameOf(scene, { columns: 48, rows: 30 });
		const lines = plain(f.lines).split("\n");
		const head = lines[f.rowsTop - 1] ?? "";
		expect(head.startsWith("    Name")).toBe(true);
		const date = lines[rowOf(f, "extension.ts")] ?? "";
		expect(head.indexOf("Modified") + "Modified".length).toBe(date.indexOf("2023") + 4);
		const git = lines[rowOf(f, "render.ts")] ?? "";
		expect(head.indexOf("Git")).toBeLessThan(git.indexOf("+10"));
		expect(targetAt(f, 6, f.rowsTop - 1)).toBeUndefined();
	});

	test("the clear button, the scrollbar and tab segments", async () => {
		const scene = await bigScene();
		await scene.ctl.searchInput("file");
		await scene.clock.settle();
		const f = frameOf(scene, { columns: 30, rows: 12 });
		expect(targetAt(f, colOf(f, 3, "×"), 3)).toBe("clear");
		expect(targetAt(f, 5, 3)).toBe("q");
		expect(targetAt(f, 29, 7)).toBe("bar");
		expect(targetAt(f, 28, 7)).toBe("/w/big/file01.txt");
		const v = view(scene.ctl, { columns: 30, rows: 11 });
		v.rows.rows[0]?.left.push({ t: "[tab]", tab: "t1" });
		const g = renderPane(v, defaultUi(), { columns: 30, rows: 12 }, { color: "none" });
		const y = g.rowsTop;
		const x = (plain(g.lines).split("\n")[y] ?? "").indexOf("[tab]");
		expect(targetAt(g, x, y)).toBe("tab:t1");
		expect(targetAt(g, 3, y)).toBe("/w/big/file00.txt");
	});

	test("preview mode: back, external, scroll buttons", async () => {
		const scene = await previewScene();
		const f = frameOf(scene, { columns: 40, rows: 10 });
		expect(targetAt(f, 2, 1)).toBe("back");
		expect(targetAt(f, 39, 1)).toBe("button-external");
		for (const [text, id] of [
			["j: ↓", "pv-j"],
			["k: ↑", "pv-k"],
			["f: page ↓", "pv-f"],
			["b: page ↑", "pv-b"],
		] as const)
			expect(targetAt(f, colOf(f, 2, text), 2)).toBe(id);
	});

	test("rows are not clickable when the pointer flag is off", async () => {
		const scene = await bigScene();
		scene.ctl.pointer = false;
		const f = frameOf(scene, { columns: 40, rows: 12 });
		expect(targetAt(f, 5, 6)).toBeUndefined();
		expect(targetAt(f, 39, 6)).toBeUndefined();
		expect(targetAt(f, colOf(f, 4, "s: sear"), 4)).toBe("nav-s");
	});
});

describe("styling", () => {
	test("active row, hover row and the pane focus change the row background; active wins over hover", async () => {
		const scene = await bigScene();
		await scene.ctl.rowsPress("/w/big/file01.txt");
		await scene.clock.settle();
		const lineOf = (f: Frame, name: string) => f.lines[rowOf(f, name)] as string;
		const f = frameOf(scene, { columns: 30, rows: 12 }, { hoverRow: 0 });
		expect(lineOf(f, "file01.txt")).toContain("48;2;107;114;128");
		expect(lineOf(f, "file00.txt")).toContain("48;2;59;61;65");
		expect(lineOf(f, "file02.txt")).not.toContain("48;2;");
		const both = frameOf(scene, { columns: 30, rows: 12 }, { hoverRow: 1 });
		expect(lineOf(both, "file01.txt")).toContain("48;2;107;114;128");
		const blurred = frameOf(scene, { columns: 30, rows: 12 }, { paneFocused: false });
		expect(lineOf(blurred, "file01.txt")).toContain("48;2;59;61;65");
	});

	test("selected name is bold, deleted file struck through, dim buttons use SGR 2", async () => {
		const w = makeWorld({
			os: "linux",
			env: {},
			cwd: "/w",
			top: "/w",
			dirs: {
				"/w": [
					["gone.txt", "file"],
					["kept.txt", "file"],
				],
			},
			status: "## main\0 D gone.txt\0",
			numstat: "",
		});
		await start(w);
		await w.ctl.rowsPress("/w/kept.txt");
		await w.clock.settle();
		const f = frameOf(w, { columns: 40, rows: 12 });
		const kept = f.lines[rowOf(f, "kept.txt")] as string;
		const gone = f.lines[rowOf(f, "gone.txt")] as string;
		expect(kept).toMatch(/\x1b\[0;1[;m][^m]*m?kept\.txt/);
		expect(gone).toMatch(/\x1b\[0;9[;m][^\x1b]*gone\.txt/);
		expect(f.lines[4]).toContain("\x1b[0;2m");
	});

	test("the pane background fills every cell and rows keep their own fill", async () => {
		const w = makeWorld(
			{
				os: "linux",
				env: { HOME: "/home/k" },
				cwd: "/w",
				top: "",
				dirs: { "/w": [["a.txt", "file"]] },
				status: "",
				numstat: "",
				theme: { toml: 'dark_background = "#101010"\n', mtimeMs: 5 },
			},
			{},
		);
		await start(w);
		const f = frameOf(w, { columns: 20, rows: 8 });
		for (const line of f.lines) expect(line).toContain("48;2;16;16;16");
	});

	test("light mode draws the light palette", async () => {
		const w = makeWorld({
			os: "linux",
			env: {},
			cwd: "/w",
			top: "",
			dirs: { "/w": [["a.txt", "file"]] },
			status: "",
			numstat: "",
		});
		w.host.light = true;
		await start(w);
		const f = frameOf(w, { columns: 30, rows: 8 });
		expect(f.lines[1]).toContain("38;2;30;58;138");
	});
});

describe("colour modes", () => {
	const sgrCodes = (lines: string[]) =>
		lines.flatMap(l => [...l.matchAll(/\x1b\[([0-9;]*)m/g)].flatMap(m => (m[1] ?? "").split(";")));

	test("detectColor honours NO_COLOR and COLORTERM", () => {
		expect(detectColor({ NO_COLOR: "1", COLORTERM: "truecolor" })).toBe("none");
		expect(detectColor({ NO_COLOR: "", COLORTERM: "truecolor" })).toBe("truecolor");
		expect(detectColor({ COLORTERM: "24bit" })).toBe("truecolor");
		expect(detectColor({ COLORTERM: "TrueColor" })).toBe("truecolor");
		expect(detectColor({ TERM: "xterm-256color" })).toBe("256");
	});

	test("NO_COLOR output has no colour codes at all; the active row is reverse video", async () => {
		const scene = await openedRepo();
		await tool(scene, { tool: "Read", file_path: `${ROOT}/src/extension.ts` });
		await scene.clock.settle();
		const f = frameOf(scene, { columns: 48, rows: 30 }, {}, "none");
		const codes = sgrCodes(f.lines);
		for (const c of codes) expect(c).not.toMatch(/^(3[0-8]|4[0-8]|9[0-7]|10[0-7])$/);
		expect(codes).toContain("7");
		expect(codes).toContain("1");
	});

	test("without truecolor the nearest 256-colour code is used", async () => {
		const scene = await openedRepo();
		const f = frameOf(scene, { columns: 48, rows: 30 }, {}, "256");
		expect(f.lines[1]).toContain("38;5;68");
		expect(f.lines.join("")).not.toContain("38;2;");
		const t = frameOf(scene, { columns: 48, rows: 30 }, {}, "truecolor");
		expect(t.lines[1]).toContain("38;2;91;155;213");
	});
});

describe("shimmer", () => {
	test("phase changes the colour codes but never the text", async () => {
		const scene = await bigScene();
		await tool(scene, { tool: "Read", file_path: "/w/big/file03.txt" });
		await scene.clock.settle();
		const v = view(scene.ctl, { columns: 30, rows: 11 });
		expect(hasShimmer(v)).toBe(true);
		const at = (phase: number) =>
			renderPane(v, { ...defaultUi(), phase }, { columns: 30, rows: 12 }, { color: "truecolor" });
		const a = at(0);
		const b = at(3);
		expect(plain(a.lines)).toBe(plain(b.lines));
		expect(a.lines.join("\n")).not.toBe(b.lines.join("\n"));
		const row = a.lines[rowOf(a, "file03.txt")] as string;
		const colours = new Set([...row.matchAll(/38;2;(\d+;\d+;\d+)/g)].map(m => m[1]));
		expect(colours.size).toBeGreaterThan(1);
	});

	test("an idle tree has nothing to animate", async () => {
		const scene = await bigScene();
		expect(hasShimmer(view(scene.ctl, { columns: 30, rows: 11 }))).toBe(false);
	});
});

describe("truncation", () => {
	test("long header titles and the footer path are cut at the start with an ellipsis", async () => {
		const scene = await openedRepo();
		await scene.ctl.rowsPress(`${ROOT}/src/render.ts`);
		await tool(scene, { tool: "Bash", command: "git branch feat; echo" });
		await scene.clock.settle();
		const f = frameOf(scene, { columns: 24, rows: 24 });
		const lines = plain(f.lines).split("\n");
		expect((lines[1] ?? "").startsWith("…")).toBe(true);
		const footer = lines.at(-1) ?? "";
		expect(footer.startsWith("…")).toBe(true);
		expect(footer.endsWith("ran git branch")).toBe(true);
	});

	test("a narrow pane drops the auto-collapse, size, collapse and refresh buttons, in that order, before it cuts the title", async () => {
		const scene = await openedRepo();
		const ids = (columns: number) => {
			const v = view(scene.ctl, { columns, rows: 20 });
			return v.mode === "tree" ? v.header.buttons.map(b => b.id) : [];
		};
		expect(ids(40)).toEqual(["up", "cwd", "hidden", "size", "collapse", "autocollapse", "split", "refresh"]);
		expect(ids(36)).toEqual(["up", "cwd", "hidden", "collapse", "split", "refresh"]);
		expect(ids(34)).toEqual(["up", "cwd", "hidden", "split", "refresh"]);
		expect(ids(32)).toEqual(["up", "cwd", "hidden", "split"]);
		expect(ids(20)).toEqual(["up", "cwd", "hidden", "split"]);
	});

	test("the upstream name next to a branch is cut at the end", async () => {
		const scene = await openedRepo();
		const lines = plain(frameOf(scene, { columns: 36, rows: 20 }).lines).split("\n");
		expect(lines[2]).toMatch(/^⑂ main ↑1 origin\/m…\s\+79 -326 \?:1 M:2$/);
	});

	test("trees beyond the row cap end with the 'more rows' note", async () => {
		const scene = await bigScene(3);
		const v = view(scene.ctl, { columns: 40, rows: 10 });
		v.rows.rows = Array.from({ length: 2000 }, (_, i) => ({ id: `/x${i}`, left: [{ t: `row ${i}` }], right: [] }));
		const f = renderPane(v, defaultUi(), { columns: 40, rows: 1600 }, { color: "none" });
		const lines = plain(f.lines).split("\n");
		const note = lines.find(l => /^ {2}… \d+ more rows, collapse/.test(l)) ?? "";
		const hidden = Number(/… (\d+) more rows/.exec(note)?.[1]);
		const shown = lines.filter(l => /^row \d+ *$/.test(l)).length;
		expect(hidden).toBeGreaterThan(0);
		expect(shown + hidden).toBe(2000);
		expect(shown).toBeLessThanOrEqual(1500);
	});
});

describe("preview", () => {
	test("tabs become spaces, line numbers start at startLine and the gutter widens with the number", async () => {
		const scene = await previewScene();
		const v = view(scene.ctl, { columns: 40, rows: 9 });
		if (v.mode !== "preview") throw new Error("expected preview");
		v.rows.preview = { text: "x\ny\nz", path: "/w/p/a.ts", startLine: 99, markdown: false };
		const lines = plain(renderPane(v, defaultUi(), { columns: 40, rows: 10 }, { color: "none" }).lines).split("\n");
		expect(lines[3]).toBe(` 99 x${" ".repeat(35)}`);
		expect(lines[4]).toBe(`100 y${" ".repeat(35)}`);
		expect(lines[5]).toBe(`101 z${" ".repeat(35)}`);
	});
});
