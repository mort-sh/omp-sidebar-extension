// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler): tests/surfaces.test.tsx
// (terminal surface) rebuilt on the host-agnostic controller + view data.
import { afterEach, expect, test } from "bun:test";
import { NEWEST_SH } from "../src/constants";
import type { Options } from "../src/host";
import { LINUX_LAUNCH, TMUX_OPEN } from "../src/open";
import { useDrives } from "../src/paths";
import {
	hasColor,
	makeWorld,
	mount,
	NERD,
	type Pane,
	paneSize,
	STAMP,
	shimmerText,
	start,
	texts,
	tool,
	type World,
} from "./world";

afterEach(() => useDrives(false));

const base = { status: "", numstat: "" };

test("macOS Claude Code app: pane draws, selects, opens with open", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k", TMPDIR: "/var/folders/x/T/" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["src", "dir"],
				["README.md", "file"],
				["notes.md", "file"],
			],
			[`${root}/src`]: [["a.ts", "file"]],
		},
		status: "## main...origin/main\0 M src/a.ts\0?? notes.md\0",
		numstat: "3\t1\tsrc/a.ts\0",
	});
	const { ran, clock, ctl } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	const shown = texts(ui);
	for (const word of ["README.md", "notes.md", "src", "main", "origin/main"]) expect(shown).toContain(word);
	expect(NERD.test(shown)).toBe(false);
	await ui.post({ press: `${root}/README.md` });
	await clock.settle();
	expect(texts(ui)).toContain('"selected":"README.md"');
	const sent = await ctl.promptSubmit("what is this?");
	expect(JSON.stringify(sent)).toContain(`${root}/README.md`);
	await ui.post({ press: `${root}/README.md` });
	await clock.settle();
	expect(ran).toContainEqual(["open", "--", `${root}/README.md`]);
	expect(ran.some(a => a[0] === "setsid" || a[0] === "gio")).toBe(false);
	await tool(world, { tool: "Bash", command: "echo hi >> src/a.ts" });
	await clock.settle();
	const finds = ran.filter(a => a[0] === "find");
	expect(finds.length).toBeGreaterThan(0);
	expect(finds.every(f => f.includes("-newer") && !f.includes("-newermt"))).toBe(true);
	expect(ran.some(a => a[0] === "touch" && a[1]?.startsWith("/var/folders/x/T/filetree-"))).toBe(true);
	expect(ran.some(a => a[0] === "rm")).toBe(true);
});

test("macOS outside a repo: write scan uses find -newer marker, not GNU -newermt", async () => {
	const root = "/Users/k/scratch";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.ts", "file"]] },
		...base,
	});
	await start(world);
	await tool(world, { tool: "Bash", command: "echo hi > a.ts" });
	await world.clock.settle();
	const find = world.ran.find(a => a[0] === "find");
	expect(find).toBeDefined();
	expect(find).toContain("-newer");
	expect(find).not.toContain("-newermt");
});

test("macOS: the Nerd Font probe skips the LastResort placeholder font and still checks the Fonts folders", async () => {
	const root = "/Users/k/scratch";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.ts", "file"]] },
		...base,
	});
	await start(world);
	const probe = world.ran.find(a => a[0] === "sh" && (a[2] ?? "").includes("fc-list"))?.[2] ?? "";
	const filtered = probe.indexOf('fc-list ":charset=$1" file | grep -vi lastresort');
	expect(filtered).toBeGreaterThan(-1);
	expect(probe.indexOf("Library/Fonts/*Nerd*")).toBeGreaterThan(filtered);
});

test("Windows: backslash paths shimmer, open hands the path to PowerShell as data, no find, sh or cmd", async () => {
	const root = "C:/Users/k/proj";
	const world = makeWorld({
		os: "win32",
		env: { OS: "Windows_NT", USERPROFILE: "C:\\Users\\k" },
		cwd: "C:\\Users\\k\\proj",
		top: root,
		dirs: {
			[root]: [
				["src", "dir"],
				["README.md", "file"],
				["a&calc&%USERNAME%.txt", "file"],
			],
			[`${root}/src`]: [["a.ts", "file"]],
		},
		status: "## main\0 M src/a.ts\0",
		numstat: "1\t0\tsrc/a.ts\0",
	});
	const { ran, clock, host } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(texts(ui)).toContain("README.md");
	await tool(world, { tool: "Edit", file_path: "C:\\Users\\k\\proj\\src\\a.ts", old_string: "a", new_string: "b" });
	await clock.settle();
	const shown = texts(ui);
	expect(shown).toContain("a.ts");
	expect(shown).toContain("+1");
	await tool(world, { tool: "Bash", command: "echo x >> src/a.ts" });
	await clock.settle();
	await ui.post({ press: `${root}/a&calc&%USERNAME%.txt` });
	await ui.post({ press: `${root}/a&calc&%USERNAME%.txt` });
	await clock.settle();
	expect(ran.find(a => a[0] === "powershell")?.at(-1)).toContain("UseShellExecute = $true");
	expect(host.envs.at(-1)).toEqual({ PANE_OPEN_TARGET: "C:\\Users\\k\\proj\\a&calc&%USERNAME%.txt" });
	expect(ran.some(a => ["find", "sh", "uname", "setsid", "touch", "cmd"].includes(a[0] ?? ""))).toBe(false);
});

test("Linux unchanged: GNU find -newermt outside a repo, xdg-open detached", async () => {
	const root = "/home/k/scratch";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["a\\b.txt", "file"],
				["c.txt", "file"],
			],
		},
		...base,
	});
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(texts(ui)).toContain("a\\\\b.txt");
	await tool(world, { tool: "Bash", command: "echo hi > c.txt" });
	await clock.settle();
	expect(ran.find(a => a[0] === "find")).toContain("-newermt");
	expect(ran.some(a => a[0] === "touch")).toBe(false);
	await ui.post({ press: `${root}/c.txt` });
	await ui.post({ press: `${root}/c.txt` });
	await clock.settle();
	const opener = ran.find(a => a[0] === "sh" && a[2]?.includes("setsid -f -w"));
	expect(opener?.[2]).toContain("</dev/null >/dev/null 2>&1");
	expect(opener?.at(-1)).toBe(`${root}/c.txt`);
});

test("macOS app: every header button and the search box work", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["src", "dir"],
				[".env", "file"],
				["README.md", "file"],
			],
			[`${root}/src`]: [["a.ts", "file"]],
			"/Users/k": [["proj", "dir"]],
		},
		status: "## main\0",
		numstat: "",
	});
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(texts(ui)).toContain(".env");
	await ui.press({ key: "hidden" });
	await clock.settle();
	expect(texts(ui)).not.toContain(".env");
	await ui.press({ key: "hidden" });
	await ui.input({ key: "q", text: "a.ts" });
	await clock.settle();
	const jumped = texts(ui);
	expect(jumped).toContain("a.ts");
	expect(jumped).toContain('"value":""');
	await ui.press({ key: "collapse" });
	await clock.settle();
	expect(texts(ui)).not.toContain(`"id":"${root}/src/a.ts"`);
	await ui.press({ key: "up" });
	await clock.settle();
	expect(texts(ui)).toContain('"proj"');
	await ui.press({ key: "cwd" });
	await clock.settle();
	expect(texts(ui)).toContain("README.md");
});

test("hovering a header button says what it does left of the buttons where it fits, and the buttons sit a column apart", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				[".env", "file"],
				["a.ts", "file"],
			],
		},
		status: "## main\0",
		numstat: "",
	});
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(JSON.stringify(ui.drawn())).toContain('"gap":1');
	expect(texts(ui)).not.toContain("reload tree and git");
	await ui.pointer({ type: "enter", in: "button-refresh" });
	await clock.settle();
	expect(texts(ui)).toContain('"reload tree and git "');
	await ui.pointer({ type: "leave", in: "button-refresh" });
	await clock.settle();
	expect(texts(ui)).not.toContain("reload tree and git");
	await ui.pointer({ type: "enter", in: "button-hidden" });
	await clock.settle();
	expect(texts(ui)).toContain('"hide hidden files "');
	await ui.press({ key: "hidden" });
	await clock.settle();
	expect(texts(ui)).toContain('"show hidden files "');
	await ui.press({ key: "hidden" });
	await ui.pointer({ type: "leave", in: "button-hidden" });
	await clock.settle();
	const narrow = mount(world, paneSize(24));
	await clock.settle();
	await narrow.pointer({ type: "enter", in: "button-refresh" });
	await clock.settle();
	expect(texts(narrow)).not.toContain("reload tree and git");
	await narrow.pointer({ type: "leave", in: "button-refresh" });
});

