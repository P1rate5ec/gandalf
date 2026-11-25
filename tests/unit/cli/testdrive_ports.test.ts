// The test drive hands the owner's token only to the process it started itself.
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import {
	childIsUp,
	descends,
	heldByChild,
	takenPort,
} from "../../../src/cli/testdrive_ports.js";

const open: { close(): void }[] = [];
afterEach(() => {
	for (const one of open.splice(0)) one.close();
});

async function foreign(host: string): Promise<number> {
	const server = createServer((_req, res) => res.end("ok"));
	await new Promise<void>((done) => server.listen(0, host, done));
	open.push({ close: () => void server.close() });
	return (server.address() as AddressInfo).port;
}

/** As tsx does it: the child is a parent whose own child is the server. */
function nested(): { child: ChildProcess; port: Promise<number> } {
	const inner = `const s=require("http").createServer((q,r)=>r.end("ok"));s.listen(0,"127.0.0.1",()=>console.log(s.address().port))`;
	const outer = `const c=require("child_process").spawn(process.execPath,["-e",${JSON.stringify(inner)}],{stdio:"inherit"});process.on("SIGTERM",()=>{c.kill();process.exit(0)})`;
	const child = spawn(process.execPath, ["-e", outer], {
		stdio: ["ignore", "pipe", "inherit"],
	});
	open.push({ close: () => void child.kill("SIGTERM") });
	return {
		child,
		port: new Promise((done) =>
			child.stdout?.once("data", (d) => done(Number(String(d)))),
		),
	};
}
const idle = (): ChildProcess => {
	const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
		stdio: "ignore",
	});
	open.push({ close: () => void child.kill("SIGKILL") });
	return child;
};

describe("before anything starts", () => {
	test.each(["127.0.0.1", "0.0.0.0"])(
		"a port taken on %s is named and nothing starts",
		async (host) => {
			const port = await foreign(host);
			const said = await takenPort([{ name: "owner", port }]);
			expect(said).toContain(String(port));
			expect(said).toContain("owner");
		},
	);
	test("free ports pass", async () => {
		const server = createServer();
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port } = server.address() as AddressInfo;
		await new Promise((done) => server.close(done));
		expect(await takenPort([{ name: "x", port }])).toBeUndefined();
	});
});

describe("who answers", () => {
	test("another program answering is not the child", {
		timeout: 60_000,
	}, async () => {
		const port = await foreign("127.0.0.1");
		expect(
			await childIsUp({
				url: `http://127.0.0.1:${port}/healthz`,
				child: idle(),
				seconds: 5,
				stopping: () => false,
			}),
		).toBe(false);
	});
	test("the child's own process answering is", {
		timeout: 60_000,
	}, async () => {
		const { child, port } = nested();
		const at = await port;
		expect(heldByChild(at, child)).toBe(true);
		expect(
			await childIsUp({
				url: `http://127.0.0.1:${at}/healthz`,
				child,
				seconds: 5,
				stopping: () => false,
			}),
		).toBe(true);
	});
	test("nobody listening is nobody", () => {
		expect(heldByChild(1, { pid: process.pid })).toBe(false);
	});
	test("a loop of parents ends", () => {
		const loop = new Map([
			[5, 6],
			[6, 5],
		]);
		expect(descends(5, 7, loop)).toBe(false);
		expect(descends(5, 6, loop)).toBe(true);
	});
});
