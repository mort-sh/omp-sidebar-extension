/**
 * IPC server for one sidebar pane over a local socket (Windows named pipe, or a unix socket in a private temp dir).
 * The pane must send the random token as its first line; any other first line drops the connection. Messages sent
 * before the pane reports `ready` are queued. See `protocol.ts` for the wire format.
 */
import * as fs from "node:fs";
import net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { encode, LineDecoder, type OmpMessage, type PaneMessage } from "./protocol";

export interface BridgeEvents {
	/** The pane authenticated and is connected (not yet `ready`). */
	onConnect?: () => void;
	/** A message from the pane (including `ready`). */
	onMessage: (msg: PaneMessage) => void;
	/** The authenticated pane's connection ended. */
	onDisconnect?: () => void;
}

export interface Bridge {
	/** Address to pass to the pane (`--connect`). */
	readonly address: string;
	readonly token: string;
	/** True once the pane is connected and has sent `ready`. */
	readonly ready: boolean;
	readonly connected: boolean;
	/** Send now when the pane is ready, else queue until its `ready` (a leading `hello` goes out on connect). */
	send(msg: OmpMessage): void;
	/** Send `bye`, close the socket and server, remove the socket file. */
	close(): Promise<void>;
}

const randomToken = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");

/** Address for a new bridge: named pipe on Windows, else a socket inside a fresh 0700 temp dir. */
export function makeAddress(sessionId: string, pid: number): { address: string; dir: string | null } {
	const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "session";
	if (process.platform === "win32") return { address: `\\\\.\\pipe\\omp-filetree-${safe}-${pid}`, dir: null };
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-filetree-"));
	fs.chmodSync(dir, 0o700);
	return { address: path.join(dir, `${safe}.sock`), dir };
}

/** Start listening. Resolves once the server accepts connections. */
export async function startBridge(
	events: BridgeEvents,
	opts: { sessionId: string; pid?: number; token?: string } = { sessionId: "session" },
): Promise<Bridge> {
	const token = opts.token ?? randomToken();
	const { address, dir } = makeAddress(opts.sessionId, opts.pid ?? process.pid);
	let socket: net.Socket | null = null;
	let ready = false;
	let queue: OmpMessage[] = [];
	let closed = false;

	const server = net.createServer(s => {
		if (socket || closed) {
			s.destroy();
			return;
		}
		let authed = false;
		let head = "";
		const decoder = new LineDecoder<PaneMessage>();
		s.on("data", chunk => {
			try {
				let rest: string | Uint8Array = chunk;
				if (!authed) {
					head += chunk.toString("utf8");
					const nl = head.indexOf("\n");
					if (nl < 0) {
						if (head.length > 256) s.destroy();
						return;
					}
					if (head.slice(0, nl).replace(/\r$/, "") !== token) {
						s.destroy();
						return;
					}
					authed = true;
					socket = s;
					rest = head.slice(nl + 1);
					// The pane answers `hello` with `ready`, so a queued `hello` goes out at once.
					while (queue[0]?.t === "hello") s.write(encode(queue.shift() as OmpMessage));
					events.onConnect?.();
				}
				for (const m of decoder.feed(rest)) {
					if (m.t === "ready") {
						ready = true;
						const pending = queue;
						queue = [];
						for (const q of pending) s.write(encode(q));
					}
					try {
						events.onMessage(m);
					} catch {}
				}
			} catch {
				// A throwing handler must never escape into the event loop.
			}
		});
		const gone = () => {
			if (socket !== s) return;
			socket = null;
			ready = false;
			if (!closed) {
				try {
					events.onDisconnect?.();
				} catch {}
			}
		};
		s.on("close", gone);
		s.on("error", () => {});
	});

	const listening = Promise.withResolvers<void>();
	server.once("error", listening.reject);
	server.listen(address, () => {
		server.off("error", listening.reject);
		listening.resolve();
	});
	await listening.promise;
	if (process.platform !== "win32") {
		try {
			fs.chmodSync(address, 0o600);
		} catch {}
	}

	return {
		address,
		token,
		get ready() {
			return ready;
		},
		get connected() {
			return socket !== null;
		},
		send(msg) {
			if (closed) return;
			if (socket && ready) socket.write(encode(msg));
			else if (socket && msg.t === "hello" && queue.length === 0) socket.write(encode(msg));
			else queue.push(msg);
		},
		async close() {
			if (closed) return;
			closed = true;
			const s = socket;
			if (s && !s.destroyed) {
				s.write(encode({ t: "bye" }));
				s.end();
				setTimeout(() => s.destroy(), 300).unref();
			}
			const stopped = Promise.withResolvers<void>();
			server.close(() => stopped.resolve());
			await stopped.promise;
			if (dir) {
				try {
					fs.rmSync(dir, { recursive: true, force: true });
				} catch {}
			}
		},
	};
}
