// SEC-1 fix round 2 (D-134 item 1, minor a): the browser driver's type step checks, after the
// guard said yes, that the tab still shows the document the guard judged; if the page navigated
// in between (the frame tree's loaderId changed), nothing is typed and the act is refused as
// page_changed. A fake DevTools connection: no browser runs. Fictional hosts and words.
import { expect, test } from "vitest";
import { ChromeDriver } from "../../../src/adapters/computer/chrome_driver.js";

const none = new AbortController().signal;
const URL_NOW = "https://new-shop.example/search";

function driver() {
	const sent: string[] = [];
	const state = { loader: "l1" };
	const chrome = new ChromeDriver(async () => ({
		send: async (method) => {
			sent.push(method);
			switch (method) {
				case "Runtime.evaluate":
					return {
						result: {
							value: JSON.stringify({
								title: "Search",
								text: "x",
								password: false,
								point: [],
								focus: [{ role: "AXTextField", texts: ["Search"] }],
							}),
						},
					};
				case "Page.getFrameTree":
					return {
						frameTree: {
							frame: {
								id: "f1",
								loaderId: state.loader,
								url: URL_NOW,
								securityOrigin: "https://new-shop.example",
								mimeType: "text/html",
							},
						},
					};
				default:
					return {};
			}
		},
		close: async () => undefined,
	}));
	return { chrome, sent, state };
}

const typing = { name: "type" as const, text: "fictional kitchen tiles" };

test("a page that navigated between the guard's yes and typing: nothing is typed, page_changed", async () => {
	const { chrome, sent, state } = driver();
	const guard = () => {
		// The guard judged document l1; another document loads before the text goes in.
		state.loader = "l2";
		return undefined;
	};
	await expect(chrome.act(typing, none, guard)).rejects.toMatchObject({
		code: "page_changed",
	});
	expect(sent).not.toContain("Input.insertText");
});

test("the same document after the guard: the text is typed (guard)", async () => {
	const { chrome, sent } = driver();
	await chrome.act(typing, none, () => undefined);
	expect(sent).toContain("Input.insertText");
});
