#!/usr/bin/env bun
// Entry of the standalone sidebar pane: `bun src/pane/main.ts --connect <address> [--token <t>] [--inline]` or
// `--demo [dir]`. Runs under plain bun in a terminal split pane next to omp, or (`--inline`) headless with its frames
// sent to omp over the socket; imports nothing from @oh-my-pi/*.
import net from "node:net";
import { resolve } from "node:path";
import { DEFAULT_SIZE } from "../constants";
import { encode, LineDecoder, type OmpMessage, type PaneMessage } from "../protocol";
import { PaneApp, type Terminal, type Transport } from "./app";

export type CliArgs = {
	connect?: string;
	token?: string;
	demo?: string | true;
	inline?: boolean;
	help?: boolean;
	error?: string;
};

/** Parse `--connect <address>`, `--token <t>`, `--inline`, `--demo [dir]`, `--help`. */
export function parseArgs(argv: string[]): CliArgs {
	const out: CliArgs = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i] as string;
		const value = () => {
			const v = argv[i + 1];
			if (v === undefined || v.startsWith("--")) {
				out.error = `${a} needs a value`;
				return undefined;
			}
			i++;
			return v;
		};
		if (a === "--connect") out.connect = value();
		else if (a === "--token") out.token = value();
		else if (a === "--inline") out.inline = true;
		else if (a === "--demo") {
			const v = argv[i + 1];
			if (v !== undefined && !v.startsWith("--")) {
				out.demo = v;
				i++;
			} else out.demo = true;
		} else if (a === "--help" || a === "-h") out.help = true;
		else out.error = `unknown argument ${a}`;
	}
	if (!out.help && !out.error && !out.connect && out.demo === undefined)
		out.error = "give --connect <address> or --demo [dir]";
	if (!out.help && !out.error && out.inline && !out.connect) out.error = "--inline needs --connect <address>";
	return out;
}

/** `tcp://host:port` → TCP; anything else is a unix socket / Windows named pipe path. */
export function socketTarget(address: string): net.NetConnectOpts {
	const m = /^tcp:\/\/([^:/]+):(\d+)$/.exec(address);
	return m ? { host: m[1] as string, port: Number(m[2]) } : { path: address };
}

/**
 * The inline pane's terminal: no TTY at all. Its size, input and shown state arrive as `size`, `input` and `shown`
 * messages ({@link InlineTransport}); finished frames leave as `frame` messages. Everything `write` gets (enter/leave,
 * title, OSC 52) goes nowhere: copying still uses the clipboard program.
 */
export class FrameTerminal implements Terminal {
	columns = 80;
	rows = 24;
	hidden = true;
	private inputCb: ((d: string | Uint8Array) => void) | null = null;
	private resizeCb: (() => void) | null = null;

	constructor(private out: (msg: PaneMessage) => void) {}
	write(_s: string): void {}
	present(lines: string[], cursor: { x: number; y: number } | null): void {
		this.out({ t: "frame", lines, cursor });
	}
	onResize(cb: () => void): () => void {
		this.resizeCb = cb;
		return () => {
			this.resizeCb = null;
		};
	}
	onInput(cb: (d: string | Uint8Array) => void): () => void {
		this.inputCb = cb;
		return () => {
			this.inputCb = null;
		};
	}
	resize(columns: number, rows: number): void {
		const c = Math.max(1, Math.floor(columns));
		const r = Math.max(1, Math.floor(rows));
		if (c === this.columns && r === this.rows) return;
		this.columns = c;
		this.rows = r;
		this.resizeCb?.();
	}
	input(data: string): void {
		this.inputCb?.(data);
	}
}

/** Routes the inline messages (`size`, `input`, `shown`) to the {@link FrameTerminal}; the rest go to the app. */
export class InlineTransport implements Transport {
	constructor(
		private inner: Transport,
		private term: FrameTerminal,
		private shown: (shown: boolean) => void,
	) {}
	send(msg: PaneMessage): void {
		this.inner.send(msg);
	}
	onMessage(cb: (msg: OmpMessage) => void): void {
		this.inner.onMessage(m => {
			if (m.t === "size") this.term.resize(m.columns, m.rows);
			else if (m.t === "input") this.term.input(m.data);
			else if (m.t === "shown") {
				this.term.hidden = !m.shown;
				this.shown(m.shown);
			} else cb(m);
		});
	}
	onClose(cb: () => void): void {
		this.inner.onClose(cb);
	}
	close(): void {
		this.inner.close();
	}
}

