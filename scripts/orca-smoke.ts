// Manual real-Orca check (not part of `bun test`): starts a private headless Orca runtime (`orca serve` on its Node
// runtime, `ORCA_SERVE_RUNTIME=orcad`, bound to 127.0.0.1, no pairing) with HOME and ORCA_USER_DATA_PATH in a temp dir,
// so the owner's Orca app and profile are never touched, registers a scratch git repo, creates an Orca terminal in it
// and starts the installed omp there with this extension (scratch settings, `start on`, no other extension, no
// session file). omp's own Orca launcher then splits that terminal. Checks: the sidebar's terminal appears and draws
// the tree; Ctrl+C in it closes its terminal (no shell left); `/filetree` opens it again; `/sidebar toggle` closes it;
// `/sidebar size` restarts it (the old terminal closed); ending omp closes it; omp's terminal and a terminal in another
// tab survive every close; with `SHELL=fish` omp shows the tree inside omp and says why, with no split. The headless
// runtime has no window, so where the focus lands and the split's width are not observable here.
// Sends no prompt (no model turn). Run on macOS (Linux untried).
// Usage: bun scripts/orca-smoke.ts [path/to/orca]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const bin = resolve(process.argv[2] ?? Bun.which("orca") ?? "orca");
const omp = Bun.which("omp");
if (!omp) throw new Error("omp is not on PATH");
const root = mkdtempSync("/tmp/ors-");
const at = (p: string) => join(root, p);
for (const d of ["home", "ud", "proj/src"]) mkdirSync(at(d), { recursive: true });
writeFileSync(at("proj/src/main.ts"), "export {};\n");
writeFileSync(at("proj/README.md"), "# demo\n");
const git = (...args: string[]) => Bun.spawnSync(["git", "-C", at("proj"), ...args]);
git("init", "-q");
git("add", ".");
git("-c", "user.email=smoke@example.com", "-c", "user.name=smoke", "commit", "-qm", "init");
const settings = at("settings.json");
writeFileSync(settings, JSON.stringify({ start: "on", size: 0.25 }));

// A bare environment: nothing of the owner's Orca session, an outer multiplexer or another pane host gets in.
const env: Record<string, string> = {
	PATH: process.env.PATH ?? "/usr/bin:/bin",
	HOME: at("home"),
	ORCA_USER_DATA_PATH: at("ud"),
	TMPDIR: root,
	SHELL: "/bin/sh",
	TERM: "xterm-256color",
	LANG: process.env.LANG ?? "en_US.UTF-8",
};
const port = String(47_000 + Math.floor(Math.random() * 2_000));
const serveLog = at("serve.log");
const serve = Bun.spawn([bin, "serve", "--bind", "127.0.0.1", "--port", port, "--no-pairing", "--json"], {
	cwd: root,
	env: { ...env, ORCA_SERVE_RUNTIME: "orcad" },
	stdout: Bun.file(serveLog),
	stderr: "ignore",
});

/** `orca <args> --json` against the private runtime; its `result`, or null when it failed. */
const oc = (...args: string[]): any => {
	const r = Bun.spawnSync([bin, ...args, "--json"], { cwd: root, env });
	try {
		const out = JSON.parse(r.stdout.toString());
		return out.ok ? out.result : null;
	} catch {
		return null;
	}
};
async function waitFor<T>(what: string, test: () => T | null | undefined | false, ms = 30_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const got = test();
		if (got) return got;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(250);
	}
}

