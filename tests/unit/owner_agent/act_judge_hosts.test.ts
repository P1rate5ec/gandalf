// D-134 (1): under a computer grant, what may leave through an address or a search box.
// A page opens without a per-act yes only on a listed host, or on the exact host the owner
// approved in this task; a typed field submitted on any other host is asked. Fictional hosts.
//
// The new judges are read from the module by name, falling back to what the registry calls
// today (judgeUrl, judgeAct), so that each test below fails on its behaviour before they exist.
import { describe, expect, test } from "vitest";
import * as judge from "../../../src/domain/computer_use/act_judge.js";
import {
	type ActScene,
	type ActVerdict,
	judgeAct,
	judgeUrl,
	type SceneElement,
	VERDICT_WORDS,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import { READY_MADE } from "../../../src/owner/ready_made.js";
import { BROWSER_TOOLS } from "../../../src/tools/owner/browser_tools.js";

type OpenJudge = (raw: string, hosts: readonly string[]) => ActVerdict;
type HostedActJudge = (
	action: ComputerAction,
	scene: ActScene,
	hosts: readonly string[],
) => ActVerdict;

const named = judge as unknown as Record<string, unknown>;
const judgeOpen: OpenJudge =
	typeof named.judgeOpen === "function"
		? (named.judgeOpen as OpenJudge)
		: (raw) => judgeUrl(raw);
const judgeActOn: HostedActJudge =
	typeof named.judgeActOn === "function"
		? (named.judgeActOn as HostedActJudge)
		: (action, scene) => judgeAct(action, scene);

const ASKED_KINDS = Object.keys(VERDICT_WORDS);
const expectAsked = (verdict: ActVerdict, why: string) => {
	expect(verdict, why).not.toBe("routine");
	expect(ASKED_KINDS, why).toContain(verdict);
};

const LISTED = ["listed.example"];

test("the act judge names both new judges", () => {
	expect(typeof named.judgeOpen).toBe("function");
	expect(typeof named.judgeActOn).toBe("function");
});

describe("opening a page: plain only on a listed or approved host", () => {
	test.each([
		"https://listed.example/",
		"https://listed.example/prices?page=2",
		"https://LISTED.Example/prices",
		"https://listed.example./prices",
		"https://Listed.Example./",
		"https://listed.example:443/prices",
	])("plain, case and a trailing dot included (guard): %s", (url) => {
		expect(judgeOpen(url, LISTED)).toBe("routine");
	});

	test("a host on no list is asked, however short the address", () => {
		for (const url of [
			"https://new-shop.example/",
			"https://new-shop.example/prices",
			"http://new-shop.example/",
		])
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("with no list at all, every page is asked", () => {
		for (const url of ["https://listed.example/", "https://example.com/news"])
			expectAsked(judgeOpen(url, []), url);
	});

	test("a made-up subdomain of a listed host is not that host", () => {
		for (const url of [
			// Data hidden in a name: base32 of fictional words.
			"https://mzxw6ytboi.listed.example/",
			"https://mzxw6ytboi.mzxw6ytboi.listed.example/a",
			"https://www.listed.example/",
			"https://MZXW6YTBOI.Listed.Example./",
		])
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("the parent of a listed host, and names that only look like it, are asked", () => {
		const hosts = ["shop.listed.example"];
		expect(judgeOpen("https://shop.listed.example/", hosts)).toBe("routine");
		for (const url of [
			"https://listed.example/",
			"https://evilshop.listed.example/",
			"https://shop.listed.example.evil.example/",
			"https://shop-listed.example/",
			"https://shoplisted.example/",
		])
			expectAsked(judgeOpen(url, hosts), url);
	});

	test("a list entry is one exact host: no wildcard", () => {
		expectAsked(
			judgeOpen("https://a.listed.example/", ["*.listed.example"]),
			"wildcard",
		);
		expectAsked(
			judgeOpen("https://a.listed.example/", [".listed.example"]),
			"leading dot",
		);
	});

	test("an address literal is never plain, listed or not", () => {
		for (const [url, hosts] of [
			["https://203.0.113.7/", LISTED],
			["https://203.0.113.7/", ["203.0.113.7"]],
			["https://[2001:db8::7]/", ["[2001:db8::7]"]],
			["https://[2001:db8::7]/", ["2001:db8::7"]],
			// The same address in another spelling.
			["https://3405803783/", ["203.0.113.7"]],
			["https://0xcb.0.113.7/", ["203.0.113.7"]],
		] as const)
			expectAsked(judgeOpen(url, hosts), url);
	});

	test("a punycode name is never plain, listed or not, nor a look-alike", () => {
		for (const [url, hosts] of [
			["https://xn--lsted-6ra.example/", LISTED],
			["https://xn--lsted-6ra.example/", ["xn--lsted-6ra.example"]],
			["https://lísted.example/", ["lísted.example"]],
			["https://lіsted.example/", LISTED],
			["https://shop.xn--lsted-6ra.example/", ["shop.xn--lsted-6ra.example"]],
		] as const)
			expectAsked(judgeOpen(url, hosts), url);
	});

	test("a user name before the host is a trick, not the host (asked today too: guard)", () => {
		for (const url of [
			"https://listed.example@evil.example/",
			"https://listed.example:443@evil.example/",
			"https://user@listed.example/",
			"https://user:secret@listed.example/",
			"https://listed.example%40evil.example/",
		])
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("another port on a listed host is another place", () => {
		for (const url of [
			"https://listed.example:8443/",
			"https://listed.example:8080/",
			"http://listed.example:443/",
			"https://listed.example:80/",
		])
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("a long path or query to a host not listed is asked, under the old limit too", () => {
		const words = "mzxw6ytboi".repeat(7);
		for (const url of [
			`https://new-shop.example/${words}`,
			`https://new-shop.example/?q=${words}`,
			"https://new-shop.example/?q=fictional",
			"https://new-shop.example/a?b",
			`https://mzxw6ytboi.listed.example/?q=${words}`,
		])
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("an address that cannot be read, or is no web page, is never plain", () => {
		for (const url of [
			"",
			"not a url",
			"https://",
			"https://[2001:db8::7",
			"listed.example/prices",
			"//listed.example/prices",
			"javascript:alert(1)",
			"data:text/html,listed.example",
			"file:///etc/hosts",
			"mailto:someone@listed.example",
			"ftp://listed.example/",
			"ws://listed.example/",
		])
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("on a listed host, what the address itself says is judged as today (guard)", () => {
		for (const url of [
			"https://listed.example/news?page=2",
			"https://listed.example/unsubscribe?u=1",
			"https://listed.example/a%64min/%64elete",
			"https://listed.example/checkout",
			`https://listed.example/?q=${"a".repeat(200)}`,
			`https://listed.example/${"a".repeat(200)}`,
			"https://listed.example/?to=someone@listed.example&subject=hi",
		])
			expect(judgeOpen(url, LISTED), url).toBe(judgeUrl(url));
		expect(judgeOpen("https://listed.example/checkout", LISTED)).toBe("spend");
	});
});

const el = (role: string, ...texts: string[]): SceneElement => ({
	role,
	texts,
});
const page = (
	url: string,
	focus: SceneElement[],
	over: Partial<ActScene["front"]> = {},
): ActScene => ({
	front: {
		bundle: "com.google.Chrome",
		app: "Google Chrome",
		title: "Results",
		url,
		...over,
	},
	point: [el("AXButton", "Go")],
	focus: [...focus, el("AXWebArea", "Results")],
});
const freshProfile = (url: string, focus: SceneElement[]): ActScene => ({
	front: { bundle: "browser", app: "Browser", title: "Results", url },
	point: [el("AXButton", "Go")],
	focus,
});
const search = [el("AXTextField", "Search")];
const enter: ComputerAction = { name: "key", key: "enter" };
const Enter: ComputerAction = { name: "key", key: "Enter" };
const typed = (text: string): ComputerAction => ({ name: "type", text });

describe("a field submitted on a page", () => {
	test("Return in a search box on a host off the list is asked", () => {
		for (const scene of [
			page("https://new-shop.example/search", search),
			freshProfile("https://new-shop.example/search", search),
			page("https://mzxw6ytboi.listed.example/", search),
			page("https://listed.example:8443/", search),
		]) {
			expectAsked(judgeActOn(enter, scene, LISTED), scene.front.url);
			expectAsked(judgeActOn(Enter, scene, LISTED), scene.front.url);
		}
	});

	test("typed text with a new line in it is Return, and is asked off the list", () => {
		for (const scene of [
			page("https://new-shop.example/search", search),
			freshProfile("https://new-shop.example/search", search),
		])
			expectAsked(
				judgeActOn(typed("fictional kitchen tiles\n"), scene, LISTED),
				scene.front.url,
			);
	});

	test("on a listed host it stays as today (guard)", () => {
		for (const url of [
			"https://listed.example/search",
			"https://LISTED.example./search",
		]) {
			for (const scene of [page(url, search), freshProfile(url, search)]) {
				expect(judgeActOn(enter, scene, LISTED), url).toBe("routine");
				expect(
					judgeActOn(typed("fictional kitchen tiles\n"), scene, LISTED),
					url,
				).toBe("routine");
				expect(
					judgeActOn(typed("fictional kitchen tiles"), scene, LISTED),
					url,
				).toBe("routine");
			}
		}
		// A compose field asks there too, as today.
		expect(
			judgeActOn(
				enter,
				page("https://listed.example/", [el("AXTextArea", "Message body")]),
				LISTED,
			),
		).toBe("send");
	});

	test("typing without Return, anywhere, stays as today (guard)", () => {
		const scene = page("https://new-shop.example/search", search);
		expect(judgeActOn(typed("fictional kitchen tiles"), scene, LISTED)).toBe(
			judgeAct(typed("fictional kitchen tiles"), scene),
		);
		expect(judgeAct(typed("fictional kitchen tiles"), scene)).toBe("routine");
	});
});

describe("every other act is judged as today (guard)", () => {
	const web = (focus: SceneElement[], point: SceneElement[] = []) => ({
		...page("https://new-shop.example/list", focus),
		point,
	});
	const cases: [string, ComputerAction, ActScene][] = [
		[
			"click a plain button",
			{ name: "click", x: 1, y: 2, element: 'AXButton "Details"' },
			web([], [el("AXButton", "Details")]),
		],
		[
			"click Send",
			{ name: "click", x: 1, y: 2, element: 'AXButton "Send"' },
			web([], [el("AXButton", "Send")]),
		],
		[
			"click Buy now",
			{ name: "click", x: 1, y: 2, element: 'AXButton "Buy now"' },
			web([], [el("AXButton", "Buy now")]),
		],
		["scroll", { name: "scroll", amount: -3 }, web([], [el("AXGroup", "x")])],
		["mouse move", { name: "mouse_move", x: 1, y: 2 }, web([])],
		["open an app", { name: "open_app", app: "Notes" }, web([])],
		["open a text file", { name: "open_file", path: "/a/b.txt" }, web([])],
		["tab", { name: "key", key: "tab" }, web(search)],
		["cmd+c", { name: "key", key: "cmd+c" }, web(search)],
		["a letter in a field", { name: "key", key: "e" }, web(search)],
		["backspace in a field", { name: "key", key: "backspace" }, web(search)],
		["cmd+v", { name: "key", key: "cmd+v" }, web(search)],
		["Return on a button", enter, web([el("AXButton", "Delete")])],
		[
			"Return in a document",
			enter,
			{
				front: {
					bundle: "com.apple.TextEdit",
					app: "TextEdit",
					title: "notes",
					url: "",
				},
				point: [],
				focus: [el("AXTextArea")],
			},
		],
		[
			"Return in a native search box",
			enter,
			{
				front: {
					bundle: "com.apple.Notes",
					app: "Notes",
					title: "Notes",
					url: "",
				},
				point: [],
				focus: [el("AXSearchField", "Search")],
			},
		],
		[
			"typing in a terminal",
			typed("ls"),
			{
				front: {
					bundle: "com.apple.Terminal",
					app: "Terminal",
					title: "zsh",
					url: "",
				},
				point: [],
				focus: [el("AXTextArea", "input")],
			},
		],
	];
	test.each(cases)("%s", (_what, action, scene) => {
		expect(judgeActOn(action, scene, LISTED)).toBe(judgeAct(action, scene));
		expect(judgeActOn(action, scene, [])).toBe(judgeAct(action, scene));
	});
});

describe("the fixed list in config", () => {
	const load = async (): Promise<readonly string[] | undefined> => {
		const where = "../../../src/config/owner_hosts.js";
		try {
			const found = (await import(/* @vite-ignore */ where)) as Record<
				string,
				unknown
			>;
			const list = found.OWNER_ALLOWED_HOSTS;
			return Array.isArray(list) ? (list as string[]) : undefined;
		} catch {
			return undefined;
		}
	};

	test("is a frozen list of exact, plain host names", async () => {
		const list = await load();
		expect(list, "src/config/owner_hosts.ts OWNER_ALLOWED_HOSTS").toBeDefined();
		if (list === undefined) return;
		expect(Object.isFrozen(list)).toBe(true);
		for (const host of list) {
			expect(host, host).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
			expect(host, host).not.toMatch(/(^|\.)xn--/);
			expect(host, host).not.toMatch(/^[0-9.]+$/);
			expect(judgeOpen(`https://${host}/`, list), host).toBe("routine");
			expectAsked(
				judgeOpen(`https://mzxw6ytboi.${host}/`, list),
				`a subdomain of ${host}`,
			);
		}
	});
});

test("no ready-made desk holds a browser tool (guard)", () => {
	const browser = BROWSER_TOOLS.map((tool) => tool.name);
	expect(browser).toEqual(["browser_open", "screen_read", "computer_act"]);
	for (const desk of READY_MADE)
		for (const tool of desk.tools)
			expect(browser, `${desk.name}: ${tool}`).not.toContain(tool);
});
