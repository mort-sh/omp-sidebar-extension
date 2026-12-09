import { expect, test } from "bun:test";
import net from "node:net";
import { NetTransport, parseArgs, socketTarget } from "../src/pane/main";
import { encode, LineDecoder, type OmpMessage, type PaneMessage } from "../src/protocol";

test("parseArgs: connect with token, demo with and without a directory, errors", () => {
	expect(parseArgs(["--connect", "tcp://127.0.0.1:5000", "--token", "abc"])).toEqual({
		connect: "tcp://127.0.0.1:5000",
		token: "abc",
	});
	expect(parseArgs(["--demo"])).toEqual({ demo: true });
	expect(parseArgs(["--demo", "/some/dir"])).toEqual({ demo: "/some/dir" });
	expect(parseArgs(["--demo", "--connect", "x"])).toEqual({ demo: true, connect: "x" });
	expect(parseArgs(["--help"]).help).toBe(true);
	expect(parseArgs([]).error).toContain("--connect");
	expect(parseArgs(["--connect"]).error).toContain("needs a value");
	expect(parseArgs(["--bogus"]).error).toContain("unknown argument");
});

test("socketTarget: tcp urls, unix paths and Windows named pipes", () => {
	expect(socketTarget("tcp://127.0.0.1:4242")).toEqual({ host: "127.0.0.1", port: 4242 });
	expect(socketTarget("/tmp/sidebar.sock")).toEqual({ path: "/tmp/sidebar.sock" });
	expect(socketTarget("\\\\.\\pipe\\sidebar-1")).toEqual({ path: "\\\\.\\pipe\\sidebar-1" });
});

test("NetTransport writes the token line first, then JSON lines both ways", async () => {
	const received: string[] = [];
	const decoder = new LineDecoder<PaneMessage>();
	let serverSocket: net.Socket | null = null;
	const server = net.createServer(s => {
		serverSocket = s;
		s.on("data", d => {
			const text = d.toString();
			received.push(text);
		});
	});
	await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as net.AddressInfo).port;
	const transport = new NetTransport(net.connect(socketTarget(`tcp://127.0.0.1:${port}`)), "tok");
	const inbound: OmpMessage[] = [];
	let closed = false;
	transport.onMessage(m => inbound.push(m));
	transport.onClose(() => {
		closed = true;
	});
	transport.send({ t: "ready" });
	for (let i = 0; i < 50 && !serverSocket; i++) await Bun.sleep(10);
	for (let i = 0; i < 50 && received.join("").split("\n").length < 3; i++) await Bun.sleep(10);
	const lines = received.join("");
	expect(lines.startsWith("tok\n")).toBe(true);
	expect(decoder.feed(lines.slice(4))).toEqual([{ t: "ready" }]);
	(serverSocket as unknown as net.Socket).write(`${encode({ t: "focus" })}${encode({ t: "bye" })}`);
	for (let i = 0; i < 50 && inbound.length < 2; i++) await Bun.sleep(10);
	expect(inbound).toEqual([{ t: "focus" }, { t: "bye" }]);
	(serverSocket as unknown as net.Socket).destroy();
	for (let i = 0; i < 50 && !closed; i++) await Bun.sleep(10);
	expect(closed).toBe(true);
	server.close();
});
