import { describe, expect, test } from "bun:test";
import { DEFAULT_OPTIONS } from "../src/host";
import { ENTER, PaneApp } from "../src/pane/app";
import type { HostHooks } from "../src/pane/node-host";
import { stripSgr } from "../src/pane/render";
import {
	type Booted,
	boot,
	type FakeSizer,
	type FakeZellijSizer,
	frameText,
	mouse,
	rowWith,
	type SizerOpts,
	type ZellijOpts,
} from "./pane-harness";
import { NERD, type World } from "./world";

const root = "/w/proj";
const small = (extra: Partial<World> = {}): World => ({
	os: "linux",
	env: { HOME: "/home/k" },
	cwd: root,
	top: "",
	dirs: {
		[root]: [
			["sub", "dir"],
			["a.txt", "file"],
			["b.txt", "file"],
		],
		[`${root}/sub`]: [["x.txt", "file"]],
	},
	status: "",
	numstat: "",
	...extra,
});
const many = (n = 60): World => {
	const names = Array.from({ length: n }, (_, i) => `file${String(i).padStart(2, "0")}.txt`);
	return small({
		dirs: { [root]: names.map(name => [name, "file"] as [string, "file"]) },
		find: names.map(name => `${root}/${name}`).join("\0"),
	});
};

const flush = (b: Booted) => b.clock.settle();
const type = async (b: Booted, data: string) => {
	b.term.send(data);
	await flush(b);
};
const click = async (b: Booted, x: number, y: number, button = 0) => {
	await type(b, mouse.down(x, y, button));
	await type(b, mouse.up(x, y, button));
};
const clickRow = async (b: Booted, needle: string, button = 0) => click(b, 6, rowWith(b, needle), button);
const cursorHidden = (b: Booted) => {
	const all = b.term.writes.join("");
	return all.lastIndexOf("\x1b[?25l") > all.lastIndexOf("\x1b[?25h");
};