test("outside a repo only git rev-parse runs, never status, diff or ls-files", async () => {
	const root = "/home/k/scratch";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["c.txt", "file"]] },
		...base,
	});
	await start(world);
	await tool(world, { tool: "Bash", command: "echo hi > c.txt" });
	await tool(world, { tool: "Edit", file_path: `${root}/c.txt`, old_string: "a", new_string: "b" });
	await world.clock.settle();
	const gits = world.ran.filter(a => a[0] === "git").map(a => a.slice(4).find(x => !x.startsWith("-")));
	expect(gits.length).toBeGreaterThan(0);
	expect(gits.every(v => v === "rev-parse")).toBe(true);
});

test("NotebookEdit refreshes git and lists the notebook folder", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: { [root]: [["nb", "dir"]], [`${root}/nb`]: [["a.ipynb", "file"]] },
		status: "## main\0 M nb/a.ipynb\0",
		numstat: "4\t2\tnb/a.ipynb\0",
	});
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	const before = ran.filter(a => a[0] === "git" && a.includes("status")).length;
	await tool(world, { tool: "NotebookEdit", notebook_path: `${root}/nb/a.ipynb`, new_source: "x" });
	await clock.settle();
	expect(ran.filter(a => a[0] === "git" && a.includes("status")).length).toBeGreaterThan(before);
	const shown = texts(ui);
	expect(shown).toContain("a.ipynb");
	expect(shown).toContain("+4");
});

test("long trees scroll: wheel, scrollbar drag, and a click does not jump the view", async () => {
	const root = "/home/k/big";
	const names = Array.from(
		{ length: 60 },
		(_, i) => [`f${String(i).padStart(2, "0")}.txt`, "file"] as [string, "file"],
	);
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: names },
		...base,
	});
	const { clock, ctl } = world;
	await start(world);
	const ui = mount(world, paneSize(60, 20));
	await clock.settle();
	let p = ui.rowsOf();
	expect(p.bar).toBeDefined();
	expect(p.rows[0]?.id).toBe(`${root}/f00.txt`);
	expect(JSON.stringify(p.rows)).not.toContain("below");
	await ctl.scroll(1);
	await clock.settle();
	p = ui.rowsOf();
	expect(p.rows[0]?.id).toBe(`${root}/f03.txt`);
	await ui.post({ scrollTo: 1 });
	await clock.settle();
	p = ui.rowsOf();
	expect(p.rows.at(-1)?.id).toBe(`${root}/f59.txt`);
	const first = p.rows[0]?.id;
	await ui.post({ press: p.rows[5]?.id });
	await clock.settle();
	p = ui.rowsOf();
	expect(p.rows[0]?.id).toBe(first as string);
	expect(p.active).toBe(p.rows[5]?.id as string);
});

async function scrolledTree() {
	return scrolledTreeWith({});
}

async function scrolledTreeWith(options: Parameters<typeof makeWorld>[1]) {
	const root = "/home/k/big";
	const files = Array.from(
		{ length: 60 },
		(_, i) => [`f${String(i).padStart(2, "0")}.txt`, "file"] as [string, "file"],
	);
	const kids = Array.from({ length: 5 }, (_, i) => [`a${i}.txt`, "file"] as [string, "file"]);
	const world = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: "",
			dirs: { [root]: [["a", "dir"], ...files], [`${root}/a`]: kids },
			...base,
		},
		options,
	);
	await start(world);
	const ui = mount(world, paneSize(60, 20));
	await world.clock.settle();
	await world.ctl.scroll(1);
	await world.clock.settle();
	const ids = () => ui.rowsOf().rows.map(r => r.id);
	expect(ids()[0]).toBe(`${root}/f02.txt`);
	return { root, world, ui, ids };
}

test("follow on: the tree scrolls to the file Claude reads", async () => {
	const { root, world, ids } = await scrolledTree();
	await tool(world, { tool: "Read", file_path: `${root}/f55.txt` });
	await world.clock.settle();
	expect(ids()).toContain(`${root}/f55.txt`);
	expect(ids()[0]).not.toBe(`${root}/f02.txt`);
});

test("follow off: reads, writes and folders Claude opens above the view never move it", async () => {
	const { root, world, ui, ids } = await scrolledTreeWith({ follow: "off" });
	await tool(world, { tool: "Read", file_path: `${root}/f55.txt` });
	await world.clock.settle();
	expect(ids()[0]).toBe(`${root}/f02.txt`);
	expect(ids()).not.toContain(`${root}/f55.txt`);
	await tool(world, { tool: "Read", file_path: `${root}/f05.txt` });
	await world.clock.settle();
	expect(ids()[0]).toBe(`${root}/f02.txt`);
	expect(texts(ui)).toContain(shimmerText("f05.txt", "purple"));
	await tool(world, { tool: "Read", file_path: `${root}/a/a3.txt` });
	await world.clock.settle();
	expect(ids()[0]).toBe(`${root}/f02.txt`);
	await tool(world, { tool: "Edit", file_path: `${root}/f40.txt`, old_string: "a", new_string: "b" });
	await world.clock.settle();
	expect(ids()[0]).toBe(`${root}/f02.txt`);
	await world.ctl.scroll(1);
	await world.clock.settle();
	expect(ids()[0]).toBe(`${root}/f05.txt`);
});

test("watches only git metadata, copies paths, clears search, Home and End", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				[".git", "dir"],
				["a.txt", "file"],
				["b.txt", "file"],
				["c.txt", "file"],
			],
			[`${root}/.git`]: [
				["index", "file"],
				["HEAD", "file"],
			],
		},
		status: "## main\0",
		numstat: "",
	});
	const { ran, clock, host, ctl } = world;
	await ctl.sessionRestart("startup", root);
	expect(host.watches.map(w => w.paths)).toEqual([[`${root}/.git/index`, `${root}/.git/HEAD`]]);
	await start(world);
	const ui = mount(world);
	await clock.settle();
	await ui.post({ copy: `${root}/b.txt` });
	await ui.post({ copy: `${root}/b.txt`, shift: true });
	await clock.settle();
	expect(host.copied).toEqual(["b.txt", `${root}/b.txt`]);
	await ui.input({ key: "q", text: "b", kind: "change" });
	await clock.settle();
	expect(ui.find({ key: "clear" })).toBeDefined();
	await ui.press({ key: "clear" });
	await clock.settle();
	expect(ui.find({ key: "clear" })).toBeUndefined();
	await ui.post({ key: "end" });
	await clock.settle();
	expect(ui.rowsOf().active).toBe(`${root}/c.txt`);
	await ui.post({ key: "home" });
	await clock.settle();
	expect(ui.rowsOf().active).toBe(`${root}/.git`);
	await ui.press({ key: "nav-j" });
	await clock.settle();
	expect(ui.rowsOf().active).not.toBe(`${root}/.git`);
	await ui.press({ key: "nav-k" });
	await clock.settle();
	expect(ui.rowsOf().active).toBe(`${root}/.git`);
	await ui.input({ key: "q", text: "c", kind: "submit" });
	await clock.settle();
	expect(ui.rowsOf().active).toBe(`${root}/c.txt`);
	const before = ran.filter(a => a.includes("status")).length;
	host.watches[0]?.onChange(`${root}/.git/index`);
	await clock.advance(400);
	expect(ran.filter(a => a.includes("status")).length).toBeGreaterThan(before);
});

test("/filetree needs a terminal at least 110 columns wide", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.txt", "file"]] },
		...base,
	});
	await start(world);
	const before = world.host.opens.length;
	const r = await world.ctl.command("", 109);
	expect(r).toBe(
		"filetree shows in the sidebar, which needs a terminal at least 110 columns wide. Widen it, then run /filetree.",
	);
	expect(world.host.opens.length).toBe(before);
});

test("/filetree opens the pane focused and replies with the root", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.txt", "file"]] },
		...base,
	});
	await start(world);
	const before = world.host.opens.length;
	const r = await world.ctl.command("", 110);
	await world.clock.settle();
	expect(r).toContain("File tree on");
	expect(world.host.opens.length).toBeGreaterThan(before);
	expect(world.host.opens.at(-1)).toMatchObject({ focus: true });
});

