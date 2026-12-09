import { expect, test } from "bun:test";
import { validateRequest } from "@oh-my-pi/pi-coding-agent/subprocess/terminal-launch/validate";
import {
	customArgv,
	detectPaneHost,
	paneCommand,
	tmuxRequest,
	tmuxResizeArgv,
	wtArgv,
	wtEscape,
	wtExePath,
	zellijRequest,
} from "../src/launch";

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

test("tmux resize argv takes a fraction of the window", () => {
	expect(tmuxResizeArgv("%3", 200, 0.25)).toEqual(["tmux", "resize-pane", "-t", "%3", "-x", "50"]);
});
