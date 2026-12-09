// Manual check of the real Windows Terminal launch through the real extension (not part of `bun test`): the installed
// omp in a 140x40 PTY with this extension and WT_SESSION KEPT in its environment. No prompt is sent. After the omp
// prompt has settled it types /filetree, prints omp's screen, quits omp and checks that no pane process for the
// pipe is left. A pane flashes in the current Windows Terminal window.
// Usage: bun scripts/wt-omp-smoke.ts   (must run inside Windows Terminal)
import * as path from "node:path";
import { Terminal } from "@xterm/headless";

if (!process.env.WT_SESSION) {
	console.log("SKIPPED: WT_SESSION is not set in this shell, so there is no Windows Terminal to open a pane in.");
	process.exit(0);
}
const cols = 140;
const rows = 40;
const ext = path.resolve(import.meta.dir, "../src/extension.ts");
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const env: Record<string, string | undefined> = { ...process.env };
for (const key of ["TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_SESSION_NAME"]) delete env[key];
const proc = Bun.spawn(["omp", "--no-session", "-e", ext], {
	cwd: process.cwd(),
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

async function screen(): Promise<string[]> {
	await pending;
	const buf = term.buffer.active;
	return Array.from({ length: rows }, (_, y) => (buf.getLine(y)?.translateToString(true) ?? "").trimEnd());
}
async function settle(ms: number, max: number): Promise<string[]> {
	const end = Date.now() + max;
	let last = "";
	let since = Date.now();
	for (;;) {
		const lines = await screen();
		const joined = lines.join("\n");
		if (joined !== last) {
			last = joined;
			since = Date.now();
		}
		if (joined.trim() && Date.now() - since >= ms) return lines;
		if (Date.now() > end) return lines;
		await Bun.sleep(100);
	}
}
const show = (title: string, lines: string[]) =>
	console.log(`--- ${title}\n${lines.map((l, i) => `${String(i).padStart(2)}|${l}`).join("\n")}`);
async function type(text: string) {
	for (const ch of text) {
		tty.write(ch);
		await Bun.sleep(20);
	}
	await Bun.sleep(400);
	tty.write("\r");
}
async function panes(): Promise<{ pid: number; pipe: string }[]> {
	const ps = Bun.spawn(
		[
			"powershell",
			"-NoProfile",
			"-Command",
			"Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'omp-filetree-' -and $_.Name -notmatch 'powershell' } | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }",
		],
		{ stdout: "pipe" },
	);
	const text = await new Response(ps.stdout).text();
	return text
		.split(/\r?\n/)
		.filter(Boolean)
		.map(line => {
			const [pid, cmd = ""] = line.split("\t");
			return { pid: Number(pid), pipe: /omp-filetree-[\w-]+/.exec(cmd)?.[0] ?? "" };
		});
}

try {
	show("omp started", await settle(2500, 40_000));
	await Bun.sleep(4000);
	await type("/filetree");
	show("after /filetree + Enter", await settle(3000, 20_000));
	const running = await panes();
	console.log(`pane processes while omp runs: ${JSON.stringify(running)}`);
	await type("/exit");
	const code = await Promise.race([proc.exited, Bun.sleep(15_000).then(() => "omp did not exit within 15 s")]);
	console.log(`omp exit: ${code}`);
	await Bun.sleep(3000);
	const pipes = new Set(running.map(p => p.pipe).filter(Boolean));
	const left = (await panes()).filter(p => pipes.has(p.pipe));
	console.log(
		`pane processes left 3 s after omp exited, for pipe(s) ${[...pipes].join(", ") || "(none seen)"}: ${JSON.stringify(left)}`,
	);
} finally {
	proc.kill();
}