test("after /clear the tree rebuilds itself, keeps a pinned folder, and an empty root never loops", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["a.ts", "file"],
				["sub", "dir"],
			],
			[`${root}/sub`]: [["b.ts", "file"]],
		},
		...base,
	});
	const { clock, ctl } = world;
	const ui = mount(world);
	await tool(world, { tool: "Read", file_path: `${root}/a.ts` });
	await clock.settle();
	await ctl.sessionRestart("clear", root);
	await clock.settle();
	expect(texts(ui)).toContain(`"id":"${root}/a.ts"`);
	await ctl.command(`${root}/sub`, 200);
	await clock.settle();
	await ctl.sessionRestart("clear", root);
	await clock.settle();
	const shown = texts(ui);
	expect(shown).toContain(`"id":"${root}/sub/b.ts"`);
	expect(shown).not.toContain(`"id":"${root}/a.ts"`);
});

test("opener failures show a toast instead of failing silently", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.xyz", "file"]] },
		...base,
		exits: { open: [1, "No application knows how to open a.xyz\n"] },
	});
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${root}/a.xyz` });
	await ui.post({ press: `${root}/a.xyz` });
	await world.clock.settle();
	expect(world.ran).toContainEqual(["open", "--", `${root}/a.xyz`]);
	expect(
		world.ran.some(a => a[0] === "toast" && (a[1] ?? "").includes("No application knows how to open a.xyz")),
	).toBe(true);
});

test("open with unset: tmux and editor variables do not replace the default app", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k", TMUX: "/tmp/tmux-501/default,1,0", VISUAL: "vim", EDITOR: "nano" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["a.png", "file"],
				["b.pdf", "file"],
			],
		},
		...base,
	});
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${root}/a.png` });
	await ui.post({ press: `${root}/a.png` });
	await ui.post({ key: "down" });
	await ui.post({ key: "return" });
	await world.clock.settle();
	expect(world.ran).toContainEqual(["open", "--", `${root}/a.png`]);
	expect(world.ran).toContainEqual(["open", "--", `${root}/b.pdf`]);
	expect(world.ran.some(a => a.includes(TMUX_OPEN))).toBe(false);
});

for (const [visual, editor, chosen] of [
	["vim", "nano", "vim"],
	["", "nano", "nano"],
	["", "", "vi"],
] as const) {
	test(`open with editor: VISUAL=${visual}, EDITOR=${editor} chooses ${chosen}`, async () => {
		const root = "/home/k/proj";
		const world = makeWorld(
			{
				os: "linux",
				env: { HOME: "/home/k", TMUX: "/tmp/tmux-1000/default,1,0", VISUAL: visual, EDITOR: editor },
				cwd: root,
				top: "",
				dirs: { [root]: [["a b.md", "file"]] },
				...base,
			},
			{ open: "editor" },
		);
		await start(world);
		const ui = mount(world);
		await ui.post({ press: `${root}/a b.md` });
		await ui.press({ key: "nav-o" });
		await world.clock.settle();
		expect(world.ran).toContainEqual(["sh", "-c", TMUX_OPEN, "sh", `${root}/a b.md`, root, "", chosen]);
		expect(world.ran.some(a => a[0] === "editor")).toBe(false);
	});
}

for (const [surface, os] of [
	["terminal", "darwin"],
	["desktop", "darwin"],
	["terminal", "win32"],
] as const) {
	test(`open with editor in an unsupported environment: ${surface} on ${os} requests a toast without opening a file`, async () => {
		const root = os === "win32" ? "C:/Users/k/proj" : "/Users/k/proj";
		const env: Record<string, string> =
			os === "win32"
				? { OS: "Windows_NT", TMUX: "/tmp/tmux-501/default,1,0", EDITOR: "vim" }
				: { HOME: "/Users/k", EDITOR: "vim" };
		const world = makeWorld(
			{ os, env, cwd: root, top: "", dirs: { [root]: [["a.md", "file"]] }, ...base },
			{ open: "editor" },
		);
		await start(world);
		const ui = mount(world);
		world.ran.length = 0;
		await ui.post({ press: `${root}/a.md` });
		await ui.post({ press: `${root}/a.md` });
		await world.clock.settle();
		expect(world.ran.filter(a => a[0] !== "uname")).toEqual([
			[
				"toast",
				"Open with: editor requires tmux on Linux or macOS. Clear Open with to use the default app, or set a custom command.",
			],
		]);
	});
}

test("macOS: space on a file opens Quick Look, space on a folder still toggles it", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["a b.png", "file"],
				["sub", "dir"],
			],
			[`${root}/sub`]: [["c.txt", "file"]],
		},
		...base,
	});
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${root}/a b.png` });
	await clock.settle();
	await ui.post({ key: " " });
	await clock.settle();
	const look = ran.find(a => a[0] === "sh" && (a[2] ?? "").includes("qlmanage -p"));
	expect(look?.at(-1)).toBe(`${root}/a b.png`);
	expect(ran.some(a => a[0] === "open")).toBe(false);
	await ui.post({ press: `${root}/sub` });
	await clock.settle();
	await ui.post({ key: " " });
	await clock.settle();
	expect(ran.filter(a => a[0] === "sh" && (a[2] ?? "").includes("qlmanage")).length).toBe(1);
});

test("open with: a double-click and Enter run the configured command instead of the default app, inside tmux too", async () => {
	const root = "/Users/k/my proj";
	const world = makeWorld(
		{
			os: "darwin",
			env: { HOME: "/Users/k", TMUX: "/tmp/tmux-501/default,1,0", EDITOR: "nvim" },
			cwd: root,
			top: "",
			dirs: {
				[root]: [
					["a b.md", "file"],
					["c.md", "file"],
				],
			},
			...base,
			exits: { glow: [1, "glow: no such file\n"] },
		},
		{ open: 'glow -p {path} --dir "{dir}"' },
	);
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${root}/a b.md` });
	await ui.post({ press: `${root}/a b.md` });
	await clock.settle();
	expect(ran).toContainEqual(["glow", "-p", `${root}/a b.md`, "--dir", root]);
	expect(ran.some(a => a[0] === "open" || a.includes("nvim"))).toBe(false);
	expect(ran.some(a => a[0] === "toast" && (a[1] ?? "").includes("glow: no such file"))).toBe(true);
	await ui.post({ key: "down" });
	await ui.post({ key: "return" });
	await clock.settle();
	expect(ran).toContainEqual(["glow", "-p", `${root}/c.md`, "--dir", root]);
});