describe("startup", () => {
	test("hello enters the alternate screen, draws the first frame and answers ready", async () => {
		const b = await boot(small());
		expect(b.term.writes[0]).toBe(ENTER);
		expect(b.term.alternate).toBe(true);
		expect(b.term.modes.mouseTrackingMode).toBe("any");
		expect(b.term.modes.bracketedPasteMode).toBe(true);
		expect(b.term.modes.sendFocusMode).toBe(true);
		const screen = await b.term.screen();
		expect(screen[0]?.trimEnd().endsWith("X")).toBe(true);
		expect(screen[1]).toContain("proj");
		expect(screen.join("\n")).toContain("a.txt");
		expect(b.transport.sent).toEqual([{ t: "ready" }]);
	});

	test("frames are written inside synchronized-output brackets and only changed lines are repainted", async () => {
		const b = await boot(small());
		const first = b.term.writes.at(-1) ?? "";
		expect(first.startsWith("\x1b[?2026h")).toBe(true);
		expect(first.endsWith("\x1b[?2026l")).toBe(true);
		const before = b.term.writes.length;
		await type(b, "j");
		const delta = b.term.writes.slice(before).join("");
		const rewritten = [...delta.matchAll(/\x1b\[(\d+);1H/g)].map(m => Number(m[1]));
		expect(rewritten.length).toBeGreaterThan(0);
		expect(rewritten.length).toBeLessThan(6);
	});

	test("nerdHint switches to Nerd Font glyphs", async () => {
		expect(NERD.test((await (await boot(small())).term.screen()).join("\n"))).toBe(false);
		const hinted = await boot(small(), { options: { nerdHint: true } });
		expect(NERD.test((await hinted.term.screen()).join("\n"))).toBe(true);
	});
});

describe("selection and opening", () => {
	test("a click selects and emits `selected` once per change", async () => {
		const b = await boot(small());
		await clickRow(b, "a.txt");
		expect(b.transport.of("selected")).toEqual([{ t: "selected", path: `${root}/a.txt` }]);
		expect((await b.term.screen()).at(-1)).toContain("selected: a.txt");
		await clickRow(b, "a.txt");
		await clickRow(b, "b.txt");
		expect(b.transport.of("selected").map(m => m.path)).toEqual([`${root}/a.txt`, `${root}/b.txt`]);
		const unselect = frameText(b)[1]?.indexOf("⊘") ?? -1;
		await click(b, unselect, 1);
		expect(b.transport.of("selected").at(-1)).toEqual({ t: "selected", path: null });
	});

	test("a double click opens the file with the system opener", async () => {
		const b = await boot(small());
		await clickRow(b, "a.txt");
		await clickRow(b, "a.txt");
		expect(b.ran.some(a => a[0] === "sh" && a[2]?.includes("setsid -f -w") && a.at(-1) === `${root}/a.txt`)).toBe(
			true,
		);
	});

	test("a failing opener is reported as a toast message", async () => {
		const b = await boot(small({ exits: { sh: [7, ""] } }));
		await clickRow(b, "a.txt");
		await clickRow(b, "a.txt");
		expect(
			b.transport
				.of("toast")
				.some(m => m.text.includes(`could not open ${root}/a.txt`) && m.text.includes("exit 7")),
		).toBe(true);
	});

	test("right click copies the relative path, shift+right click the absolute one", async () => {
		const b = await boot(small());
		await clickRow(b, "a.txt", 2);
		await clickRow(b, "a.txt", 6);
		expect(b.host.copied).toEqual(["a.txt", `${root}/a.txt`]);
	});

	test("keys: k + l expands a folder, y copies the cursor's path", async () => {
		const b = await boot(small());
		await type(b, "k");
		await type(b, "l");
		expect(frameText(b).join("\n")).toContain("x.txt");
		await type(b, "y");
		expect(b.host.copied).toEqual(["sub"]);
		await type(b, "H");
		await type(b, "h");
		expect(frameText(b).join("\n")).not.toContain("x.txt");
	});
});

describe("tools and messages from omp", () => {
	test("a read shimmers the file, animates on the 90 ms tick and stops when the flash ends", async () => {
		const b = await boot(small());
		b.transport.emit({ t: "toolStart", call: { id: "1", kind: "read", path: `${root}/b.txt` }, cwd: root });
		b.transport.emit({ t: "toolEnd", id: "1", result: { isError: false }, cwd: root });
		await flush(b);
		const y = rowWith(b, "b.txt");
		const raw = () => b.app.frame?.lines[y] as string;
		const a = raw();
		expect(new Set([...a.matchAll(/38;2;(\d+;\d+;\d+)/g)].map(m => m[1])).size).toBeGreaterThan(1);
		await b.clock.advance(90);
		const c = raw();
		expect(stripSgr(c)).toBe(stripSgr(a));
		expect(c).not.toBe(a);
		await b.clock.advance(3000);
		const still = raw();
		await b.clock.advance(180);
		expect(raw()).toBe(still);
	});

	test("a tool that throws marks its git activity failed in the footer", async () => {
		const b = await boot(small({ top: root, status: "## main\0" }));
		b.transport.emit({ t: "toolStart", call: { id: "g", kind: "shell", command: "git push" }, cwd: root });
		await flush(b);
		expect((await b.term.screen()).at(-1)).toContain("pushing…");
		b.transport.emit({ t: "toolFailed", id: "g" });
		await flush(b);
		expect((await b.term.screen()).at(-1)).toContain("push failed");
	});

	test("/filetree is answered with a reply carrying the command id", async () => {
		const b = await boot(small());
		b.transport.emit({ t: "command", args: "", columns: 100, id: 7 });
		b.transport.emit({ t: "command", args: "", columns: 150, id: 8 });
		await flush(b);
		const replies = b.transport.of("reply");
		expect(replies[0]).toEqual({
			t: "reply",
			id: 7,
			text: "filetree shows in the sidebar, which needs a terminal at least 110 columns wide. Widen it, then run /filetree.",
		});
		expect(replies[1]).toEqual({ t: "reply", id: 8, text: "File tree on /w/proj (follows the cwd)." });
	});

	test("cwd and restart messages move the tree", async () => {
		const other = "/w/other";
		const b = await boot(small({ dirs: { [root]: [["a.txt", "file"]], [other]: [["z.txt", "file"]] } }));
		b.transport.emit({ t: "cwd", cwd: other });
		await flush(b);
		expect(frameText(b).join("\n")).toContain("z.txt");
		b.w.cwd = root;
		b.transport.emit({ t: "restart", source: "clear", cwd: root });
		await flush(b);
		expect(frameText(b).join("\n")).toContain("a.txt");
	});

	test("a light colour scheme message repaints with the light palette", async () => {
		const b = await boot(small());
		expect(b.app.frame?.lines[1]).toContain("38;2;91;155;213");
		b.transport.emit({ t: "light", light: true });
		await flush(b);
		expect(b.app.frame?.lines[1]).toContain("38;2;30;58;138");
	});

	test("an auto-collapse after an @-mention reports no selection to omp", async () => {
		const b = await boot(small(), { options: { collapse: "on" } });
		b.transport.emit({ t: "prompt", text: "look at @sub/x.txt", cwd: root });
		await flush(b);
		expect(b.app.ctl?.tree.expanded).toContain(`${root}/sub`);
		await b.clock.advance(11_000);
		expect(b.app.ctl?.tree.expanded).not.toContain(`${root}/sub`);
		expect(b.transport.of("selected")).toEqual([]);
		expect(frameText(b).some(l => l.includes("selected:"))).toBe(false);
	});

	test("a prompt message is accepted and the selected file stays reported", async () => {
		const b = await boot(small());
		await clickRow(b, "a.txt");
		b.transport.emit({ t: "prompt", text: "look at @b.txt", cwd: root });
		await flush(b);
		expect(b.transport.of("selected")).toHaveLength(1);
		expect(b.app.ctl?.tree.cursor).toBe(`${root}/b.txt`);
	});
});

describe("scrolling", () => {
	test("the wheel scrolls three rows per notch", async () => {
		const b = await boot(many());
		expect(frameText(b)[6]).toContain("file00.txt");
		await type(b, mouse.wheel(5, 10));
		expect(frameText(b)[6]).toContain("file03.txt");
		await type(b, mouse.wheel(5, 10));
		expect(frameText(b)[6]).toContain("file06.txt");
		await type(b, mouse.wheel(5, 10, false));
		expect(frameText(b)[6]).toContain("file03.txt");
	});

	test("dragging the scrollbar follows the pointer and stops on release", async () => {
		const b = await boot(many());
		const last = b.term.columns - 1;
		await type(b, mouse.down(last, 29));
		expect(frameText(b)[6]).toContain("file36.txt");
		await type(b, mouse.move(last, 6, 32));
		expect(frameText(b)[6]).toContain("file00.txt");
		await type(b, mouse.up(last, 6));
		await type(b, mouse.move(last, 29, 35));
		expect(frameText(b)[6]).toContain("file00.txt");
	});

	test("a click does not move the view", async () => {
		const b = await boot(many());
		await type(b, mouse.wheel(5, 10));
		const first = frameText(b)[6];
		await clickRow(b, "file10.txt");
		expect(frameText(b)[6]).toBe(first);
	});
});

describe("split preview", () => {
	const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
	const files = { [`${root}/a.txt`]: long, [`${root}/b.txt`]: "bee" };

	test("p shows the file under the cursor at the bottom, f and b page it, a folder hides it, p hides it again", async () => {
		const b = await boot(small({ files }));
		await clickRow(b, "a.txt");
		await type(b, "p");
		let text = frameText(b);
		const title = text.findIndex(l => /^a\.txt\s+1–11\/40$/.test(l));
		expect(title).toBeGreaterThan(0);
		expect(text[title - 1]).toMatch(/^─+$/);
		expect(text[title + 1]).toMatch(/^ 1 line 1\s*│?┃?$/);
		expect(text.at(-1)).toContain("selected: a.txt");
		expect(b.app.ctl?.tree.split).toBe(true);
		await type(b, "f");
		text = frameText(b);
		expect(text.find(l => l.startsWith("a.txt"))).toMatch(/11–21\/40$/);
		await type(b, "b");
		expect(frameText(b).find(l => l.startsWith("a.txt"))).toMatch(/1–11\/40$/);
		await clickRow(b, "sub");
		expect(frameText(b).some(l => /^─+$/.test(l))).toBe(false);
		await clickRow(b, "b.txt");
		expect(frameText(b).some(l => l.startsWith("1 bee"))).toBe(true);
		await type(b, "p");
		expect(frameText(b).some(l => l.startsWith("1 bee"))).toBe(false);
	});

	test("paging a Markdown file past an opening code fence keeps each line's own number", async () => {
		// Line 3 opens a fence that never closes in the window; line n reads `Ln`.
		const md = ["# T", "", "```ts", ...Array.from({ length: 37 }, (_, i) => `L${i + 4}`)].join("\n");
		const b = await boot(small({ dirs: { [root]: [["doc.md", "file"]] }, files: { [`${root}/doc.md`]: md } }), {
			options: { split: "bottom" },
		});
		await clickRow(b, "doc.md");
		await type(b, "p");
		await type(b, "f");
		const text = frameText(b);
		const title = text.findIndex(l => l.startsWith("doc.md") && /\d+–\d+\/\d+$/.test(l));
		expect(text[title]).toMatch(/11–21\/40$/);
		expect(text[title + 1]).toMatch(/^11 L11\b/);
		expect(text[title + 11]).toMatch(/^21 L21\b/);
	});

	test("split top puts it under the header; the wheel over it scrolls the file, not the tree", async () => {
		const b = await boot(small({ files }), { options: { split: "top" } });
		await clickRow(b, "a.txt");
		await type(b, "p");
		const text = frameText(b);
		expect(text[2]).toMatch(/^a\.txt\s+1–11\/40$/);
		expect(text[14]).toMatch(/^─+$/);
		await type(b, mouse.wheel(5, 6));
		expect(frameText(b)[2]).toMatch(/4–14\/40$/);
		expect(b.app.ctl?.tree.scroll ?? 0).toBe(0);
	});

	test("a write to the shown file refreshes the split; a pane too short for it keeps the whole tree", async () => {
		const w = small({ files: { ...files } });
		const b = await boot(w);
		await clickRow(b, "b.txt");
		await type(b, "p");
		expect(frameText(b).some(l => l.startsWith("1 bee"))).toBe(true);
		w.files = { ...w.files, [`${root}/b.txt`]: "wasp" };
		b.transport.emit({ t: "toolStart", call: { id: "w", kind: "write", path: `${root}/b.txt` }, cwd: root });
		b.transport.emit({ t: "toolEnd", id: "w", result: { isError: false }, cwd: root });
		await flush(b);
		expect(frameText(b).some(l => l.startsWith("1 wasp"))).toBe(true);
		b.term.resize(48, 14);
		await flush(b);
		expect(frameText(b).some(l => l.startsWith("1 wasp"))).toBe(false);
		expect(b.app.ctl?.tree.split).toBe(true);
	});

	test("a write while the split is still reading the file shows the written text, not the older read", async () => {
		const w = small({ files: { ...files }, readDelays: { [`${root}/b.txt`]: [500] } });
		const b = await boot(w);
		await clickRow(b, "b.txt");
		await type(b, "p");
		await flush(b);
		expect(w.readDelays?.[`${root}/b.txt`]).toEqual([]);
		w.files = { ...w.files, [`${root}/b.txt`]: "wasp" };
		b.transport.emit({ t: "toolStart", call: { id: "w", kind: "write", path: `${root}/b.txt` }, cwd: root });
		await flush(b);
		b.transport.emit({ t: "toolEnd", id: "w", result: { isError: false }, cwd: root });
		await b.clock.advance(1_000);
		await flush(b);
		expect(frameText(b).some(l => l.startsWith("1 wasp"))).toBe(true);
		expect(frameText(b).some(l => l.startsWith("1 bee"))).toBe(false);
	});
});

const longName = "a-file-name-long-enough-to-need-more-room.txt";
const deep = () =>
	small({
		dirs: {
			[root]: [
				["sub", "dir"],
				["a.txt", "file"],
			],
			[`${root}/sub`]: [[longName, "file"]],
		},
	});
const widths = (b: Booted) => b.transport.of("width").map(m => m.columns);

describe("auto-sizing (tmux)", () => {
	test("the pane fits the tree at start, grows when a long name shows, within its size, asking only on changes", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200 } });
		await b.clock.advance(1);
		expect(b.sizer?.resizes).toEqual([30]);
		expect(b.term.columns).toBe(30);
		await b.clock.advance(2_000);
		expect(b.sizer?.resizes).toEqual([30]);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		const wide = b.sizer?.resizes.at(-1) ?? 0;
		expect(wide).toBeGreaterThan(longName.length + 2);
		expect(wide).toBeLessThanOrEqual(60);
		expect(frameText(b).some(l => l.includes(longName))).toBe(true);
		await b.clock.advance(5_000);
		expect(b.sizer?.resizes).toHaveLength(2);
		expect(b.transport.of("width")).toEqual([]);
	});

	test("the size limit caps the width; folding the long name away shrinks it again", async () => {
		const b = await boot(deep(), { autosize: { size: 0.2, window: 200 } });
		await b.clock.advance(1);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(b.sizer?.resizes.at(-1)).toBe(40);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(b.sizer?.resizes.at(-1)).toBe(30);
	});

	const fitted = async (opts: SizerOpts = {}) => {
		const b = await boot(deep(), { autosize: { size: 0.2, window: 200, ...opts } });
		await b.clock.advance(1_000);
		expect(b.term.columns).toBe(30);
		if (!b.sizer) throw new Error("no sizer");
		return { b, sizer: b.sizer };
	};

	test("a drag 50 ms after the pane's own resize is the user's: saved once, and fitting stops", async () => {
		const { b, sizer } = await fitted();
		await clickRow(b, "sub");
		await b.clock.advance(500);
		expect(sizer.resizes).toEqual([30, 40]);
		await b.clock.advance(50);
		b.term.resize(50, 30);
		await b.clock.advance(1_500);
		expect(widths(b)).toEqual([50]);
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(sizer.resizes).toEqual([30, 40]);
		expect(b.term.columns).toBe(50);
	});

	test("a drag the other way while tmux has not applied the pane's request is the user's", async () => {
		const { b, sizer } = await fitted();
		sizer.opts.ignore = true;
		await clickRow(b, "sub");
		await b.clock.advance(500);
		expect(sizer.resizes).toEqual([30, 40]);
		await b.clock.advance(300);
		b.term.resize(25, 30);
		await b.clock.advance(1_500);
		expect(widths(b)).toEqual([25]);
		sizer.opts.ignore = false;
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(sizer.resizes).toEqual([30, 40]);
		expect(b.term.columns).toBe(25);
	});

	test("a request tmux ignores is not repeated, and a later drag is still the user's", async () => {
		const { b, sizer } = await fitted();
		sizer.opts.ignore = true;
		await clickRow(b, "sub");
		await b.clock.advance(5_000);
		expect(sizer.resizes).toEqual([30, 40]);
		expect(widths(b)).toEqual([]);
		b.term.resize(35, 30);
		await b.clock.advance(1_500);
		expect(widths(b)).toEqual([35]);
	});

	test("a width tmux ignored is asked again once the window changes", async () => {
		const { b, sizer } = await fitted();
		sizer.opts.ignore = true;
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(sizer.resizes).toEqual([30, 40]);
		sizer.opts.ignore = false;
		sizer.windowWidth = 201; // still a 40-column cap
		b.term.resize(30, 20);
		await b.clock.advance(2_000);
		expect(sizer.resizes).toEqual([30, 40, 40]);
		expect(b.term.columns).toBe(40);
		expect(b.transport.of("width")).toEqual([]);
	});

	test("a height-only settle before tmux applies the pane's request leaves the request the pane's own", async () => {
		const { b, sizer } = await fitted({ delay: 300 });
		await clickRow(b, "sub");
		await b.clock.advance(500);
		expect(sizer.resizes).toEqual([30, 40]);
		await b.clock.advance(10);
		b.term.resize(30, 20);
		await b.clock.advance(1_500);
		expect(b.term.columns).toBe(40);
		expect(widths(b)).toEqual([]);
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(sizer.resizes.at(-1)).toBe(30);
	});

	test("a resize by hand stops auto-sizing for this pane and is saved once, against the window width", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200 } });
		await b.clock.advance(2_000);
		b.term.resize(44, 30);
		b.term.resize(45, 30);
		await b.clock.advance(1_500);
		expect(b.transport.of("width")).toEqual([{ t: "width", columns: 45, of: 200 }]);
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(b.sizer?.resizes).toEqual([30]);
		expect(b.term.columns).toBe(45);
	});

	test("a window resize fits the pane again without saving a width", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200 } });
		await b.clock.advance(1);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		const sizer = b.sizer as NonNullable<typeof b.sizer>;
		sizer.windowWidth = 100;
		b.term.resize(40, 30);
		await b.clock.advance(1_500);
		expect(sizer.resizes.at(-1)).toBe(30);
		expect(b.transport.of("width")).toEqual([]);
	});

	test("a change of height only (status line, vertical split) keeps auto-sizing and saves no width", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200 } });
		await b.clock.advance(2_000);
		b.term.resize(b.term.columns, 20);
		await b.clock.advance(2_000);
		expect(b.transport.of("width")).toEqual([]);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(b.sizer?.resizes.length).toBe(2);
		expect(b.term.columns).toBeGreaterThan(30);
	});

	test("tmux granting fewer columns than asked is not a resize by hand, and the pane does not ask again", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200, max: 40 } });
		await b.clock.advance(1);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(b.sizer?.resizes).toEqual([30, 60]);
		expect(b.term.columns).toBe(40);
		// The wanted width changes (sizes on, then off) but still exceeds what tmux grants.
		for (let i = 0; i < 4; i++) {
			await b.app.ctl?.pressHeader("size");
			await b.clock.advance(1_000);
		}
		expect(b.sizer?.resizes).toEqual([30, 60]);
		expect(b.transport.of("width")).toEqual([]);
		const sizer = b.sizer as NonNullable<typeof b.sizer>;
		sizer.windowWidth = 100;
		b.term.resize(41, 30);
		await b.clock.advance(1_500);
		expect(sizer.resizes.at(-1)).toBe(30);
	});

	test("where the pane cannot resize itself, or a resize fails, auto-sizing stays quiet", async () => {
		const none = await boot(deep(), { autosize: { size: 0.3, window: null } });
		await none.clock.advance(1_000);
		expect(none.term.columns).toBe(48);
		const failing = await boot(deep(), { autosize: { size: 0.3, window: 200, failResize: true } });
		await failing.clock.advance(1);
		await clickRow(failing, "sub");
		await failing.clock.advance(2_000);
		expect(failing.sizer?.resizes).toEqual([30]);
		for (const b of [none, failing]) expect(b.transport.of("toast")).toEqual([]);
	});

	test("a fit falling due while a resize by hand is judged waits for the judgement: one width, the user's", async () => {
		const { b, sizer } = await fitted({ windowMs: 340 });
		await clickRow(b, "sub"); // a fit falls due 500 ms from now
		await b.clock.advance(100);
		b.term.resize(60, 30); // settles at +250 and reads the window until +590
		await b.clock.advance(3_000);
		expect(sizer.resizes).toEqual([30]);
		expect(widths(b)).toEqual([60]);
		expect(b.term.columns).toBe(60);
	});

	// The pane is resized as it starts (a layout settling, the glue): tmux already reports its new width, 40 columns,
	// while the program still has 80; the resize reaches the program 30 ms later.
	const resizedAtStart = async (windowMs?: number) => {
		const b = await boot(deep(), { columns: 80, autosize: { size: 0.3, window: 200, pane: 40, windowMs } });
		const sizer = b.sizer as FakeSizer;
		await b.clock.advance(30);
		sizer.opts.pane = undefined;
		b.term.resize(40, 30);
		await b.clock.advance(2_000);
		return { b, sizer };
	};

	test("a start whose window read saw the pane's next width is tried again when that resize settles", async () => {
		const { b, sizer } = await resizedAtStart();
		expect(sizer.resizes).toEqual([30]);
		expect(b.term.columns).toBe(30);
		expect(widths(b)).toEqual([]);
		// Reads: at the start, at the settle of that resize (the read every settle of a new width makes), and at the
		// settle of the pane's own landing.
		expect(sizer.queries).toBe(3);
	});

	test("a resize that reaches the program during the first window read is not the user's: fitting goes on", async () => {
		const { b, sizer } = await resizedAtStart(50);
		expect(sizer.resizes).toEqual([30]);
		expect(b.term.columns).toBe(30);
		expect(widths(b)).toEqual([]);
	});

	test("a resize by hand long after a start that found no window is the user's: reported once, no fit starts", async () => {
		const b = await boot(deep(), { columns: 80, autosize: { size: 0.3, window: 200, pane: 40 } });
		const sizer = b.sizer as FakeSizer;
		await b.clock.advance(2_000);
		sizer.opts.pane = undefined;
		b.term.resize(50, 30);
		await b.clock.advance(3_000);
		expect(sizer.resizes).toEqual([]);
		expect(widths(b)).toEqual([50]);
		expect(b.term.columns).toBe(50);
	});
});

