// Manual check in the real Windows Terminal (not part of `bun test`): real bridge + wtArgv + Bun.spawn open the real
// pane beside the current terminal for a few seconds. Waits for `ready`, sends `hello` and one read event, waits for a
// `width` message or 3 s, sends `bye` and reports the wt exit code, whether `ready` arrived, the reported pane columns
// and whether the socket closed after `bye`. This briefly shows a pane in the terminal window.
// Usage: bun scripts/wt-smoke.ts
import * as path from "node:path";
import { startBridge } from "../src/bridge";
import { paneCommand, wtArgv, wtExePath } from "../src/launch";
import type { PaneMessage } from "../src/protocol";
import { DEFAULT_SETTINGS, toOptions } from "../src/settings";

const wtPath = wtExePath(process.env);
if (!wtPath) throw new Error("LOCALAPPDATA is not set");
const cwd = path.resolve(import.meta.dir, "..");
const got: PaneMessage[] = [];
let disconnected = false;
const bridge = await startBridge(
	{
		onMessage: m => got.push(m),
		onDisconnect: () => {
			disconnected = true;
		},
	},
	{ sessionId: "wtsmoke" },
);
const command = paneCommand({
	bun: Bun.which("bun") ?? "bun",
	mainTs: path.join(cwd, "src", "pane", "main.ts"),
	address: bridge.address,
	token: bridge.token,
});
const argv = wtArgv({ wtPath, size: 0.25, title: "File Tree (smoke)", cwd, command, focus: false });
console.log(`argv: ${JSON.stringify(argv)}`);
const wait = async (cond: () => boolean, ms: number) => {
	const end = Date.now() + ms;
	while (!cond() && Date.now() < end) await Bun.sleep(50);
	return cond();
};
try {
	bridge.send({
		t: "hello",
		options: toOptions(DEFAULT_SETTINGS, false),
		cwd: cwd.replaceAll("\\", "/"),
		sessionId: "wtsmoke",
		light: false,
		columns: 140,
	});
	const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const exit = await proc.exited;
	console.log(`wt exit code: ${exit}`);
	const stderr = (await new Response(proc.stderr).text()).trim();
	if (stderr) console.log(`wt stderr: ${stderr}`);
	const ready = await wait(() => got.some(m => m.t === "ready"), 15_000);
	console.log(`ready received: ${ready}`);
	if (ready) {
		const file = `${cwd.replaceAll("\\", "/")}/package.json`;
		bridge.send({ t: "toolStart", call: { id: "r1", kind: "read", path: file }, cwd: cwd.replaceAll("\\", "/") });
		bridge.send({ t: "toolEnd", id: "r1", result: { isError: false }, cwd: cwd.replaceAll("\\", "/") });
		await wait(() => got.some(m => m.t === "width"), 3000);
	}
	const width = got.find((m): m is Extract<PaneMessage, { t: "width" }> => m.t === "width");
	console.log(`pane width message: ${width ? JSON.stringify(width) : "none within 3 s"}`);
	console.log(`messages: ${got.map(m => m.t).join(", ")}`);
	bridge.send({ t: "bye" });
	const closed = await wait(() => disconnected, 5000);
	console.log(`socket closed after bye: ${closed}`);
} finally {
	await bridge.close();
}