test("open with preview: a double-click shows the file in the pane, left goes back to the tree, arrows scroll, ↗ opens the default app inside tmux, a binary file shows a note", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld(
		{
			os: "darwin",
			env: { HOME: "/Users/k", TMUX: "/tmp/tmux-501/default,1,0", VISUAL: "nvim" },
			cwd: root,
			top: "",
			...base,
			dirs: {
				[root]: [
					["notes.md", "file"],
					["a.ts", "file"],
					["blob.bin", "file"],
				],
			},
			files: {
				[`${root}/notes.md`]: "# Title\r\n\nSome *notes*\u0007",
				[`${root}/a.ts`]: `const a = 1\n${"a++\n".repeat(60)}`,
				[`${root}/blob.bin`]: "PK\u0000\u0003",
			},
		},
		{ open: "preview" },
	);
	const { ran, clock, ctl } = world;
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${root}/notes.md` });
	await ui.post({ press: `${root}/notes.md` });
	await clock.settle();
	let shown = JSON.stringify(ui.drawn());
	expect(shown).toContain('# Title\\n\\nSome *notes*"');
	expect(shown).not.toContain("a.ts");
	expect(ran.some(a => a[0] === "open")).toBe(false);
	const sent = await ctl.promptSubmit("what is this?");
	expect(JSON.stringify(sent)).toContain(`${root}/notes.md`);
	await ui.press({ key: "back" });
	await clock.settle();
	expect(texts(ui)).toContain("a.ts");
	await ui.post({ press: `${root}/a.ts` });
	await ui.post({ press: `${root}/a.ts` });
	await clock.settle();
	shown = JSON.stringify(ui.drawn());
	expect(shown).toContain("const a = 1");
	expect(shown).toContain('"startLine":1');
	await ui.post({ key: "down" });
	await clock.settle();
	expect(JSON.stringify(ui.drawn())).toContain('"startLine":2');
	await ui.post({ key: "q" });
	await clock.settle();
	expect(JSON.stringify(ui.drawn())).toContain('"startLine":2');
	await ui.post({ key: "left" });
	await clock.settle();
	expect(texts(ui)).toContain("notes.md");
	await ui.post({ press: `${root}/a.ts` });
	await ui.post({ press: `${root}/a.ts` });
	await clock.settle();
	await ui.press({ key: "external" });
	await clock.settle();
	expect(ran).toContainEqual(["open", "--", `${root}/a.ts`]);
	await ui.press({ key: "back" });
	await ui.post({ press: `${root}/blob.bin` });
	await ui.post({ press: `${root}/blob.bin` });
	await clock.settle();
	shown = JSON.stringify(ui.drawn());
	expect(shown).toContain("binary file");
	expect(shown).not.toContain("PK");
	await ui.post({ key: "left" });
	await clock.settle();
	expect(texts(ui)).toContain("notes.md");
});

for (const [edit, env, expected] of [
	[
		"",
		{ HOME: "/Users/k", TMUX: "/tmp/tmux-501/default,1,0", VISUAL: "nvim" },
		["sh", "-c", TMUX_OPEN, "sh", "/Users/k/proj/a.ts", "/Users/k/proj", "3", "nvim"],
	],
	["code -g {path}:{line}", { HOME: "/Users/k" }, ["code", "-g", "/Users/k/proj/a.ts:3"]],
	["", { HOME: "/Users/k", VISUAL: "nvim" }, null],
] as const) {
	test(`open with preview: Ctrl+F/B and the f/b/j/k buttons scroll, e opens the file at the top line shown, Edit with "${edit}"${"TMUX" in env ? " in tmux" : ""}`, async () => {
		const root = "/Users/k/proj";
		const world = makeWorld(
			{
				os: "darwin",
				env,
				cwd: root,
				top: "",
				...base,
				dirs: { [root]: [["a.ts", "file"]] },
				files: { [`${root}/a.ts`]: `const a = 1\n${"a++\n".repeat(200)}` },
			},
			{ open: "preview", edit },
		);
		const { ran, clock } = world;
		await start(world);
		const ui = mount(world);
		await ui.post({ press: `${root}/a.ts` });
		await ui.post({ press: `${root}/a.ts` });
		await ui.post({ key: "down" });
		await ui.post({ key: "down" });
		await ui.post({ key: "f", ctrl: true });
		await clock.settle();
		const top = () => Number(/"startLine":(\d+)/.exec(JSON.stringify(ui.drawn()))?.[1]);
		expect(top()).toBeGreaterThan(4);
		await ui.post({ key: "b", ctrl: true });
		await clock.settle();
		expect(top()).toBe(3);
		await ui.post({ key: "f" });
		await clock.settle();
		expect(top()).toBeGreaterThan(4);
		await ui.post({ key: "b" });
		await clock.settle();
		expect(top()).toBe(3);
		await ui.press({ key: "pv-f" });
		await clock.settle();
		expect(top()).toBeGreaterThan(4);
		await ui.press({ key: "pv-b" });
		await ui.press({ key: "pv-j" });
		await ui.press({ key: "pv-k" });
		await clock.settle();
		expect(top()).toBe(3);
		if (expected !== null) expect(JSON.stringify(ui.drawn())).toContain('"label":"edit :3"');
		if (expected === null) {
			expect(ui.find({ key: "edit" })).toBeUndefined();
			await ui.post({ key: "e" });
			await clock.settle();
			expect(ran.some(a => a.includes("nvim") || a[0] === "code")).toBe(false);
		} else {
			await ui.post({ key: "e" });
			await clock.settle();
			expect(ran).toContainEqual([...expected]);
			const before = ran.length;
			await ui.press({ key: "edit" });
			await clock.settle();
			expect(ran.slice(before)).toContainEqual([...expected]);
		}
	});
}

test("a search jump into a folder the agent opened keeps it open under auto-collapse", async () => {
	const world = deepWorld({ collapse: "on" });
	await start(world);
	mount(world);
	await tool(world, { tool: "Read", file_path: `${DEEP}/x.ts` });
	await world.clock.settle();
	expect(world.ctl.tree.expanded).toContain(DEEP);
	await world.ctl.searchSubmit("y.ts");
	await world.clock.settle();
	expect(world.ctl.tree.cursor).toBe(`${DEEP}/y.ts`);
	await world.clock.advance(11_000);
	expect(world.ctl.tree.expanded).toContain(SRC);
	expect(world.ctl.tree.expanded).toContain(DEEP);
	expect(world.ctl.tree.cursor).toBe(`${DEEP}/y.ts`);
});

test("a search with no hit moves nothing, so the agent's folders around the cursor still auto-collapse", async () => {
	const world = deepWorld({ collapse: "on" });
	await start(world);
	mount(world);
	await world.ctl.promptSubmit("look at @src/deep/x.ts");
	await world.clock.settle();
	expect(world.ctl.tree.cursor).toBe(`${DEEP}/x.ts`);
	await world.ctl.searchSubmit("no-such-file");
	await world.clock.settle();
	await world.clock.advance(11_000);
	expect(world.ctl.tree.expanded).not.toContain(SRC);
});

test("a cancelled timer is let go: turning auto-collapse off and on again does not pile up timers", async () => {
	const world = deepWorld({ collapse: "on" });
	await start(world);
	const ui = mount(world);
	await world.ctl.promptSubmit("look at @src/deep/x.ts");
	await world.clock.settle();
	// The live timer count is private state with no observable symptom short of memory, so the test reads it directly.
	const ctl: unknown = world.ctl;
	const timers = () =>
		ctl && typeof ctl === "object" && "timers" in ctl && ctl.timers instanceof Set ? ctl.timers.size : -1;
	const before = timers();
	expect(before).toBeGreaterThan(0);
	for (let i = 0; i < 50; i++) for (const _ of [0, 1]) await ui.press({ key: "autocollapse" });
	expect(timers()).toBe(before);
	await world.clock.advance(11_000);
	expect(world.ctl.tree.expanded).not.toContain(SRC);
});

test("keys that do not move the cursor leave the agent's folders to auto-collapse: `a` turns it on and they close", async () => {
	const world = deepWorld();
	await start(world);
	const ui = mount(world);
	await world.ctl.promptSubmit("look at @src/deep/x.ts");
	await world.clock.settle();
	expect(world.ctl.tree.cursor).toBe(`${DEEP}/x.ts`);
	await world.clock.advance(11_000);
	for (const key of ["y", "p", "f", "b", "p"]) await ui.post({ key });
	expect(world.ctl.tree.expanded).toContain(SRC);
	await ui.post({ key: "a" });
	await world.clock.advance(1_000);
	expect(world.ctl.tree.expanded).not.toContain(SRC);
	expect(world.ctl.tree.expanded).not.toContain(DEEP);
});

test("open with on linux: the command runs detached, like the default opener", async () => {
	const root = "/home/k/proj";
	const world = makeWorld(
		{ os: "linux", env: { HOME: "/home/k" }, cwd: root, top: "", dirs: { [root]: [["a.pdf", "file"]] }, ...base },
		{ open: "evince {path}" },
	);
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${root}/a.pdf` });
	await ui.post({ press: `${root}/a.pdf` });
	await world.clock.settle();
	expect(world.ran).toContainEqual(["sh", "-c", LINUX_LAUNCH, "sh", "evince", `${root}/a.pdf`]);
});

test("open with preview: End shows the last screen, an edit reloads the file, a Markdown window keeps its line numbers, and a new session starts on the tree", async () => {
	const root = "/Users/k/proj";
	const body = Array.from({ length: 60 }, (_, i) => `line ${i}`);
	const doc = ["# Doc", "~~~sh", "```", ...body, "~~~", "after"].join("\n");
	const w: World = {
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: "",
		...base,
		dirs: {
			[root]: [
				["a.ts", "file"],
				["doc.md", "file"],
			],
		},
		files: { [`${root}/a.ts`]: body.join("\n"), [`${root}/doc.md`]: doc },
	};
	const world = makeWorld(w, { open: "preview" });
	const { clock } = world;
	await start(world);
	const ui = mount(world, paneSize(60, 20));
	await ui.post({ press: `${root}/a.ts` });
	await ui.post({ press: `${root}/a.ts` });
	await clock.settle();
	await ui.post({ key: "end" });
	await clock.settle();
	let shown = JSON.stringify(ui.drawn());
	expect(shown).toContain('"startLine":43');
	expect(shown).toContain("line 59");
	(w.files as Record<string, string>)[`${root}/a.ts`] = "changed\n";
	await tool(world, { tool: "Edit", file_path: `${root}/a.ts`, old_string: "a", new_string: "b" });
	await clock.settle();
	expect(JSON.stringify(ui.drawn())).toContain("changed");
	await ui.post({ key: "left" });
	await ui.post({ press: `${root}/doc.md` });
	await ui.post({ press: `${root}/doc.md` });
	await clock.settle();
	for (let i = 0; i < 4; i++) await ui.post({ key: "down" });
	await clock.settle();
	shown = JSON.stringify(ui.drawn());
	expect(shown).toContain('"text":"line 1\\nline 2');
	expect(shown).toContain('"startLine":5');
	ui.unmount();
	await start(world);
	const again = mount(world, paneSize(60, 20));
	await clock.settle();
	expect(texts(again)).toContain("doc.md");
});

