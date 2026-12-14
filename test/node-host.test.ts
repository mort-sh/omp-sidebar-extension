import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "../src/host";
import {
	type Clock,
	clipboardCommand,
	type HostHooks,
	NodeHost,
	paneSizers,
	tmuxSizer,
	ZELLIJ_LIST_PANES,
	ZELLIJ_LIST_TABS,
	zellijPane,
	zellijResizeArgv,
	zellijSizer,
	zellijTabColumns,
} from "../src/pane/node-host";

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
	writeTerminal: s => log.push(`term:${s}`) > 0,
	saveColumn: c => log.push(`column:${c}`),
});

describe("tmux sizer", () => {
	test("exists only inside a tmux pane, reads the window width and resizes its own pane", async () => {
		const ran: string[][] = [];
		const out: RunResult[] = [
			{ exitCode: 0, stdout: "212 53\n", stderr: "" },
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
		expect(await sizer?.window()).toEqual({ columns: 212, step: 1, pane: 53 });
		expect(await sizer?.resize(40)).toEqual({ columns: 40, readBack: false });
		expect(await sizer?.window()).toBeNull();
		expect(await sizer?.resize(40)).toBeNull();
		expect(ran.slice(0, 2)).toEqual([
			["tmux", "display-message", "-p", "-t", "%3", "#{window_width} #{pane_width}"],
			["tmux", "resize-pane", "-t", "%3", "-x", "40"],
		]);
	});
});

// Recorded from the real binaries (`zellij action list-panes --json` and `list-tabs --json` run from outside the session,
// one object per line here, paths shortened to /repo and /tmp/zjs): a shell pane, focused, with the sidebar opened to its
// right in a 160-column tab, plus Zellij's hidden helper plugin. Zellij 0.46.1 draws a one-column divider; 0.44.0 frames.
const PANES_0461 = `[
{"id":0,"is_plugin":true,"is_focused":false,"is_fullscreen":false,"is_floating":false,"is_suppressed":true,"is_collapsed":false,"title":"(.) - zellij:bars","exited":false,"exit_status":null,"is_held":false,"pane_x":40,"pane_content_x":41,"pane_y":11,"pane_content_y":12,"pane_rows":19,"pane_content_rows":17,"pane_columns":80,"pane_content_columns":78,"cursor_coordinates_in_pane":null,"terminal_command":null,"plugin_url":"zellij:bars","is_selectable":true,"index_in_pane_group":{},"default_fg":null,"default_bg":null,"nested_session_name":null,"attention":{"status":"Idle","source":null,"text":"","detail":{"kind":null,"progress":null,"app":null,"title":null,"body":null,"exit_code":null,"duration_ms":null,"command":null},"since_ms":0,"changed_ms":0,"seen":false,"muted":null,"ignore_output":false,"watched":false,"from_watch":false,"remembered":null},"command_state":{"phase":"Unknown","running":null,"last":null,"cwd":null,"reports_markers":false},"program_status":[],"tab_id":0,"tab_position":0,"tab_name":"Tab #1"},
{"id":0,"is_plugin":false,"is_focused":true,"is_fullscreen":false,"is_floating":false,"is_suppressed":false,"is_collapsed":false,"title":"Pane #1","exited":false,"exit_status":null,"is_held":false,"pane_x":0,"pane_content_x":0,"pane_y":1,"pane_content_y":2,"pane_rows":38,"pane_content_rows":37,"pane_columns":80,"pane_content_columns":79,"cursor_coordinates_in_pane":[8,5],"terminal_command":null,"plugin_url":null,"is_selectable":true,"index_in_pane_group":{},"default_fg":null,"default_bg":null,"nested_session_name":null,"attention":{"status":"Idle","source":null,"text":"","detail":{"kind":null,"progress":null,"app":null,"title":null,"body":null,"exit_code":null,"duration_ms":null,"command":null},"since_ms":0,"changed_ms":0,"seen":false,"muted":null,"ignore_output":false,"watched":false,"from_watch":false,"remembered":null},"command_state":{"phase":"Unknown","running":null,"last":null,"cwd":null,"reports_markers":false},"program_status":[],"tab_id":0,"tab_position":0,"tab_name":"Tab #1","pane_command":"/bin/sh","pane_cwd":"/repo"},
{"id":1,"is_plugin":false,"is_focused":false,"is_fullscreen":false,"is_floating":false,"is_suppressed":false,"is_collapsed":false,"title":"Files: demo","exited":false,"exit_status":null,"is_held":false,"pane_x":80,"pane_content_x":80,"pane_y":1,"pane_content_y":2,"pane_rows":38,"pane_content_rows":37,"pane_columns":80,"pane_content_columns":80,"cursor_coordinates_in_pane":null,"terminal_command":"bun /repo/src/pane/main.ts --demo /tmp/zjs/demo","plugin_url":null,"is_selectable":true,"index_in_pane_group":{},"default_fg":null,"default_bg":null,"nested_session_name":null,"attention":{"status":"Idle","source":null,"text":"","detail":{"kind":null,"progress":null,"app":null,"title":null,"body":null,"exit_code":null,"duration_ms":null,"command":null},"since_ms":0,"changed_ms":0,"seen":false,"muted":null,"ignore_output":false,"watched":false,"from_watch":false,"remembered":null},"command_state":{"phase":"Running","running":{"command":{"text":"bun /repo/src/pane/main.ts --demo /tmp/zjs/demo","source":"Process"},"started_ms":1796920983950},"last":null,"cwd":null,"reports_markers":false},"program_status":[],"tab_id":0,"tab_position":0,"tab_name":"Tab #1","pane_command":"bun /repo/src/pane/main.ts --demo /tmp/zjs/demo","pane_cwd":"/private/tmp/zjs/demo"}
]`;
const TABS_0461 = `[
{"position":0,"name":"Tab #1","active":true,"panes_to_hide":0,"is_fullscreen_active":false,"is_sync_panes_active":false,"are_floating_panes_visible":false,"other_focused_clients":[1],"other_focused_client_slots":[1],"active_swap_layout_name":"BASE","is_swap_layout_dirty":true,"viewport_rows":38,"viewport_columns":160,"display_area_rows":40,"display_area_columns":160,"selectable_tiled_panes_count":2,"selectable_floating_panes_count":0,"tab_id":0,"has_bell_notification":false,"is_flashing_bell":false,"attention":{"status":"Idle","counts":{"needs_you":0,"failed":0,"done":0,"working":0,"quiet":0,"new_output":0,"muted":0},"muted":false}}
]`;
const PANES_0440 = `[
{"id":0,"is_plugin":true,"is_focused":false,"is_fullscreen":false,"is_floating":false,"is_suppressed":true,"title":"(.) - zellij:link","exited":false,"exit_status":null,"is_held":false,"pane_x":40,"pane_content_x":41,"pane_y":10,"pane_content_y":11,"pane_rows":20,"pane_content_rows":18,"pane_columns":80,"pane_content_columns":78,"cursor_coordinates_in_pane":null,"terminal_command":null,"plugin_url":"zellij:link","is_selectable":true,"index_in_pane_group":{},"default_fg":null,"default_bg":null,"tab_id":0,"tab_position":0,"tab_name":"Tab #1"},
{"id":0,"is_plugin":false,"is_focused":true,"is_fullscreen":false,"is_floating":false,"is_suppressed":false,"title":"/bin/sh","exited":false,"exit_status":null,"is_held":false,"pane_x":0,"pane_content_x":1,"pane_y":1,"pane_content_y":2,"pane_rows":38,"pane_content_rows":36,"pane_columns":96,"pane_content_columns":94,"cursor_coordinates_in_pane":[9,1],"terminal_command":"/bin/sh","plugin_url":null,"is_selectable":true,"index_in_pane_group":{},"default_fg":null,"default_bg":null,"tab_id":0,"tab_position":0,"tab_name":"Tab #1","pane_command":"/bin/sh","pane_cwd":"/repo"},
{"id":1,"is_plugin":false,"is_focused":false,"is_fullscreen":false,"is_floating":false,"is_suppressed":false,"title":"File Tree","exited":false,"exit_status":null,"is_held":false,"pane_x":96,"pane_content_x":97,"pane_y":1,"pane_content_y":2,"pane_rows":38,"pane_content_rows":36,"pane_columns":64,"pane_content_columns":62,"cursor_coordinates_in_pane":null,"terminal_command":"bun /repo/src/pane/main.ts --demo /tmp/zjs/demo","plugin_url":null,"is_selectable":true,"index_in_pane_group":{},"default_fg":null,"default_bg":null,"tab_id":0,"tab_position":0,"tab_name":"Tab #1","pane_command":"(zellij)","pane_cwd":"/private/tmp/zjs/demo"}
]`;
const TABS_0440 = `[
{"position":0,"name":"Tab #1","active":true,"panes_to_hide":0,"is_fullscreen_active":false,"is_sync_panes_active":false,"are_floating_panes_visible":false,"other_focused_clients":[1],"active_swap_layout_name":"BASE","is_swap_layout_dirty":false,"viewport_rows":38,"viewport_columns":160,"display_area_rows":40,"display_area_columns":160,"selectable_tiled_panes_count":2,"selectable_floating_panes_count":0,"tab_id":0,"has_bell_notification":false,"is_flashing_bell":false}
]`;
// Recorded failures: Zellij 0.43.1 has no `list-panes` (exit 2); 0.46.1 outside any session (exit 1) and with a pane id
// that does not exist (exit 2).
const OLD: RunResult = {
	exitCode: 2,
	stdout: "",
	stderr: "error: The subcommand 'list-panes' wasn't recognized\n\n\tDid you mean 'stack-panes' or 'list-clients'?\n",
};
const NO_SESSION: RunResult = { exitCode: 1, stdout: "", stderr: "There is no active session!\n" };
const NO_PANE: RunResult = { exitCode: 2, stdout: "", stderr: "Pane with id Terminal(1) not found\n" };
const ok = (stdout = ""): RunResult => ({ exitCode: 0, stdout, stderr: "" });

/** The recorded 0.46.1 listing with the sidebar (terminal 1, at the tab's right edge) `columns` wide. */
const sidebarAt = (columns: number) =>
	JSON.stringify(
		(JSON.parse(PANES_0461) as { is_plugin: boolean; id: number }[]).map(p =>
			p.is_plugin
				? p
				: p.id === 1
					? { ...p, pane_x: 160 - columns, pane_columns: columns, pane_content_columns: columns }
					: { ...p, pane_columns: 160 - columns, pane_content_columns: 159 - columns },
		),
	);

/** The recorded 0.46.1 listing with the shell pane closed: the sidebar alone across the tab. */
const ALONE = JSON.stringify(
	(JSON.parse(PANES_0461) as { is_plugin: boolean; id: number }[])
		.filter(p => p.is_plugin || p.id === 1)
		.map(p => (p.is_plugin ? p : { ...p, pane_x: 0, pane_columns: 160, pane_content_columns: 160 })),
);

/** A fake CLI answering from `out` in order, recording every argv. */
const cli = (out: RunResult[]) => {
	const ran: string[][] = [];
	const run = async (argv: string[]) => {
		ran.push(argv);
		const r = out.shift();
		if (!r) throw new Error(`unexpected ${argv.join(" ")}`);
		return r;
	};
	return { ran, run };
};

describe("Zellij sizer", () => {
	test("reads the pane's tab, width and the border beside its neighbour from recorded output", () => {
		expect(zellijPane(PANES_0461, 1)).toEqual({ tab: 0, columns: 80, side: "left" });
		// Terminal 0, not the hidden plugin 0 that shares its number.
		expect(zellijPane(PANES_0461, 0)).toEqual({ tab: 0, columns: 79, side: "right" });
		expect(zellijPane(PANES_0440, 1)).toEqual({ tab: 0, columns: 62, side: "left" });
		expect(zellijPane(PANES_0461, 7)).toBeNull();
		expect(zellijPane(OLD.stderr, 1)).toBeNull();
		expect(zellijPane(ALONE, 1)).toEqual({ tab: 0, columns: 160, side: null });
		const floating = PANES_0461.replace(
			'"is_floating":false,"is_suppressed":false,"is_collapsed":false,"title":"Files',
			'"is_floating":true,"is_suppressed":false,"is_collapsed":false,"title":"Files',
		);
		expect(zellijPane(floating, 1)).toBeNull();
		const hidden = PANES_0461.replace(
			'"is_suppressed":false,"is_collapsed":false,"title":"Files',
			'"is_suppressed":true,"is_collapsed":false,"title":"Files',
		);
		expect(zellijPane(hidden, 1)).toBeNull();
		expect(zellijTabColumns(TABS_0461, 0)).toBe(160);
		expect(zellijTabColumns(TABS_0440, 0)).toBe(160);
		expect(zellijTabColumns(TABS_0461, 3)).toBeNull();
		expect(zellijTabColumns(NO_SESSION.stderr, 0)).toBeNull();
		expect(zellijResizeArgv(1, false, "left")).toEqual([
			"zellij",
			"action",
			"resize",
			"decrease",
			"left",
			"--pane-id",
			"terminal_1",
		]);
	});

	test("exists only in a Zellij pane, reads the tab, steps its own pane's border and reads the landing back", async () => {
		const { ran, run } = cli([
			ok(PANES_0461),
			ok(TABS_0461),
			ok(PANES_0461),
			...Array(6).fill(ok()),
			ok(sidebarAt(32)),
		]);
		expect(zellijSizer({ ZELLIJ: "0" }, run)).toBeNull();
		expect(zellijSizer({ ZELLIJ_PANE_ID: "1" }, run)).toBeNull();
		expect(zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "terminal_1" }, run)).toBeNull();
		const sizer = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1", ZELLIJ_SESSION_NAME: "s" }, run);
		expect(await sizer?.window()).toEqual({ columns: 160, step: 8, pane: 80 });
		// 80 to 32 columns is six 8-column steps of the left border; Zellij says where they landed. Before each step the
		// pane hears where the steps so far reach.
		const reach: number[] = [];
		expect(await sizer?.resize(32, undefined, r => reach.push(r))).toEqual({ columns: 32, readBack: true });
		expect(reach).toEqual([72, 64, 56, 48, 40, 32]);
		expect(ran).toEqual([
			ZELLIJ_LIST_PANES,
			ZELLIJ_LIST_TABS,
			ZELLIJ_LIST_PANES,
			...Array(6).fill(zellijResizeArgv(1, false, "left")),
			ZELLIJ_LIST_PANES,
		]);
		// Both, tmux first (as the glue detects it): the pane picks the one whose pane is as wide as its terminal.
		const twin = cli([ok("212 106\n")]);
		const both = paneSizers({ TMUX: "/tmp/t,1,0", TMUX_PANE: "%3", ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, twin.run);
		expect(both).toHaveLength(2);
		expect(await both[0]?.window()).toEqual({ columns: 212, step: 1, pane: 106 });
		expect(paneSizers({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, twin.run)).toHaveLength(1);
		expect(paneSizers({}, twin.run)).toEqual([]);
	});

	test("asks at most 20 steps, and a failing step stops it: nothing moved is a failure, a later one says where it is", async () => {
		const far = cli([ok(PANES_0461), ok(TABS_0461), ok(PANES_0461), ...Array(20).fill(ok()), ok(sidebarAt(155))]);
		const sizer = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, far.run);
		await sizer?.window();
		expect(await sizer?.resize(1_000)).toEqual({ columns: 155, readBack: true });
		expect(far.ran.filter(a => a[2] === "resize")).toEqual(Array(20).fill(zellijResizeArgv(1, true, "left")));
		const first = cli([ok(PANES_0461), ok(TABS_0461), ok(PANES_0461), NO_PANE]);
		const failing = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, first.run);
		await failing?.window();
		expect(await failing?.resize(96)).toBeNull();
		const later = cli([ok(PANES_0461), ok(TABS_0461), ok(PANES_0461), ok(), NO_PANE, ok(sidebarAt(88))]);
		const partial = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, later.run);
		await partial?.window();
		expect(await partial?.resize(104)).toEqual({ columns: 88, readBack: true });
	});

	test("a withdrawn request takes no further step and reads nothing back", async () => {
		const abort = new AbortController();
		const { ran, run } = cli([ok(PANES_0461), ok(TABS_0461), ok(PANES_0461), ok(), ok()]);
		const steps = async (argv: string[]) => {
			const r = await run(argv);
			// The user drags the divider while the second step runs.
			if (ran.filter(a => a[2] === "resize").length === 2) abort.abort();
			return r;
		};
		const sizer = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, steps);
		await sizer?.window();
		expect(await sizer?.resize(32, abort.signal)).toBeNull();
		expect(ran.slice(3)).toEqual(Array(2).fill(zellijResizeArgv(1, false, "left")));
	});

	test("a step that times out ends the steps and is read back; a failed read-back after steps rejects", async () => {
		const timedOut = (out: RunResult[]) => {
			const fake = cli(out);
			return {
				ran: fake.ran,
				run: async (a: string[]) => {
					// The second step's command hangs until NodeHost.run kills it (3 s).
					if (a[2] === "resize" && fake.ran.filter(x => x[2] === "resize").length === 1) {
						fake.ran.push(a);
						throw new Error("zellij timed out after 3000 ms");
					}
					return fake.run(a);
				},
			};
		};
		const slow = timedOut([ok(PANES_0461), ok(TABS_0461), ok(PANES_0461), ok(), ok(sidebarAt(64))]);
		const sizer = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, slow.run);
		await sizer?.window();
		expect(await sizer?.resize(32)).toEqual({ columns: 64, readBack: true });
		expect(slow.ran.filter(a => a[2] === "resize")).toHaveLength(2);
		expect(slow.ran.at(-1)).toEqual(ZELLIJ_LIST_PANES);
		for (const back of [NO_SESSION, undefined]) {
			const failing = cli([ok(PANES_0461), ok(TABS_0461), ok(PANES_0461), ok(), ok(), ...(back ? [back] : [])]);
			const lost = zellijSizer({ ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, failing.run);
			await lost?.window();
			await expect(lost?.resize(64)).rejects.toThrow();
		}
	});

	test("reads no window where Zellij cannot resize the pane: before 0.44.0, outside a session, nothing beside it", async () => {
		const env = { ZELLIJ: "0", ZELLIJ_PANE_ID: "1" };
		for (const out of [[OLD], [NO_SESSION], [ok(PANES_0461), NO_SESSION]]) {
			expect(await zellijSizer(env, cli(out).run)?.window()).toBeNull();
		}
		const { ran, run } = cli([ok(ALONE)]);
		const sizer = zellijSizer(env, run);
		expect(await sizer?.window()).toBeNull();
		expect(ran).toEqual([ZELLIJ_LIST_PANES]);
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

	test("an OSC 52 write that reaches no terminal (the inline pane) is no copy: without a clipboard program it fails", async () => {
		const ok = await new NodeHost({ ...hooks(), writeTerminal: () => false }, undefined, {}, "freebsd").copy("x");
		expect(ok).toBe(false);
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

describe.skipIf(process.platform === "win32")("run children", () => {
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	/** Real time: the processes are real. Polls until `pid` is gone, at most 2 s. */
	const gone = async (pid: number) => {
		for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(20);
		return !alive(pid);
	};
	const pidIn = async (file: string) => {
		for (let i = 0; i < 100 && !existsSync(file); i++) await Bun.sleep(20);
		return Number(readFileSync(file, "utf8").trim());
	};

	test("a timed-out command and the process it started are both killed", async () => {
		const host = new NodeHost(hooks());
		const file = join(dir, "pid");
		const run = host.run(["sh", "-c", `sleep 30 & echo $! > '${file}'; wait`], { timeoutMs: 300 });
		await expect(run).rejects.toThrow("timed out");
		expect(await gone(await pidIn(file))).toBe(true);
	});

	test("disposing the host kills its running commands and their children, but not a process that left the group", async () => {
		const host = new NodeHost(hooks());
		const kept = join(dir, "kept");
		await host.run([
			"sh",
			"-c",
			`perl -e 'use POSIX; setsid(); sleep 30' </dev/null >/dev/null 2>&1 & echo $! > '${kept}'`,
		]);
		const file = join(dir, "pid");
		const run = host.run(["sh", "-c", `sleep 30 & echo $! > '${file}'; wait`]).catch(() => null);
		const child = await pidIn(file);
		host.dispose();
		expect(await gone(child)).toBe(true);
		await run;
		const opener = await pidIn(kept);
		expect(alive(opener)).toBe(true);
		process.kill(opener, "SIGKILL");
	});
});
