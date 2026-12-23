import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createTerminalLauncher } from "@oh-my-pi/pi-coding-agent/subprocess/terminal-launch";
import { validateRequest } from "@oh-my-pi/pi-coding-agent/subprocess/terminal-launch/validate";
import {
	closePaneArgv,
	closingCommand,
	cmuxRequest,
	customArgv,
	detectPaneHost,
	herdrRequest,
	herdrResizeArgv,
	hostCli,
	loginShell,
	orcaRequest,
	paneCommand,
	startIn,
	tmuxRequest,
	tmuxResizeArgv,
	wtArgv,
	wtEscape,
	wtExePath,
	zellijRequest,
} from "../src/launch";
import {
	CMUX_ENV,
	CMUX_PANE,
	CMUX_SURFACE,
	CMUX_WORKSPACE,
	HERDR_ENV,
	HERDR_LAYOUT,
	HERDR_LAYOUT_NESTED,
	ORCA_ENV,
	ORCA_NEW,
	ORCA_OWN,
	recordedCli,
} from "./mux-fixtures";

const dirs: string[] = [];
afterEach(async () => {
	for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const command = ["C:\\bun\\bun.exe", "C:\\ext\\main.ts", "--connect", "\\\\.\\pipe\\p", "--token", "abc"];

test("wt argv hands focus back to omp unless the pane takes focus", () => {
	const base = { wtPath: "C:\\wt.exe", size: 0.25, title: "File Tree", cwd: "C:\\proj", command };
	expect(wtArgv({ ...base, focus: false })).toEqual([
		"C:\\wt.exe",
		"-w",
		"0",
		"split-pane",
		"--vertical",
		"--size",
		"0.25",
		"--title",
		"File Tree",
		"-d",
		"C:\\proj",
		...command,
		";",
		"move-focus",
		"left",
	]);
	const focused = wtArgv({ ...base, focus: true });
	expect(focused.slice(-command.length)).toEqual(command);
	expect(focused).not.toContain(";");
});

test("a semicolon inside an argument is escaped so wt does not split the command there", () => {
	expect(wtEscape("a;b")).toBe("a\\;b");
	const argv = wtArgv({ wtPath: "wt", size: 0.3, title: "t;x", cwd: "C:\\a;b", command: ["p", ";"], focus: false });
	expect(argv.filter(a => a === ";")).toEqual([";"]);
	expect(argv).toContain("C:\\a\\;b");
	expect(argv).toContain("\\;");
});

test("pane host detection: wt needs Windows + WT_SESSION, multiplexers win", () => {
	expect(detectPaneHost({ WT_SESSION: "x" }, "win32")).toBe("wt");
	expect(detectPaneHost({ WT_SESSION: "x" }, "linux")).toBeNull();
	expect(detectPaneHost({}, "win32")).toBeNull();
	expect(detectPaneHost({ WT_SESSION: "x", TMUX: "/tmp/t,1,0" }, "win32")).toBe("tmux");
	expect(detectPaneHost({ WT_SESSION: "x", ZELLIJ: "0" }, "win32")).toBe("zellij");
	expect(detectPaneHost({ ZELLIJ: "" }, "linux")).toBe("zellij");
});

test("Herdr, cmux and Orca come after tmux and Zellij and before Windows Terminal, each only with a live pane", () => {
	const orca = { ORCA_PANE_KEY: "t:l", ORCA_WORKTREE_ID: "r::/p" };
	expect(detectPaneHost(HERDR_ENV, "darwin")).toBe("herdr");
	expect(detectPaneHost(CMUX_ENV, "darwin")).toBe("cmux");
	expect(detectPaneHost(orca, "linux")).toBe("orca");
	// Among themselves in omp's order: Herdr, cmux, then Orca, the outer application.
	expect(detectPaneHost({ ...HERDR_ENV, ...CMUX_ENV, ...orca }, "darwin")).toBe("herdr");
	expect(detectPaneHost({ ...CMUX_ENV, ...orca }, "darwin")).toBe("cmux");
	// A multiplexer started inside one of them inherits its markers and wins.
	expect(detectPaneHost({ ...HERDR_ENV, TMUX: "/tmp/t,1,0", TMUX_PANE: "%1" }, "darwin")).toBe("tmux");
	expect(detectPaneHost({ ...orca, ZELLIJ: "0", ZELLIJ_PANE_ID: "1" }, "darwin")).toBe("zellij");
	expect(detectPaneHost({ ...CMUX_ENV, TMUX: "/tmp/t,1,0" }, "darwin")).toBe("tmux");
	// Never on Windows (omp refuses Herdr there, and the closing wrapper needs /bin/sh): Windows Terminal stays.
	for (const env of [orca, CMUX_ENV, HERDR_ENV]) {
		expect(detectPaneHost({ WT_SESSION: "x", ...env }, "win32")).toBe("wt");
		expect(detectPaneHost(env, "win32")).toBeNull();
	}
	// On macOS or Linux a WT_SESSION inherited from elsewhere does not matter.
	expect(detectPaneHost({ WT_SESSION: "x", ...orca }, "linux")).toBe("orca");
	// Markers that name no pane omp's launcher can split: Herdr without a pane id, the Herdr desktop app, a cmux socket
	// override or workspace alone, half of Orca's pair, blank values.
	for (const env of [
		{ HERDR_ENV: "1" },
		{ HERDR_WORKSPACE_ID: "w1" },
		{ HC_TERMINAL_ID: "t1" },
		{ CMUX_SOCKET_PATH: "/tmp/cmux.sock" },
		{ CMUX_WORKSPACE_ID: "workspace:1" },
		{ ORCA_PANE_KEY: "t:l" },
		{ ORCA_WORKTREE_ID: "r::/p" },
		{ ORCA_PANE_KEY: " ", ORCA_WORKTREE_ID: "r::/p" },
		{ HERDR_PANE_ID: " " },
	])
		expect(detectPaneHost(env, "darwin")).toBeNull();
	// A Herdr TUI inside the Herdr desktop app: the TUI is the inner layer.
	expect(detectPaneHost({ HC_TERMINAL_ID: "t1", ...HERDR_ENV }, "darwin")).toBe("herdr");
});

test("Herdr, cmux and Orca requests pass omp's own validation, with focus only where omp offers it", () => {
	const cwd = process.platform === "win32" ? "C:\\proj" : "/proj";
	for (const focus of [true, false]) {
		const h = herdrRequest({ command, cwd, focus });
		const c = cmuxRequest({ command, cwd, focus });
		expect(() => validateRequest(h)).not.toThrow();
		expect(() => validateRequest(c)).not.toThrow();
		expect(h).toMatchObject({ multiplexer: "herdr", placement: "pane", direction: "right", focus });
		expect(c).toMatchObject({ multiplexer: "cmux", direction: "right", focus, shellGrammar: "posix" });
		expect("shellGrammar" in h).toBe(false);
	}
	const o = orcaRequest({ command, cwd });
	expect(() => validateRequest(o)).not.toThrow();
	expect(o).toMatchObject({ multiplexer: "orca", direction: "right", shellGrammar: "posix" });
	expect("focus" in o).toBe(false);
	// What omp refuses, so the requests must not carry it: focus on Orca, the grammar assertion missing.
	const c = cmuxRequest({ command, cwd, focus: false });
	expect(() => validateRequest({ ...c, shellGrammar: undefined })).toThrow(/shellGrammar/);
	expect(() => validateRequest({ ...o, focus: false })).toThrow(/focus/);
});

test("only POSIX login shells count: cmux and Orca type `cd '…' && '…'` into $SHELL", () => {
	for (const shell of ["/bin/sh", "/bin/bash", "/bin/zsh", "/opt/homebrew/bin/bash", "/usr/bin/dash", "/bin/ksh"])
		expect(loginShell({ SHELL: shell }).posix).toBe(true);
	for (const shell of [
		"/usr/bin/fish",
		"/opt/homebrew/bin/nu",
		"/usr/local/bin/pwsh",
		"/bin/tcsh",
		"/bin/csh",
		"xonsh",
	])
		expect(loginShell({ SHELL: shell }).posix).toBe(false);
	expect(loginShell({})).toEqual({ name: "", posix: false });
	expect(loginShell({ SHELL: "/usr/bin/fish" }).name).toBe("fish");
	expect(loginShell({ SHELL: "/x/constructor" }).posix).toBe(false);
});

test("each host's CLI is the one omp's launcher runs: plain herdr and cmux, Orca's own resolution", () => {
	// omp's herdr.ts runs `herdr` from PATH, whatever HERDR_BIN_PATH says.
	expect(hostCli("herdr", { HERDR_BIN_PATH: "/h/bin/herdr" })).toBe("herdr");
	expect(hostCli("herdr", {})).toBe("herdr");
	expect(hostCli("orca", ORCA_ENV)).toBe("/tmp/ors-Ll8h/ud/cli/bin/orca");
	expect(hostCli("orca", { ORCA_DEV_REPO_ROOT: "/src/orca" })).toBe("orca-dev");
	expect(hostCli("orca", {})).toBe("orca");
	expect(hostCli("cmux", CMUX_ENV)).toBe("cmux");
	expect(closePaneArgv("herdr", "w1:p2", {})).toEqual(["herdr", "pane", "close", "w1:p2"]);
	expect(closePaneArgv("orca", ORCA_NEW, {})).toEqual([
		"orca",
		"terminal",
		"close",
		`--terminal=${ORCA_NEW}`,
		"--json",
	]);
	expect(closePaneArgv("cmux", CMUX_PANE, {})).toBeNull();
});

/**
 * Runs `closingCommand` for real under /bin/sh with a fake host CLI that logs its arguments; returns the logs. The
 * fake is the pane's own CLI variable when `own` is set (`HERDR_BIN_PATH`, `ORCA_CLI_COMMAND`), and otherwise the
 * name omp runs (`herdr`, `cmux`, Orca's resolution) found first on PATH.
 */
async function runClosing(
	host: "herdr" | "cmux" | "orca",
	omp: Record<string, string>,
	pane: Record<string, string>,
	program: string[],
	own = true,
): Promise<{ cli: string[]; program: string[] }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ft-close-"));
	dirs.push(dir);
	const cli = path.join(dir, "cli");
	await fs.writeFile(cli, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${dir}/cli.log'\n`, {
		mode: 0o755,
	});
	const prog = path.join(dir, "prog");
	await fs.writeFile(prog, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${dir}/prog.log'\nexit 3\n`, {
		mode: 0o755,
	});
	const bin = { herdr: "HERDR_BIN_PATH", cmux: "", orca: "ORCA_CLI_COMMAND" }[host];
	const argv = closingCommand(host, [prog, ...program], {
		...omp,
		...(host === "orca" ? { ORCA_CLI_COMMAND: "" } : {}),
	});
	await fs.copyFile(cli, path.join(dir, argv[5] ?? "missing"));
	const env = { PATH: `${dir}:/usr/bin:/bin`, ...(own && bin ? { [bin]: cli } : {}), ...pane };
	Bun.spawnSync(argv, { env });
	const lines = async (f: string) =>
		(await fs.readFile(path.join(dir, f), "utf8").catch(() => "")).split("\n").filter(Boolean);
	return { cli: await lines("cli.log"), program: await lines("prog.log") };
}