test("an older directory listing never overwrites a newer one", async () => {
	const root = "/home/k/scratch";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["old.txt", "file"]] },
		...base,
		delays: {},
	};
	const world = makeWorld(w);
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	w.delays = { [root]: [1_000] };
	await ui.press({ key: "refresh" });
	w.dirs[root] = [["new.txt", "file"]];
	await ui.press({ key: "refresh" });
	await clock.settle();
	expect(texts(ui)).toContain("new.txt");
	await clock.advance(1_500);
	const shown = texts(ui);
	expect(shown).toContain("new.txt");
	expect(shown).not.toContain("old.txt");
});

test("a listing error keeps the cached rows and says so", async () => {
	const root = "/home/k/scratch";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.txt", "file"]] },
		...base,
	};
	const world = makeWorld(w);
	await start(world);
	const ui = mount(world);
	w.denied = [root];
	await ui.press({ key: "refresh" });
	await world.clock.settle();
	expect(texts(ui)).toContain(`"id":"${root}/a.txt"`);
	expect(world.ran.some(a => a[0] === "toast" && (a[1] ?? "").includes("could not list"))).toBe(true);
});

test("a cwd change moves the tree and drops the old selection before the next prompt", async () => {
	const a = "/home/k/repo-a";
	const b = "/home/k/repo-b";
	const c = "/home/k/repo-c";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: a,
		top: "",
		dirs: { [a]: [["a.txt", "file"]], [b]: [["b.txt", "file"]], [c]: [["c.txt", "file"]] },
		...base,
	};
	const world = makeWorld(w);
	const { clock, ctl } = world;
	await start(world);
	const ui = mount(world);
	await ui.post({ press: `${a}/a.txt` });
	await clock.settle();
	w.cwd = b;
	const sent = await ctl.promptSubmit("what is this?");
	expect(JSON.stringify(sent)).not.toContain(`${a}/a.txt`);
	await clock.settle();
	expect(texts(ui)).toContain("b.txt");
	w.cwd = c;
	ctl.cwdChanged();
	await clock.settle();
	expect(texts(ui)).toContain("c.txt");
});

test("open at start off: no pane at start, on a cwd change or a prompt, until /filetree opens it", async () => {
	const a = "/home/k/repo-a";
	const b = "/home/k/repo-b";
	const c = "/home/k/repo-c";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: a,
		top: "",
		dirs: { [a]: [["a.txt", "file"]], [b]: [["b.txt", "file"]], [c]: [["c.txt", "file"]] },
		...base,
	};
	const world = makeWorld(w, { start: "off" });
	const { clock, ctl, host } = world;
	const before = host.opens.length;
	await start(world);
	w.cwd = b;
	await ctl.promptSubmit("look at @b.txt");
	await clock.settle();
	w.cwd = c;
	ctl.cwdChanged();
	await clock.settle();
	await start(world);
	expect(host.opens.length).toBe(before);
	await ctl.command("", 200);
	await clock.settle();
	expect(host.opens.slice(before)).toContainEqual(expect.objectContaining({ focus: true }));
	const shown = host.opens.length;
	w.cwd = a;
	ctl.cwdChanged();
	await clock.settle();
	expect(host.opens.length).toBeGreaterThan(shown);
});

test("a background git push stays running until its task notification arrives", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: { [root]: [["a.txt", "file"]] },
		status: "## main\0",
		numstat: "",
		tool: e => ({
			result: {
				stdout: "",
				stderr: "",
				interrupted: false,
				backgroundTaskId: e.command === "git push" ? "b1" : "b2",
			},
		}),
	});
	const { clock, ctl } = world;
	await start(world);
	const ui = mount(world);
	await tool(world, { tool: "Bash", command: "git push", run_in_background: true });
	await clock.settle();
	expect(texts(ui)).toContain("pushing…");
	expect(texts(ui)).not.toContain("pushed");
	await ctl.promptSubmit(
		'<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "git push" completed (exit code 0)</summary>\n</task-notification>',
	);
	await clock.settle();
	expect(texts(ui)).toContain("pushed");
	await tool(world, { tool: "Bash", command: "git pull", run_in_background: true });
	await clock.settle();
	await ctl.promptSubmit(
		'<task-notification>\n<task-id>b2</task-id>\n<status>failed</status>\n<summary>Background command "git pull" failed with exit code 1</summary>\n</task-notification>',
	);
	await clock.settle();
	expect(texts(ui)).toContain("pull failed");
});

test("a failed Bash command still refreshes what it changed before failing", async () => {
	const root = "/home/k/proj";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["a.txt", "file"],
				["b.txt", "file"],
			],
		},
		status: "## main\0",
		numstat: "",
		tool: () => ({ isError: true, result: "Exit code 1" }),
	};
	const world = makeWorld(w);
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	expect(texts(ui)).toContain(`"id":"${root}/a.txt"`);
	const before = ran.filter(a => a.includes("status")).length;
	w.dirs[root] = [["b.txt", "file"]];
	await tool(world, { tool: "Bash", command: "rm a.txt && false" });
	await clock.settle();
	expect(ran.filter(a => a.includes("status")).length).toBeGreaterThan(before);
	expect(texts(ui)).not.toContain(`"id":"${root}/a.txt"`);
});

test("git activity is only certified by evidence: HEAD for commits, the exit code only for plain && chains", async () => {
	const root = "/home/k/proj";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: { [root]: [["a.txt", "file"]] },
		status: "## main\0",
		numstat: "",
		heads: ["abc1234def0"],
	};
	const world = makeWorld(w);
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await tool(world, { tool: "Bash", command: "git commit -m test || true" });
	await clock.settle();
	let shown = texts(ui);
	expect(shown).toContain("commit failed");
	expect(shown).not.toContain("committed");
	expect(ran.some(a => a.includes("diff-tree"))).toBe(false);
	w.heads = ["abc1234def0", "fed4321cba9"];
	await tool(world, { tool: "Bash", command: "git commit -m real" });
	await clock.settle();
	shown = texts(ui);
	expect(shown).toContain("committed");
	expect(shown).toContain("fed4321");
	await tool(world, { tool: "Bash", command: "git push; echo done" });
	await clock.settle();
	expect(texts(ui)).toContain("ran git push");
	await tool(world, { tool: "Bash", command: "git fetch && git status" });
	await clock.settle();
	expect(texts(ui)).toContain("fetched");
});

test("unknown git verbs count as writers and read-only commands skip git work", async () => {
	const root = "/home/k/proj";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["README.md", "file"],
				["gone.txt", "file"],
			],
		},
		status: "## main\0",
		numstat: "",
	};
	const world = makeWorld(w);
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	const statuses = () => ran.filter(a => a[0] === "git" && a.includes("status")).length;
	let before = statuses();
	await tool(world, { tool: "Bash", command: "cat README.md" });
	await tool(world, { tool: "Bash", command: "git status" });
	await clock.settle();
	expect(statuses()).toBe(before);
	expect(ran.some(a => a[0] === "find")).toBe(false);
	w.dirs[root] = [["README.md", "file"]];
	before = statuses();
	await tool(world, { tool: "Bash", command: "git clean -fd" });
	await clock.settle();
	expect(statuses()).toBeGreaterThan(before);
	expect(ran.some(a => a[0] === "find")).toBe(true);
	expect(texts(ui)).not.toContain("gone.txt");
});

test("search matches relative paths, and a refresh or a click in the tree picks up files added since the index was built", async () => {
	const root = "/home/k/proj";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["src", "dir"],
				["alpha.txt", "file"],
			],
			[`${root}/src`]: [["a.ts", "file"]],
		},
		status: "## main\0",
		numstat: "",
	};
	const world = makeWorld(w);
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await ui.input({ key: "q", text: "src/a.ts", kind: "change" });
	await clock.settle();
	expect(texts(ui)).toContain(`"id":"${root}/src/a.ts"`);
	await ui.input({ key: "q", text: "alpha", kind: "change" });
	await clock.settle();
	w.dirs[`${root}/src`] = [
		["a.ts", "file"],
		["beta.ts", "file"],
	];
	await ui.press({ key: "refresh" });
	await ui.input({ key: "q", text: "beta", kind: "change" });
	await clock.settle();
	expect(texts(ui)).toContain(`"id":"${root}/src/beta.ts"`);
	w.dirs[`${root}/src`] = [
		["a.ts", "file"],
		["beta.ts", "file"],
		["gamma.ts", "file"],
	];
	await clock.advance(2_500);
	await ui.post({ key: "down" });
	await clock.settle();
	await ui.input({ key: "q", text: "gamma", kind: "change" });
	await clock.settle();
	expect(texts(ui)).toContain(`"id":"${root}/src/gamma.ts"`);
});

