// Column-header sorting (upstream v0.8.3 `sortBy` / `rowsOf` / `sortCell`, hooks/register.tsx:1969-1997, 4134-4168).
import { describe, expect, test } from "bun:test";
import type { Options } from "../src/host";
import { type Entry, emptyTree, type FileTree, type MetricSource, sortOrder, toNodes, visibleRows } from "../src/tree";
import { boot, frameText, mouse, rowWith } from "./pane-harness";
import { frameOf, NOW, plain } from "./scenes";
import { bigScene, openedRepo, ROOT } from "./scenes2";
import { makeWorld, mount, paneSize, start, type World } from "./world";

// ------------------------------------------------------------------------------------------------ pure ordering

const R = "/r";
const ent = (name: string, kind: Entry["kind"] = "file"): Entry => ({
	name,
	kind,
	mtimeMs: 0,
	size: 1,
	isLink: false,
});
/** A tree as listed (folders first, by name), every listed folder below the root expanded. */
const listed = (dirs: Record<string, Entry[]>, extra: Partial<FileTree> = {}): FileTree => ({
	...emptyTree(R),
	nodes: Object.entries(dirs).flatMap(([dir, list]) => toNodes(dir, list)),
	expanded: Object.keys(dirs).filter(d => d !== R),
	...extra,
});
const ALWAYS: MetricSource = { value: () => 0, known: () => true, working: () => false };
const order = (t: FileTree, metric: MetricSource = ALWAYS) =>
	visibleRows(t, sortOrder(t, metric)).map(r => r.node.id.slice(R.length + 1));

const NAMES = {
	[R]: [
		ent("lib", "dir"),
		ent("zeta.ts"),
		ent("App", "dir"),
		ent("Beta.md"),
		ent("readme.md"),
		ent("README.md"),
		ent("alpha.ts"),
		ent("file10.txt"),
		ent("file9.txt"),
	],
	[`${R}/lib`]: [ent("z.ts"), ent("a.ts"), ent("m.ts")],
};

describe("sort order", () => {
	test("unsorted keeps the listing: folders first, then natural name order", () => {
		expect(order(listed(NAMES))).toEqual([
			"App",
			"lib",
			"lib/a.ts",
			"lib/m.ts",
			"lib/z.ts",
			"alpha.ts",
			"Beta.md",
			"file9.txt",
			"file10.txt",
			"readme.md",
			"README.md",
			"zeta.ts",
		]);
	});

	test("name: descending Z to A then ascending, folders first, every level, case-only ties keep the listing", () => {
		expect(order(listed(NAMES, { sortCol: "name", sortDir: "desc" }))).toEqual([
			"lib",
			"lib/z.ts",
			"lib/m.ts",
			"lib/a.ts",
			"App",
			"zeta.ts",
			"readme.md",
			"README.md",
			"file10.txt",
			"file9.txt",
			"Beta.md",
			"alpha.ts",
		]);
		expect(order(listed(NAMES, { sortCol: "name", sortDir: "asc" }))).toEqual([
			"App",
			"lib",
			"lib/a.ts",
			"lib/m.ts",
			"lib/z.ts",
			"alpha.ts",
			"Beta.md",
			"file9.txt",
			"file10.txt",
			"readme.md",
			"README.md",
			"zeta.ts",
		]);
	});

	test("git: lines changed, then the status rank (a folder: its changed files); ties keep the listing", () => {
		const git = {
			git: { [`${R}/zeta.ts`]: "M", [`${R}/Beta.md`]: "D", [`${R}/alpha.ts`]: "?", [`${R}/lib/m.ts`]: "M" },
			diff: {
				[`${R}/zeta.ts`]: [5, 1],
				[`${R}/Beta.md`]: [0, 6],
				[`${R}/lib/m.ts`]: [2, 0],
				[`${R}/lib/z.ts`]: [1, 1],
				[`${R}/lib`]: [4, 1],
			} as Record<string, [number, number]>,
			counts: { [`${R}/lib`]: [1, 1, 0] } as Record<string, [number, number, number]>,
		};
		expect(order(listed(NAMES, { ...git, sortCol: "git", sortDir: "desc" }))).toEqual([
			"lib",
			"lib/m.ts",
			"lib/z.ts",
			"lib/a.ts",
			"App",
			// 6 lines each: deleted (rank 5) before modified (rank 4).
			"Beta.md",
			"zeta.ts",
			"alpha.ts",
			"file9.txt",
			"file10.txt",
			"readme.md",
			"README.md",
		]);
		expect(order(listed(NAMES, { ...git, sortCol: "git", sortDir: "asc" }))).toEqual([
			"App",
			"lib",
			"lib/a.ts",
			"lib/z.ts",
			"lib/m.ts",
			"file9.txt",
			"file10.txt",
			"readme.md",
			"README.md",
			"alpha.ts",
			"zeta.ts",
			"Beta.md",
		]);
	});

	describe("value column", () => {
		const dirs = {
			[R]: [ent("old", "dir"), ent("new", "dir"), ent("slow", "dir"), ent("a.txt"), ent("b.txt"), ent("c.txt")],
			[`${R}/new`]: [ent("x.txt"), ent("y.txt")],
		};
		const values: Record<string, number> = { a: 1, b: 3, c: 2, new: 9, old: 4, x: 5, y: 9 };
		const metric = (working: string[] = []): MetricSource => ({
			value: n => values[n.name.replace(/\..*/, "")] ?? -1,
			known: n => n.name.replace(/\..*/, "") in values,
			working: n => working.includes(n.name),
		});

		test("largest first, then smallest first; a folder without a value after the known ones in both directions", () => {
			expect(order(listed(dirs, { sortCol: "metric", sortDir: "desc" }), metric())).toEqual([
				"new",
				"new/y.txt",
				"new/x.txt",
				"old",
				"slow",
				"b.txt",
				"c.txt",
				"a.txt",
			]);
			expect(order(listed(dirs, { sortCol: "metric", sortDir: "asc" }), metric())).toEqual([
				"old",
				"new",
				"new/x.txt",
				"new/y.txt",
				"slow",
				"a.txt",
				"c.txt",
				"b.txt",
			]);
		});

		test("a level with a value on the way sorts by name until it arrives; other levels still sort", () => {
			expect(order(listed(dirs, { sortCol: "metric", sortDir: "desc" }), metric(["slow"]))).toEqual([
				"new",
				"new/y.txt",
				"new/x.txt",
				"old",
				"slow",
				"a.txt",
				"b.txt",
				"c.txt",
			]);
		});
	});
});

