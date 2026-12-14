// The z folder jump list (upstream v0.10.1 hooks/jump.ts, specs.ts, columns.tsx, searchbar.tsx, pane.tsx).
import { describe, expect, test } from "bun:test";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frecency, jumpMatch, parseZoxide, rankJump, readVisits, terms, visited } from "../src/jump";
import { NodeHost, realClock } from "../src/pane/node-host";
import { boot, frameText } from "./pane-harness";
import { frameOf, plain } from "./scenes";
import { makeWorld, mount, start, type World } from "./world";

describe("pure", () => {
	test("zoxide output, fragments in order with the last one in the folder name, ranking by name tier then score", () => {
		expect(parseZoxide("  12.5 /home/k/code/app\n 3 /tmp/x y\nbad\n")).toEqual([
			{ path: "/home/k/code/app", score: 12.5 },
			{ path: "/tmp/x y", score: 3 },
		]);
		expect(terms("  Code  APP ")).toEqual(["code", "app"]);
		expect(jumpMatch("/home/k/code/app", ["code", "app"])).toBe(true);
		expect(jumpMatch("/home/k/app/code", ["code", "app"])).toBe(false);
		expect(jumpMatch("/home/k/app/src", ["app"])).toBe(false);
		const c = [
			{ path: "/a/webapp", score: 9 },
			{ path: "/a/app", score: 1 },
			{ path: "/b/apple", score: 5 },
			{ path: "/a/app", score: 3 },
		];
		expect(rankJump(c, "app")).toEqual(["/a/app", "/b/apple", "/a/webapp"]);
		expect(rankJump(c, "app", 1)).toEqual(["/a/app"]);
	});

	test("frecency weights recent visits more; visits keep the 500 newest; stored visits are checked", () => {
		const now = 10 * 86_400_000;
		expect(frecency({ n: 2, at: now - 60_000 }, now)).toBe(8);
		expect(frecency({ n: 2, at: now - 3 * 3_600_000 }, now)).toBe(4);
		expect(frecency({ n: 2, at: now - 2 * 86_400_000 }, now)).toBe(1);
		expect(frecency({ n: 2, at: 0 }, now)).toBe(0.5);
		let v = {};
		for (let i = 0; i < 502; i++) v = visited(v, `/d${i}`, i);
		expect(Object.keys(v)).toHaveLength(500);
		expect(visited(v, "/d501", 900)["/d501"]).toEqual({ n: 2, at: 900 });
		expect(readVisits({ "/a": { n: 1, at: 5 }, "/b": { n: "x" }, "/c": null })).toEqual({ "/a": { n: 1, at: 5 } });
		expect(readVisits([1])).toEqual({});
	});
});

const ROOT = "/home/k/proj";
const world = (over: Partial<World> = {}): World => ({
	os: "linux",
	env: { HOME: "/home/k" },
	cwd: ROOT,
	top: "",
	dirs: {
		[ROOT]: [
			["api", "dir"],
			["web", "dir"],
			["README.md", "file"],
		],
		[`${ROOT}/api`]: [["server.ts", "file"]],
		[`${ROOT}/web`]: [["app.tsx", "file"]],
		"/home/k/other": [["notes.md", "file"]],
	},
	status: "",
	numstat: "",
	...over,
});
const scene = async (over: Partial<World> = {}) => {
	const w = makeWorld(world(over));
	await start(w);
	const ui = mount(w);
	await w.clock.settle();
	return { ...w, ui };
};
const names = (s: Awaited<ReturnType<typeof scene>>) => s.ui.tree().rows.rows.map(r => r.left[1]?.t);

