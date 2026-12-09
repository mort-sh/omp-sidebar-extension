import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "../src/host";
import { type Clock, clipboardCommand, type HostHooks, NodeHost, tmuxSizer } from "../src/pane/node-host";

let dir = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pane-host-")).replace(/\\/g, "/");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const hooks = (log: string[] = []): HostHooks => ({
	repaint: () => log.push("repaint"),
	toast: t => log.push(`toast:${t}`),
	openPane: o => log.push(`open:${o.title}:${o.focus}`),
	closePane: () => log.push("close"),
	focusPane: k => log.push(`focus:${k}`),
	writeTerminal: s => log.push(`term:${s}`),
});

describe("tmux sizer", () => {
	test("exists only inside a tmux pane, reads the window width and resizes its own pane", async () => {
		const ran: string[][] = [];
		const out: RunResult[] = [
			{ exitCode: 0, stdout: "212\n", stderr: "" },
			{ exitCode: 0, stdout: "", stderr: "" },
			{ exitCode: 1, stdout: "", stderr: "no server" },
			{ exitCode: 1, stdout: "", stderr: "no server" },
		];
		const run = async (argv: string[]) => {
			ran.push(argv);
			return out.shift() as RunResult;
		};
		expect(tmuxSizer({ TMUX: "/tmp/t,1,0" }, run)).toBeNull();
		expect(tmuxSizer({ TMUX_PANE: "%3" }, run)).toBeNull();
		const sizer = tmuxSizer({ TMUX: "/tmp/t,1,0", TMUX_PANE: "%3" }, run);
		expect(await sizer?.windowColumns()).toBe(212);
		expect(await sizer?.resize(40)).toBe(true);
		expect(await sizer?.windowColumns()).toBeNull();
		expect(await sizer?.resize(40)).toBe(false);
		expect(ran.slice(0, 2)).toEqual([
			["tmux", "display-message", "-p", "-t", "%3", "#{window_width}"],
			["tmux", "resize-pane", "-t", "%3", "-x", "40"],
		]);
	});
});

describe("fs", () => {
	test("list reports kinds, sizes and mtimes without following links", async () => {
		writeFileSync(join(dir, "a.txt"), "hello");
		mkdirSync(join(dir, "sub"));
		let linked = true;
		try {
			symlinkSync(join(dir, "a.txt"), join(dir, "link.txt"));
		} catch {
			linked = false;
		}
		const host = new NodeHost(hooks());
		const entries = Object.fromEntries((await host.list(dir)).map(e => [e.name, e]));
		expect(entries["a.txt"]).toMatchObject({ kind: "file", size: 5, isLink: false });
		expect(entries["a.txt"]?.mtimeMs).toBeGreaterThan(0);
		expect(entries.sub).toMatchObject({ kind: "dir", isLink: false });
		if (linked) expect(entries["link.txt"]?.isLink).toBe(true);
	});

	test("list and stat throw for missing paths; stat follows links; read returns text", async () => {
		const host = new NodeHost(hooks());
		await expect(host.list(`${dir}/nope`)).rejects.toThrow();
		await expect(host.stat(`${dir}/nope`)).rejects.toThrow();
		writeFileSync(join(dir, "t.txt"), "héllo");
		expect(await host.read(`${dir}/t.txt`)).toBe("héllo");
		expect(await host.stat(dir)).toMatchObject({ kind: "dir" });
		expect(await host.stat(`${dir}/t.txt`)).toMatchObject({ kind: "file", size: 6 });
	});
});

describe("run", () => {
	const bun = process.execPath;

	test("captures output and exit codes, merges env over the process env", async () => {
		const host = new NodeHost(hooks());
		const ok = await host.run(
			[bun, "-e", "console.log(process.env.PANE_T, process.env.PATH ? 'path' : 'nopath'); console.error('e')"],
			{ env: { PANE_T: "x" } },
		);
		expect(ok).toMatchObject({ exitCode: 0, stderr: expect.stringContaining("e"), isStdoutTruncated: false });
		expect(ok.stdout.trim()).toBe("x path");
		expect((await host.run([bun, "-e", "process.exit(7)"])).exitCode).toBe(7);
	});

	test("timeoutMs kills the program and rejects", async () => {
		const host = new NodeHost(hooks());
		const started = Date.now();
		await expect(host.run([bun, "-e", "setTimeout(() => {}, 10000)"], { timeoutMs: 300 })).rejects.toThrow(
			"timed out",
		);
		expect(Date.now() - started).toBeLessThan(5000);
	});

	test("a missing program rejects", async () => {
		await expect(new NodeHost(hooks()).run(["definitely-not-a-program-xyz"])).rejects.toThrow();
	});

	test("stdout beyond the cap is cut and flagged", async () => {
		const host = new NodeHost(hooks());
		host.outputCap = 100;
		const r = await host.run([bun, "-e", "process.stdout.write('x'.repeat(5000))"]);
		expect(r.stdout.length).toBe(100);
		expect(r.isStdoutTruncated).toBe(true);
	});
});