test.skipIf(process.platform === "win32")(
	"the wrapped pane command runs the program exactly, then closes the pane it runs in, never omp's",
	async () => {
		const args = ["--connect", "/tmp/a b/sock", "--token", "it's $HOME"];
		const herdr = await runClosing("herdr", HERDR_ENV, { HERDR_PANE_ID: "w1:p2" }, args);
		expect(herdr.program).toEqual(args);
		// The program exited 3; the pane is closed anyway, with the pane's own HERDR_BIN_PATH.
		expect(herdr.cli).toEqual(["pane", "close", "w1:p2"]);
		// Without HERDR_BIN_PATH in the pane: the `herdr` omp runs, from the pane's PATH.
		expect((await runClosing("herdr", HERDR_ENV, { HERDR_PANE_ID: "w1:p2" }, args, false)).cli).toEqual([
			"pane",
			"close",
			"w1:p2",
		]);
		const orca = await runClosing("orca", ORCA_ENV, { ORCA_TERMINAL_HANDLE: ORCA_NEW }, args);
		expect(orca.cli).toEqual(["terminal", "close", `--terminal=${ORCA_NEW}`]);
		const other = "8c3f0e6b-2d4a-4b9e-a1f7-5e2d9c6b3a80";
		const cmux = await runClosing("cmux", CMUX_ENV, { CMUX_SURFACE_ID: other }, args);
		expect(cmux.cli).toEqual(["close-surface", "--surface", other]);
		// The variable inherited unchanged from omp's pane, or missing: nothing is closed.
		expect((await runClosing("herdr", HERDR_ENV, { HERDR_PANE_ID: "w1:p1" }, args)).cli).toEqual([]);
		expect((await runClosing("orca", ORCA_ENV, { ORCA_TERMINAL_HANDLE: ORCA_OWN }, args)).cli).toEqual([]);
		expect((await runClosing("herdr", HERDR_ENV, {}, args)).cli).toEqual([]);
		expect((await runClosing("cmux", CMUX_ENV, { CMUX_SURFACE_ID: "" }, args)).cli).toEqual([]);
	},
);