// ------------------------------------------------------------------------------------------------ controller

const ids = (rows: { id: string }[]) => rows.map(r => r.id.slice(ROOT.length + 1)).filter(Boolean);

describe("sorting the pane", () => {
	test("a header click cycles descending, ascending, unsorted; another column starts descending again", async () => {
		const s = await openedRepo();
		const ui = mount(s, paneSize(60));
		const unsorted = ids(ui.tree().rows.rows);
		const name = () => ui.tree().headerRow?.name;
		await s.ctl.pressHeader("sort-name");
		expect(name()).toMatchObject({ active: true, mark: " ▾" });
		expect(ids(ui.tree().rows.rows).slice(0, 3)).toEqual(["test", "src", "src/render.ts"]);
		await s.ctl.pressHeader("sort-name");
		expect(name()).toMatchObject({ active: true, mark: " ▴" });
		expect(ids(ui.tree().rows.rows).slice(0, 3)).toEqual([".claude", ".claude/agents", ".claude/agents/review.md"]);
		await s.ctl.pressHeader("sort-name");
		expect(name()).toMatchObject({ active: false, mark: "" });
		expect(ids(ui.tree().rows.rows)).toEqual(unsorted);
		await s.ctl.pressHeader("sort-name");
		await s.ctl.pressHeader("sort-metric");
		expect(name()?.mark).toBe("");
		expect(ui.tree().headerRow?.metric).toMatchObject({ active: true, mark: " ▾" });
	});

	test("n, g and m sort by name, git and the value column like the header clicks", async () => {
		const s = await openedRepo();
		const ui = mount(s, paneSize(60));
		await s.ctl.rowsKey("g");
		expect(ui.tree().headerRow?.git).toMatchObject({ active: true, mark: " ▾" });
		// src holds the most changed lines; package.json (95) before render.ts's sibling AGENTS.md (0).
		expect(ids(ui.tree().rows.rows).slice(0, 3)).toEqual(["src", "src/render.ts", "src/extension.ts"]);
		expect(ids(ui.tree().rows.rows).slice(-2)).toEqual(["package.json", "AGENTS.md"]);
		await s.ctl.rowsKey("g");
		expect(ui.tree().headerRow?.git?.mark).toBe(" ▴");
		await s.ctl.rowsKey("m");
		expect(ui.tree().headerRow?.metric?.mark).toBe(" ▾");
		await s.ctl.rowsKey("n");
		expect(ui.tree().headerRow?.name.mark).toBe(" ▾");
		expect(ui.tree().headerRow?.metric?.mark).toBe("");
	});

	test("the cursor stays on its node and on its screen row; expanded folders stay expanded", async () => {
		const s = await bigScene();
		const size = { columns: 30, rows: 20 };
		frameOf(s, size);
		await s.ctl.scroll(9);
		frameOf(s, size);
		await s.ctl.rowsPress("/w/big/file15.txt");
		await s.clock.settle();
		const at = () =>
			plain(frameOf(s, size).lines)
				.split("\n")
				.findIndex(l => l.includes("· file15.txt"));
		const before = at();
		expect(before).toBeGreaterThan(0);
		await s.ctl.pressHeader("sort-name");
		expect(s.ctl.tree.cursor).toBe("/w/big/file15.txt");
		expect(at()).toBe(before);
		expect(plain(frameOf(s, size).lines)).toContain("file16.txt");
		expect(plain(frameOf(s, size).lines)).not.toContain("file05.txt");

		const o = await openedRepo();
		const expanded = [...o.ctl.tree.expanded];
		const ui = mount(o, paneSize(60));
		for (const col of ["sort-name", "sort-git", "sort-metric"]) {
			await o.ctl.pressHeader(col);
			expect(o.ctl.tree.expanded).toEqual(expanded);
			expect(ids(ui.tree().rows.rows)).toContain(".claude/agents/review.md");
		}
	});

	test("a re-sort never scrolls past the end: a short tree stays put, a bottomed-out tree scrolls back at once", async () => {
		const root = "/w/s";
		const kids = Array.from(
			{ length: 30 },
			(_, i) => [`in${String(i).padStart(2, "0")}.txt`, "file"] as [string, "file"],
		);
		const files = Array.from({ length: 6 }, (_, i) => [`f${i}.txt`, "file"] as [string, "file"]);
		const a = makeWorld(
			{
				os: "linux",
				env: { HOME: "/home/k" },
				cwd: root,
				top: "",
				dirs: { [root]: [["d", "dir"], ...files], [`${root}/d`]: kids },
				status: "",
				numstat: "",
			},
			{ column: "age" },
		);
		await start(a);
		const small = { columns: 40, rows: 24 };
		frameOf(a, small);
		await a.ctl.rowsPress(`${root}/f0.txt`);
		frameOf(a, small);
		await a.ctl.pressHeader("sort-name");
		expect(a.ctl.tree.scroll ?? 0).toBeLessThanOrEqual(a.ctl.viewport.max);
		frameOf(a, small);
		await a.ctl.rowsPress(`${root}/d`);
		await a.clock.settle();
		expect(plain(frameOf(a, small).lines)).toContain("in29.txt");

		const b = await bigScene(40);
		const size = { columns: 30, rows: 20 };
		frameOf(b, size);
		await b.ctl.rowsPress("/w/big/file05.txt");
		frameOf(b, size);
		await b.ctl.scroll(100);
		frameOf(b, size);
		await b.ctl.pressHeader("sort-name");
		expect(b.ctl.tree.scroll ?? 0).toBeLessThanOrEqual(b.ctl.viewport.max);
		const sorted = plain(frameOf(b, size).lines);
		await b.ctl.scroll(-3);
		expect(plain(frameOf(b, size).lines)).not.toBe(sorted);
	});

	test("folders move to their place once their newest-file dates arrive", async () => {
		const root = "/w/f";
		const s = makeWorld(
			{
				os: "linux",
				env: { HOME: "/home/k" },
				cwd: root,
				top: "",
				dirs: {
					[root]: [
						["a", "dir"],
						["b", "dir"],
						["c", "dir"],
					],
					[`${root}/a`]: [["x.txt", "file"]],
					[`${root}/b`]: [["y.txt", "file"]],
					[`${root}/c`]: [["z.txt", "file"]],
				},
				mtimes: { [`${root}/b/y.txt`]: NOW - 1_000, [`${root}/c/z.txt`]: NOW - 60_000 },
				status: "",
				numstat: "",
			},
			{ column: "date" },
		);
		await start(s);
		const ui = mount(s, paneSize(60));
		await s.ctl.pressHeader("sort-metric");
		await s.clock.settle();
		const shown = () => ui.tree().rows.rows.map(r => r.id.slice(root.length + 1));
		expect(shown()).toEqual(["b", "c", "a"]);
		await s.ctl.pressHeader("sort-metric");
		expect(shown()).toEqual(["a", "c", "b"]);
	});

	test("search results sort the same way", async () => {
		const s = await bigScene();
		const ui = mount(s, paneSize(40));
		await s.ctl.searchInput("file1");
		await s.clock.settle();
		const shown = () => ui.tree().rows.rows.map(r => r.id.slice("/w/big/".length));
		expect(shown()[0]).toBe("file10.txt");
		await s.ctl.pressHeader("sort-name");
		expect(shown()).toEqual(Array.from({ length: 10 }, (_, i) => `file${19 - i}.txt`));
		await s.ctl.pressHeader("sort-name");
		expect(shown()).toEqual(Array.from({ length: 10 }, (_, i) => `file${10 + i}.txt`));
	});

	test("new and changed files land in their place after a refresh", async () => {
		const root = "/w/s";
		const w: World = {
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: {
				[root]: [
					["d", "dir"],
					["a.txt", "file"],
					["b.txt", "file"],
				],
				[`${root}/d`]: [["in.txt", "file"]],
			},
			mtimes: { [`${root}/a.txt`]: NOW - 60_000, [`${root}/b.txt`]: NOW - 120_000 },
			status: "## main\0 M a.txt\0",
			numstat: "1\t0\ta.txt\0",
		};
		const s = makeWorld(w, { column: "date" });
		await start(s);
		const ui = mount(s, paneSize(60));
		const shown = () => ui.tree().rows.rows.map(r => r.id.slice(root.length + 1));
		await s.ctl.pressHeader("sort-metric");
		await s.clock.settle();
		expect(shown()).toEqual(["d", "a.txt", "b.txt"]);
		w.dirs[root]?.push(["c.txt", "file"]);
		(w.mtimes as Record<string, number>)[`${root}/c.txt`] = NOW - 1_000;
		await s.ctl.pressHeader("refresh");
		await s.clock.settle();
		expect(shown()).toEqual(["d", "c.txt", "a.txt", "b.txt"]);

		await s.ctl.pressHeader("sort-git");
		expect(shown()).toEqual(["d", "a.txt", "b.txt", "c.txt"]);
		w.status = "## main\0 M a.txt\0 M b.txt\0";
		w.numstat = "1\t0\ta.txt\x0040\t2\tb.txt\0";
		await s.ctl.pressHeader("refresh");
		await s.clock.settle();
		expect(shown()).toEqual(["d", "b.txt", "a.txt", "c.txt"]);
	});

	test("a repaint, a hover or a cursor move never sorts again; a new sort does", async () => {
		const s = await openedRepo({ column: "date" });
		const ui = mount(s, paneSize(60));
		await s.ctl.pressHeader("sort-metric");
		await s.ctl.rowsKey("j");
		await s.clock.settle();
		ui.tree();
		const sort = Array.prototype.sort;
		let sorts = 0;
		Array.prototype.sort = function (this: unknown[], ...args: Parameters<typeof sort>) {
			sorts++;
			return sort.apply(this, args);
		} as typeof sort;
		try {
			for (let i = 0; i < 5; i++) {
				ui.tree();
				s.ctl.headerHover("sort-name", i % 2 === 0);
				await s.ctl.rowsKey(i % 2 ? "k" : "j");
			}
			expect(sorts).toBe(0);
			await s.ctl.pressHeader("sort-metric");
			expect(sorts).toBeGreaterThan(0);
		} finally {
			Array.prototype.sort = sort;
		}
	});
});