describe("the list", () => {
	test("z opens on recent folders first (not the root), with Last accessed, and takes the search row", async () => {
		const s = await scene({ state: { visits: { "/home/k/other": { n: 1, at: 1_799_999_000_000 } } } });
		await s.ui.post({ key: "z" });
		const v = s.ui.tree();
		expect(names(s)).toEqual(["other", "api", "web"]);
		expect(v.search).toMatchObject({ chip: { text: "jump" }, placeholder: "folder name…", value: "" });
		expect(v.headerRow?.metric?.label).toBe("Last accessed");
		expect(v.headerRow?.metric?.key).toBe("");
		expect(v.nav.buttons).toEqual([]);
		expect(s.host.focuses.at(-1)).toBe("jump");
		expect(s.ran.some(a => a[0] === "zoxide")).toBe(true);
	});

	test("typing ranks zoxide style; Up/Down pick; Enter re-roots there and stops following the cwd", async () => {
		const s = await scene({ zoxide: "40 /home/k/other\n" });
		await s.ui.post({ key: "z" });
		await s.ctl.jumpInput("o");
		// `other` starts with the fragment, the root `proj` only contains it: a typed query may offer the root.
		expect(names(s)).toEqual(["other", "proj"]);
		await s.ctl.jumpInput("");
		await s.ui.post({ key: "down" });
		expect(s.ui.tree().rows.active).toBe(s.ctl.zjump.rows[1] ?? "none");
		await s.ctl.jumpInput("web");
		await s.ui.post({ key: "return" });
		await s.clock.settle();
		expect(s.ctl.zjump.on).toBe(false);
		expect(s.ctl.tree.root).toBe(`${ROOT}/web`);
		expect(s.ctl.follow).toBe(false);
		expect(s.host.focuses.at(-1)).toBe("nav-o");
		expect(Object.keys(s.w.state?.visits as object)).toContain(`${ROOT}/web`);
	});

	test("no match says so; Esc closes and the tree is back", async () => {
		const s = await scene();
		await s.ui.post({ key: "z" });
		await s.ctl.jumpInput("zzz");
		expect(s.ui.tree().rows.rows.map(r => r.left[0]?.t)).toEqual(["no matching folder"]);
		await s.ui.post({ key: "escape" });
		expect(s.ctl.zjump.on).toBe(false);
		expect(JSON.stringify(s.ui.tree().rows.rows)).toContain('"t":"api"');
	});

	test("a remembered folder that is gone is left out and forgotten; jumping to one says it no longer exists", async () => {
		const gone = "/home/k/deleted";
		const s = await scene({ state: { visits: { [gone]: { n: 3, at: 1_799_999_000_000 } } } });
		await s.ui.post({ key: "z" });
		expect(s.ctl.zjump.rows).not.toContain(gone);
		expect(Object.keys(s.w.state?.visits as object)).not.toContain(gone);
		const fresh = await scene({ state: { visits: { [gone]: { n: 1, at: 1 } } } });
		fresh.ctl.zjump = { on: true, query: "", sel: 0, rows: [gone], when: {} };
		await fresh.ui.post({ key: "return" });
		expect(fresh.ran).toContainEqual(["toast", "~/deleted no longer exists"]);
		expect(fresh.ctl.tree.root).toBe(ROOT);
	});

	test("a 24-column pane drops the date before names get too narrow, and nothing overflows", async () => {
		const s = await scene({ state: { visits: { "/home/k/other": { n: 1, at: 1_700_000_000_000 } } } });
		s.ctl.showAge = false;
		await s.ui.post({ key: "z" });
		for (const columns of [24, 60]) {
			const f = frameOf(s, { columns, rows: 14 }, {}, "none");
			for (const l of f.lines) expect(Bun.stringWidth(l)).toBe(columns);
		}
		expect(plain(frameOf(s, { columns: 24, rows: 14 }, {}, "none").lines)).not.toContain("Last accessed");
		expect(plain(frameOf(s, { columns: 60, rows: 14 }, {}, "none").lines)).toContain("Last accessed");
	});
});

