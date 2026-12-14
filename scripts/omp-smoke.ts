// Manual check against the real omp (not part of `bun test`): runs the installed `omp` in a PTY with this extension
// loaded (and no other extension) and WT_SESSION / TMUX / ZELLIJ removed from its environment, so the tree shows in
// omp's own inline view. Ctrl+B opens it, `j` moves and a search is typed, Ctrl+B hides it, the composer takes text again, `/filetree src`
// shows it on src, Ctrl+C closes it. Prints the screen after each step and what it found. Sends no prompt.
// Usage: bun scripts/omp-smoke.ts [--cols 140] [--rows 40]
import * as path from "node:path";
import { Terminal } from "@xterm/headless";
import { INLINE_HINT } from "../src/inline";

const arg = (name: string, fallback: number) => {
	const i = process.argv.indexOf(name);
	return i >= 0 ? Number(process.argv[i + 1]) : fallback;
};
const cols = arg("--cols", 140);
const rows = arg("--rows", 40);
const ext = path.resolve(import.meta.dir, "../src/extension.ts");
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const env: Record<string, string | undefined> = { ...process.env };
for (const key of ["WT_SESSION", "TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_SESSION_NAME"]) delete env[key];
const flags = ["--no-extensions", "--no-session", "--no-skills", "--no-rules", "--no-context-files", "--no-lsp"];
const proc = Bun.spawn(["omp", ...flags, "-e", ext], {
	cwd: path.resolve(import.meta.dir, ".."),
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
async function settle(ms = 1500, max = 30_000): Promise<string[]> {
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
const type = async (s: string) => {
	for (const ch of s) {
		tty.write(ch);
		await Bun.sleep(40);
	}
};
const has = (lines: string[], text: string) => lines.join("\n").includes(text);
const results: [string, boolean][] = [];

try {
	await settle(2500);
	tty.write("\x02");
	const open = await settle();
	show("Ctrl+B: the tree in omp's view", open);
	results.push(["Ctrl+B shows the tree and its hint row", has(open, INLINE_HINT) && has(open, "Name")]);
	await type("jjsfit.ts");
	const moved = await settle();
	show('j j, then s and "fit.ts" into the search box', moved);
	results.push([
		"keys reach the tree: the search finds src/pane/fit.ts",
		has(moved, "fit.ts") && !has(moved, ".beads"),
	]);
	tty.write("\x1b");
	await settle();
	tty.write("\x02");
	await settle();
	await type("hello composer");
	const hidden = await settle();
	show("Ctrl+B hides it; typed into the composer", hidden);
	results.push(["Ctrl+B hides the view", !has(hidden, INLINE_HINT)]);
	results.push(["the composer takes text again", has(hidden, "hello composer")]);
	for (let i = 0; i < "hello composer".length; i++) tty.write("\x7f");
	await type("/filetree src");
	await Bun.sleep(400);
	tty.write("\r");
	const command = await settle();
	show("/filetree src", command);
	results.push(["/filetree shows the view again", has(command, INLINE_HINT)]);
	results.push(["/filetree reports the reply", has(command, "File tree on")]);
	tty.write("\x03");
	const closed = await settle();
	show("Ctrl+C in the tree closes it", closed);
	results.push(["Ctrl+C closes the tree", !has(closed, INLINE_HINT)]);
	const all = [open, moved, hidden, command, closed].map(l => l.join("\n")).join("\n");
	results.push(["no extension error", !/extension.*(error|failed)|failed to load|render failed/i.test(all)]);
	console.log(`--- results at ${cols}x${rows}`);
	for (const [what, ok] of results) console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
	if (results.some(([, ok]) => !ok)) process.exitCode = 1;
} finally {
	tty.write("\x04");
	await Bun.sleep(300);
	tty.write("\x04");
	await Promise.race([proc.exited, Bun.sleep(3000)]);
	proc.kill();
}