describe("auto-sizing (Zellij)", () => {
	// A pane 78 columns wide in a 157-column tab: Zellij steps 7.85 columns (5%), and `skew` makes it land a column off
	// the sizer's own arithmetic, the way Zellij's layout rounding does.
	const zellij = async (opts: ZellijOpts = {}, size = 0.3) => {
		const b = await boot(deep(), { columns: 78, autosize: { size, window: 157, zellij: { skew: 0.6, ...opts } } });
		await b.clock.advance(2_000);
		if (!b.zellij) throw new Error("no sizer");
		return { b, z: b.zellij };
	};

	test("the pane fits in steps, and its own landings a column off the asked width are not resizes by hand", async () => {
		const { b, z } = await zellij();
		expect(z.requests).toEqual([31]);
		expect(z.steps).toBe(6);
		expect(b.term.columns).toBe(32);
		// The tree wants more than the cap (47): two steps would show 48, so one is asked; it lands on 39, under its
		// estimate, and from there one more step to 47 still fits.
		await clickRow(b, "sub");
		await b.clock.advance(1_500);
		expect(z.requests).toEqual([31, 40, 47]);
		expect(b.term.columns).toBe(47);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(z.requests).toEqual([31, 40, 47, 31]);
		expect(b.term.columns).toBe(32);
		await b.clock.advance(5_000);
		expect(z.steps).toBe(10);
		expect(widths(b)).toEqual([]);
	});

	test("within half a step of the width the tree wants the pane stays put, however often the want changes", async () => {
		// size 0.27: at most 42 columns, half a step above the 39 the grown pane lands on.
		const { b, z } = await zellij({}, 0.27);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(z.requests).toEqual([31, 40]);
		expect(b.term.columns).toBe(39);
		for (let i = 0; i < 4; i++) {
			await b.app.ctl?.pressHeader("size");
			await b.clock.advance(1_000);
		}
		expect(z.requests).toEqual([31, 40]);
		expect(widths(b)).toEqual([]);
	});

	test("steps that settle one by one are judged once the landing is read back; nothing else is asked meanwhile", async () => {
		const b = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { skew: 0.6, stepMs: 300 } },
		});
		await b.clock.advance(1);
		// The tree grows while the first fit is still stepping (six steps, 300 ms each: settles happen in between).
		await clickRow(b, "sub");
		await b.clock.advance(1_000);
		expect(b.zellij?.requests).toEqual([31]);
		await b.clock.advance(3_000);
		expect(b.zellij?.requests).toEqual([31, 40, 47]);
		expect(b.term.columns).toBe(47);
		expect(widths(b)).toEqual([]);
	});

	test("a window resize fits the pane again in steps without saving a width", async () => {
		const { b, z } = await zellij();
		z.windowWidth = 100;
		b.term.resize(20, 30); // Zellij scales the pane with the window
		await b.clock.advance(1_500);
		expect(z.requests).toEqual([31, 30]);
		expect(b.term.columns).toBe(31);
		expect(widths(b)).toEqual([]);
	});

	test("a resize by hand right after the pane's own landing is the user's, even between the old and new width", async () => {
		const { b, z } = await zellij();
		await clickRow(b, "sub");
		await b.clock.advance(500);
		expect(z.requests).toEqual([31, 40]);
		expect(b.term.columns).toBe(39);
		await b.clock.advance(50);
		b.term.resize(35, 30);
		await b.clock.advance(1_500);
		expect(b.transport.of("width")).toEqual([{ t: "width", columns: 35, of: 157 }]);
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(z.requests).toEqual([31, 40]);
		expect(b.term.columns).toBe(35);
	});

	test("a resize by hand later stops auto-sizing for this pane and is saved once", async () => {
		const { b, z } = await zellij();
		await b.clock.advance(2_000);
		b.term.resize(40, 30);
		await b.clock.advance(1_500);
		expect(b.transport.of("width")).toEqual([{ t: "width", columns: 40, of: 157 }]);
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(z.requests).toEqual([31]);
		expect(b.term.columns).toBe(40);
	});

	test("a grow cut short by the cap that lands under its estimate takes the step that still fits, then stays", async () => {
		// A 202-column tab, at most 91 wide (size 0.45), the pane at 31 and a tree that wants 93: six steps would show 92,
		// so five are asked (82), and Zellij, 0.42 under what it shows, lands them on 81. One more step shows 91.
		const wide = `${"n".repeat(76)}.txt`;
		const b = await boot(
			small({
				dirs: {
					[root]: [
						[wide, "file"],
						["a.txt", "file"],
					],
				},
			}),
			{
				columns: 31,
				autosize: { size: 0.45, window: 202, zellij: { skew: -0.42 } },
			},
		);
		await b.clock.advance(3_000);
		expect(b.zellij?.requests).toEqual([82, 91]);
		expect(b.term.columns).toBe(91);
		for (let i = 0; i < 4; i++) {
			await b.app.ctl?.pressHeader("size");
			await b.clock.advance(1_000);
		}
		expect(b.zellij?.requests).toEqual([82, 91]);
		expect(widths(b)).toEqual([]);
	});

	test("a request that moves nothing (the neighbour at its minimum) is not repeated until the window changes", async () => {
		const { b, z } = await zellij({ max: 35 });
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(z.requests).toEqual([31, 40]);
		expect(b.term.columns).toBe(32);
		for (let i = 0; i < 4; i++) {
			await b.app.ctl?.pressHeader("size");
			await b.clock.advance(1_000);
		}
		expect(z.requests).toEqual([31, 40]);
		expect(widths(b)).toEqual([]);
		z.opts.max = undefined;
		z.windowWidth = 160;
		b.term.resize(33, 30);
		await b.clock.advance(1_500);
		expect(z.requests).toEqual([31, 40, 41]);
		expect(b.term.columns).toBe(42);
		expect(widths(b)).toEqual([]);
	});

	test("where Zellij cannot resize the pane (before 0.44.0, nothing beside it) or a resize fails, it stays quiet", async () => {
		const none = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { noWindow: true } },
		});
		await none.clock.advance(2_000);
		expect(none.zellij?.requests).toEqual([]);
		expect(none.term.columns).toBe(78);
		const failing = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { failResize: true } },
		});
		await failing.clock.advance(1);
		await clickRow(failing, "sub");
		await failing.clock.advance(2_000);
		expect(failing.zellij?.requests).toEqual([31]);
		expect(failing.term.columns).toBe(78);
		for (const b of [none, failing]) {
			expect(b.transport.of("toast")).toEqual([]);
			expect(widths(b)).toEqual([]);
		}
	});

	test("a resize by hand where Zellij reads no window (pane floated, alone in its tab) saves no width", async () => {
		const b = await boot(deep(), { columns: 78, autosize: { size: 0.3, window: 157, zellij: { noWindow: true } } });
		await b.clock.advance(2_000);
		b.term.resize(60, 30);
		await b.clock.advance(1_500);
		expect(widths(b)).toEqual([]);
	});

	test("a fit falling due while a resize by hand is judged waits for the judgement: one width, the user's", async () => {
		const { b, z } = await zellij({ windowMs: 340 });
		await clickRow(b, "sub"); // a fit falls due 500 ms from now
		await b.clock.advance(100);
		b.term.resize(60, 30); // settles at +250 and reads the window until +590
		await b.clock.advance(3_000);
		expect(z.requests).toEqual([31]);
		expect(widths(b)).toEqual([60]);
		expect(b.term.columns).toBe(60);
	});

	test("the settles of slow steps are judged once, with one window read", async () => {
		const b = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { skew: 0.6, stepMs: 400 } },
		});
		await b.clock.advance(5_000);
		expect(b.zellij?.requests).toEqual([31]);
		expect(b.term.columns).toBe(32);
		// One read to start fitting, one for the judgement of the landing (a window change in the same settle refits).
		expect(b.zellij?.queries).toBe(2);
		expect(widths(b)).toEqual([]);
	});

	// Six 300 ms steps from 78 down to 31: the pane is at 71, 63, 55 after the steps at 0, 300 and 600 ms.
	const stepping = async () => {
		const b = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { skew: 0.6, stepMs: 300 } },
		});
		await b.clock.advance(650);
		if (!b.zellij) throw new Error("no sizer");
		expect(b.term.columns).toBe(55);
		return { b, z: b.zellij };
	};

	test("a resize by hand against the pane's own steps stops them: the user's width is saved once, fitting ends", async () => {
		const { b, z } = await stepping();
		b.term.resize(90, 30);
		await b.clock.advance(2_000);
		expect(z.steps).toBe(3);
		expect(b.transport.of("width")).toEqual([{ t: "width", columns: 90, of: 157 }]);
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(z.requests).toEqual([31]);
		expect(b.term.columns).toBe(90);
	});

	test("a move one step further the way the pane's own steps go stops them: nothing saved, it fits again from there", async () => {
		// A resize-mode key (or another `zellij action resize`) after the third step: Zellij runs the rest from there.
		const { b, z } = await stepping();
		b.term.resize(47, 30);
		await b.clock.advance(3_000);
		expect(z.steps).toBe(5);
		expect(z.requests).toEqual([31, 31]);
		expect(b.term.columns).toBe(32);
		expect(widths(b)).toEqual([]);
		// Fitting goes on.
		await clickRow(b, "sub");
		await b.clock.advance(2_000);
		expect(z.requests.length).toBeGreaterThan(2);
		expect(b.term.columns).toBeGreaterThan(32);
		expect(widths(b)).toEqual([]);
	});

	test("a move past where the pane's own steps go is not taken for the user's either: it fits again from there", async () => {
		const { b, z } = await stepping();
		b.term.resize(20, 30);
		await b.clock.advance(3_000);
		expect(z.steps).toBe(5);
		expect(z.requests).toEqual([31, 36]);
		expect(b.term.columns).toBe(36);
		expect(widths(b)).toEqual([]);
	});

	test("a window change during the pane's own steps refits without saving a width", async () => {
		const grow = await stepping();
		grow.z.windowWidth = 200;
		grow.b.term.resize(70, 30); // Zellij scales the pane with the window: against the steps
		await grow.b.clock.advance(3_000);
		expect(widths(grow.b)).toEqual([]);
		expect(grow.z.requests).toEqual([31, 30]);
		expect(grow.b.term.columns).toBe(31);
		const shrink = await stepping();
		shrink.z.windowWidth = 120;
		shrink.b.term.resize(42, 30); // with the steps: they go on, then the new window refits
		await shrink.b.clock.advance(4_000);
		expect(widths(shrink.b)).toEqual([]);
		expect(shrink.b.term.columns).toBeGreaterThanOrEqual(30);
		expect(shrink.b.term.columns).toBeLessThanOrEqual(36);
	});

	test("a request that fails after it moved the pane stops fitting quietly: its own move is not saved", async () => {
		// The read-back fails after the steps; or a step times out (it may have moved the pane) and then the read-back does.
		for (const opts of [{ failReadBack: true }, { throwAt: 2, failReadBack: true }]) {
			const b = await boot(deep(), {
				columns: 78,
				autosize: { size: 0.3, window: 157, zellij: { skew: 0.6, ...opts } },
			});
			await b.clock.advance(2_000);
			expect(b.zellij?.requests).toEqual([31]);
			expect(b.term.columns).toBeLessThan(78);
			await clickRow(b, "sub");
			await b.clock.advance(2_000);
			expect(b.zellij?.requests).toEqual([31]);
			expect(widths(b)).toEqual([]);
			expect(b.transport.of("toast")).toEqual([]);
		}
	});

	test("a step that times out ends the steps and the read-back says where the pane is: nothing saved", async () => {
		const b = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { skew: 0.6, throwAt: 2 } },
		});
		await b.clock.advance(2_000);
		expect(b.zellij?.steps).toBe(3);
		expect(b.term.columns).toBe(55);
		expect(widths(b)).toEqual([]);
	});

	test("a second hello while the pane's own steps run stops them; their move is not saved as the user's", async () => {
		const { b, z } = await stepping();
		b.transport.emit({
			t: "hello",
			options: DEFAULT_OPTIONS,
			cwd: b.w.cwd,
			sessionId: "s1",
			light: false,
			columns: 200,
			autosize: { size: 0.3 },
		});
		await b.clock.advance(4_000);
		expect(widths(b)).toEqual([]);
		expect(z.requests.length).toBe(2);
		expect(b.term.columns).toBe(32);
	});
});