describe("the pane program", () => {
	test("z, typing and Enter through the terminal; the visit is kept for the next session", async () => {
		const w = world();
		const b = await boot(w);
		b.term.send("z");
		await b.clock.settle();
		for (const ch of "we") b.term.send(ch);
		await b.clock.settle();
		expect(frameText(b).some(l => l.includes("jump: we"))).toBe(true);
		b.term.send("\r");
		await b.clock.settle();
		expect(b.app.ctl?.tree.root).toBe(`${ROOT}/web`);
		const next = await boot(w);
		next.term.send("z");
		await next.clock.settle();
		expect(next.app.ctl?.zjump.rows[0]).toBe(`${ROOT}/web`);
	});

	test("the list closes once the pane has been without focus for 400 ms", async () => {
		const b = await boot(world());
		b.term.send("\x1b[I");
		b.term.send("z");
		await b.clock.settle();
		b.term.send("\x1b[O");
		await b.clock.advance(399);
		expect(b.app.ctl?.zjump.on).toBe(true);
		await b.clock.advance(1);
		expect(b.app.ctl?.zjump.on).toBe(false);
	});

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
	const tmp = () => mkdtempSync(join(tmpdir(), "ft-state-"));

	test("without a file the host keeps state in memory", async () => {
		const h = host();
		expect(await h.loadState("visits")).toBeUndefined();
		expect(await h.updateState("visits", () => ({ "/a": { n: 1, at: 2 } }))).toEqual({ "/a": { n: 1, at: 2 } });
		expect(await h.loadState("visits")).toEqual({ "/a": { n: 1, at: 2 } });
	});

	test("two panes recording at once keep both visits; the file is 0600 and keeps its other keys", async () => {
		const dir = tmp();
		try {
			const file = join(dir, "nested", "state.json");
			const a = host();
			const b = host();
			a.setStateFile(file);
			b.setStateFile(file);
			await Promise.all(
				[a, b, a, b].map((h, i) => h.updateState("visits", stored => visited(readVisits(stored), `/d${i}`, i + 1))),
			);
			expect(Object.keys(readVisits(await a.loadState("visits"))).sort()).toEqual(["/d0", "/d1", "/d2", "/d3"]);
			if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
			expect(readdirSync(join(dir, "nested"))).toEqual(["state.json"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a failed rename leaves no temp file; a symlinked state file is written through to its target", async () => {
		const dir = tmp();
		try {
			const h = host();
			mkdirSync(join(dir, "blocked"));
			h.setStateFile(join(dir, "blocked"));
			await expect(h.updateState("visits", () => ({}))).rejects.toThrow();
			expect(readdirSync(dir)).toEqual(["blocked"]);
			const real = join(dir, "real.json");
			writeFileSync(real, '{"other": 1}\n');
			symlinkSync(real, join(dir, "link.json"));
			h.setStateFile(join(dir, "link.json"));
			await h.updateState("visits", () => ({ "/x": { n: 1, at: 1 } }));
			expect(lstatSync(join(dir, "link.json")).isSymbolicLink()).toBe(true);
			expect(JSON.parse(readFileSync(real, "utf8"))).toEqual({ other: 1, visits: { "/x": { n: 1, at: 1 } } });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("visits recorded before the first load finished are all kept", async () => {
		const w = world();
		const s = makeWorld(w);
		await Promise.all([s.ctl.reset(`${ROOT}/api`), s.ctl.reset(`${ROOT}/web`), s.ctl.reset(ROOT)]);
		expect(Object.keys(readVisits(w.state?.visits)).sort()).toEqual([ROOT, `${ROOT}/api`, `${ROOT}/web`]);
	});
});

describe("review fixes", () => {
	test("keys typed while zoxide runs start no second run; a path keeps its trailing space", async () => {
		expect(parseZoxide("  3.5 /tmp/odd name \n")).toEqual([{ path: "/tmp/odd name ", score: 3.5 }]);
		const s = await scene({ zoxide: "9 /home/k/other\n", zoxideDelay: 2_000 });
		await s.ui.post({ key: "z" });
		for (const q of ["o", "ot", "oth", "othe"]) void s.ctl.jumpInput(q);
		await s.clock.advance(2_000);
		expect(s.ran.filter(a => a[0] === "zoxide")).toHaveLength(1);
		expect(s.ctl.zjump.rows[0]).toBe("/home/k/other");
	});

	test("a remembered folder that is now a file is forgotten, and jumping to it says it no longer exists", async () => {
		const was = "/home/k/was";
		const visits = { [was]: { n: 2, at: 1_799_999_000_000 } };
		const s = await scene({ state: { visits }, dirs: { ...world().dirs, "/home/k": [["was", "file"]] } });
		await s.ui.post({ key: "z" });
		expect(s.ctl.zjump.rows).not.toContain(was);
		expect(readVisits(s.w.state?.visits)).not.toHaveProperty(was);
		s.ctl.zjump = { on: true, query: "", sel: 0, rows: [was], when: {} };
		await s.ui.post({ key: "return" });
		expect(s.ran).toContainEqual(["toast", "~/was no longer exists"]);
		expect(s.ctl.tree.root).toBe(ROOT);
	});
});