test.skipIf(process.platform === "win32")(
	"a program that ran inside a tmux or Zellij the pane's shell started closes nothing: its id may be another pane's",
	async () => {
		const args = ["--token", "t"];
		// A tmux server started from another pane hands that pane's id on: never close it.
		const insides: Record<string, string>[] = [
			{ TMUX: "/tmp/tmux-501/default,1,0" },
			{ ZELLIJ: "0" },
			{ ZELLIJ: "" },
		];
		for (const inside of insides) {
			expect((await runClosing("herdr", HERDR_ENV, { HERDR_PANE_ID: "w1:p7", ...inside }, args)).cli).toEqual([]);
			expect((await runClosing("orca", ORCA_ENV, { ORCA_TERMINAL_HANDLE: ORCA_NEW, ...inside }, args)).cli).toEqual(
				[],
			);
			expect((await runClosing("cmux", CMUX_ENV, { CMUX_SURFACE_ID: CMUX_PANE, ...inside }, args)).cli).toEqual([]);
		}
		// An empty TMUX is no tmux.
		expect((await runClosing("herdr", HERDR_ENV, { HERDR_PANE_ID: "w1:p7", TMUX: "" }, args)).cli).toEqual([
			"pane",
			"close",
			"w1:p7",
		]);
	},
);

