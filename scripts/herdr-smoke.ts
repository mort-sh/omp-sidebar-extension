// Manual real-Herdr check (not part of `bun test`): runs a private Herdr TUI in a PTY (its HOME, XDG config and state,
// TMPDIR and socket in a temp dir, so the owner's Herdr is never touched), starts the installed omp in its first pane with
// this extension (scratch settings, `start on`, no other extension, no session file) and drives it through omp's own
// Herdr launcher. Checks: the sidebar opens beside omp without taking the focus, at `size` of the tab; Ctrl+C in it
// closes the pane (no shell left); `/filetree` opens it with the focus; `/sidebar toggle` closes it; `/sidebar size`
// restarts it at the new size; ending omp closes it; a shell pane in another tab and omp's own pane survive every
// close. Prints each phase's panes and the pass/fail list. Sends no prompt (no model turn). Run on macOS or Linux.
// Usage: bun scripts/herdr-smoke.ts [path/to/herdr]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Terminal } from "@xterm/headless";

const bin = resolve(process.argv[2] ?? Bun.which("herdr") ?? "herdr");
const omp = Bun.which("omp");
if (!omp) throw new Error("omp is not on PATH");
const root = mkdtempSync("/tmp/hds-");
const at = (p: string) => join(root, p);
for (const d of ["home", "config/herdr", "state", "tmp", "proj/src"]) mkdirSync(at(d), { recursive: true });
writeFileSync(at("config/herdr/config.toml"), "onboarding = false\n");
writeFileSync(at("proj/src/main.ts"), "export {};\n");
writeFileSync(at("proj/README.md"), "# demo\n");
const settings = at("settings.json");
writeFileSync(settings, JSON.stringify({ start: "on", size: 0.25 }));

const env: Record<string, string | undefined> = {};
// Nothing of an outer multiplexer, pane host or the owner's Herdr reaches the private one.
for (const [k, v] of Object.entries(process.env))
	if (!/^(HERDR|HC_|TMUX|ZELLIJ|ORCA|CMUX|XDG_|WT_SESSION|TERM_PROGRAM|NO_COLOR)/.test(k)) env[k] = v;
Object.assign(env, {
	HOME: at("home"),
	XDG_CONFIG_HOME: at("config"),
	XDG_STATE_HOME: at("state"),
	TMPDIR: at("tmp"),
	SHELL: "/bin/sh",
	TERM: "xterm-256color",
	COLORTERM: "truecolor",
});

const version = Bun.spawnSync([bin, "--version"], { env }).stdout.toString().trim();
const cols = 200;
const rows = 50;
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const proc = Bun.spawn([bin], {
	cwd: at("proj"),
	env,
	terminal: {
		cols,
		rows,
		data(_t: unknown, data: Uint8Array) {
			pending = pending.then(() => new Promise<void>(r => term.write(data, r)));
		},
	},
} as Parameters<typeof Bun.spawn>[1]);
const tty = (proc as unknown as { terminal: { write(d: string): void } }).terminal;
term.onData(d => tty.write(d));

/** `herdr <args>` against the private server; the parsed `result` of its JSON, or null. */
const hd = (...args: string[]): any => {
	const r = Bun.spawnSync([bin, ...args], { env });
	try {
		return JSON.parse(r.stdout.toString()).result ?? null;
	} catch {
		return r.exitCode === 0 ? {} : null;
	}
};
type Pane = { pane_id: string; focused: boolean; rect: { width: number } };
const layout = (pane: string): { area: { width: number }; panes: Pane[] } | null =>
	hd("pane", "layout", "--pane", pane)?.layout ?? null;
const allPanes = (): string[] => (hd("pane", "list")?.panes ?? []).map((p: { pane_id: string }) => p.pane_id).sort();

async function waitFor<T>(what: string, test: () => T | null | undefined | false, ms = 20_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const got = test();
		if (got) return got;
		if (Date.now() > end) {
			await pending;
			const buf = term.buffer.active;
			const screen = Array.from({ length: rows }, (_, y) => buf.getLine(y)?.translateToString(true).trimEnd() ?? "");
			throw new Error(`timed out waiting for ${what}\n${screen.join("\n")}`);
		}
		await Bun.sleep(150);
	}
}
const typeInto = async (pane: string, text: string) => {
	hd("pane", "send-text", pane, text);
	await Bun.sleep(300);
	hd("pane", "send-keys", pane, "enter");
};

