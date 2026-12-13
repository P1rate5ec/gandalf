// pnpm phone:api's settings for the Host check, and its graceful shutdown (D-159, lane prodready).
import { EventEmitter } from "node:events";
import { expect, test } from "vitest";
import { phoneApiSettings } from "../../../src/cli/phone_api_server.js";
import { stopOnSignals } from "../../../src/cli/phone_api_shutdown.js";

const base = { OWNER_DATABASE_URL: "postgres://owner@127.0.0.1/db" };

test("allowed hosts: loopback names by default, plus the configured names and a named bind address", () => {
	expect(phoneApiSettings(base).allowed_hosts).toEqual([
		"localhost",
		"127.0.0.1",
		"::1",
	]);
	expect(
		phoneApiSettings({
			...base,
			PHONE_API_ALLOWED_HOSTS: " Gandalf.tail1234.ts.net , office-mac.local",
		}).allowed_hosts,
	).toEqual([
		"localhost",
		"127.0.0.1",
		"::1",
		"gandalf.tail1234.ts.net",
		"office-mac.local",
	]);
	expect(
		phoneApiSettings({ ...base, PHONE_API_HOST: "100.101.102.103" })
			.allowed_hosts,
	).toEqual(["localhost", "127.0.0.1", "::1", "100.101.102.103"]);
});

test("allowed hosts: a bad name, or every address with no name, refuses to start (by name, never value)", () => {
	expect(() =>
		phoneApiSettings({ ...base, PHONE_API_ALLOWED_HOSTS: "https://evil/x" }),
	).toThrow(/PHONE_API_ALLOWED_HOSTS has a name that is not a host name/);
	expect(() =>
		phoneApiSettings({ ...base, PHONE_API_ALLOWED_HOSTS: "a,,b" }),
	).toThrow(/PHONE_API_ALLOWED_HOSTS/);
	try {
		phoneApiSettings({ ...base, PHONE_API_ALLOWED_HOSTS: "https://evil/x" });
	} catch (error) {
		expect(String((error as { problems?: unknown }).problems)).not.toContain(
			"evil",
		);
	}
	expect(() =>
		phoneApiSettings({ ...base, PHONE_API_HOST: "0.0.0.0" }),
	).toThrow(/PHONE_API_ALLOWED_HOSTS is needed when PHONE_API_HOST is 0.0.0.0/);
	expect(
		phoneApiSettings({
			...base,
			PHONE_API_HOST: "0.0.0.0",
			PHONE_API_ALLOWED_HOSTS: "gandalf.tail1234.ts.net",
		}).allowed_hosts,
	).toEqual(["localhost", "127.0.0.1", "::1", "gandalf.tail1234.ts.net"]);
});

function fakeProcess() {
	const signals = new EventEmitter();
	const exits: number[] = [];
	const lines: string[] = [];
	return {
		signals,
		exits,
		lines,
		options: {
			signals,
			exit: (code: number) => {
				exits.push(code);
			},
			stderr: (text: string) => {
				lines.push(text);
			},
		},
	};
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("shutdown: on SIGTERM each step runs once, in order, then exit 0", async () => {
	const p = fakeProcess();
	const order: string[] = [];
	stopOnSignals({
		...p.options,
		timeout_ms: 1_000,
		steps: [
			{ name: "listener", run: async () => void order.push("listener") },
			{ name: "assistant", run: async () => void order.push("assistant") },
			{ name: "database", run: async () => void order.push("database") },
		],
	});
	p.signals.emit("SIGTERM");
	p.signals.emit("SIGTERM_IGNORED");
	await tick();
	expect(order).toEqual(["listener", "assistant", "database"]);
	expect(p.exits).toEqual([0]);
	expect(p.lines.join("")).toContain("phone API: stopping");
});

test("shutdown: a step that fails is named by step and class, the rest still run, exit 1", async () => {
	const p = fakeProcess();
	const order: string[] = [];
	stopOnSignals({
		...p.options,
		timeout_ms: 1_000,
		steps: [
			{
				name: "listener",
				run: async () => {
					throw new RangeError("secret detail");
				},
			},
			{ name: "database", run: async () => void order.push("database") },
		],
	});
	p.signals.emit("SIGINT");
	await tick();
	expect(order).toEqual(["database"]);
	expect(p.exits).toEqual([1]);
	const text = p.lines.join("");
	expect(text).toContain("listener did not stop cleanly (RangeError)");
	expect(text).not.toContain("secret detail");
});

test("shutdown: steps that hang end in exit 1 at the deadline; a second signal stops at once", async () => {
	const hung = fakeProcess();
	stopOnSignals({
		...hung.options,
		timeout_ms: 20,
		steps: [{ name: "listener", run: () => new Promise<void>(() => {}) }],
	});
	hung.signals.emit("SIGTERM");
	await new Promise((resolve) => setTimeout(resolve, 60));
	expect(hung.exits).toEqual([1]);
	expect(hung.lines.join("")).toContain("did not stop within");

	const twice = fakeProcess();
	stopOnSignals({
		...twice.options,
		timeout_ms: 10_000,
		steps: [{ name: "listener", run: () => new Promise<void>(() => {}) }],
	});
	twice.signals.emit("SIGTERM");
	twice.signals.emit("SIGINT");
	await tick();
	expect(twice.exits).toEqual([1]);
	expect(twice.lines.join("")).toContain("stopping now");
});
