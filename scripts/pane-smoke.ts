// Manual real-terminal check (not part of `bun test`): runs the pane in a PTY at 48x30 against a directory, feeds its
// output through @xterm/headless, sends j, j, l (then End, so files are on screen) and a mouse click on a file row, and
// prints the resulting screens.
// Usage: bun scripts/pane-smoke.ts [dir]   (default: the current directory)
import { resolve } from "node:path";
import { Terminal } from "@xterm/headless";

const cols = 48;
const rows = 30;
const dir = resolve(process.argv[2] ?? process.cwd());
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
// Without TMUX/TMUX_PANE and ZELLIJ/ZELLIJ_PANE_ID: run inside tmux or Zellij, the demo's auto-sizing would resize the
// developer's own pane.
const paneEnv: Record<string, string | undefined> = { ...process.env, COLORTERM: "truecolor" };
for (const key of ["TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_PANE_ID"]) delete paneEnv[key];
const proc = Bun.spawn(["bun", resolve(import.meta.dir, "../src/pane/main.ts"), "--demo", dir], {
	terminal: {
		cols,
		rows,
		data(_t: unknown, data: Uint8Array) {
			pending = pending.then(() => new Promise<void>(r => term.write(data, r)));
		},
	},
	env: paneEnv,
} as Parameters<typeof Bun.spawn>[1]);
const tty = (proc as unknown as { terminal: { write(d: string): void } }).terminal;

async function screen(): Promise<string[]> {
	await pending;
	const buf = term.buffer.active;
	return Array.from({ length: rows }, (_, y) => (buf.getLine(y)?.translateToString(true) ?? "").padEnd(cols));
}

async function waitFor(what: string, test: (lines: string[]) => boolean, ms = 15_000): Promise<string[]> {
	const end = Date.now() + ms;
	for (;;) {
		const lines = await screen();
		if (test(lines)) return lines;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n${lines.join("\n")}`);
		await Bun.sleep(50);
	}
}

const show = (title: string, lines: string[]) =>
	console.log(`--- ${title}\n${lines.map((l, i) => `${String(i).padStart(2)}|${l}|`).join("\n")}`);

try {
	const first = await waitFor(
		"the first frame",
		l => l.some(x => x.includes("/ : search")) && l.some(x => x.includes("package.json")),
	);
	show("first frame", first);
	for (const key of ["j", "j", "l"]) {
		tty.write(key);
		await Bun.sleep(300);
	}
	const keyed = await screen();
	show("after j, j, l", keyed);
	tty.write("\x1b[F");
	await waitFor("the End key", l => l.some(x => x.includes("package.json")));
	const ended = await screen();
	show("after End", ended);
	const y = ended.findIndex(l => l.includes("package.json"));
	if (y < 0) throw new Error("package.json is not visible to click");
	tty.write(`\x1b[<0;7;${y + 1}M\x1b[<0;7;${y + 1}m`);
	const clicked = await waitFor("the selection", l => l.some(x => x.includes("selected: package.json")));
	show(`after clicking row ${y} (package.json)`, clicked);
	tty.write("\x03");
	const code = await Promise.race([proc.exited, Bun.sleep(5000).then(() => -1)]);
	const rest = await screen();
	console.log(
		`--- exit code ${code}; alternate screen active: ${term.buffer.active.type === "alternate"}; mouse tracking: ${term.modes.mouseTrackingMode}`,
	);
	if (code !== 0) show("screen at exit", rest);
} finally {
	proc.kill();
}
