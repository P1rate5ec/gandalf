// The browser driver over a fake DevTools connection: no browser is started here.
import { expect, test } from "vitest";
import { ChromeDriver } from "../../../src/adapters/computer/chrome_driver.js";
import { SimulatedComputer } from "../../../src/adapters/computer/simulated.js";

function driver(page: Record<string, unknown>) {
	const sent: { method: string; params: unknown }[] = [];
	const chrome = new ChromeDriver(async () => ({
		send: async (method, params) => {
			sent.push({ method, params });
			return { result: { value: JSON.stringify(page) } };
		},
		close: async () => undefined,
	}));
	return { chrome, sent, did: (m: string) => sent.some((s) => s.method === m) };
}

test("a private address is never opened, and a redirect to one is left unread", async () => {
	for (const url of [
		"http://127.0.0.1:4320/",
		"http://192.168.1.1/",
		"file:///etc/passwd",
	]) {
		const { chrome, sent } = driver({});
		await expect(chrome.open(url)).rejects.toThrow();
		expect(sent).toEqual([]);
	}
	const moved = driver({ url: "http://127.0.0.1:4320/", text: "owner data" });
	await expect(moved.chrome.read()).rejects.toThrow("left a private page");
	expect(moved.sent.at(-1)).toEqual({
		method: "Page.navigate",
		params: { url: "about:blank" },
	});
});

test("it types into no password field, presses only named keys and opens no app", async () => {
	const at = { url: "https://example.com/", title: "t" };
	const locked = driver({ ...at, password: true });
	expect(await locked.chrome.act({ name: "type", text: "x" })).toContain(
		"refused",
	);
	expect(locked.did("Input.insertText")).toBe(false);
	const open = driver({ ...at, password: false });
	await open.chrome.act({ name: "type", text: "hello" });
	expect(open.did("Input.insertText")).toBe(true);
	expect(await open.chrome.act({ name: "key", key: "Meta+Q" })).toContain(
		"refused",
	);
	expect(await open.chrome.act({ name: "open_app", app: "x" })).toContain(
		"refused",
	);
});

test("the simulated screen says it is simulated", async () => {
	const screen = new SimulatedComputer();
	await screen.open("https://example.com/");
	expect((await screen.read()).title).toContain("SIMULATED");
	expect(await screen.act({ name: "click", x: 1, y: 2 })).toContain(
		"SIMULATED",
	);
});