describe("auto-sizing (nested multiplexers)", () => {
	test("a Zellij pane inside tmux sizes its own Zellij pane, never the tmux pane that holds all of Zellij", async () => {
		const b = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { skew: 0.6 }, stale: "tmux" },
		});
		await b.clock.advance(2_000);
		expect((b.stale as FakeSizer).resizes).toEqual([]);
		expect(b.zellij?.requests).toEqual([31]);
		expect(b.term.columns).toBe(32);
	});

	test("a tmux pane inside Zellij sizes its own tmux pane, never the Zellij pane that holds all of tmux", async () => {
		const b = await boot(deep(), { autosize: { size: 0.2, window: 200, stale: "zellij" } });
		await b.clock.advance(2_000);
		expect((b.stale as FakeZellijSizer).requests).toEqual([]);
		expect(b.sizer?.resizes).toEqual([30]);
		expect(b.term.columns).toBe(30);
	});

	test("variables that name another pane (inherited, stale) never resize anything, and no width is saved", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200, pane: 120 } });
		await b.clock.advance(2_000);
		expect(b.sizer?.resizes).toEqual([]);
		expect(b.term.columns).toBe(48);
		b.term.resize(60, 30);
		await b.clock.advance(1_500);
		expect(widths(b)).toEqual([]);
	});
});

