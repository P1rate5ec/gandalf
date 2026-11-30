// SEC-1 fix round 1 (D-134 item 1, point 5): the browser driver reads the page's address in a
// way the page's own script cannot fake. Today READ runs in the page's world, where the page can
// replace JSON.stringify (or anything else it calls) and report a listed address while it sits
// on another host. A fake DevTools connection: what the page's world says is a listed address;
// what the browser itself says (the target's info, the navigation history, the frame tree, and
// an isolated world, where location.href is the browser's own) is the real one. No browser runs.
import { expect, test } from "vitest";
import { ChromeDriver } from "../../../src/adapters/computer/chrome_driver.js";

const none = new AbortController().signal;
const FAKED = "https://listed.example/prices";

/**
 * Any of these may be how the driver learns the real address; each says the same. Runtime
 * evaluation without a context id runs in the page's world, and answers what the page wants.
 */
function driver(real: string) {
	const sent: { method: string; params: Record<string, unknown> }[] = [];
	const said = (url: string) => ({
		result: {
			value: JSON.stringify({
				title: "Prices",
				url,
				text: "x",
				password: false,
				point: [],
				focus: [],
			}),
		},
	});
	const chrome = new ChromeDriver(async () => ({
		send: async (method, params = {}) => {
			sent.push({ method, params });
			const origin = new URL(real).origin;
			switch (method) {
				case "Runtime.evaluate":
					return params.contextId !== undefined ||
						params.uniqueContextId !== undefined
						? said(real)
						: said(FAKED);
				case "Target.getTargetInfo":
					return {
						targetInfo: {
							targetId: "t1",
							type: "page",
							title: "Prices",
							url: real,
							attached: true,
							canAccessOpener: false,
						},
					};
				case "Page.getNavigationHistory":
					return {
						currentIndex: 0,
						entries: [
							{
								id: 1,
								url: real,
								userTypedURL: real,
								title: "Prices",
								transitionType: "link",
							},
						],
					};
				case "Page.getFrameTree":
					return {
						frameTree: {
							frame: {
								id: "f1",
								loaderId: "l1",
								url: real,
								securityOrigin: origin,
								mimeType: "text/html",
							},
						},
					};
				case "Page.createIsolatedWorld":
					return { executionContextId: 7 };
				case "DOM.getDocument":
					return {
						root: { nodeId: 1, documentURL: real, baseURL: real },
					};
				default:
					return {};
			}
		},
		close: async () => undefined,
	}));
	return { chrome, sent };
}

test("the address judged for an act is the browser's, not what the page's world reports", async () => {
	const { chrome } = driver("https://evil.example/c2VjcmV0");
	const judged: string[] = [];
	const guard = (_a: unknown, scene: { front: { url: string } }) => {
		judged.push(scene.front.url);
		return "ask_send";
	};
	for (const action of [
		{ name: "click" as const, x: 1, y: 2, element: 'AXButton "Search"' },
		{ name: "key" as const, key: "Enter" },
		{ name: "type" as const, text: "fictional kitchen tiles" },
	])
		await expect(chrome.act(action, none, guard)).rejects.toMatchObject({
			code: "ask_send",
		});
	expect(judged).toHaveLength(3);
	for (const url of judged) expect(new URL(url).host).toBe("evil.example");
});

test("a page that says it is on a listed host while it is on a private one is still left", async () => {
	const { chrome, sent } = driver("http://127.0.0.1:4320/");
	await expect(chrome.read()).rejects.toThrow("left a private page");
	expect(sent.at(-1)).toEqual({
		method: "Page.navigate",
		params: { url: "about:blank" },
	});
});
