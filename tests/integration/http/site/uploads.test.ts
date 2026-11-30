// M8 (review of 2026-11-24): connections that send slowly do not shut the estimate form.
import { type ClientRequest, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { REQUEST_TIMEOUT_MS } from "../../../../src/http/site/app.js";
import { HOST, ORIGIN, type Site, site } from "./site_support.js";

const open: ClientRequest[] = [];
afterEach(() => {
	for (const r of open.splice(0)) r.destroy();
});

async function listening() {
	const s = await site(undefined, { behind_proxy: true });
	await s.app.listen({ host: "127.0.0.1", port: 0 });
	return s;
}
/** Posts a form from an address; `whole: false` sends its beginning and stops. */
function post(s: Site, ip: string, whole: boolean): Promise<number> {
	const { port } = s.app.server.address() as AddressInfo;
	return new Promise((done, fail) => {
		const r = request(
			{
				port,
				host: "127.0.0.1",
				method: "POST",
				path: "/estimate",
				headers: {
					host: HOST,
					origin: ORIGIN,
					"x-forwarded-for": ip,
					"content-type": "multipart/form-data; boundary=x",
					"content-length": whole ? 4 : 1000,
				},
			},
			(res) => {
				res.resume();
				done(res.statusCode ?? 0);
			},
		);
		open.push(r);
		r.on("error", fail);
		if (whole) r.end("junk");
		else r.write("--x\r\n");
	});
}
const slow = (s: Site, ip: string): void =>
	void post(s, ip, false).catch(() => undefined);
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

test("three slow connections of one visitor leave the form open to everybody else", async () => {
	const s = await listening();
	for (let i = 0; i < 3; i++) slow(s, "203.0.113.9");
	await settled();
	// 400: read and found to be no form. 503 is the shut door.
	expect(await post(s, "198.51.100.4", true)).toBe(400);
	expect(await post(s, "203.0.113.9", true)).toBe(503);
});
/**
 * What the server has seen, from its own events: `seen(n)` waits until n requests have arrived
 * (their headers read, the site's hooks set going), `closed(n)` until n of them have closed on
 * the server's side. An upload is ended only once the server has it, never after a fixed sleep.
 */
function watch(s: Site) {
	let seen = 0;
	let closed = 0;
	const waiting: (() => void)[] = [];
	const wake = () => {
		for (const w of waiting.splice(0)) w();
	};
	s.app.server.on("request", (_request, response) => {
		seen += 1;
		response.once("close", () => {
			closed += 1;
			wake();
		});
		wake();
	});
	const until = async (done: () => boolean) => {
		while (!done()) await new Promise<void>((w) => waiting.push(w));
	};
	return {
		seen: (n: number) => until(() => seen >= n),
		closed: (n: number) => until(() => closed >= n),
	};
}
test("one that ends gives its place back, and counts as a form tried", async () => {
	const s = await listening();
	const server = watch(s);
	let sent = 0;
	for (let i = 0; i < 2; i++) slow(s, "203.0.113.9");
	sent += 2;
	await server.seen(sent);
	expect(await post(s, "203.0.113.9", true)).toBe(503);
	sent += 1;
	for (const r of open.splice(0)) r.destroy();
	await server.closed(sent);
	expect(await post(s, "203.0.113.9", true)).toBe(400);
	sent += 1;
	for (const r of open.splice(0)) r.destroy();
	await server.closed(sent);
	for (let i = 0; i < 40; i++) {
		slow(s, "203.0.113.9");
		sent += 1;
		await server.seen(sent);
		for (const r of open.splice(0)) r.destroy();
		await server.closed(sent);
	}
	expect(await post(s, "203.0.113.9", true)).toBe(429);
});
test("a request has a time by which it must have arrived", async () => {
	const s = await site();
	expect(s.app.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
});
