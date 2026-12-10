// Manual real-Zellij check of auto-sizing (not part of `bun test`). Runs Zellij in a PTY through @xterm/headless with its
// config, data, cache and sockets in a temp dir, keeps the focus on an ordinary shell pane and opens the sidebar beside it
// the way omp's openTerminal does (`zellij action new-pane --direction right --name "File Tree" --no-focus`, Zellij
// 0.45.0+; a two-pane layout before that), running `--demo`. Prints the sidebar's width as Zellij reports it at start,
// after a folder opens and closes, after the terminal window shrinks, and after a resize by hand, whether the focus ever
// left the shell pane, and every `zellij` command the panes ran per phase (a logging wrapper sits on their PATH).
// Kills and deletes its session and removes the temp dir at the end, and on Ctrl+C or SIGTERM. Run on macOS only;
// on Linux the XDG_* variables are dropped so Zellij's dirs fall back into the temp HOME (unverified there).
// Usage: bun scripts/zellij-smoke.ts [path/to/zellij] [--record <file>] [--during | --during-with]   (default: zellij on
// PATH; --record saves the raw `list-panes --json` / `list-tabs --json` output at start for the unit tests; instead of
// the phases, --during presses the resize keys in the shell pane, against the sidebar's own steps, and --during-with
// moves the sidebar one step its own way (`zellij action resize decrease left --pane-id`), as soon as the sidebar's first
// fit starts stepping)
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Terminal } from "@xterm/headless";

const argv = process.argv.slice(2);
const recordAt = argv.indexOf("--record");
const record = recordAt >= 0 ? argv.splice(recordAt, 2)[1] : undefined;
const flag = (name: string) => {
	const at = argv.indexOf(name);
	return at >= 0 && argv.splice(at, 1).length > 0;
};
const during = flag("--during");
const duringWith = flag("--during-with");
const bin = resolve(argv[0] ?? Bun.which("zellij") ?? "zellij");

// A short path: Zellij's socket must stay under the 104-byte unix socket limit.
const root = mkdtempSync("/tmp/zjs-");
const dirs = { home: "home", tmp: "tmp", config: "config", bin: "bin", demo: "demo" } as const;
const at = Object.fromEntries(Object.entries(dirs).map(([k, v]) => [k, join(root, v)])) as Record<
	keyof typeof dirs,
	string
