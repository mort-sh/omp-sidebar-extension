// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import { describe, expect, test } from "bun:test";
import { fileIcon, stronger } from "../src/icons";
import {
	age,
	ancestorsOf,
	DEFAULT_THEME,
	dropBelow,
	type Entry,
	emptyTree,
	type FileNode,
	formatSize,
	parseBranch,
	parseGit,
	parseNumstat,
	parseTheme,
	replaceChildren,
	rollCounts,
	rollUp,
	stamp,
	toNodes,
	underAny,
	visibleRows,
} from "../src/tree";

const entry = (name: string, kind: Entry["kind"] = "file", isLink = false): Entry => ({
	name,
	kind,
	mtimeMs: 0,
	size: 1,
	isLink,
});

test("formatSize: bytes, binary units, one decimal under 100, ? for unknown", () => {
	expect(formatSize(0)).toBe("0 B");
	expect(formatSize(1023)).toBe("1023 B");
	expect(formatSize(1536)).toBe("1.5 K");
	expect(formatSize(412 * 1024)).toBe("412 K");
	expect(formatSize(6.2 * 1024 * 1024)).toBe("6.2 M");
	expect(formatSize(-1)).toBe("?");
});

test("age: now, minutes, hours and days, then the day past a week and the year past a year", () => {
	const now = new Date(2026, 9, 12, 10, 42).getTime();
	const ago = (s: number) => now - s * 1000;
	expect(age(0, now)).toBe("");
	expect(age(ago(30), now)).toBe("now");
	expect(age(now + 20_000, now)).toBe("now");
	expect(age(ago(12 * 60), now)).toBe("12m");
	expect(age(ago(3600 - 1), now)).toBe("59m");
	expect(age(ago(3 * 3600 + 59), now)).toBe("3h");
	expect(age(ago(5 * 86_400), now)).toBe("5d");
	expect(age(new Date(2026, 9, 3, 9).getTime(), now)).toBe("Oct 3");
	expect(age(new Date(2025, 10, 20).getTime(), now)).toBe("Nov 20");
	expect(age(new Date(2025, 9, 9).getTime(), now)).toBe("2025");
	expect(age(new Date(2027, 0, 1).getTime(), now)).toBe("Jan 1");
});

test("stamp renders local time as YYYY-MM-DD HH:MM and nothing for 0", () => {
	expect(stamp(new Date(2026, 9, 12, 9, 5).getTime())).toBe("2026-10-12 09:05");
	expect(stamp(0)).toBe("");
});

test("replacing many folders in one batch keeps unchanged nodes and drops what vanished", () => {
	const dir = (id: string, loaded: boolean): FileNode => ({
		id,
		parent: id.slice(0, id.lastIndexOf("/")) || "/",
		name: id.slice(id.lastIndexOf("/") + 1),
		kind: "dir" as const,
		hidden: false,
		mtime: 0,
		size: 0,
		loaded,
	});
	const file = (id: string): FileNode => ({ ...dir(id, false), kind: "file" as const });
	const nodes = [dir("/r/a", true), dir("/r/b", true), file("/r/a/x"), dir("/r/b/y", true), file("/r/b/y/z")];
	const out = replaceChildren(
		nodes,
		new Map([
			["/r/a", toNodes("/r/a", [entry("w")])],
			["/r/b", []],
			["/r/b/y", toNodes("/r/b/y", [entry("z")])],
		]),
	);
	expect(out.map(n => n.id).sort()).toEqual(["/r/a", "/r/a/w", "/r/b"]);
	expect(out.find(n => n.id === "/r/b")?.loaded).toBe(true);
});

test("replaceChildren keeps the loaded flag of a folder that is still there", () => {
	const nodes = toNodes("/r", [entry("sub", "dir")]).map(n => ({ ...n, loaded: true }));
	const out = replaceChildren(nodes, new Map([["/r", toNodes("/r", [entry("sub", "dir"), entry("new.txt")])]]));
	expect(out.find(n => n.id === "/r/sub")?.loaded).toBe(true);
	expect(out.find(n => n.id === "/r/new.txt")?.loaded).toBe(false);
});

test("dropBelow forgets what lies under a folder and marks the folder unloaded", () => {
	const nodes = [
		...toNodes("/r", [entry("a", "dir"), entry("b", "dir")]).map(n => ({ ...n, loaded: true })),
		...toNodes("/r/a", [entry("x")]),
	];
	const out = dropBelow(nodes, ["/r/a"]);
	expect(out.map(n => n.id).sort()).toEqual(["/r/a", "/r/b"]);
	expect(out.find(n => n.id === "/r/a")?.loaded).toBe(false);
	expect(out.find(n => n.id === "/r/b")?.loaded).toBe(true);
	expect(dropBelow(nodes, [])).toBe(nodes);
});