test("a pinned path with dot segments resolves to the same folder", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: "/home/k",
		top: "",
		dirs: { [root]: [["a.ts", "file"]], [`${root}/src`]: [] },
		...base,
	});
	await start(world);
	const r = await world.ctl.command(`${root}/./src/..`, 200);
	expect(r).toContain("File tree on ~/proj.");
});

test("a written file whose name holds a newline still shimmers", async () => {
	const root = "/home/k/scratch";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["a\nb.ts", "file"],
				["c.txt", "file"],
			],
		},
		...base,
		find: `${root}/a\nb.ts\0`,
	});
	await start(world);
	const ui = mount(world);
	await tool(world, { tool: "Bash", command: 'touch "a\nb.ts"' });
	await world.clock.settle();
	expect(world.ran.find(a => a[0] === "find")).toContain("-print0");
	expect(texts(ui)).toContain(shimmerText("a\nb.ts", "orange"));
});

test("the pane takes its background from the Omarchy theme and follows a theme switch", async () => {
	const root = "/home/k/proj";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.ts", "file"]] },
		...base,
		theme: { toml: 'background = "#1e1e2e"\ndark_background = "#161622"\n', mtimeMs: 1 },
	};
	const world = makeWorld(w);
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(texts(ui)).toContain('"backgroundColor":"#161622"');
	w.theme = { toml: 'background = "#fafafa"\n', mtimeMs: 2 };
	await clock.advance(2_000);
	await clock.settle();
	const shown = texts(ui);
	expect(shown).toContain('"backgroundColor":"#fafafa"');
	expect(shown).not.toContain("#161622");
});

test("without an Omarchy theme the pane keeps the terminal background and nothing polls", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: { [root]: [["a.ts", "file"]] },
		...base,
	});
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	const stats = ran.filter(a => a[0] === "theme-stat").length;
	await clock.advance(10_000);
	await clock.settle();
	expect(ran.filter(a => a[0] === "theme-stat").length).toBe(stats);
	expect(texts(ui)).not.toContain('"backgroundColor":"#');
});

test("a light theme setting draws every color at AAA contrast, and a dark theme keeps the dark palette", async () => {
	const root = "/Users/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/Users/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["a.ts", "file"],
				["b.ts", "file"],
			],
		},
		status: "## main\0 M a.ts\0?? b.ts\0",
		numstat: "3\t1\ta.ts\0",
	});
	const { clock, host, ctl } = world;
	host.light = true;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	const light = texts(ui);
	expect(light).toContain('"activeBg":"#e2e6ec","hoverBg":"#f0f2f5"');
	for (const c of ["#1e3a8a", "#78350f", "#14532d", "#374151"]) expect(hasColor(light, c)).toBe(true);
	expect(light).toContain("#431407");
	expect(hasColor(light, "#5b9bd5")).toBe(false);
	host.light = false;
	ctl.themeChanged();
	await clock.settle();
	const dark = texts(ui);
	expect(dark).toContain('"activeBg":"#6b7280","hoverBg":"#3b3d41"');
	for (const c of ["#5b9bd5", "#e5c07b", "#98c379", "#808a96"]) expect(hasColor(dark, c)).toBe(true);
	expect(hasColor(dark, "#1e3a8a")).toBe(false);
});

test("size column: the header button cycles date, age, size, loc, files and back, folders are sized with du, an edit re-sizes its folders", async () => {
	const root = "/home/k/proj";
	const world = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: {
				[root]: [
					["src", "dir"],
					["README.md", "file"],
				],
				[`${root}/src`]: [["a.ts", "file"]],
			},
			status: "## main\0",
			numstat: "",
			du: { [`${root}/src`]: `2048\t${root}/src\n` },
		},
		{ column: "date" },
	);
	const { ran, clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(texts(ui)).toMatch(STAMP);
	expect(ran.some(a => a[0] === "du")).toBe(false);
	await ui.press({ key: "size" });
	await clock.settle();
	expect(texts(ui)).not.toMatch(STAMP);
	expect(texts(ui)).toContain(" 2023");
	expect(ran.some(a => a[0] === "du")).toBe(false);
	await ui.press({ key: "size" });
	await clock.settle();
	const sized = texts(ui);
	expect(sized).not.toMatch(STAMP);
	expect(sized).toContain(" 1 B");
	expect(sized).toContain(" 2.0 M");
	expect(ran).toContainEqual(["du", "-skxH", `${root}/src`]);
	const before = ran.filter(a => a[0] === "du").length;
	await tool(world, { tool: "Edit", file_path: `${root}/src/a.ts`, old_string: "a", new_string: "b" });
	await clock.settle();
	await ui.press({ key: "refresh" });
	await clock.settle();
	expect(ran.filter(a => a[0] === "du").length).toBeGreaterThan(before);
	for (const label of ["LOC", "# Files", "Modified"]) {
		await ui.press({ key: "size" });
		await clock.settle();
		expect(ui.tree().headerRow?.metric?.label).toBe(label);
	}
	expect(texts(ui)).toMatch(STAMP);
	expect(world.host.savedColumns).toEqual(["age", "size", "loc", "files", "date"]);
});

test("size column on Windows sums file sizes with fs.list instead of du", async () => {
	const root = "C:/Users/k/proj";
	const world = makeWorld(
		{
			os: "win32",
			env: { OS: "Windows_NT", USERPROFILE: "C:\\Users\\k" },
			cwd: root,
			top: "",
			dirs: {
				[root]: [["src", "dir"]],
				[`${root}/src`]: [
					["a.ts", "file"],
					["b.ts", "file"],
					["lib", "dir"],
				],
				[`${root}/src/lib`]: [["c.ts", "file"]],
			},
			...base,
		},
		{ column: "size" },
	);
	await start(world);
	const ui = mount(world);
	await world.clock.settle();
	expect(texts(ui)).toContain(" 3 B");
	expect(world.ran.some(a => a[0] === "du")).toBe(false);
});

test("a folder whose size job goes stale mid-run is sized again instead of waiting forever", async () => {
	const root = "/home/k/proj";
	const world = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: { [root]: [["src", "dir"]], [`${root}/src`]: [["a.ts", "file"]] },
			status: "## main\0",
			numstat: "",
			du: { [`${root}/src`]: `2048\t${root}/src\n` },
			duDelays: [1_000],
		},
		{ column: "size" },
	);
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	await tool(world, { tool: "Edit", file_path: `${root}/src/a.ts`, old_string: "a", new_string: "b" });
	await clock.settle();
	await clock.advance(1_500);
	await clock.settle();
	expect(texts(ui)).toContain(" 2.0 M");
});

test("on Windows a folder size does not walk into linked folders, like du", async () => {
	const root = "C:/Users/k/proj";
	const world = makeWorld(
		{
			os: "win32",
			env: { OS: "Windows_NT", USERPROFILE: "C:\\Users\\k" },
			cwd: root,
			top: "",
			dirs: {
				[root]: [["src", "dir"]],
				[`${root}/src`]: [
					["a.ts", "file"],
					["b.ts", "file"],
					["back", "dir"],
				],
				[`${root}/src/back`]: [
					["x", "file"],
					["y", "file"],
					["z", "file"],
					["w", "file"],
				],
			},
			links: ["/Users/k/proj/src/back"],
			...base,
		},
		{ column: "size" },
	);
	await start(world);
	const ui = mount(world);
	await world.clock.settle();
	const shown = texts(ui);
	expect(shown).toContain(" 2 B");
	expect(shown).not.toContain(" 6 B");
});

