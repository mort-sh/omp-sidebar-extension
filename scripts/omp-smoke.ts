// Manual check against the real omp (not part of `bun test`): runs the installed `omp` in a PTY at 140x40 with this
// extension loaded and WT_SESSION / TMUX / ZELLIJ removed from its environment, types `/filetree` and prints the
// screen. Expected: the "needs Windows Terminal, tmux or Zellij" notice and no extension error.
// Usage: bun scripts/omp-smoke.ts
import * as path from "node:path";
import { Terminal } from "@xterm/headless";

const cols = 140;
const rows = 40;
const ext = path.resolve(import.meta.dir, "../src/extension.ts");
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const env: Record<string, string | undefined> = { ...process.env };
for (const key of ["WT_SESSION", "TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_SESSION_NAME"]) delete env[key];
const proc = Bun.spawn(["omp", "-e", ext], {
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
async function settle(ms = 2500, max = 40_000): Promise<string[]> {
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

try {
	show("omp started", await settle());
	for (const ch of "/filetree") {
		tty.write(ch);
		await Bun.sleep(30);
	}
	await Bun.sleep(500);
	tty.write("\r");
	const after = await settle();
	show("after /filetree + Enter", after);
	const text = after.join("\n");
	console.log(`notice shown: ${text.includes("needs Windows Terminal, tmux or Zellij")}`);
	console.log(`extension error shown: ${/extension.*(error|failed)|failed to load/i.test(text)}`);
} finally {
	tty.write("\x03");
	await Bun.sleep(300);
	tty.write("\x03");
	await Promise.race([proc.exited, Bun.sleep(3000)]);
	proc.kill();
}