const results: [string, boolean][] = [];
const check = (name: string, ok: boolean, detail = "") => {
	results.push([name, ok]);
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

let worktree = "";
let cleaned = false;
async function cleanUp(): Promise<void> {
	if (cleaned) return;
	cleaned = true;
	if (worktree) oc("terminal", "close", `--worktree=id:${worktree}`, "--all");
	let daemon = 0;
	try {
		const ready = readFileSync(serveLog, "utf8")
			.split("\n")
			.find(l => l.includes("orca_server_ready"));
		daemon = ready ? Number(JSON.parse(ready).health?.terminalDaemon?.pid ?? 0) : 0;
	} catch {}
	serve.kill();
	await serve.exited;
	// The terminal daemon outlives `serve`; it belongs to this temp profile only.
	if (daemon > 0)
		try {
			process.kill(daemon, "SIGTERM");
		} catch {}
	rmSync(root, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => {
		void cleanUp().then(() => process.exit(130));
	});

try {
	await waitFor("orca serve", () => readFileSync(serveLog, "utf8").includes("orca_server_ready"), 60_000);
	const version = (await Bun.$`${bin} --version`.env(env).text()).trim();
	console.log(
		`orca ${version} (headless orcad) at ${bin}; ${(await Bun.$`${omp} --version`.text()).trim()}; temp ${root}`,
	);
	worktree = oc("repo", "add", "--path", at("proj"))?.repo?.id
		? (oc("worktree", "list")?.worktrees?.[0]?.id ?? "")
		: "";
	if (!worktree) throw new Error("orca repo add / worktree list failed");
	const create = () => oc("terminal", "create", `--worktree=id:${worktree}`)?.terminal?.handle as string | undefined;
	const ompTerminal = await waitFor("omp's terminal", create);
	const foreign = await waitFor("a terminal in another tab", create);
	const handles = (): string[] =>
		(oc("terminal", "list", `--worktree=id:${worktree}`)?.terminals ?? []).map((t: { handle: string }) => t.handle);
	const screen = (handle: string): string =>
		(oc("terminal", "read", `--terminal=${handle}`, "--screen")?.terminal?.tail ?? []).join("\n");
	const send = (handle: string, text: string, enter = true) =>
		oc("terminal", "send", `--terminal=${handle}`, `--text=${text}`, ...(enter ? ["--enter"] : []));
	const others = () => handles().filter(h => h !== ompTerminal && h !== foreign);
	const sidebar = (what: string) => waitFor(what, () => others().length === 1 && others()[0]);
	const gone = (what: string) => waitFor(what, () => others().length === 0, 15_000);
	const survivors = (phase: string) =>
		check(
			`${phase}: omp's terminal and the other tab's terminal are still there`,
			[ompTerminal, foreign].every(h => handles().includes(h)),
		);
	const flags = "--no-extensions --no-session --no-skills --no-rules --no-context-files --no-lsp";
	const ext = resolve(import.meta.dir, "mux-smoke-ext.ts");
	const ompLine = (shell: string) =>
		`SHELL=${shell} HOME='${homedir()}' FT_SMOKE_SETTINGS='${settings}' '${omp}' ${flags} -e '${ext}'`;
	await Bun.sleep(1500);
	send(ompTerminal, ompLine("/bin/sh"));

	const s1 = await sidebar("the sidebar from start on");
	await Bun.sleep(2500);
	const tree = screen(s1);
	console.log(tree.split("\n").slice(0, 8).join("\n"));
	check("start on splits omp's terminal and draws the tree there", tree.includes("README.md") && tree.includes("src"));

	send(s1, "\x03", false);
	await gone("Ctrl+C to close the sidebar");
	check("Ctrl+C in the tree closes its terminal, no shell left behind", true);
	survivors("Ctrl+C");

	send(ompTerminal, "/filetree");
	await sidebar("/filetree to open the sidebar");
	check("/filetree opens it", true);
	send(ompTerminal, "/sidebar toggle");
	await gone("/sidebar toggle to close it");
	check("/sidebar toggle closes its terminal, no shell left behind", true);
	survivors("/sidebar toggle");

	send(ompTerminal, "/sidebar toggle");
	const s3 = await sidebar("/sidebar toggle to open it");
	await Bun.sleep(1500);
	send(ompTerminal, "/sidebar size 0.35");
	await waitFor("the restarted pane", () => {
		const o = others();
		return o.length === 1 && o[0] !== s3 && o[0];
	});
	check("/sidebar size restarts it: the old terminal is closed", !handles().includes(s3));
	survivors("/sidebar size");

	send(ompTerminal, "/exit");
	await gone("ending omp to close the sidebar");
	check("ending omp closes the sidebar's terminal", true);
	survivors("ending omp");

	// Back at the shell prompt: omp again, now told its login shell is fish.
	await Bun.sleep(1500);
	send(ompTerminal, ompLine("/usr/bin/fish"));
	await Bun.sleep(8000);
	const fish = screen(ompTerminal);
	check("with SHELL=fish no Orca split is made", others().length === 0);
	check("and omp says why, once", (fish.match(/is not a POSIX shell/g) ?? []).length === 1);
	send(ompTerminal, "/exit");
} catch (e) {
	check(String(e instanceof Error ? e.message : e).split("\n")[0] ?? "error", false);
} finally {
	await cleanUp();
}
const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