test("age column: files show how long ago they changed, the button moves on to sizes, e comes back to ages, and the ages move on with the clock", async () => {
	const root = "/home/k/proj";
	const now = 1_800_000_000_000;
	const world = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: {
				[root]: [
					["fresh.md", "file"],
					["recent.ts", "file"],
					["README.md", "file"],
				],
			},
			mtimes: { [`${root}/fresh.md`]: now - 30_000, [`${root}/recent.ts`]: now - 12 * 60_000 },
			status: "## main\0",
			numstat: "",
		},
		{ column: "age" },
	);
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	let shown = texts(ui);
	expect(shown).not.toMatch(STAMP);
	for (const label of [" now", " 12m", " 2023"]) expect(shown).toContain(label);
	await ui.press({ key: "size" });
	await clock.settle();
	shown = texts(ui);
	expect(shown).toContain(" 1 B");
	expect(shown).not.toContain(" 12m");
	await ui.post({ key: "e" });
	await clock.settle();
	expect(texts(ui)).toContain(" 12m");
	await clock.advance(3 * 60_000);
	await clock.settle();
	shown = texts(ui);
	expect(shown).toContain(" 3m");
	expect(shown).toContain(" 15m");
});

test("by default the right column says how long ago a file changed, also next to its line counts", async () => {
	const root = "/home/k/proj";
	const now = 1_800_000_000_000;
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: { [root]: [["a.ts", "file"]] },
		mtimes: { [`${root}/a.ts`]: now - 4 * 86_400_000 },
		status: "## main\0 M a.ts\0",
		numstat: "3\t1\ta.ts\0",
	});
	await start(world);
	const ui = mount(world);
	await world.clock.settle();
	const row = ui.tree().rows.rows.find(r => r.id === `${root}/a.ts`);
	const right = (row?.right ?? []).map(s => s.t).join("");
	expect(right).toContain(" 4d");
	expect(right).toContain(" +3");
	expect(texts(ui)).not.toMatch(STAMP);
});

const NEWEST = (ran: string[][]) => ran.filter(a => a[0] === "sh" && a[2] === NEWEST_SH);
const rightOf = (ui: Pane, id: string) =>
	(ui.tree().rows.rows.find(r => r.id === id)?.right ?? []).map(s => s.t).join("");

test("a folder's date is its newest file underneath, one scan dates the folders below it, and a write moves it on", async () => {
	const root = "/home/k/proj";
	const now = 1_800_000_000_000;
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [["src", "dir"]],
			[`${root}/src`]: [
				["a.ts", "file"],
				["lib", "dir"],
			],
			[`${root}/src/lib`]: [["b.ts", "file"]],
		},
		mtimes: { [`${root}/src/a.ts`]: now - 2 * 86_400_000, [`${root}/src/lib/b.ts`]: now - 5 * 3_600_000 },
		status: "## main\0",
		numstat: "",
	});
	const { clock, ran } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	expect(rightOf(ui, `${root}/src`)).toContain(" 5h");
	expect(NEWEST(ran)).toHaveLength(1);
	await ui.post({ press: `${root}/src` });
	await clock.settle();
	expect(rightOf(ui, `${root}/src/lib`)).toContain(" 5h");
	expect(NEWEST(ran)).toHaveLength(1);
	world.w.mtimes = { ...world.w.mtimes, [`${root}/src/a.ts`]: now };
	await tool(world, { tool: "Edit", file_path: `${root}/src/a.ts`, old_string: "a", new_string: "b" });
	await clock.settle();
	expect(rightOf(ui, `${root}/src`)).toContain(" now");
	expect(rightOf(ui, `${root}/src/lib`)).toContain(" 5h");
});

test("folder date scans skip heavy folders: node_modules is pruned below and dated only by its own files", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "darwin",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				["node_modules", "dir"],
				["src", "dir"],
			],
			[`${root}/node_modules`]: [["dep", "dir"]],
			[`${root}/node_modules/dep`]: [["index.js", "file"]],
			[`${root}/src`]: [["a.ts", "file"]],
		},
		status: "## main\0",
		numstat: "",
	});
	const { clock, ran } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	const scans = NEWEST(ran);
	expect(scans.map(a => a[4])).toEqual([`${root}/src`, `${root}/node_modules`]);
	expect(scans[0]?.slice(5, 9)).toEqual(["-f%m %N", "(", "-name", ".git"]);
	expect(scans[0]).toContain("node_modules");
	expect(scans[1]?.slice(5)).toEqual(["-f%m %N", "-maxdepth", "1"]);
	expect(rightOf(ui, `${root}/node_modules`)).not.toMatch(/\d/);
	expect(rightOf(ui, `${root}/src`)).toContain(" 2023");
});

test("a folder whose date scan keeps failing is tried three times, then stays blank without more scans", async () => {
	const root = "/home/k/proj";
	const world = makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: { [root]: [["src", "dir"]], [`${root}/src`]: [["a.ts", "file"]] },
		status: "## main\0",
		numstat: "",
		newestExit: 1,
	});
	const { clock, ran } = world;
	await start(world);
	const ui = mount(world);
	await clock.settle();
	await clock.advance(5 * 60_000);
	expect(NEWEST(ran)).toHaveLength(3);
	expect(rightOf(ui, `${root}/src`)).not.toMatch(/\d/);
	expect(ran.some(a => a[0] === "toast")).toBe(false);
});

test("on Windows a folder's date comes from listing it, without a shell", async () => {
	const root = "C:/Users/k/proj";
	const now = 1_800_000_000_000;
	const world = makeWorld({
		os: "win32",
		env: { OS: "Windows_NT", USERPROFILE: "C:\\Users\\k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [["src", "dir"]],
			[`${root}/src`]: [
				["a.ts", "file"],
				["node_modules", "dir"],
			],
			[`${root}/src/node_modules`]: [["new.js", "file"]],
		},
		mtimes: { "/Users/k/proj/src/a.ts": now - 3 * 3_600_000, "/Users/k/proj/src/node_modules/new.js": now },
		...base,
	});
	await start(world);
	const ui = mount(world);
	await world.clock.settle();
	expect(rightOf(ui, `${root}/src`)).toContain(" 3h");
	expect(NEWEST(world.ran)).toHaveLength(0);
});

for (const hints of ["on", "off"] as const) {
	test(`hints ${hints}: outside a repo the git init line ${hints === "on" ? "shows" : "is hidden and the tree takes its row"}`, async () => {
		const root = "/home/k/big";
		const names = Array.from(
			{ length: 60 },
			(_, i) => [`f${String(i).padStart(2, "0")}.txt`, "file"] as [string, "file"],
		);
		const world = makeWorld(
			{ os: "linux", env: { HOME: "/home/k" }, cwd: root, top: "", dirs: { [root]: names }, ...base },
			{ hints },
		);
		await start(world);
		const ui = mount(world, paneSize(60, 20));
		await world.clock.settle();
		const drawn = ui.drawn();
		expect(JSON.stringify(drawn).includes("git init")).toBe(hints === "on");
		expect(drawn.rows.rows.length).toBe(hints === "on" ? 15 : 16);
	});
}

for (const headers of ["on", "off"] as const) {
	test(`headers ${headers}: ${headers === "on" ? "a Name / Modified header row, Size with sizes, Git once there are changes" : "no header row and the tree takes its row"}`, async () => {
		const root = "/home/k/proj";
		const names = Array.from({ length: 30 }, (_, i) => [`f${i}.txt`, "file"] as [string, "file"]);
		const world = makeWorld(
			{
				os: "linux",
				env: { HOME: "/home/k" },
				cwd: root,
				top: root,
				dirs: { [root]: names },
				status: "## main\0",
				numstat: "",
			},
			{ headers },
		);
		await start(world);
		const ui = mount(world, paneSize(60, 20));
		await world.clock.settle();
		const shown = ui.tree();
		expect(shown.rows.rows.length).toBe(headers === "on" ? 15 : 16);
		if (headers === "off") {
			expect(shown.headerRow).toBeNull();
			return;
		}
		expect(shown.headerRow).toMatchObject({ name: { label: "Name" }, git: null, metric: { label: "Modified" } });
		await ui.press({ key: "size" });
		expect(ui.tree().headerRow?.metric?.label).toBe("Size");
		world.w.status = "## main\0 M f0.txt\0";
		world.w.numstat = "2\t0\tf0.txt\0";
		await ui.press({ key: "refresh" });
		await world.clock.settle();
		expect(ui.tree().headerRow?.git?.label).toMatch(/^Git/);
	});
}

const deepWorld = (options: Partial<Options> = {}) =>
	makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: "/home/k/proj",
			top: "/home/k/proj",
			dirs: {
				"/home/k/proj": [
					["src", "dir"],
					["docs", "dir"],
				],
				"/home/k/proj/src": [["deep", "dir"]],
				"/home/k/proj/src/deep": [
					["x.ts", "file"],
					["y.ts", "file"],
				],
				"/home/k/proj/docs": [["a.md", "file"]],
			},
			status: "## main\0",
			numstat: "",
		},
		options,
	);