test("ancestorsOf lists the folders between the root and a path, nearest first", () => {
	expect(ancestorsOf("/repo/a.ts", "")).toEqual([]);
	expect(ancestorsOf("/repo2/a.ts", "/repo")).toEqual([]);
	expect(ancestorsOf("/r/a/b/c.ts", "/r")).toEqual(["/r/a/b", "/r/a"]);
	expect(ancestorsOf("/r/c.ts", "/r")).toEqual([]);
});

test("underAny is true for the folder itself and everything below it", () => {
	const set = new Set(["/r/build"]);
	expect(underAny("/r/build", set, "/r")).toBe(true);
	expect(underAny("/r/build/x/y", set, "/r")).toBe(true);
	expect(underAny("/r/other", set, "/r")).toBe(false);
	expect(underAny("/r/build/x", new Set(), "/r")).toBe(false);
});

describe("toNodes", () => {
	test("folders first, then natural case-insensitive name order", () => {
		const names = toNodes("/r", [
			entry("f10.txt"),
			entry("B.txt"),
			entry("f2.txt"),
			entry("zdir", "dir"),
			entry("a.txt"),
		]).map(n => n.name);
		expect(names).toEqual(["zdir", "a.txt", "B.txt", "f2.txt", "f10.txt"]);
	});

	test("links keep kind link, dotfiles are hidden, ids are joined paths", () => {
		const nodes = toNodes("/r/", [entry("l", "file", true), entry(".env")]);
		const link = nodes.find(n => n.name === "l");
		const dot = nodes.find(n => n.name === ".env");
		expect(link?.kind).toBe("link");
		expect(link?.id).toBe("/r/l");
		expect(link?.parent).toBe("/r/");
		expect(dot?.hidden).toBe(true);
		expect(link?.hidden).toBe(false);
	});
});

describe("parseBranch", () => {
	test("upstream with ahead and behind", () => {
		expect(parseBranch("## main...origin/main [ahead 2, behind 1]")).toEqual({
			head: "main",
			upstream: "origin/main",
			ahead: 2,
			behind: 1,
		});
	});

	test("upstream only ahead, and a branch without upstream", () => {
		expect(parseBranch("## feat/x...origin/feat/x [ahead 3]")).toEqual({
			head: "feat/x",
			upstream: "origin/feat/x",
			ahead: 3,
			behind: 0,
		});
		expect(parseBranch("## topic")).toEqual({ head: "topic", upstream: "", ahead: 0, behind: 0 });
	});

	test("detached head", () => {
		expect(parseBranch("## HEAD (no branch)")).toEqual({ head: "detached", upstream: "", ahead: 0, behind: 0 });
	});

	test("unborn branches", () => {
		expect(parseBranch("## No commits yet on main").head).toBe("main");
		expect(parseBranch("## Initial commit on dev").head).toBe("dev");
	});
});