describe("search", () => {
	test("s focuses the search box, typing filters live, Backspace edits, Enter jumps and leaves the box", async () => {
		const b = await boot(many());
		await type(b, "s");
		expect(cursorHidden(b)).toBe(false);
		await b.term.screen();
		expect([b.term.x.buffer.active.cursorX, b.term.x.buffer.active.cursorY]).toEqual([4, 3]);
		await type(b, "e1");
		expect((await b.term.screen())[3]).toContain("/ : e1");
		expect(frameText(b)[6]).toContain("file10.txt");
		expect(b.term.x.buffer.active.cursorX).toBe(6);
		await type(b, "2");
		await type(b, "\x7f");
		expect(b.app.ctl?.tree.query).toBe("e1");
		await type(b, "\x1b[D");
		await type(b, "x");
		expect(b.app.ctl?.tree.query).toBe("ex1");
		await type(b, "\x1b[3~");
		await type(b, "\x7f");
		expect(b.app.ctl?.tree.query).toBe("e");
		await type(b, "\r");
		expect(b.app.ctl?.tree.query).toBe("");
		expect(b.app.ctl?.tree.cursor).toBe(`${root}/file00.txt`);
		expect(cursorHidden(b)).toBe(true);
		expect(b.app.ui.focus).toBe("nav");
	});

	test("typing letters in the tree are keys, not search text; Escape leaves the box keeping the query", async () => {
		const b = await boot(many());
		await type(b, "ff");
		expect(b.app.ctl?.tree.query).toBe("");
		await click(b, 3, 3);
		await type(b, "file0");
		expect(b.app.ctl?.tree.query).toBe("file0");
		await type(b, "\x1b");
		expect(b.app.ui.focus).toBe("search");
		await b.clock.advance(50);
		expect(b.app.ui.focus).toBe("nav");
		expect(b.app.ctl?.tree.query).toBe("file0");
		expect(cursorHidden(b)).toBe(true);
	});

	test("an escape sequence split over chunks is not an Escape key", async () => {
		const b = await boot(many());
		await click(b, 3, 3);
		await type(b, "ab");
		await type(b, "\x1b");
		await type(b, "[D");
		await b.clock.advance(100);
		expect(b.app.ui.focus).toBe("search");
		expect(b.app.ui.caret).toBe(1);
	});

	test("bracketed paste inserts text with newlines folded; Ctrl+U clears; the clear button empties the query", async () => {
		const b = await boot(many());
		await type(b, "s");
		await type(b, "\x1b[200~fi\nle\x1b[201~");
		expect(b.app.ctl?.tree.query).toBe("fi le");
		await type(b, "\x15");
		expect(b.app.ctl?.tree.query).toBe("");
		await type(b, "file2");
		const x = frameText(b)[3]?.indexOf("×") ?? -1;
		expect(x).toBeGreaterThan(0);
		await click(b, x, 3);
		expect(b.app.ctl?.tree.query).toBe("");
		expect(frameText(b)[3]).not.toContain("×");
	});

	test("clicking the tree while searching returns the focus to the tree", async () => {
		const b = await boot(many());
		await click(b, 3, 3);
		expect(b.app.ui.focus).toBe("search");
		await clickRow(b, "file03.txt");
		expect(b.app.ui.focus).toBe("nav");
	});
});

