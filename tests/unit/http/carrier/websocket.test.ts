import { createServer, type IncomingMessage } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import {
	handshakeAccept,
	refuseUpgrade,
	ServerSocket,
	type SocketOptions,
} from "../../../../src/http/carrier/websocket.js";
import { until } from "../../../support/until.js";

const timer = {
	set: (ms: number, run: () => void) => setTimeout(run, ms),
	clear: (h: unknown) => clearTimeout(h as NodeJS.Timeout),
};
const closers: (() => void)[] = [];
afterEach(() => {
	for (const close of closers.splice(0)) close();
});

async function serve(options: Partial<SocketOptions> = {}) {
	const messages: string[] = [];
	const closed: (number | null)[] = [];
	const sockets: ServerSocket[] = [];
	const server = createServer();
	server.on("upgrade", (request, stream, head) => {
		const accept = handshakeAccept(request);
		if (accept === undefined) return refuseUpgrade(stream, 400);
		const socket = new ServerSocket(stream, { timer, ...options });
		sockets.push(socket);
		socket.open(accept, head, {
			message: (text) => messages.push(text),
			closed: ({ code }) => closed.push(code),
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	closers.push(() => {
		server.closeAllConnections();
		server.close();
	});
	return { port, messages, closed, sockets };
}

const HANDSHAKE =
	"GET /x HTTP/1.1\r\nhost: a\r\nupgrade: websocket\r\nconnection: keep-alive, Upgrade\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
async function raw(
	port: number,
): Promise<{ socket: Socket; got: () => Buffer; ended: () => boolean }> {
	const socket = connect(port, "127.0.0.1");
	let got = Buffer.alloc(0);
	let ended = false;
	socket.on("data", (d) => {
		got = Buffer.concat([got, d as Buffer]);
	});
	socket.on("close", () => {
		ended = true;
	});
	socket.on("error", () => undefined);
	closers.push(() => socket.destroy());
	socket.write(HANDSHAKE);
	await until(() => got.includes("\r\n\r\n"));
	return { socket, got: () => got, ended: () => ended };
}

describe("handshake", () => {
	const request = (headers: Record<string, string>, method = "GET") =>
		({ method, httpVersion: "1.1", headers }) as unknown as IncomingMessage;
	const good = {
		upgrade: "websocket",
		connection: "keep-alive, Upgrade",
		"sec-websocket-version": "13",
		"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
	};
	test("the RFC's own example", () => {
		expect(handshakeAccept(request(good))).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
	});
	test.each([
		["upgrade", "h2c"],
		["connection", "close"],
		["sec-websocket-version", "8"],
		["sec-websocket-key", "short"],
	])("refused with %s: %s", (name, value) => {
		expect(
			handshakeAccept(request({ ...good, [name]: value })),
		).toBeUndefined();
	});
	test("refused for another method", () => {
		expect(handshakeAccept(request(good, "POST"))).toBeUndefined();
	});
	test("a plain request that asks to upgrade to something else is answered 400", async () => {
		const { port } = await serve();
		const socket = connect(port, "127.0.0.1");
		let text = "";
		socket.on("data", (d) => {
			text += d;
		});
		socket.write(
			"GET / HTTP/1.1\r\nhost: a\r\nupgrade: h2c\r\nconnection: upgrade\r\n\r\n",
		);
		await until(() => text.startsWith("HTTP/1.1 400"));
		socket.destroy();
	});
});

describe("an open socket", () => {
	test("Node's own client talks to it both ways and closes cleanly", async () => {
		const s = await serve();
		const ws = new WebSocket(`ws://127.0.0.1:${s.port}/x`);
		const heard: string[] = [];
		ws.addEventListener("message", (e) => heard.push(String(e.data)));
		await new Promise((done) => ws.addEventListener("open", done));
		ws.send("hello é");
		await until(() => s.messages.length === 1);
		expect(s.messages).toEqual(["hello é"]);
		s.sockets[0]?.send("x".repeat(70_000));
		s.sockets[0]?.send("two");
		await until(() => heard.length === 2);
		expect(heard[0]?.length).toBe(70_000);
		ws.close(1000);
		await until(() => s.closed.length === 1);
		expect(s.closed).toEqual([1000]);
	});
	test("it answers a ping with the same payload", async () => {
		const s = await serve();
		const c = await raw(s.port);
		c.socket.write(Buffer.from([0x89, 0x81, 0, 0, 0, 0, 0x41]));
		await until(() => c.got().includes(Buffer.from([0x8a, 1, 0x41])));
	});
	test("an unmasked frame: close 1002, no message, connection ended", async () => {
		const s = await serve({ close_wait_ms: 20 });
		const c = await raw(s.port);
		c.socket.write(Buffer.from([0x81, 1, 0x41]));
		await until(() => c.got().includes(Buffer.from([0x88, 2, 0x03, 0xea])));
		await until(c.ended);
		expect(s.messages).toEqual([]);
		expect(s.closed).toEqual([1002]);
	});
	test("a frame sent with the handshake is read", async () => {
		const s = await serve();
		const socket = connect(s.port, "127.0.0.1");
		closers.push(() => socket.destroy());
		socket.write(
			Buffer.concat([
				Buffer.from(HANDSHAKE),
				Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x42]),
			]),
		);
		await until(() => s.messages.length === 1);
		expect(s.messages).toEqual(["B"]);
	});
	test("a client gone silent through two pings is dropped once", async () => {
		const s = await serve({ ping_ms: 15 });
		const c = await raw(s.port);
		await until(c.ended);
		expect(s.closed).toEqual([1001]);
	});
	test("a client that resets is reported once", async () => {
		const s = await serve();
		const c = await raw(s.port);
		c.socket.resetAndDestroy();
		await until(() => s.closed.length === 1);
		expect(s.sockets[0]?.isOpen).toBe(false);
		s.sockets[0]?.send("nothing happens");
	});
	test("what a client says after our close is not acted on", async () => {
		const s = await serve({ close_wait_ms: 50 });
		const c = await raw(s.port);
		s.sockets[0]?.close(1008);
		c.socket.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x42]));
		await until(c.ended);
		expect(s.messages).toEqual([]);
		expect(s.closed).toEqual([1008]);
	});
});