>;
for (const d of Object.values(at)) mkdirSync(d);
writeFileSync(
	join(at.config, "config.kdl"),
	'show_startup_tips false\nshow_release_notes false\nsession_serialization false\ndefault_shell "/bin/sh"\n',
);
mkdirSync(join(at.demo, "src"));
writeFileSync(join(at.demo, "src", "a-file-name-long-enough-to-need-more-room.txt"), "x\n");
writeFileSync(join(at.demo, "README.md"), "# demo\n");
writeFileSync(join(at.demo, "notes.txt"), "notes\n");
const log = join(root, "zellij-calls.log");
writeFileSync(log, "");
writeFileSync(join(at.bin, "zellij"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${bin}' "$@"\n`);
chmodSync(join(at.bin, "zellij"), 0o755);
const mainTs = resolve(import.meta.dir, "../src/pane/main.ts");
const layout = join(root, "two.kdl");
writeFileSync(
	layout,
	`layout {
	pane size=1 borderless=true { plugin location="tab-bar"; }
	pane split_direction="vertical" {
		pane focus=true command="/bin/sh"
		pane name="File Tree" cwd="${at.demo}" command="bun" { args "${mainTs}" "--demo" "${at.demo}"; }
	}
	pane size=1 borderless=true { plugin location="status-bar"; }
}
`,
);

const session = `sidebar-smoke-${process.pid}`;
const env: Record<string, string | undefined> = {
	...process.env,
	HOME: at.home,
	TMPDIR: at.tmp,
	ZELLIJ_CONFIG_DIR: at.config,
	PATH: `${at.bin}:${process.env.PATH}`,
	SHELL: "/bin/sh",
	TERM: "xterm-256color",
	COLORTERM: "truecolor",
};
// The variables of an outer tmux or Zellij, and XDG_* (on Linux Zellij keeps config, cache, data and sockets there).
for (const k of Object.keys(env)) if (/^(ZELLIJ(?!_CONFIG_DIR)|TMUX|XDG_)/.test(k)) delete env[k];
// Even `zellij --version` creates its cache and log dirs, so it runs in the temp environment too.
const version = Bun.spawnSync([bin, "--version"], { env }).stdout.toString().trim();
const [, major = 0, minor = 0] = (/(\d+)\.(\d+)\.\d+/.exec(version) ?? []).map(Number);
if (!version) {
	rmSync(root, { recursive: true, force: true });
	throw new Error(`no zellij at ${bin}`);
}
const newPane = major > 0 || minor >= 45;

let cols = 160;
const rows = 40;
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const proc = Bun.spawn([bin, "--session", session, ...(newPane ? [] : ["--new-session-with-layout", layout])], {
	terminal: {
		cols,
		rows,
		data(_t: unknown, data: Uint8Array) {
			pending = pending.then(() => new Promise<void>(r => term.write(data, r)));
		},
	},
	env,
} as Parameters<typeof Bun.spawn>[1]);
const tty = (proc as unknown as { terminal: { write(d: string): void; resize(c: number, r: number): void } }).terminal;
// Zellij queries the terminal at start; xterm answers through onData.
term.onData(d => tty.write(d));

/** `zellij --session <s> <args>` straight to the binary (not logged), with the session's environment. */
const zj = (...args: string[]) => {
	const r = Bun.spawnSync([bin, "--session", session, ...args], { env });
	return { code: r.exitCode, out: r.stdout.toString() };
};

async function screen(): Promise<string[]> {
	await pending;
	const buf = term.buffer.active;
	return Array.from({ length: rows }, (_, y) => buf.getLine(y)?.translateToString(true) ?? "");
}

async function waitFor<T>(what: string, test: () => Promise<T | null | undefined>, ms = 20_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const got = await test();
		if (got) return got;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n${(await screen()).join("\n")}`);
		await Bun.sleep(100);
	}
}

type Listed = { id: number; is_plugin: boolean; is_focused: boolean; pane_content_columns: number };
let shellId = -1;
/** The sidebar's pane and whether the shell pane still has the focus, from Zellij's own `list-panes`. */
function panes(): { tree: Listed; shellFocused: boolean } | null {
	const r = zj("action", "list-panes", "--json");
	if (r.code !== 0) return null;
	const all = (JSON.parse(r.out) as Listed[]).filter(p => !p.is_plugin);
	const shell = all.find(p => p.id === shellId);
	const tree = all.find(p => p.id !== shellId);
	return tree && shell ? { tree, shellFocused: shell.is_focused && !tree.is_focused } : null;
}

const focusLost: string[] = [];
/** Wait until the sidebar's width has not changed for 2.5 s (a fit is 0.5 s quiet time, its steps and a 0.15 s settle). */
async function settled(phase: string): Promise<number> {
	let last = -1;
	let since = Date.now();
	for (;;) {
		const p = panes();
		if (p && !p.shellFocused) focusLost.push(phase);
		const w = p?.tree.pane_content_columns ?? -1;
		if (w !== last) {
			last = w;
			since = Date.now();
		} else if (Date.now() - since >= 2_500) return w;
		await Bun.sleep(100);
	}
}

const results: string[] = [];
const phase = (name: string) => appendFileSync(log, `== ${name}\n`);
async function report(name: string): Promise<number> {
	const w = await settled(name);
	const tab = JSON.parse(zj("action", "list-tabs", "--json").out)[0]?.viewport_columns;
	const open = (await screen()).some(l => l.includes("▾ ■ src"));
	results.push(
		`${name.padEnd(28)} sidebar ${String(w).padStart(3)} columns of ${tab} (folder ${open ? "open" : "closed"})`,
	);
	return w;
}
const keys = (id: number, chars: string) => zj("action", "write-chars", "--pane-id", `terminal_${id}`, chars);

let cleaned = false;
/** Kill and delete the session, then remove the temp dir; once, from `finally` or a signal. */
async function cleanUp(): Promise<void> {
	if (cleaned) return;
	cleaned = true;
	zj("kill-session", session);
	await Promise.race([proc.exited, Bun.sleep(3_000)]);
	proc.kill();
	zj("delete-session", session);
	rmSync(root, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => {
		void cleanUp().then(() => process.exit(130));
	});

try {
	console.log(`${version} at ${bin}; temp dir ${root}`);
	const shellUp = await waitFor("Zellij and the shell prompt", async () => {
		const s = await screen();
		// Zellij 0.46's first-run desktop wizard: Esc dismisses it without installing anything.
		if (s.some(l => l.includes("Welcome to Zellij"))) tty.write("\x1b");
		return s.some(l => l.includes("$ ")) && !s.some(l => l.includes("Welcome to Zellij"));
	});
	if (!shellUp) throw new Error("no shell");
	if (newPane) {
		const listed = JSON.parse(zj("action", "list-panes", "--json").out) as Listed[];
		shellId = listed.find(p => !p.is_plugin)?.id ?? -1;
	} else shellId = 0;
	phase("launch");
	if (newPane) {
		tty.write(
			`zellij action new-pane --direction right --name 'File Tree' --cwd '${at.demo}' --no-focus -- bun '${mainTs}' --demo '${at.demo}'\r`,
		);
	}
	if (during || duringWith) {
		// The wrapper logs each step as it starts. --during: press Ctrl n, - (shrink the shell pane: the sidebar grows,
		// against its own shrinking steps), Enter. --during-with: one `resize decrease left` of the sidebar, straight to
		// the binary (not logged), from here. Either as soon as the first step runs; the sidebar's id is read before.
		let sidebar: number | undefined;
		const end = Date.now() + 20_000;
		while (Date.now() < end) {
			if (duringWith && sidebar === undefined) sidebar = panes()?.tree.id;
			if ((!duringWith || sidebar !== undefined) && readFileSync(log, "utf8").includes("action resize")) break;
			await Bun.sleep(5);
		}
		phase(during ? "keys" : "one step its own way");
		if (during) {
			for (const key of ["\x0e", "-", "\r"]) {
				tty.write(key);
				await Bun.sleep(30);
			}
		} else zj("action", "resize", "decrease", "left", "--pane-id", `terminal_${sidebar}`);
	}
	const first = await waitFor("the sidebar pane", async () => panes());
	if (record) {
		writeFileSync(
			record,
			JSON.stringify({
				version,
				panes: zj("action", "list-panes", "--json").out,
				tabs: zj("action", "list-tabs", "--json").out,
			}),
		);
	}
	const id = first.tree.id;
	results.push(`${"opened".padEnd(28)} sidebar ${String(first.tree.pane_content_columns).padStart(3)} columns`);
	if (during || duringWith) {
		const byHand = await report(during ? "keys during its first fit" : "one step its own way during it");
		const steps = readFileSync(log, "utf8")
			.split("\n")
			.filter(l => l.startsWith("action resize")).length;
		results.push(`steps the sidebar ran until then: ${steps} (6 for its first fit alone)`);
		await waitFor("the demo tree", async () => (await screen()).some(l => l.includes("README.md")));
		keys(id, "k");
		phase("folder opens after it");
		keys(id, "l");
		const opened = await report("folder opened after it");
		phase("folder closes after it");
		keys(id, "h");
		const after = await report("folder closed after it");
		if (during) results.push(`no automatic resize after the keys: ${after === byHand ? "yes" : "NO"}`);
		else results.push(`still fitting after it: ${opened > byHand && after === byHand ? "yes" : "NO"}`);
	} else {
		await report("start (fits)");
		await waitFor("the demo tree", async () => (await screen()).some(l => l.includes("README.md")));
		keys(id, "k"); // the cursor onto the folder (the first row)

		phase("idle 5 s");
		await Bun.sleep(5_000);

		phase("folder opens");
		keys(id, "l");
		await report("folder opened (grows)");

		phase("folder closes");
		keys(id, "h");
		await report("folder closed (shrinks)");

		phase("window 160 -> 120");
		cols = 120;
		term.resize(cols, rows);
		tty.resize(cols, rows);
		await report("window resized (refits)");

		phase("resize by hand");
		// Zellij's own resize keys in the focused shell pane: Ctrl n (resize mode), l (grow at the right border), Enter.
		for (const key of ["\x0e", "l", "\r"]) {
			tty.write(key);
			await Bun.sleep(300);
		}
		const byHand = await report("resized by hand");
		phase("folder opens and closes after the resize by hand");
		keys(id, "l");
		await report("folder opened after it");
		keys(id, "h");
		const after = await report("folder closed after it");
		results.push(`no automatic resize after the resize by hand: ${after === byHand ? "yes" : "NO"}`);
	}
	results.push(
		`focus stayed on the shell pane: ${focusLost.length ? `NO (lost during ${[...new Set(focusLost)].join(", ")})` : "yes"}`,
	);
	console.log(results.join("\n"));
	console.log(`--- zellij commands the panes ran, per phase\n${readFileSync(log, "utf8")}`);
	console.log(`--- screen\n${(await screen()).map((l, y) => `${String(y).padStart(2)}|${l}`).join("\n")}`);
} finally {
	await cleanUp();
}