describe("session facts and timers", () => {
	test("cwd, light and session id follow the setters; env reads the injected map", () => {
		const host = new NodeHost(hooks(), undefined, { A: "1" }, "darwin", "/start");
		expect(host.platform).toBe("darwin");
		expect(host.cwd()).toBe("/start");
		host.setCwd("/next");
		expect(host.cwd()).toBe("/next");
		expect(host.isLight()).toBe(false);
		host.setLight(true);
		expect(host.isLight()).toBe(true);
		host.setSessionId("s1");
		expect(host.sessionId()).toBe("s1");
		expect(host.env("A")).toBe("1");
		expect(host.env("B")).toBeUndefined();
		expect(new NodeHost(hooks(), undefined, {}, "freebsd").platform).toBe("linux");
	});

	test("invalidate is coalesced to one repaint per tick, and dispose stops it", () => {
		const queue: (() => void)[] = [];
		const clock: Clock = {
			now: () => 5,
			setTimeout: fn => queue.push(fn),
			clearTimeout: () => {},
			setInterval: () => 0,
			clearInterval: () => {},
		};
		const log: string[] = [];
		const host = new NodeHost(hooks(log), clock);
		host.invalidate();
		host.invalidate();
		host.invalidate();
		expect(queue).toHaveLength(1);
		queue.shift()?.();
		expect(log).toEqual(["repaint"]);
		host.invalidate();
		host.dispose();
		queue.shift()?.();
		expect(log).toEqual(["repaint"]);
	});

	test("after and every cancel", async () => {
		const host = new NodeHost(hooks());
		let n = 0;
		const t = host.every(10, () => n++);
		const a = host.after(10, () => n++);
		a.cancel();
		await Bun.sleep(60);
		t.cancel();
		const seen = n;
		expect(seen).toBeGreaterThan(0);
		await Bun.sleep(40);
		expect(n).toBe(seen);
	});

	test("pane control and toast go to the app hooks", async () => {
		const log: string[] = [];
		const host = new NodeHost(hooks(log));
		host.toast("hi");
		await host.openPane({ title: "Files: x", focus: true });
		await host.focusPane("q");
		await host.closePane();
		expect(log).toEqual(["toast:hi", "open:Files: x:true", "focus:q", "close"]);
	});
});

describe("clipboard", () => {
	test("OSC 52 carries the base64 text and counts as success", async () => {
		const log: string[] = [];
		const ok = await new NodeHost(hooks(log), undefined, {}, "freebsd").copy("héllo");
		expect(ok).toBe(true);
		expect(log[0]).toBe(`term:\x1b]52;c;${Buffer.from("héllo").toString("base64")}\x07`);
	});

	test("platform tool selection", () => {
		const has =
			(...names: string[]) =>
			(c: string) =>
				names.includes(c) ? c : null;
		expect(clipboardCommand("win32", has(), () => undefined)?.argv).toEqual(["clip.exe"]);
		expect(clipboardCommand("darwin", has("pbcopy"), () => undefined)?.argv).toEqual(["pbcopy"]);
		expect(clipboardCommand("darwin", has(), () => undefined)).toBeNull();
		expect(
			clipboardCommand("linux", has("wl-copy", "xclip"), n => (n === "WAYLAND_DISPLAY" ? "wayland-0" : undefined))
				?.argv,
		).toEqual(["wl-copy"]);
		expect(clipboardCommand("linux", has("wl-copy", "xclip"), () => undefined)?.argv).toEqual([
			"xclip",
			"-selection",
			"clipboard",
			"-in",
		]);
		expect(clipboardCommand("linux", has(), () => undefined)).toBeNull();
		const enc = clipboardCommand("win32", has(), () => undefined)?.encode("é") ?? new Uint8Array();
		expect([...enc]).toEqual([0xff, 0xfe, 0xe9, 0x00]);
	});
});

describe("watch", () => {
	test("only the wanted files in the watched directory report changes", async () => {
		const git = `${dir}/.git`;
		mkdirSync(git);
		const seen: string[] = [];
		const host = new NodeHost(hooks());
		const stop = host.watch([`${git}/index`, `${git}/HEAD`], p => seen.push(p));
		await Bun.sleep(50);
		writeFileSync(join(git, "other"), "x");
		writeFileSync(join(git, "index"), "1");
		for (let i = 0; i < 40 && !seen.includes(`${git}/index`); i++) await Bun.sleep(50);
		stop();
		expect(seen).toContain(`${git}/index`);
		expect(seen.some(p => p.endsWith("other"))).toBe(false);
		const before = seen.length;
		writeFileSync(join(git, "HEAD"), "ref");
		await Bun.sleep(200);
		expect(seen.length).toBe(before);
	});

	test("watching a missing directory is harmless", () => {
		const stop = new NodeHost(hooks()).watch([`${dir}/missing/index`], () => {});
		stop();
	});
});