// ------------------------------------------------------------------------------------------------ header row

/** A repo where the Git and value columns both show at 30 columns: `+10 -30` and `3d`. */
async function narrowScene(options: Partial<Options>) {
	const root = "/w/n";
	const s = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: {
				[root]: [
					["a.ts", "file"],
					["b.md", "file"],
				],
			},
			mtimes: { [`${root}/a.ts`]: NOW - 3 * 86_400_000, [`${root}/b.md`]: NOW - 3 * 86_400_000 },
			status: "## main\0 M a.ts\0",
			numstat: "10\t30\ta.ts\0",
		},
		{ column: "age", ...options },
	);
	await start(s);
	return s;
}

describe("header marks", () => {
	for (const glyphs of ["nerd", "plain"] as const)
		for (const columns of [30, 80])
			test(`glyphs ${glyphs} at ${columns}: every mark fits, nothing moves, labels end over their columns`, async () => {
				const s = await narrowScene({ glyphs });
				const size = { columns, rows: 12 };
				const header = () => {
					const f = frameOf(s, size, {}, "none");
					for (const l of f.lines) expect(Bun.stringWidth(l)).toBe(columns);
					return plain(f.lines).split("\n")[f.rowsTop - 1] ?? "";
				};
				const end = (line: string, label: string) => line.indexOf(label) + label.length;
				const base = header();
				const git = columns === 80 ? "Git (LOC)" : "Git";
				const row = plain(frameOf(s, size, {}, "none").lines)
					.split("\n")
					.find(l => l.includes("a.ts")) as string;
				// The value label ends over the value column; the counts sit under or right of the git label.
				expect(end(base, "Modified")).toBe(end(row, "3d"));
				expect(end(base, git)).toBeLessThanOrEqual(end(row, "-30"));
				const nameAt = base.indexOf("Name");
				for (const [id, label] of [
					["sort-name", "Name"],
					["sort-git", git],
					["sort-metric", "Modified"],
				] as const) {
					await s.ctl.pressHeader(id);
					const desc = header();
					expect(desc).toContain(`${label} ▾`);
					expect(desc.indexOf("Name")).toBe(nameAt);
					for (const other of ["Modified", git])
						if (other !== label) expect(end(desc, other)).toBe(end(base, other));
					if (label !== "Name") expect(end(desc, `${label} ▾`)).toBe(end(base, label));
					await s.ctl.pressHeader(id);
					expect(header()).toContain(`${label} ▴`);
					await s.ctl.pressHeader(id);
					expect(header()).toBe(base);
				}
			});
});