/** The `omp-herdr-*` script directories in omp's temp dir now. */
const herdrScripts = async () => new Set((await fs.readdir(os.tmpdir())).filter(d => d.startsWith("omp-herdr-")));

test.skipIf(process.platform === "win32")(
	"omp's own Herdr, Orca and cmux launchers take the requests and run the CLI as recorded",
	async () => {
		const before = await herdrScripts();
		const cwd = "/proj";
		const calls: string[][] = [];
		const launcher = (environment: Record<string, string>) =>
			createTerminalLauncher({ environment: () => environment, platform: "darwin", runCli: recordedCli(calls) });
		const wrapped = closingCommand("herdr", command, HERDR_ENV);
		expect(await launcher(HERDR_ENV)(herdrRequest({ command: wrapped, cwd, focus: false }))).toEqual({
			multiplexer: "herdr",
			placement: "pane",
			id: "w1:p2",
		});
		expect(calls[0]).toEqual(["herdr", "pane", "split", "w1:p1", "--direction", "right", "--cwd", cwd, "--no-focus"]);
		// The line typed into the new pane's shell is `/bin/sh <script>`, whatever that shell is.
		expect(calls[1]?.slice(0, 4)).toEqual(["herdr", "pane", "run", "w1:p2"]);
		expect(calls[1]?.[4]).toMatch(/^\/bin\/sh \/\S+\/omp-herdr-[\w-]+\/launch$/);
		calls.length = 0;
		await launcher(HERDR_ENV)(herdrRequest({ command: wrapped, cwd, focus: true }));
		expect(calls[0]?.at(-1)).toBe("--focus");
		// The scripts omp wrote for the two launches are gone: the recorded `pane run` never runs them.
		expect([...(await herdrScripts())].filter(d => !before.has(d))).toEqual([]);

		calls.length = 0;
		const orca = await launcher(ORCA_ENV)(orcaRequest({ command: closingCommand("orca", command, ORCA_ENV), cwd }));
		expect(orca).toEqual({ multiplexer: "orca", placement: "pane", id: ORCA_NEW });
		const split = calls[1] ?? [];
		expect(split.slice(0, 5)).toEqual([
			ORCA_ENV.ORCA_CLI_COMMAND,
			"terminal",
			"split",
			`--terminal=${ORCA_OWN}`,
			"--direction=horizontal",
		]);
		expect(split.find(a => a.startsWith("--command="))).toStartWith("--command=cd '/proj' && '/bin/sh' '-c' ");
		expect(split.some(a => a.includes("focus"))).toBe(false);

		calls.length = 0;
		const cmux = await launcher(CMUX_ENV)(
			cmuxRequest({ command: closingCommand("cmux", command, CMUX_ENV), cwd, focus: false }),
		);
		expect(cmux).toEqual({ multiplexer: "cmux", placement: "pane", id: CMUX_PANE });
		expect(calls[0]?.slice(0, 8)).toEqual([
			"cmux",
			"--json",
			"new-split",
			"right",
			"--workspace",
			CMUX_WORKSPACE,
			"--surface",
			CMUX_SURFACE,
		]);
		expect(calls[0]?.slice(-2)).toEqual(["--focus", "false"]);
	},
);