describe("parseGit", () => {
	const z = (...records: string[]) => `${records.join("\0")}\0`;

	test("classifies porcelain records and fills the maps", () => {
		const out = parseGit(
			z(
				"## main...origin/main [ahead 1]",
				" M src/a.ts",
				"?? new.txt",
				"?? newdir/",
				"!! build/",
				"R  src/new.ts",
				"src/old.ts",
				"UU conflict.txt",
				" D gone.txt",
			),
			"/r",
			"",
		);
		expect(out.branch).toEqual({ head: "main", upstream: "origin/main", ahead: 1, behind: 0 });
		expect(out.ignored).toEqual(["/r/build"]);
		expect(out.untrackedDirs).toEqual(["/r/newdir"]);
		expect(out.files).toEqual({
			"/r/src/a.ts": "mod",
			"/r/new.txt": "new",
			"/r/src/new.ts": "mod",
			"/r/conflict.txt": "mod",
			"/r/gone.txt": "del",
		});
		expect(out.git["/r/src/a.ts"]).toBe("M");
		expect(out.git["/r/new.txt"]).toBe("?");
		expect(out.git["/r/newdir"]).toBe("?");
		expect(out.git["/r/src/new.ts"]).toBe("R");
		expect(out.git["/r/conflict.txt"]).toBe("U");
		expect(out.git["/r/gone.txt"]).toBe("D");
		expect(out.git["/r/src/old.ts"]).toBeUndefined();
		expect(out.git["/r/build"]).toBeUndefined();
	});

	test("the rename's second NUL record is consumed, not read as a status line", () => {
		const out = parseGit(z("R  new.ts", "M  looks-like-status.ts", " M b.ts"), "/r", "");
		expect(Object.keys(out.git).sort()).toEqual(["/r", "/r/b.ts", "/r/new.ts"]);
	});

	test("added files are new, deleted-and-conflicted stay mod, AA and DD are conflicts", () => {
		const out = parseGit(z("A  a.ts", "AM b.ts", "AA c.ts", "DD d.ts", "AD e.ts"), "/r", "");
		expect(out.files).toEqual({
			"/r/a.ts": "new",
			"/r/b.ts": "new",
			"/r/c.ts": "new",
			"/r/d.ts": "del",
			"/r/e.ts": "del",
		});
		expect(out.git["/r/c.ts"]).toBe("U");
		expect(out.git["/r/d.ts"]).toBe("U");
	});

	test("the strongest letter wins on every ancestor folder up to the root", () => {
		const out = parseGit(z(" M src/a.ts", " D src/deep/b.ts", "A  src/c.ts", "?? src/d.ts"), "/r", "");
		expect(out.git["/r/src/deep"]).toBe("D");
		expect(out.git["/r/src"]).toBe("D");
		expect(out.git["/r"]).toBe("D");
		const mild = parseGit(z("A  src/c.ts", "?? src/d.ts"), "/r", "");
		expect(mild.git["/r/src"]).toBe("A");
		expect(mild.git["/r"]).toBe("A");
	});

	test("paths outside the prefix are dropped and the rest map under the root", () => {
		const out = parseGit(z(" M sub/x.ts", " M other/y.ts", "?? sub/n/", "!! sub/out/"), "/r/sub", "sub/");
		expect(out.files).toEqual({ "/r/sub/x.ts": "mod" });
		expect(out.untrackedDirs).toEqual(["/r/sub/n"]);
		expect(out.ignored).toEqual(["/r/sub/out"]);
		expect(out.git["/r/sub"]).toBe("M");
		expect(out.git["/r/other"]).toBeUndefined();
	});

	test("an empty status is clean and has no branch", () => {
		const out = parseGit("", "/r", "");
		expect(out).toEqual({ git: {}, ignored: [], untrackedDirs: [], branch: null, files: {} });
	});
});

describe("parseNumstat", () => {
	test("counts, binary files and renames", () => {
		const into: Record<string, [number, number]> = {};
		parseNumstat("3\t1\tsrc/a.ts\0-\t-\tlogo.png\x002\t0\t\0src/old.ts\0src/new.ts\0", "/r", "", into);
		expect(into).toEqual({
			"/r/src/a.ts": [3, 1],
			"/r/logo.png": [0, 0],
			"/r/src/new.ts": [2, 0],
		});
	});

	test("accumulates into an existing map and honours the prefix", () => {
		const into: Record<string, [number, number]> = { "/r/sub/a.ts": [1, 1] };
		parseNumstat("2\t3\tsub/a.ts\0 junk\x005\t5\tother/b.ts\0", "/r/sub", "sub/", into);
		expect(into).toEqual({ "/r/sub/a.ts": [3, 4] });
	});
});

test("rollUp adds every file's lines to each ancestor folder, up to the root", () => {
	const diff: Record<string, [number, number]> = { "/r/src/a.ts": [3, 1], "/r/src/b/c.ts": [2, 5] };
	expect(rollUp(diff, "/r")).toEqual({
		"/r/src/a.ts": [3, 1],
		"/r/src/b/c.ts": [2, 5],
		"/r/src/b": [2, 5],
		"/r/src": [5, 6],
		"/r": [5, 6],
	});
	expect(diff["/r"]).toBeUndefined();
});

test("rollCounts tallies [new, mod, del] per ancestor folder", () => {
	expect(rollCounts({ "/r/src/a.ts": "mod", "/r/src/b/c.ts": "new", "/r/d.txt": "del" }, "/r")).toEqual({
		"/r/src": [1, 1, 0],
		"/r/src/b": [1, 0, 0],
		"/r": [1, 1, 1],
	});
});