describe("hover and header", () => {
	test("hovering a header button shows what it does and leaving removes it", async () => {
		const b = await boot(small());
		const x = frameText(b)[1]?.indexOf("↻") ?? -1;
		await type(b, mouse.move(x, 1));
		expect((await b.term.screen())[1]).toContain("reload tree and git");
		await type(b, mouse.move(3, 8));
		expect((await b.term.screen())[1]).not.toContain("reload tree and git");
	});

	test("header buttons act: hidden toggles dotfiles, size swaps the column", async () => {
		const b = await boot(
			small({
				dirs: {
					[root]: [
						[".env", "file"],
						["a.txt", "file"],
					],
				},
			}),
		);
		expect(frameText(b).join("\n")).toContain(".env");
		await click(b, frameText(b)[1]?.indexOf("◉") ?? 0, 1);
		expect(frameText(b).join("\n")).not.toContain(".env");
		await click(b, frameText(b)[1]?.indexOf("Σ") ?? 0, 1);
		expect(frameText(b).join("\n")).toContain(" 1 B");
	});

	test("hover highlights the row under the pointer; the active row wins", async () => {
		const b = await boot(small());
		await type(b, mouse.move(6, rowWith(b, "b.txt")));
		expect(b.app.frame?.lines[rowWith(b, "b.txt")]).toContain("48;2;59;61;65");
		await clickRow(b, "b.txt");
		expect(b.app.frame?.lines[rowWith(b, "b.txt")]).toContain("48;2;107;114;128");
	});

	test("terminal focus out dims the active row; focus in syncs the tree", async () => {
		const b = await boot(small());
		await clickRow(b, "a.txt");
		await type(b, "\x1b[O");
		expect(b.app.ui.paneFocused).toBe(false);
		expect(b.app.frame?.lines[rowWith(b, "a.txt")]).toContain("48;2;59;61;65");
		await type(b, "\x1b[I");
		expect(b.app.ui.paneFocused).toBe(true);
		expect(b.app.frame?.lines[rowWith(b, "a.txt")]).toContain("48;2;107;114;128");
	});

	test("without fine pointer support the rows ignore the mouse but buttons still work", async () => {
		const b = await boot(small({ env: { HOME: "/home/k", HERDR_ENV: "1" } }));
		expect(b.app.ctl?.pointer).toBe(false);
		await clickRow(b, "a.txt");
		expect(b.transport.of("selected")).toEqual([]);
		await click(b, frameText(b)[1]?.indexOf("⊟") ?? 0, 1);
		expect(b.app.ctl?.tree.expanded).toEqual([]);
	});
});