test.skipIf(process.platform === "win32")(
	"the shell text omp types into Orca runs the wrapped program in POSIX shells",
	async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ft-typed-"));
		dirs.push(dir);
		const calls: string[][] = [];
		const launch = createTerminalLauncher({
			environment: () => ORCA_ENV,
			platform: "darwin",
			runCli: recordedCli(calls),
		});
		const log = path.join(dir, "argv.log");
		const program = ["/bin/sh", "-c", `printf '%s\\n' "$@" > '${log}'`, "x", "a b", "it's", "ünï", "$HOME"];
		await launch(orcaRequest({ command: closingCommand("orca", program, ORCA_ENV), cwd: dir }));
		const typed = (calls[1] ?? []).find(a => a.startsWith("--command="))?.slice("--command=".length) ?? "";
		let ran = 0;
		for (const shell of ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash", "/bin/ksh"]) {
			if (!(await Bun.file(shell).exists())) continue;
			ran++;
			await fs.rm(log, { force: true });
			Bun.spawnSync([shell, "-c", typed], { env: { PATH: "/usr/bin:/bin" } });
			expect([shell, (await fs.readFile(log, "utf8")).split("\n").slice(0, 4)]).toEqual([
				shell,
				["a b", "it's", "ünï", "$HOME"],
			]);
		}
		expect(ran).toBeGreaterThan(0);
	},
);

test("Herdr resize: size of the tab, moving only the pane's own divider (recorded layouts)", () => {
	// 134 columns split in half; size 0.25 is 34: the divider moves right by (100 - 67) / 134.
	const shrink = herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p2", 0.25);
	expect(shrink).toEqual([
		"herdr",
		"pane",
		"resize",
		"--pane",
		"w1:p2",
		"--direction",
		"right",
		"--amount",
		"0.246269",
	]);
	expect(134 - Math.round(134 * (0.5 + Number(shrink?.at(-1))))).toBe(34);
	// Growing moves the left divider left (0.6 of 134 is 80); maxWidth caps the target.
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p2", 0.6)?.slice(-3)).toEqual(["left", "--amount", "0.097015"]);
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p2", 0.6, 67)).toBeNull();
	// Herdr keeps a ratio within 0.1-0.9: a tiny size lands on the 0.9 limit, 13 columns.
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p2", 0.05)?.at(-1)).toBe("0.400000");
	// Already that wide, the left pane, a pane that is not there, output that is not a layout: nothing.
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p2", 0.5)).toBeNull();
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p1", 0.25)).toBeNull();
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT, "w1:p9", 0.25)).toBeNull();
	expect(herdrResizeArgv("herdr", "not json", "w1:p2", 0.25)).toBeNull();
	// Beside a pane on its right: growing moves its own (inner) divider; shrinking would move the outer one, so no.
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT_NESTED, "w1:p4", 0.6)?.slice(-3)).toEqual([
		"left",
		"--amount",
		"0.161157",
	]);
	expect(herdrResizeArgv("herdr", HERDR_LAYOUT_NESTED, "w1:p4", 0.25)).toBeNull();
});