describe("visibleRows", () => {
	const build = () => {
		const t = emptyTree("/r");
		t.nodes = [
			...toNodes("/r", [entry("src", "dir"), entry(".env"), entry("a.txt")]),
			...toNodes("/r/src", [entry("b.ts"), entry("inner", "dir")]),
			...toNodes("/r/src/inner", [entry("deep.ts")]),
		];
		return t;
	};
	const ids = (t: ReturnType<typeof build>) => visibleRows(t).map(r => r.node.id);

	test("only the root's children while nothing is expanded; hidden files show by default", () => {
		expect(ids(build())).toEqual(["/r/src", "/r/.env", "/r/a.txt"]);
	});

	test("the hidden toggle removes dotfiles", () => {
		const t = build();
		t.showHidden = false;
		expect(ids(t)).toEqual(["/r/src", "/r/a.txt"]);
	});

	test("an expanded folder lists its children one level deeper", () => {
		const t = build();
		t.expanded = ["/r/src"];
		const rows = visibleRows(t);
		expect(rows.map(r => r.node.id)).toEqual(["/r/src", "/r/src/inner", "/r/src/b.ts", "/r/.env", "/r/a.txt"]);
		expect(rows.map(r => r.depth)).toEqual([0, 1, 1, 0, 0]);
		expect(rows[0]?.open).toBe(true);
		expect(rows[1]?.open).toBe(false);
	});

	test("a query matches the relative path case-insensitively and opens the matching ancestors by itself", () => {
		const t = build();
		t.query = "  SRC/inner/D ";
		const rows = visibleRows(t);
		expect(rows.map(r => r.node.id)).toEqual(["/r/src", "/r/src/inner", "/r/src/inner/deep.ts"]);
		expect(rows.map(r => r.open)).toEqual([true, true, false]);
	});

	test("a query that matches only a top-level file hides the rest", () => {
		const t = build();
		t.query = "a.txt";
		expect(ids(t)).toEqual(["/r/a.txt"]);
	});

	test("hidden files stay hidden while searching", () => {
		const t = build();
		t.showHidden = false;
		t.query = "env";
		expect(ids(t)).toEqual([]);
	});

	test("a query does not match the root's own path", () => {
		const t = build();
		t.query = "r/a";
		expect(ids(t)).toEqual([]);
	});
});

describe("parseTheme", () => {
	test("prefers named keys, falls back to ANSI colours, then to defaults", () => {
		const theme = parseTheme(
			[
				'foreground = "#cdd6f4"',
				'color4 = "#89b4fa"',
				'accent = "#111111"',
				'color8 = "#6c7086"',
				'color1 = "#f38ba8"',
				'background = "#1e1e2e"',
				'dark_background = "#161622"',
			].join("\n"),
		);
		expect(theme).toEqual({
			fg: "#cdd6f4",
			accent: "#111111",
			muted: "#6c7086",
			urgent: "#f38ba8",
			selection: DEFAULT_THEME.selection,
			bg: "#161622",
		});
	});

	test("ignores values that are not #rrggbb and indented keys", () => {
		const theme = parseTheme('accent = "red"\n  muted = "#123456"\ncolor10 = "#abcdef"\nbackground = "#fafafa"\n');
		expect(theme.accent).toBe(DEFAULT_THEME.accent);
		expect(theme.muted).toBe(DEFAULT_THEME.muted);
		expect(theme.urgent).toBe(DEFAULT_THEME.urgent);
		expect(theme.bg).toBe("#fafafa");
	});
});

describe("icons", () => {
	const file = (name: string, kind: FileNode["kind"] = "file"): FileNode => ({
		id: `/r/${name}`,
		parent: "/r",
		name,
		kind,
		hidden: false,
		mtime: 0,
		size: 0,
		loaded: false,
	});

	test("names and extensions are matched case-insensitively, unknown files share one icon", () => {
		expect(fileIcon(file("Makefile"), false, false)).toBe(fileIcon(file("makefile"), false, false));
		expect(fileIcon(file("a.PY"), false, false)).toBe(fileIcon(file("b.py"), false, false));
		expect(fileIcon(file("a.py"), false, false)).not.toBe(fileIcon(file("a.unknownext"), false, false));
		expect(fileIcon(file(".env"), false, false)).toBe(fileIcon(file("noext"), false, false));
	});

	test("folders and links get their own icons; repo root differs from open/closed", () => {
		const dir = file("d", "dir");
		const icons = new Set([
			fileIcon(dir, false, false),
			fileIcon(dir, true, false),
			fileIcon(dir, false, true),
			fileIcon(file("l", "link"), false, false),
			fileIcon(file("f"), false, false),
		]);
		expect(icons.size).toBe(5);
		expect(fileIcon(dir, true, true)).toBe(fileIcon(dir, false, true));
	});

	test("stronger keeps the higher-priority letter", () => {
		expect(stronger(undefined, "M")).toBe("M");
		expect(stronger("M", "D")).toBe("D");
		expect(stronger("D", "M")).toBe("D");
		expect(stronger("?", "A")).toBe("A");
		expect(stronger("U", "D")).toBe("U");
	});
});
