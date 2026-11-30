// The browser driver over a fake DevTools connection: no browser is started here.
import { expect, test } from "vitest";
import { ChromeDriver } from "../../../src/adapters/computer/chrome_driver.js";
import { SimulatedComputer } from "../../../src/adapters/computer/simulated.js";

const none = new AbortController().signal;
const allow = () => undefined;

function driver(page: Record<string, unknown>) {
	const sent: { method: string; params: unknown }[] = [];
	const chrome = new ChromeDriver(async () => ({
		send: async (method, params) => {
			sent.push({ method, params });
			// Ruling SEC-1-R3 (D-134): the driver takes the page's address from the browser's own
			// frame tree, never from the page's script, so the fake answers it with the page's address.
			if (method === "Page.getFrameTree")
				return typeof page.url === "string"
					? {
							frameTree: { frame: { id: "f1", loaderId: "l1", url: page.url } },
						}
					: { frameTree: {} };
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
		await expect(chrome.open(url, none, allow)).rejects.toThrow();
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
	expect(
		await locked.chrome.act({ name: "type", text: "x" }, none, allow),
	).toContain("refused");
	expect(locked.did("Input.insertText")).toBe(false);
	const open = driver({ ...at, password: false });
	await open.chrome.act({ name: "type", text: "hello" }, none, allow);
	expect(open.did("Input.insertText")).toBe(true);
	expect(
		await open.chrome.act({ name: "key", key: "Meta+Q" }, none, allow),
	).toContain("refused");
	expect(
		await open.chrome.act({ name: "open_app", app: "x" }, none, allow),
	).toContain("refused");
});

test("the simulated screen says it is simulated", async () => {
	const screen = new SimulatedComputer();
	await screen.open("https://example.com/");
	expect((await screen.read()).title).toContain("SIMULATED");
	expect(await screen.act({ name: "click", x: 1, y: 2 })).toContain(
		"SIMULATED",
	);
});

test("the judge is asked before a page opens or anything is done in it", async () => {
	const seen: unknown[] = [];
	const no = (_a: unknown, scene: { front: { url: string } }, url?: string) => {
		seen.push(url ?? scene.front.url);
		return "ask_send";
	};
	const page = driver({ url: "https://example.com/", title: "t" });
	for (const step of [
		() => page.chrome.open("https://example.com/a", none, no),
		() => page.chrome.act({ name: "click", x: 1, y: 2 }, none, no),
		() => page.chrome.act({ name: "key", key: "Enter" }, none, no),
		() => page.chrome.act({ name: "type", text: "x" }, none, no),
		() => page.chrome.act({ name: "scroll" }, none, no),
	])
		await expect(step()).rejects.toMatchObject({ code: "ask_send" });
	expect(seen).toEqual([
		"https://example.com/a",
		...Array(4).fill("https://example.com/"),
	]);
	// Ruling SEC-1-R3: reading the page may ask the browser (the frame tree); nothing acts on it.
	expect(
		page.sent.some(
			(s) => s.method.startsWith("Input.") || s.method === "Page.navigate",
		),
	).toBe(false);
	const robot = driver({ url: "https://example.com/", title: "reCAPTCHA" });
	await expect(
		robot.chrome.act({ name: "click", x: 1, y: 2 }, none, allow),
	).rejects.toMatchObject({ code: "captcha" });
});
