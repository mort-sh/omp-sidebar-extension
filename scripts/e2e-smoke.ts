// Manual end-to-end check (not part of `bun test`): the real bridge and the real pane program in a PTY (48x30) over a
// real local socket. Sends `hello`, then a `read` start/end for a file two folders deep, prints the screen, clicks
// another file (the bridge must receive `selected`), then `bye` (the pane must exit 0).
// Usage: bun scripts/e2e-smoke.ts
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Terminal } from "@xterm/headless";
import { startBridge } from "../src/bridge";
import { paneCommand } from "../src/launch";
import type { PaneMessage } from "../src/protocol";
import { DEFAULT_SETTINGS, toOptions } from "../src/settings";

const cols = 48;
const rows = 30;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "ft-e2e-"));
const deep = path.join(root, "alpha", "beta");
await fs.mkdir(deep, { recursive: true });
await fs.writeFile(path.join(deep, "deep.ts"), "export const x = 1;\n");
await fs.writeFile(path.join(deep, "sibling.ts"), "export const y = 2;\n");
await fs.writeFile(path.join(root, "zeta.txt"), "zeta\n");
const rootPosix = root.replaceAll("\\", "/");

const got: PaneMessage[] = [];
const bridge = await startBridge({ onMessage: m => got.push(m) }, { sessionId: "e2e" });
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
let pending: Promise<void> = Promise.resolve();
const mainTs = path.resolve(import.meta.dir, "../src/pane/main.ts");
const [cmd, ...args] = paneCommand({ bun: "bun", mainTs, address: bridge.address, token: bridge.token });
// Without TMUX/TMUX_PANE and ZELLIJ/ZELLIJ_PANE_ID, so a run inside tmux or Zellij can never resize the developer's own
// pane.
const paneEnv: Record<string, string | undefined> = { ...process.env, COLORTERM: "truecolor" };
for (const key of ["TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_PANE_ID"]) delete paneEnv[key];
const proc = Bun.spawn([cmd as string, ...args], {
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
async function waitFor(what: string, test: (l: string[]) => boolean, ms = 15_000): Promise<string[]> {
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
	bridge.send({
		t: "hello",
		options: toOptions({ ...DEFAULT_SETTINGS, glyphs: "plain" }, false),
		cwd: rootPosix,
		sessionId: "e2e",
		light: false,
		columns: 140,
	});
	const t0 = Date.now();
	while (!got.some(m => m.t === "ready")) {
		if (Date.now() - t0 > 15_000) throw new Error("no ready from the pane");
		await Bun.sleep(25);
	}
	console.log(`ready received after ${Date.now() - t0} ms`);
	await waitFor("the tree", l => l.some(x => x.includes("zeta.txt")));
	const file = `${rootPosix}/alpha/beta/deep.ts`;
	bridge.send({ t: "toolStart", call: { id: "r1", kind: "read", path: file }, cwd: rootPosix });
	bridge.send({ t: "toolEnd", id: "r1", result: { isError: false }, cwd: rootPosix });
	const opened = await waitFor("the deep file", l => l.some(x => x.includes("deep.ts")));
	show("after read of alpha/beta/deep.ts", opened);
	const y = opened.findIndex(l => l.includes("zeta.txt"));
	if (y < 0) throw new Error("zeta.txt not visible to click");
	tty.write(`\x1b[<0;6;${y + 1}M\x1b[<0;6;${y + 1}m`);
	const t1 = Date.now();
	while (!got.some(m => m.t === "selected" && m.path?.endsWith("zeta.txt"))) {
		if (Date.now() - t1 > 10_000) throw new Error(`no selected message; got ${JSON.stringify(got)}`);
		await Bun.sleep(25);
	}
	console.log(`bridge received: ${JSON.stringify(got.filter(m => m.t === "selected"))}`);
	show(`after clicking row ${y} (zeta.txt)`, await screen());
	bridge.send({ t: "bye" });
	const code = await Promise.race([proc.exited, Bun.sleep(8000).then(() => -1)]);
	console.log(`pane exit code after bye: ${code}`);
	console.log(`messages from the pane: ${got.map(m => m.t).join(", ")}`);
} finally {
	proc.kill();
	await bridge.close();
	await fs.rm(root, { recursive: true, force: true });
}
