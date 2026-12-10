import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import net from "node:net";
import { type Bridge, startBridge } from "../src/bridge";
import { encode, LineDecoder, type OmpMessage, type PaneMessage } from "../src/protocol";

const open: Bridge[] = [];
afterEach(async () => {
	for (const b of open.splice(0)) await b.close();
});

async function start(sessionId = "t1") {
	const got: PaneMessage[] = [];
	let disconnects = 0;
	const bridge = await startBridge({ onMessage: m => got.push(m), onDisconnect: () => disconnects++ }, { sessionId });
	open.push(bridge);
	return { bridge, got, disconnects: () => disconnects };
}

async function connect(address: string) {
	const received: OmpMessage[] = [];
	const decoder = new LineDecoder<OmpMessage>();
	const socket = net.connect(address);
	await new Promise<void>(r => socket.once("connect", () => r()));
	socket.on("data", d => received.push(...decoder.feed(d)));
	const closed = new Promise<void>(r => socket.once("close", () => r()));
	return { socket, received, closed };
}

const until = async (cond: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error("timeout");
		await Bun.sleep(10);
	}
};

test("a wrong token drops the connection and delivers nothing", async () => {
	const { bridge, got } = await start();
	const c = await connect(bridge.address);
	c.socket.write(`wrong\n${encode({ t: "ready" })}`);
	await c.closed;
	expect(got).toEqual([]);
	expect(bridge.connected).toBe(false);
});

test("the right token connects; messages queue until ready, hello goes out at once", async () => {
	const { bridge, got } = await start();
	const hello: OmpMessage = {
		t: "hello",
		options: {
			activity: "writes",
			glyphs: "auto",
			follow: "on",
			start: "on",
			column: "date",
			dates: "year-month-day",
			clock: "24h",
			ageStyle: "short",
			long: "500",
			hints: "on",
			headers: "on",
			collapse: "off",
			split: "bottom",
			open: "",
			edit: "",
			nerdHint: false,
		},
		cwd: "/w",
		sessionId: "s",
		light: false,
		columns: 140,
	};
	bridge.send(hello);
	bridge.send({ t: "cwd", cwd: "/x" });
	const c = await connect(bridge.address);
	c.socket.write(`${bridge.token}\n`);
	await until(() => c.received.length >= 1);
	expect(c.received.map(m => m.t)).toEqual(["hello"]);
	expect(bridge.ready).toBe(false);
	c.socket.write(encode({ t: "ready" }));
	await until(() => c.received.length >= 2);
	expect(c.received.map(m => m.t)).toEqual(["hello", "cwd"]);
	expect(got).toEqual([{ t: "ready" }]);
	bridge.send({ t: "focus" });
	await until(() => c.received.length >= 3);
	c.socket.write(encode({ t: "selected", path: "/a" }));
	await until(() => got.length >= 2);
	expect(got[1]).toEqual({ t: "selected", path: "/a" });
});

test("close sends bye, ends the connection and removes the socket file", async () => {
	const { bridge } = await start();
	const c = await connect(bridge.address);
	c.socket.write(`${bridge.token}\n${encode({ t: "ready" })}`);
	await until(() => bridge.ready);
	await bridge.close();
	await c.closed;
	expect(c.received.at(-1)).toEqual({ t: "bye" });
	if (process.platform !== "win32") expect(fs.existsSync(bridge.address)).toBe(false);
});

test("a throwing message handler does not stop later messages or the connection", async () => {
	const decoderSeen: string[] = [];
	const bridge = await startBridge(
		{
			onMessage: m => {
				decoderSeen.push(m.t);
				throw new Error("boom");
			},
		},
		{ sessionId: "t2" },
	);
	open.push(bridge);
	const c = await connect(bridge.address);
	c.socket.write(`${bridge.token}\n${encode({ t: "ready" })}${encode({ t: "closed" })}`);
	await until(() => decoderSeen.length >= 2);
	expect(decoderSeen).toEqual(["ready", "closed"]);
	expect(bridge.connected).toBe(true);
});