/** JSON-lines transport over a socket; writes the token line first when given. */
export class NetTransport implements Transport {
	private decoder = new LineDecoder<OmpMessage>();
	private closeCb: (() => void) | null = null;
	private closedOnce = false;

	constructor(
		private socket: net.Socket,
		token?: string,
	) {
		if (token) socket.write(`${token}\n`);
		socket.on("close", () => this.fireClose());
		socket.on("error", () => this.fireClose());
	}
	private fireClose(): void {
		if (this.closedOnce) return;
		this.closedOnce = true;
		this.closeCb?.();
	}
	send(msg: PaneMessage): void {
		if (!this.socket.destroyed) this.socket.write(encode(msg));
	}
	onMessage(cb: (msg: OmpMessage) => void): void {
		this.socket.on("data", chunk => {
			for (const m of this.decoder.feed(chunk)) cb(m);
		});
	}
	onClose(cb: () => void): void {
		this.closeCb = cb;
	}
	close(): void {
		this.socket.end();
		setTimeout(() => this.socket.destroy(), 200).unref();
	}
}

/** stdin/stdout as the pane's terminal (raw mode on while the app runs). */
export class StdTerminal implements Terminal {
	private rawWas = false;
	private inputCb: ((d: Buffer) => void) | null = null;

	constructor() {
		if (process.stdin.isTTY) {
			this.rawWas = process.stdin.isRaw;
			process.stdin.setRawMode(true);
		}
		process.stdin.resume();
	}
	get columns(): number {
		return process.stdout.columns || 80;
	}
	get rows(): number {
		return process.stdout.rows || 24;
	}
	write(s: string): void {
		process.stdout.write(s);
	}
	onResize(cb: () => void): () => void {
		process.stdout.on("resize", cb);
		return () => process.stdout.off("resize", cb);
	}
	onInput(cb: (d: string | Uint8Array) => void): () => void {
		const handler = (d: Buffer) => cb(d);
		this.inputCb = handler;
		process.stdin.on("data", handler);
		return () => process.stdin.off("data", handler);
	}
	dispose(): void {
		if (this.inputCb) process.stdin.off("data", this.inputCb);
		if (process.stdin.isTTY) process.stdin.setRawMode(this.rawWas);
		process.stdin.pause();
	}
}

const USAGE = `usage: bun src/pane/main.ts --connect <address> [--token <t>] [--inline]
       bun src/pane/main.ts --demo [dir]
  <address>  unix socket / Windows named pipe path, or tcp://127.0.0.1:<port>`;

export async function main(argv: string[]): Promise<number> {
	const args = parseArgs(argv);
	if (args.help || args.error) {
		console.error(args.error ? `${args.error}\n${USAGE}` : USAGE);
		return args.error ? 2 : 0;
	}
	let transport: Transport | null = null;
	const frames = args.inline ? new FrameTerminal(msg => transport?.send(msg)) : null;
	const terminal: Terminal = frames ?? new StdTerminal();
	let app: PaneApp | null = null;
	let failure: unknown;
	const done = new Promise<number>(resolveDone => {
		const exit = (code: number) => resolveDone(code);
		const die = (err: unknown) => {
			failure = err;
			if (app && !app.isClosed) app.close(false);
			else {
				terminal.dispose?.();
				exit(1);
			}
		};
		process.on("uncaughtException", die);
		process.on("unhandledRejection", die);
		if (args.connect) {
			const socket = net.connect(socketTarget(args.connect));
			socket.once("error", err => {
				if (!app?.isClosed) die(err);
			});
			const wire = new NetTransport(socket, args.token);
			transport = frames ? new InlineTransport(wire, frames, shown => (shown ? app?.refresh() : undefined)) : wire;
		}
		app = new PaneApp({
			terminal,
			transport,
			inline: args.inline,
			// The demo runs with the default settings, auto-sizing included (in tmux or Zellij, beside another pane).
			demo:
				args.demo !== undefined
					? {
							dir: resolve(args.demo === true ? process.cwd() : args.demo),
							autosize: { size: DEFAULT_SIZE },
						}
					: undefined,
			onExit: code => exit(failure ? 1 : code),
		});
		const a = app;
		process.on("SIGINT", () => a.close(true));
		process.on("SIGTERM", () => a.close(false));
		process.on("SIGHUP", () => a.close(false));
		a.start().catch(die);
	});
	const code = await done;
	if (failure) console.error(failure instanceof Error ? (failure.stack ?? failure.message) : String(failure));
	return code;
}

if (import.meta.main) {
	main(process.argv.slice(2)).then(code => process.exit(code));
}
