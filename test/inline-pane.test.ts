// End to end: the real bridge socket and the real `bun src/pane/main.ts --inline` child, as the glue runs them.
import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Bridge, startBridge } from "../src/bridge";
import { DEFAULT_OPTIONS } from "../src/host";
import { parseArgs } from "../src/pane/main";
import { stripSgr } from "../src/pane/render";
import type { PaneMessage } from "../src/protocol";

type Frame = Extract<PaneMessage, { t: "frame" }>;

const dirs: string[] = [];
afterEach(async () => {
	for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

test("parseArgs: --inline needs --connect", () => {
	expect(parseArgs(["--connect", "x", "--inline"])).toEqual({ connect: "x", inline: true });
	expect(parseArgs(["--demo", "--inline"]).error).toContain("--inline needs --connect");
});

test("the inline pane sends frames of the asked size, follows input, stops while hidden and exits on bye", async () => {
	const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ft-inline-")));
	dirs.push(dir);
	await fs.writeFile(path.join(dir, "alpha-inline.txt"), "a\n");
	await fs.writeFile(path.join(dir, "beta-inline.txt"), "b\n");
	const messages: PaneMessage[] = [];
	let wake: (() => void) | null = null;
	const bridge: Bridge = await startBridge(
		{
			onMessage: m => {
				messages.push(m);
				wake?.();
			},
		},
		{ sessionId: "inline-test" },
	);
	const until = async <T extends PaneMessage>(pick: (m: PaneMessage) => m is T, from = 0, ms = 15_000) => {
		const end = Date.now() + ms;
		for (;;) {
			const found = messages.slice(from).find(pick);
			if (found) return found;
			if (Date.now() > end) throw new Error(`timed out after ${messages.map(m => m.t).join(",")}`);
			await new Promise<void>(r => {
				wake = r;
				setTimeout(r, 50);
			});
		}
	};
	const isFrame = (m: PaneMessage): m is Frame => m.t === "frame";
	const text = (f: Frame) => f.lines.map(stripSgr).join("\n");
	const proc = Bun.spawn(
		[
			"bun",
			path.join(import.meta.dir, "../src/pane/main.ts"),
			"--connect",
			bridge.address,
			"--token",
			bridge.token,
			"--inline",
		],
		{
			cwd: dir,
			stdin: "ignore",
			stdout: "ignore",
			stderr: "pipe",
			env: { ...process.env, COLORTERM: "truecolor", NO_COLOR: undefined },
		},
	);
	try {
		bridge.send({
			t: "hello",
			options: { ...DEFAULT_OPTIONS, glyphs: "plain", hints: "off" },
			cwd: dir,
			sessionId: "inline-test",
			light: false,
			columns: 100,
		});
		await until((m): m is PaneMessage => m.t === "ready");
		bridge.send({ t: "size", columns: 60, rows: 20 });
		bridge.send({ t: "shown", shown: true });
		const first = await until(
			(m): m is Frame => isFrame(m) && text(m).includes("beta-inline.txt") && m.lines.length === 20,
		);
		expect(first.lines.every(l => Bun.stringWidth(stripSgr(l)) === 60)).toBe(true);

		// A read the agent makes shimmers the file's row in the frames omp draws, as it does in a split pane.
		const read = messages.length;
		const file = path.join(dir, "beta-inline.txt");
		bridge.send({ t: "toolStart", call: { id: "r1", kind: "read", path: file }, cwd: dir });
		bridge.send({ t: "toolEnd", id: "r1", result: { isError: false }, cwd: dir });
		const shimmer = (f: Frame) => {
			const row = f.lines.find(l => stripSgr(l).includes("beta-inline.txt")) ?? "";
			return new Set([...row.matchAll(/38;2;(\d+;\d+;\d+)/g)].map(m => m[1])).size > 1;
		};
		await until((m): m is Frame => isFrame(m) && shimmer(m), read);

		const before = messages.length;
		bridge.send({ t: "input", data: "j" });
		bridge.send({ t: "input", data: "j" });
		const moved = await until(isFrame, before);
		expect(moved.lines).not.toEqual(first.lines);

		const resized = messages.length;
		bridge.send({ t: "size", columns: 44, rows: 12 });
		const small = await until((m): m is Frame => isFrame(m) && m.lines.length === 12, resized);
		expect(small.lines.every(l => Bun.stringWidth(stripSgr(l)) === 44)).toBe(true);

		bridge.send({ t: "shown", shown: false });
		await Bun.sleep(200);
		const hidden = messages.length;
		bridge.send({ t: "input", data: "k" });
		bridge.send({ t: "size", columns: 50, rows: 14 });
		await Bun.sleep(600);
		expect(messages.slice(hidden).filter(isFrame)).toEqual([]);
		bridge.send({ t: "shown", shown: true });
		const back = await until((m): m is Frame => isFrame(m) && m.lines.length === 14, hidden);
		expect(back.lines[0] && Bun.stringWidth(stripSgr(back.lines[0]))).toBe(50);

		await bridge.close();
		expect(await proc.exited).toBe(0);
	} finally {
		proc.kill();
		await bridge.close();
	}
}, 30_000);