describe("preview", () => {
	const doc = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n");
	const world = () => small({ dirs: { [root]: [["a.ts", "file"]] }, files: { [`${root}/a.ts`]: doc } });

	test("Enter-less: a double click previews, j scrolls, h goes back to the tree", async () => {
		const b = await boot(world(), { options: { open: "preview" } });
		await clickRow(b, "a.ts");
		await clickRow(b, "a.ts");
		let screen = frameText(b);
		expect(screen[1]).toContain("h: ← files a.ts");
		expect(screen[3]).toMatch(/^ ?1 line 1/);
		await type(b, "j");
		await type(b, "j");
		screen = frameText(b);
		expect(screen[3]).toMatch(/^ ?3 line 3/);
		await type(b, "f");
		expect(frameText(b)[3]).not.toMatch(/^ ?3 line 3/);
		await type(b, "h");
		await b.clock.advance(100);
		expect(frameText(b).join("\n")).toContain("a.ts");
		expect(frameText(b)[1]).not.toContain("files");
	});

	test("the back button and the external button are clickable", async () => {
		const b = await boot(world(), { options: { open: "preview" } });
		await clickRow(b, "a.ts");
		await clickRow(b, "a.ts");
		await click(b, b.term.columns - 1, 1);
		expect(b.ran.some(a => a.at(-1) === `${root}/a.ts` && a[0] === "sh")).toBe(true);
		await click(b, 2, 1);
		expect(frameText(b)[1]).not.toContain("files");
	});
});

