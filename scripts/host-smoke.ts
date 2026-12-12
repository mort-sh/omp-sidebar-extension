// Manual check of real tool events (not part of `bun test`; spends one small model turn): runs the installed omp with
// scripts/host-smoke-ext.ts in a 140x40 PTY in a scratch git repo (one commit, zeta.txt then modified), sends one prompt
// that makes omp read alpha/beta/deep.ts and run `git branch smoke-branch`, replays the pane's log through @xterm/headless and prints
// the whole pane grid plus the foreground colours the deep.ts and zeta.txt names had while omp ran (sampled every 100 ms
// from the pane log: the read shimmer is colour-only and lasts only FLASH_MS) and in the final frame,
// then types /filetree, prints omp's screen and quits omp.
// Usage: bun scripts/host-smoke.ts
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Terminal } from "@xterm/headless";

const cols = 140;
const rows = 40;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "ft-host-"));
await fs.mkdir(path.join(root, "alpha", "beta"), { recursive: true });
await fs.writeFile(path.join(root, "alpha", "beta", "deep.ts"), "export const deep = 1;\n");
await fs.writeFile(path.join(root, "zeta.txt"), "zeta\n");
const git = async (...args: string[]) => {
	const p = Bun.spawn(["git", "-c", "user.name=smoke", "-c", "user.email=smoke@example.com", ...args], {
		cwd: root,
		stdout: "ignore",
		stderr: "pipe",
	});
	if ((await p.exited) !== 0) throw new Error(`git ${args.join(" ")}: ${await new Response(p.stderr).text()}`);
};
await git("init", "-q", "-b", "main");
await git("add", ".");
await git("commit", "-q", "-m", "fixture");
await fs.writeFile(path.join(root, "zeta.txt"), "zeta changed\n");
const settings = path.join(root, "..", `ft-host-settings-${path.basename(root)}.json`);
await fs.writeFile(settings, `${JSON.stringify({ launch: "{command}", glyphs: "plain", start: "on" }, null, "\t")}\n`);
const log = path.join(root, "..", `ft-host-pane-${path.basename(root)}.log`);
await fs.writeFile(log, "");