// ------------------------------------------------------------------------------------------------ mouse

describe("header clicks in the pane", () => {
	test("a click on a label sorts by it, a click between labels does nothing", async () => {
		const root = "/w/proj";
		const b = await boot({
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: {
				[root]: [
					["sub", "dir"],
					["a.txt", "file"],
					["b.txt", "file"],
				],
				[`${root}/sub`]: [["x.txt", "file"]],
			},
			mtimes: { [`${root}/a.txt`]: NOW - 60_000 },
			status: "## main\0 M b.txt\0",
			numstat: "3\t1\tb.txt\0",
		});
		const click = async (x: number, y: number) => {
			b.term.send(mouse.down(x, y));
			b.term.send(mouse.up(x, y));
			await b.clock.settle();
		};
		const y = rowWith(b, "Name");
		const head = () => frameText(b)[y] ?? "";
		const order = () =>
			frameText(b)
				.slice(y + 1)
				.map(l => l.match(/(sub|a\.txt|b\.txt)/)?.[1])
				.filter(Boolean);
		expect(order()).toEqual(["sub", "a.txt", "b.txt"]);

		await click(head().indexOf("Name") + 2, y);
		expect(head()).toContain("Name ▾");
		expect(order()).toEqual(["sub", "b.txt", "a.txt"]);

		await click(head().indexOf("Modified"), y);
		expect(head()).toContain("Modified ▾");
		expect(head()).not.toContain("Name ▾");
		expect(order()).toEqual(["sub", "a.txt", "b.txt"]);

		await click(head().indexOf("Git") + 1, y);
		expect(head()).toContain("Git (LOC) ▾");
		expect(order()).toEqual(["sub", "b.txt", "a.txt"]);

		// The mark is part of the label's button.
		await click(head().indexOf("▾"), y);
		expect(head()).toContain("Git (LOC) ▴");

		const before = frameText(b);
		const gap = head().indexOf("Name") + "Name".length + 3;
		expect(head()[gap]).toBe(" ");
		await click(gap, y);
		await click(head().length - 1, y);
		expect(frameText(b)).toEqual(before);
	});
});
