// Manual check, spends one small model turn (not part of `bun test`): runs the installed omp in a 140x40 PTY in a
// scratch git repo with scripts/inline-smoke-ext.ts (no split-pane host, scratch settings), sends one prompt that makes
// omp read alpha/beta/deep.ts, opens the inline tree with Ctrl+B while the agent works, and samples omp's screen every
// 150 ms: whether the transcript rows above the tree change while it is shown, and the colours the deep.ts name has
// in the tree (the read shimmer). Prints the screens and what it found. omp runs with its own agent directory (it needs
// the provider login) and `--no-session`; the extension's settings file is a scratch one.
// Usage: bun scripts/inline-turn-smoke.ts
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Terminal } from "@xterm/headless";
import { INLINE_HINT } from "../src/inline";

const cols = 140;
const rows = 40;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "ft-inline-turn-"));
await fs.mkdir(path.join(root, "alpha", "beta"), { recursive: true });
await fs.writeFile(path.join(root, "alpha", "beta", "deep.ts"), "export const deep = 1;\n");
await fs.writeFile(path.join(root, "zeta.txt"), "zeta\n");
const git = (...args: string[]) =>
	Bun.spawnSync(["git", "-c", "user.name=smoke", "-c", "user.email=smoke@example.com", ...args], { cwd: root });
git("init", "-q", "-b", "main");
git("add", ".");
git("commit", "-q", "-m", "fixture");
const settings = path.join(root, "..", `ft-inline-settings-${path.basename(root)}.json`);
await fs.writeFile(settings, `${JSON.stringify({ glyphs: "plain" }, null, "\t")}\n`);

const env: Record<string, string | undefined> = { ...process.env, FT_SMOKE_SETTINGS: settings, COLORTERM: "truecolor" };
// NO_COLOR (set by some agent shells) would make omp and the pane draw without colour: the shimmer could not be seen.
for (const key of ["WT_SESSION", "TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_SESSION_NAME", "NO_COLOR"]) delete env[key];
const ext = path.resolve(import.meta.dir, "inline-smoke-ext.ts");
const flags = ["--no-session", "--no-extensions", "--no-skills", "--no-rules", "--no-context-files", "--no-lsp"];
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const proc = Bun.spawn(["omp", ...flags, "-e", ext], {
	cwd: root,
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
const show = (title: string, lines: string[]) =>
	console.log(`--- ${title}\n${lines.map((l, i) => `${String(i).padStart(2)}|${l}`).join("\n")}`);
/** The tree's first row (its close button row sits just above the header) and the transcript rows above it. */
const treeTop = (lines: string[]) => lines.findIndex(l => /^\s+X$/.test(l));

try {
	await Bun.sleep(6000);
	show("omp started", await screen());
	const prompt = "Use the read tool on alpha/beta/deep.ts, then reply with the single word done.";
	for (const ch of prompt) {
		tty.write(ch);
		await Bun.sleep(15);
	}
	await Bun.sleep(400);
	tty.write("\r");
	await Bun.sleep(300);
	tty.write("\x02");
	const transcripts = new Set<string>();
	const deepColours = new Set<string>();
	let shownWhileWorking = 0;
	const frames: string[][] = [];
	const end = Date.now() + 120_000;
	let doneSeen = false;
	while (Date.now() < end) {
		await Bun.sleep(150);
		const lines = await screen();
		const top = treeTop(lines);
		if (top < 0 || !lines.some(l => l.includes(INLINE_HINT))) continue;
		shownWhileWorking++;
		transcripts.add(lines.slice(0, top).join("\n"));
		if (frames.length === 0 || frames.at(-1)?.join("\n") !== lines.join("\n")) frames.push(lines);
		const buf = term.buffer.active;
		for (let y = top; y < rows; y++) {
			const line = buf.getLine(y);
			const x = line?.translateToString(true).indexOf("deep.ts") ?? -1;
			const cell = x >= 0 ? line?.getCell(x) : undefined;
			if (!cell) continue;
			const mode = cell.isFgRGB() ? "rgb" : cell.isFgPalette() ? "palette" : "default";
			deepColours.add(`${mode}:${cell.getFgColor().toString(16)}`);
		}
		if (lines.slice(0, top).some(l => /^\W*done\.?\W*$/i.test(l.trim()))) {
			doneSeen = true;
			break;
		}
	}
	show("first screen with the tree open", frames[0] ?? []);
	show("last screen with the tree open", frames.at(-1) ?? []);
	console.log(`samples with the tree shown: ${shownWhileWorking}`);
	console.log(`distinct transcript states above the tree while it was shown: ${transcripts.size}`);
	console.log(`omp's reply "done" appeared above the open tree: ${doneSeen}`);
	console.log(`colours the deep.ts name had in the tree: ${[...deepColours].join(", ") || "none (never shown)"}`);
	tty.write("\x02");
	await Bun.sleep(1500);
	show("after Ctrl+B (tree hidden)", await screen());
} finally {
	tty.write("\x04");
	await Bun.sleep(300);
	tty.write("\x04");
	await Promise.race([proc.exited, Bun.sleep(5000)]);
	proc.kill();
	await fs.rm(root, { recursive: true, force: true });
	await fs.rm(settings, { force: true });
}