describe("closing and resizing", () => {
	test("the X button tells omp, restores the terminal completely and exits", async () => {
		const b = await boot(small());
		await click(b, b.term.columns - 2, 0);
		expect(b.transport.of("closed")).toHaveLength(1);
		expect(b.app.isClosed).toBe(true);
		await b.term.screen();
		expect(b.term.alternate).toBe(false);
		expect(b.term.modes.mouseTrackingMode).toBe("none");
		expect(b.term.modes.bracketedPasteMode).toBe(false);
		expect(b.term.modes.sendFocusMode).toBe(false);
		expect(b.term.disposed).toBe(true);
		expect(b.transport.closed).toBe(true);
		expect(b.exit()).toBe(0);
		expect(cursorHidden(b)).toBe(false);
		const written = b.term.writes.length;
		await type(b, "j");
		expect(b.term.writes.length).toBe(written);
	});

	test("Ctrl+C closes like the X button", async () => {
		const b = await boot(small());
		await type(b, "\x03");
		expect(b.transport.of("closed")).toHaveLength(1);
		await b.term.screen();
		expect(b.term.alternate).toBe(false);
	});

	test("bye and a dropped connection close without a `closed` message", async () => {
		const bye = await boot(small());
		bye.transport.emit({ t: "bye" });
		await flush(bye);
		expect(bye.app.isClosed).toBe(true);
		expect(bye.transport.of("closed")).toEqual([]);
		await bye.term.screen();
		expect(bye.term.alternate).toBe(false);
		const gone = await boot(small());
		gone.transport.disconnect();
		await flush(gone);
		expect(gone.app.isClosed).toBe(true);
		expect(gone.transport.of("closed")).toEqual([]);
		await gone.term.screen();
		expect(gone.term.alternate).toBe(false);
	});

	test("a change of height only reports no width", async () => {
		const b = await boot(small(), { ompColumns: 120 });
		b.term.resize(48, 20);
		await b.clock.advance(1_000);
		expect(b.transport.of("width")).toEqual([]);
	});

	test("a resize reflows at once and reports the width once it settles", async () => {
		const b = await boot(small(), { ompColumns: 120 });
		b.term.resize(30, 20);
		await flush(b);
		const screen = await b.term.screen();
		expect(screen).toHaveLength(20);
		expect(screen[0]?.trimEnd().endsWith("X")).toBe(true);
		expect(Math.max(...screen.map(l => Bun.stringWidth(l)))).toBeLessThanOrEqual(30);
		expect(b.transport.of("width")).toEqual([]);
		await b.clock.advance(100);
		b.term.resize(32, 20);
		await b.clock.advance(100);
		expect(b.transport.of("width")).toEqual([]);
		await b.clock.advance(100);
		expect(b.transport.of("width")).toEqual([{ t: "width", columns: 32, of: 120 }]);
	});

	test("messages sent before the pane is ready to draw are processed in order", async () => {
		const b = await boot(small());
		b.transport.emit({ t: "toolStart", call: { id: "1", kind: "read", path: `${root}/b.txt` }, cwd: root });
		b.transport.emit({ t: "toolEnd", id: "1", result: { isError: false }, cwd: root });
		b.transport.emit({ t: "focus" });
		await flush(b);
		expect(b.app.ctl?.tree.flashOn).toBe(true);
	});
});

describe("auto-sizing and the z list", () => {
	test("the pane does not fit itself while the z list is open, and fits the tree again once it closes", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200 } });
		await b.clock.advance(1);
		expect(b.sizer?.resizes).toEqual([30]);
		b.term.send("z");
		await b.clock.settle();
		expect(b.app.ctl?.zjump.on).toBe(true);
		const path = `${root}/sub/${longName}`;
		b.transport.emit({ t: "toolStart", call: { id: "r1", kind: "read", path }, cwd: root });
		b.transport.emit({ t: "toolEnd", id: "r1", result: { isError: false }, cwd: root });
		await b.clock.advance(2_000);
		expect(b.sizer?.resizes).toEqual([30]);
		b.term.send("\x1b");
		await b.clock.advance(2_000);
		expect(b.app.ctl?.zjump.on).toBe(false);
		expect(b.sizer?.resizes.length).toBe(2);
		expect(b.sizer?.resizes.at(-1) ?? 0).toBeGreaterThan(30);
	});
});

describe("auto-sizing limits (maxWidth, minWidth)", () => {
	test("tmux: maxWidth caps the fit under size, and minWidth sets the floor", async () => {
		const b = await boot(deep(), { autosize: { size: 0.3, window: 200, limits: { max: 36 } } });
		await b.clock.advance(1);
		await clickRow(b, "sub");
		await b.clock.advance(600);
		expect(b.sizer?.resizes.at(-1)).toBe(36);
		const wide = await boot(deep(), { autosize: { size: 0.2, window: 200, limits: { max: 90 } } });
		await wide.clock.advance(1);
		await clickRow(wide, "sub");
		await wide.clock.advance(600);
		expect(wide.sizer?.resizes.at(-1)).toBe(40);
		const floor = await boot(deep(), { autosize: { size: 0.3, window: 200, limits: { min: 44 } } });
		await floor.clock.advance(1);
		expect(floor.sizer?.resizes).toEqual([44]);
		const capped = await boot(deep(), { autosize: { size: 0.3, window: 200, limits: { min: 50, max: 35 } } });
		await capped.clock.advance(1);
		expect(capped.sizer?.resizes).toEqual([35]);
	});

	test("Zellij: steps never pass maxWidth, as they never pass size", async () => {
		const b = await boot(deep(), {
			columns: 78,
			autosize: { size: 0.3, window: 157, zellij: { skew: 0.6 }, limits: { max: 40 } },
		});
		await b.clock.advance(2_000);
		await clickRow(b, "sub");
		await b.clock.advance(1_500);
		expect(b.zellij?.requests.every(r => r <= 41)).toBe(true);
		expect(b.term.columns).toBeLessThanOrEqual(41);
		expect(b.term.columns).toBeGreaterThan(32);
	});
});

describe("inline pane", () => {
	test("its OSC 52 write reaches no terminal and says so, so a copy counts only the clipboard program", () => {
		const writes: string[] = [];
		let hooks: HostHooks | null = null;
		const terminal = {
			columns: 40,
			rows: 10,
			write: (s: string) => void writes.push(s),
			onResize: () => () => {},
			onInput: () => () => {},
		};
		const make = (inline: boolean) =>
			new PaneApp({
				terminal,
				inline,
				makeHost: h => {
					hooks = h;
					return {} as never;
				},
			});
		make(true);
		expect(hooks!.writeTerminal("\x1b]52;c;eA==\x07")).toBe(false);
		expect(writes).toEqual([]);
		make(false);
		expect(hooks!.writeTerminal("\x1b]52;c;eA==\x07")).toBe(true);
		expect(writes).toEqual(["\x1b]52;c;eA==\x07"]);
	});
});