const SRC = "/home/k/proj/src";
const DEEP = "/home/k/proj/src/deep";

test("auto-collapse on: folders opened for a read close 10 s after the agent last touched them", async () => {
	const world = deepWorld({ collapse: "on" });
	const { clock } = world;
	await start(world);
	mount(world);
	await tool(world, { tool: "Read", file_path: `${DEEP}/x.ts` });
	await clock.settle();
	expect(world.ctl.tree.expanded).toEqual(expect.arrayContaining([SRC, DEEP]));
	await clock.advance(6_000);
	await tool(world, { tool: "Read", file_path: `${DEEP}/y.ts` });
	await clock.settle();
	await clock.advance(6_000);
	expect(world.ctl.tree.expanded).toEqual(expect.arrayContaining([SRC, DEEP]));
	await clock.advance(5_000);
	expect(world.ctl.tree.expanded).not.toContain(SRC);
	expect(world.ctl.tree.expanded).not.toContain(DEEP);
});

test("auto-collapse leaves open the folders the user moved into, or opened and closed themselves", async () => {
	const world = deepWorld({ collapse: "on" });
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await tool(world, { tool: "Read", file_path: `${DEEP}/x.ts` });
	await clock.settle();
	await ui.post({ press: `${DEEP}/x.ts` });
	await clock.advance(20_000);
	expect(world.ctl.tree.expanded).toEqual(expect.arrayContaining([SRC, DEEP]));
	await tool(world, { tool: "Read", file_path: "/home/k/proj/docs/a.md" });
	await clock.settle();
	expect(world.ctl.tree.expanded).toContain("/home/k/proj/docs");
	await ui.post({ press: "/home/k/proj/docs" });
	expect(world.ctl.tree.expanded).not.toContain("/home/k/proj/docs");
	await clock.advance(1_000);
	await ui.post({ press: "/home/k/proj/docs" });
	await clock.advance(20_000);
	expect(world.ctl.tree.expanded).toContain("/home/k/proj/docs");
});

test("auto-collapse is off by default; the a key or the ◷ button turns it on and closes what is already past due", async () => {
	const world = deepWorld();
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	expect(ui.tree().header.buttons.find(b => b.id === "autocollapse")).toMatchObject({ label: "◷", dim: true });
	await tool(world, { tool: "Read", file_path: `${DEEP}/x.ts` });
	await clock.settle();
	await clock.advance(20_000);
	expect(world.ctl.tree.expanded).toEqual(expect.arrayContaining([SRC, DEEP]));
	await ui.post({ key: "a" });
	expect(ui.tree().header.buttons.find(b => b.id === "autocollapse")?.dim).toBe(false);
	await clock.advance(100);
	expect(world.ctl.tree.expanded).not.toContain(DEEP);
	await tool(world, { tool: "Read", file_path: `${DEEP}/y.ts` });
	await clock.settle();
	await ui.press({ key: "autocollapse" });
	await clock.advance(20_000);
	expect(world.ctl.tree.expanded).toContain(DEEP);
});

test("a cursor inside a folder that auto-collapses moves to the closed folder", async () => {
	const world = deepWorld({ collapse: "on" });
	const { clock } = world;
	await start(world);
	mount(world);
	await world.ctl.promptSubmit(`look at @src/deep/x.ts`);
	await clock.settle();
	expect(world.ctl.tree.cursor).toBe(`${DEEP}/x.ts`);
	await clock.advance(11_000);
	expect(world.ctl.tree.expanded).not.toContain(SRC);
	expect(world.ctl.tree.cursor).toBe(SRC);
});

test("auto-collapse never invents a selection, keeps one outside, and moves one inside to the closed folder", async () => {
	const none = deepWorld({ collapse: "on" });
	await start(none);
	const noneUi = mount(none);
	await none.ctl.promptSubmit("look at @src/deep/x.ts");
	await none.clock.settle();
	await none.clock.advance(11_000);
	expect(none.ctl.tree.cursor).toBe(SRC);
	expect(none.ctl.tree.selected).toBe("");
	expect(noneUi.tree().footer).toBeNull();
	expect(noneUi.tree().header.buttons.some(b => b.id === "unselect")).toBe(false);

	const outside = deepWorld({ collapse: "on" });
	await start(outside);
	const outsideUi = mount(outside);
	await outsideUi.post({ press: "/home/k/proj/docs" });
	await outsideUi.post({ press: "/home/k/proj/docs/a.md" });
	await outside.ctl.promptSubmit("look at @src/deep/x.ts");
	await outside.clock.settle();
	await outside.clock.advance(11_000);
	expect(outside.ctl.tree.expanded).not.toContain(SRC);
	expect(outside.ctl.tree.selected).toBe("/home/k/proj/docs/a.md");

	const inside = deepWorld({ collapse: "on" });
	await start(inside);
	const insideUi = mount(inside);
	await insideUi.post({ press: SRC });
	await insideUi.post({ press: DEEP });
	await insideUi.post({ press: `${DEEP}/x.ts` });
	await inside.clock.advance(1_000);
	await insideUi.post({ press: SRC });
	expect(inside.ctl.tree.expanded).not.toContain(SRC);
	await inside.ctl.promptSubmit("look at @src/deep/y.ts");
	await inside.clock.settle();
	await inside.clock.advance(11_000);
	expect(inside.ctl.tree.expanded).not.toContain(SRC);
	expect(inside.ctl.tree.selected).toBe(SRC);
});

test("a new tree root goes back to the auto-collapse setting", async () => {
	const world = deepWorld();
	const { clock } = world;
	await start(world);
	const ui = mount(world);
	await ui.post({ key: "a" });
	expect(world.ctl.autoCollapseOn).toBe(true);
	await ui.press({ key: "up" });
	await clock.settle();
	expect(world.ctl.autoCollapseOn).toBe(false);
	expect(ui.tree().header.buttons.find(b => b.id === "autocollapse")?.dim).toBe(true);
});

for (const os of ["linux", "win32"] as const) {
	test(`${os}: a failed file opener is visible`, async () => {
		const root = os === "linux" ? "/home/k/proj" : "C:/Users/k/proj";
		const world = makeWorld({
			os,
			env: os === "win32" ? { OS: "Windows_NT" } : { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: { [root]: [["dax.ts", "file"]] },
			...base,
			exits: { [os === "linux" ? "sh" : "powershell"]: [7, ""] },
		});
		await start(world);
		const ui = mount(world);
		await world.clock.settle();
		await ui.post({ press: `${root}/dax.ts` });
		await ui.post({ press: `${root}/dax.ts` });
		await world.clock.settle();
		expect(
			world.ran.some(
				a => a[0] === "toast" && a[1]?.includes(`could not open ${root}/dax.ts`) && a[1]?.includes("exit 7"),
			),
		).toBe(true);
	});
}

test("Windows: a commit run through the PowerShell tool shows as git activity", async () => {
	const root = "C:/Users/k/proj";
	const world = makeWorld({
		os: "win32",
		env: { OS: "Windows_NT", USERPROFILE: "C:\\Users\\k" },
		cwd: "C:\\Users\\k\\proj",
		top: root,
		dirs: { [root]: [["a.txt", "file"]] },
		status: "## main\0",
		numstat: "",
		heads: ["abc1234def0", "fed4321cba9"],
	});
	await start(world);
	const ui = mount(world);
	await tool(world, { tool: "PowerShell", command: "git commit -m real" });
	await world.clock.settle();
	const shown = texts(ui);
	expect(shown).toContain("committed");
	expect(shown).toContain("fed4321");
});

test("files a Grep or Glob search returns shimmer as reads, relative names resolved against the cwd", async () => {
	const root = "/home/k/proj";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["a.ts", "file"],
				["sub", "dir"],
			],
			[`${root}/sub`]: [["b.ts", "file"]],
		},
		...base,
	};
	w.tool = e =>
		e.tool === "Grep"
			? { result: { numFiles: 1, filenames: ["sub/b.ts"] } }
			: e.tool === "Glob"
				? { result: { numFiles: 1, filenames: [`${root}/a.ts`] } }
				: undefined;
	const world = makeWorld(w);
	await start(world);
	const ui = mount(world);
	await world.clock.settle();
	await tool(world, { tool: "Grep", pattern: "x" });
	await world.clock.settle();
	expect(texts(ui)).toContain(shimmerText("b.ts", "purple"));
	await tool(world, { tool: "Glob", pattern: "*.ts" });
	await world.clock.settle();
	expect(texts(ui)).toContain(shimmerText("a.ts", "purple"));
});
