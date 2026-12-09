// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import { afterEach, expect, test } from "bun:test";
import { useDrives } from "../src/paths";
import { makeWorld, mount, start, texts, tool } from "./world";

afterEach(() => useDrives(false));

const root = "/home/k/proj";
const repo = () =>
	makeWorld({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: { [root]: [["a.txt", "file"]] },
		status: "## main\0",
		numstat: "",
	});

test("a tool that throws turns its running git activity into a failure", async () => {
	const world = repo();
	await start(world);
	const ui = mount(world);
	await world.ctl.toolStart({ id: "x", kind: "shell", command: "git push" });
	expect(texts(ui)).toContain("pushing…");
	world.ctl.toolFailed("x");
	expect(texts(ui)).toContain("push failed");
});

test("a refused tool leaves no git activity behind", async () => {
	const world = repo();
	await start(world);
	const ui = mount(world);
	await world.ctl.toolStart({ id: "x", kind: "shell", command: "git push" });
	await world.ctl.toolEnd("x", { isError: false, denied: true });
	await world.clock.settle();
	expect(texts(ui)).not.toContain("pushing");
	expect(ui.tree().footer).toBeNull();
});

test("only the last six activities are kept", async () => {
	const world = repo();
	await start(world);
	for (let i = 0; i < 8; i++) await tool(world, { tool: "Bash", command: `git tag v${i}` });
	await world.clock.settle();
	expect(world.ctl.activity).toHaveLength(6);
});

test("dispose cancels the watch and every timer", async () => {
	const world = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: root,
			top: root,
			dirs: {
				[root]: [
					[".git", "dir"],
					["a.txt", "file"],
				],
			},
			status: "## main\0",
			numstat: "",
			theme: { toml: 'background = "#1e1e2e"\n', mtimeMs: 1 },
		},
		{ column: "age" },
	);
	await world.ctl.sessionRestart("startup", root);
	await start(world);
	expect(world.host.watches).toHaveLength(1);
	world.ctl.fileChanged(`${root}/.git/index`);
	world.ctl.dispose();
	expect(world.host.watches).toHaveLength(0);
	const stats = world.ran.filter(a => a[0] === "theme-stat").length;
	const statuses = world.ran.filter(a => a.includes("status")).length;
	await world.clock.advance(10_000);
	expect(world.ran.filter(a => a[0] === "theme-stat").length).toBe(stats);
	expect(world.ran.filter(a => a.includes("status")).length).toBe(statuses);
});

test("nerdHint switches the glyph set on with glyphs auto, plain always wins", async () => {
	const auto = repo();
	await start(auto);
	expect(auto.ctl.unicode).toBe(true);
	const hinted = makeWorld(auto.w, { nerdHint: true });
	await start(hinted);
	expect(hinted.ctl.unicode).toBe(false);
	const plain = makeWorld(auto.w, { nerdHint: true, glyphs: "plain" });
	await start(plain);
	expect(plain.ctl.unicode).toBe(true);
	const nerd = makeWorld(auto.w, { glyphs: "nerd" });
	await start(nerd);
	expect(nerd.ctl.unicode).toBe(false);
});