const results: [string, boolean][] = [];
const check = (name: string, ok: boolean, detail = "") => {
	results.push([name, ok]);
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

let cleaned = false;
async function cleanUp(): Promise<void> {
	if (cleaned) return;
	cleaned = true;
	Bun.spawnSync([bin, "server", "stop"], { env });
	proc.kill();
	await proc.exited;
	rmSync(root, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => {
		void cleanUp().then(() => process.exit(130));
	});

try {
	console.log(`${version} at ${bin}; ${(await Bun.$`${omp} --version`.text()).trim()}; temp ${root}`);
	const ompPane = await waitFor("Herdr's first pane", () => allPanes()[0]);
	const workspace = hd("pane", "get", ompPane)?.pane?.workspace_id ?? "w1";
	const foreign = hd("tab", "create", "--workspace", workspace, "--cwd", at("proj"), "--no-focus")?.root_pane?.pane_id;
	await Bun.sleep(1500);
	const flags = "--no-extensions --no-session --no-skills --no-rules --no-context-files --no-lsp";
	const ext = resolve(import.meta.dir, "mux-smoke-ext.ts");
	await typeInto(ompPane, `HOME='${homedir()}' FT_SMOKE_SETTINGS='${settings}' '${omp}' ${flags} -e '${ext}'`);

	const others = () => allPanes().filter(p => p !== ompPane && p !== foreign);
	const sidebar = async (what: string) => waitFor(what, () => others().length === 1 && others()[0]);
	const gone = async (what: string) => waitFor(what, () => others().length === 0, 10_000);
	const shape = (pane: string) => {
		const l = layout(pane);
		const own = l?.panes.find(p => p.pane_id === pane);
		const focused = l?.panes.find(p => p.focused)?.pane_id;
		return { area: l?.area.width ?? 0, width: own?.rect.width ?? 0, focused };
	};
	const survivors = (phase: string) =>
		check(
			`${phase}: omp's pane and the other tab's pane are still there`,
			[ompPane, foreign].every(p => allPanes().includes(p)),
		);

	const s1 = await sidebar("the sidebar from start on");
	await Bun.sleep(1500);
	const first = shape(s1);
	console.log("start on:", s1, first);
	check("start on opens the sidebar without taking the focus", first.focused === ompPane, `focused ${first.focused}`);
	check(
		"the pane is resized to size 0.25 of the tab",
		Math.abs(first.width - Math.round(first.area * 0.25)) <= 1,
		`${first.width} of ${first.area}`,
	);
	// `pane read` prints the pane's text, not JSON.
	const read = Bun.spawnSync([bin, "pane", "read", s1, "--source", "visible"], { env }).stdout.toString();
	console.log(read.split("\n").slice(0, 8).join("\n"));
	check("the tree is drawn in it", read.includes("README.md") && read.includes("src"));
	// The glue's own resize right after the split must not reach the pane as a hand resize and be saved as `size`
	// (a `width` report is saved 0.8 s after it arrives).
	await Bun.sleep(1500);
	const saved = (await Bun.file(settings).json()) as { size?: number };
	check("the glue's own resize was not saved as a new size", saved.size === 0.25, `size ${saved.size}`);

	hd("pane", "send-keys", s1, "ctrl+c");
	await gone("Ctrl+C to close the pane");
	check("Ctrl+C in the tree closes its pane, no shell left behind", true);
	survivors("Ctrl+C");

	await typeInto(ompPane, "/filetree");
	const s2 = await sidebar("/filetree to open the sidebar");
	await Bun.sleep(1000);
	check("/filetree opens it with the focus", shape(s2).focused === s2, `focused ${shape(s2).focused}`);
	await typeInto(ompPane, "/sidebar toggle");
	await gone("/sidebar toggle to close it");
	check("/sidebar toggle closes the pane, no shell left behind", true);
	survivors("/sidebar toggle");

	await typeInto(ompPane, "/sidebar toggle");
	const s3 = await sidebar("/sidebar toggle to open it");
	await Bun.sleep(1000);
	await typeInto(ompPane, "/sidebar size 0.35");
	const s4 = await waitFor("the restarted pane", () => {
		const o = others();
		return o.length === 1 && o[0] !== s3 && o[0];
	});
	await Bun.sleep(1500);
	const fourth = shape(s4);
	check("/sidebar size restarts it: the old pane is closed", !allPanes().includes(s3));
	check(
		"the new pane is resized to size 0.35",
		Math.abs(fourth.width - Math.round(fourth.area * 0.35)) <= 1,
		`${fourth.width} of ${fourth.area}`,
	);
	survivors("/sidebar size");

	hd("pane", "send-keys", ompPane, "ctrl+c");
	await Bun.sleep(400);
	hd("pane", "send-keys", ompPane, "ctrl+c");
	await gone("ending omp to close the sidebar");
	check("ending omp closes the sidebar's pane", true);
	survivors("ending omp");
} catch (e) {
	check(String(e instanceof Error ? e.message : e).split("\n")[0] ?? "error", false);
	console.log(String(e instanceof Error ? e.message : e));
} finally {
	await cleanUp();
}
const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