const ext = path.resolve(import.meta.dir, "host-smoke-ext.ts");
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const proc = Bun.spawn(["omp", "--no-session", "-e", ext], {
	cwd: root,
	env: { ...process.env, FT_SMOKE_LOG: log, FT_SMOKE_SETTINGS: settings },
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
async function settle(ms: number, max: number, until: (l: string[]) => boolean = () => true): Promise<string[]> {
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
		if (joined.trim() && until(lines) && Date.now() - since >= ms) return lines;
		if (Date.now() > end) return lines;
		await Bun.sleep(100);
	}
}
const show = (title: string, lines: string[]) =>
	console.log(`--- ${title}\n${lines.map((l, i) => `${String(i).padStart(2)}|${l}`).join("\n")}`);
// Sample the pane's colours while omp works: feed the growing pane log into a second terminal.
const live = new Terminal({ cols: 48, rows: 30, allowProposedApi: true, scrollback: 0 });
const seen: Record<string, Set<string>> = { "deep.ts": new Set(), "zeta.txt": new Set() };
let sampling = true;
const sampler = (async () => {
	let offset = 0;
	while (sampling) {
		const raw = await fs.readFile(log);
		const text = raw.subarray(offset);
		offset = raw.length;
		if (text.length) await new Promise<void>(r => live.write(text, r));
		const lb = live.buffer.active;
		for (const name of Object.keys(seen)) {
			for (let y = 0; y < 30; y++) {
				const line = lb.getLine(y);
				const x = line?.translateToString(true).indexOf(name) ?? -1;
				const cell = x >= 0 ? line?.getCell(x) : undefined;
				if (!cell) continue;
				const mode = cell.isFgRGB() ? "rgb" : cell.isFgPalette() ? "palette" : "default";
				seen[name]?.add(`${mode}:${cell.getFgColor().toString(16)}`);
			}
		}
		await Bun.sleep(100);
	}
})();
async function type(text: string) {
	for (const ch of text) {
		tty.write(ch);
		await Bun.sleep(20);
	}
	await Bun.sleep(400);
	tty.write("\r");
}

try {
	show("omp started", await settle(2500, 40_000));
	await type(
		"Use the read tool on alpha/beta/deep.ts, then run git branch smoke-branch with the bash tool, then reply with the single word done.",
	);
	const replied = (l: string[]) => l.some(x => /^\W*done\.?\W*$/i.test(x.trim()));
	const after = await settle(2000, 120_000, replied);
	show("omp after the prompt", after);
	console.log(`omp answered done: ${replied(after)}`);

	const raw = await fs.readFile(log);
	const text = raw.toString("utf8");
	const cut = text.lastIndexOf("\nEXIT ");
	const stream = cut >= 0 ? text.slice(0, cut) : text;
	const pane = new Terminal({ cols: 48, rows: 30, allowProposedApi: true, scrollback: 0 });
	await new Promise<void>(r => pane.write(stream, r));
	const pb = pane.buffer.active;
	show(
		"pane grid (replayed pane log)",
		Array.from({ length: 30 }, (_, y) => (pb.getLine(y)?.translateToString(true) ?? "").trimEnd()),
	);

	sampling = false;
	await sampler;
	for (const [name, set] of Object.entries(seen))
		console.log(`colours seen for ${name} while omp ran: ${[...set].join(", ")}`);
	for (const name of ["deep.ts", "zeta.txt"]) {
		for (let y = 0; y < 30; y++) {
			const line = pb.getLine(y);
			const x = line?.translateToString(true).indexOf(name) ?? -1;
			const cell = x >= 0 ? line?.getCell(x) : undefined;
			if (!cell) continue;
			const mode = cell.isFgRGB() ? "rgb" : cell.isFgPalette() ? "palette" : "default";
			const hex = mode === "rgb" ? ` #${cell.getFgColor().toString(16).padStart(6, "0")}` : "";
			console.log(
				`colour ${name}: row ${y} col ${x} fg=${cell.getFgColor()} (${mode}${hex}) bold=${cell.isBold()} dim=${cell.isDim()}`,
			);
		}
	}

	await type("/filetree");
	show("omp after /filetree + Enter", await settle(2500, 20_000));
	await Bun.sleep(1000);
	const out = await fs.readFile(log, "utf8");
	const pane2 = new Terminal({ cols: 48, rows: 30, allowProposedApi: true, scrollback: 0 });
	const cut2 = out.lastIndexOf("\nEXIT ");
	await new Promise<void>(r => pane2.write(cut2 >= 0 ? out.slice(0, cut2) : out, r));
	const pb2 = pane2.buffer.active;
	show(
		"pane grid after /filetree",
		Array.from({ length: 30 }, (_, y) => (pb2.getLine(y)?.translateToString(true) ?? "").trimEnd()),
	);
	await type("/exit");
	const code = await Promise.race([proc.exited, Bun.sleep(15_000).then(() => "omp did not exit within 15 s")]);
	console.log(`omp exit: ${code}`);
	await Bun.sleep(1500);
	const tail = (await fs.readFile(log, "utf8")).split("\n").filter(l => l.startsWith("EXIT"));
	console.log(`pane EXIT line: ${tail.at(-1) ?? "none"}`);
} finally {
	// Kill omp and anything it started, then remove the scratch files (retrying: Windows may hold the directory briefly).
	Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { stdout: "ignore", stderr: "ignore" });
	await proc.exited;
	for (const target of [settings, log, root]) {
		for (let attempt = 0; attempt < 10; attempt++) {
			try {
				await fs.rm(target, { recursive: true, force: true });
				break;
			} catch (e) {
				if (attempt === 9) console.log(`could not remove ${target}: ${e instanceof Error ? e.message : e}`);
				else await Bun.sleep(500);
			}
		}
	}
}