test("wt.exe is resolved by full path, never by bare name", () => {
	expect(wtExePath({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" })).toBe(
		"C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
	);
	expect(wtExePath({})).toBeNull();
});

test("custom launch template: {command} expands in place, {cwd} to the cwd, no shell", () => {
	const pane = ["bun", "m.ts", "--token", "t"];
	expect(customArgv("wezterm cli split-pane --right --percent 25 --cwd {cwd} -- {command}", pane, "/w")).toEqual([
		"wezterm",
		"cli",
		"split-pane",
		"--right",
		"--percent",
		"25",
		"--cwd",
		"/w",
		"--",
		...pane,
	]);
	expect(customArgv('kitty @ launch "--title=File Tree"', pane, "/w")).toEqual([
		"kitty",
		"@",
		"launch",
		"--title=File Tree",
		...pane,
	]);
	expect(customArgv("sh -c 'run {command}'", pane, "/w")).toEqual(["sh", "-c", "run bun m.ts --token t"]);
	expect(customArgv("   ", pane, "/w")).toBeNull();
});

test("pane command line", () => {
	expect(paneCommand({ bun: "bun", mainTs: "m.ts", address: "a", token: "t" })).toEqual([
		"bun",
		"m.ts",
		"--connect",
		"a",
		"--token",
		"t",
	]);
});

test("tmux and Zellij requests pass omp's own validation", () => {
	// omp checks the cwd with the running platform's rules, so it must be absolute here.
	const cwd = process.platform === "win32" ? "C:\\proj" : "/proj";
	const t = tmuxRequest({ command, cwd, focus: false });
	const z = zellijRequest({ command, cwd, focus: true });
	expect(() => validateRequest(t)).not.toThrow();
	expect(() => validateRequest(z)).not.toThrow();
	expect(t).toMatchObject({
		multiplexer: "tmux",
		placement: "pane",
		direction: "right",
		execution: "direct",
		focus: false,
	});
	expect(z).toMatchObject({ multiplexer: "zellij", placement: "pane", direction: "right", focus: true });
	expect("name" in t).toBe(false);
});

test.skipIf(process.platform === "win32")(
	"a pane started from a deleted directory still runs bun, in the session's directory or else in /",
	async () => {
		const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ft-cwd-")));
		dirs.push(root);
		const cwd = path.join(root, "it's a $dir");
		await fs.mkdir(cwd);
		const program = [process.execPath, "-e", "console.log(JSON.stringify([process.cwd(), process.argv.at(-1)]))"];
		// Like a tmux server whose directory is gone: the pane's process starts in a directory without a path.
		const run = async (argv: string[]) => {
			const gone = path.join(root, "gone");
			await fs.mkdir(gone);
			const proc = Bun.spawn(["/bin/sh", "-c", 'rmdir "$PWD"; exec "$@"', "sh", ...argv], {
				cwd: gone,
				stdout: "pipe",
				stderr: "ignore",
			});
			const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
			return { stdout: stdout.trim(), exitCode };
		};
		const arg = 'a "b" $c;';
		expect(await run(startIn(cwd, [...program, arg]))).toEqual({ stdout: JSON.stringify([cwd, arg]), exitCode: 0 });
		const missing = path.join(root, "missing");
		expect(await run(startIn(missing, [...program, arg]))).toEqual({
			stdout: JSON.stringify(["/", arg]),
			exitCode: 0,
		});
	},
	30_000, // two bun starts
);

test("tmux resize argv takes a fraction of the window", () => {
	expect(tmuxResizeArgv("%3", 200, 0.25)).toEqual(["tmux", "resize-pane", "-t", "%3", "-x", "50"]);
});
