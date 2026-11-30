// D-134 (1): under the task's one yes, a page opens by itself only on a listed host or on the
// exact host the owner approved in this task, and a field submitted on any other host is asked,
// with the text and the host shown. The judge sees one act at a time; the grant (registry) sees
// the sequence, so "typed, then Return" split over two acts is pinned here. A fake browser:
// nothing is opened, typed or clicked. Fictional hosts and words.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import { getTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { OwnerToolRegistry } from "../../../src/tools/owner/registry.js";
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

/** The fixed list in config, given by the caller here (default: src/config/owner_hosts.ts). */
const withHosts = createOwnerRegistry as unknown as (options?: {
	readonly allowed_hosts?: readonly string[];
}) => OwnerToolRegistry;
const LISTED = "listed.example";

const searchPage = (
	url: string,
	kind: "browser" | "mac" = "browser",
): ActScene =>
	kind === "browser"
		? {
				front: { bundle: "browser", app: "Browser", title: "Results", url },
				point: [{ role: "AXButton", texts: ["Search"] }],
				focus: [{ role: "AXTextField", texts: ["Search"] }],
			}
		: {
				front: {
					bundle: "com.google.Chrome",
					app: "Google Chrome",
					title: "Results",
					url,
				},
				point: [{ role: "AXButton", texts: ["Search"] }],
				focus: [
					{ role: "AXTextField", texts: ["Search"] },
					{ role: "AXWebArea", texts: ["Results"] },
				],
			};

class FakeBrowser implements ComputerDriver {
	readonly kind: "browser" | "mac";
	readonly done: string[] = [];
	scene: ActScene;
	constructor(kind: "browser" | "mac") {
		this.kind = kind;
		this.scene = searchPage("https://listed.example/", kind);
	}
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		this.done.push(`open ${url}`);
		this.scene = searchPage(url, this.kind);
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
const clicking = (label: string): Turn => ({
	calls: [
		{
			name: "computer_act",
			args: {
				name: "click",
				screen: "s1",
				element: `AXButton "${label}"`,
				x: 1,
				y: 2,
			},
		},
	],
});

async function start(turns: Turn[]) {
	const llm = new RoleLlm({
		orchestrator: [
			...delegate("hands", ["computer_act", "browser_open"]),
			"done",
		],
		hands: [...turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry: withHosts({ allowed_hosts: [LISTED] }),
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
			`ran without asking for ${action}: ${JSON.stringify(browser.done)}`,
		);
	return row;
}
const grant = async (task: string) =>
	answer(deps, await mustAsk("computer_task", task), "approve");
const shown = (row: { summary: string; payload_text: string }) =>
	`${row.summary}\n${row.payload_text}`;

describe("opening a page under the grant", () => {
	test("a listed host opens by itself; a made-up subdomain of it and a new host are asked exactly, with the address", async () => {
		const task = await start([
			opening("https://listed.example/prices"),
			opening("https://mzxw6ytboi.listed.example/"),
			opening("https://new-shop.example/"),
		]);
		await grant(task);
		const sub = await mustAsk("browser_open", task);
		expect(shown(sub)).toContain("mzxw6ytboi.listed.example");
		expect(browser.done).toEqual(["open https://listed.example/prices"]);
		await answer(deps, sub, "decline");
		const fresh = await mustAsk("browser_open", task);
		expect(shown(fresh)).toContain("new-shop.example");
		await answer(deps, fresh, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual(["open https://listed.example/prices"]);
	});

	test("an exact yes to a new host makes that host, and only it, plain for the rest of the task", async () => {
		const task = await start([
			opening("https://supplier.example/catalog"),
			opening("https://supplier.example/prices"),
			opening("https://data.supplier.example/"),
		]);
		await grant(task);
		const first = await mustAsk("browser_open", task);
		expect(JSON.parse(first.payload_text)).toMatchObject({
			url: "https://supplier.example/catalog",
		});
		await answer(deps, first, "approve");
		const next = await mustAsk("browser_open", task);
		expect(JSON.parse(next.payload_text)).toMatchObject({
			url: "https://data.supplier.example/",
		});
		expect(browser.done).toEqual([
			"open https://supplier.example/catalog",
			"open https://supplier.example/prices",
		]);
		await answer(deps, next, "decline");
		await finished(deps, task);
		expect(browser.done).toHaveLength(2);
	});
});

describe("a field submitted on a page under the grant", () => {
	test.each(["browser", "mac"] as const)(
		"%s: typed, then Return as a second act, off the list, is asked with the text and the host; a no stops it",
		async (kind) => {
			browser = new FakeBrowser(kind);
			browser.scene = searchPage("https://new-shop.example/search", kind);
			const task = await start([
				typing("fictional kitchen tiles"),
				pressing("enter"),
			]);
			await grant(task);
			const asked = await mustAsk("computer_act", task);
			expect(browser.done).toEqual(["fictional kitchen tiles"]);
			expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "key" });
			expect(shown(asked)).toContain("fictional kitchen tiles");
			expect(shown(asked)).toContain("new-shop.example");
			await answer(deps, asked, "decline");
			await finished(deps, task);
			expect(browser.done).toEqual(["fictional kitchen tiles"]);
		},
	);

	test("typed text that ends in a new line, off the list, is asked with the text and the host", async () => {
		browser.scene = searchPage("https://new-shop.example/search");
		const task = await start([typing("fictional kitchen tiles\n")]);
		await grant(task);
		const asked = await mustAsk("computer_act", task);
		expect(shown(asked)).toContain("fictional kitchen tiles");
		expect(shown(asked)).toContain("new-shop.example");
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual([]);
	});

	test("a click on the page after typing, off the list, is asked like Return; before any typing it stays plain", async () => {
		browser.scene = searchPage("https://new-shop.example/search");
		const task = await start([
			clicking("Search"),
			typing("fictional kitchen tiles"),
			clicking("Search"),
		]);
		await grant(task);
		const asked = await mustAsk("computer_act", task);
		expect(browser.done).toEqual([
			'AXButton "Search"',
			"fictional kitchen tiles",
		]);
		expect(shown(asked)).toContain("fictional kitchen tiles");
		expect(shown(asked)).toContain("new-shop.example");
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toHaveLength(2);
	});

	test("on a listed host, typed then Return runs under the grant as today (guard)", async () => {
		browser.scene = searchPage("https://listed.example/search");
		const task = await start([
			typing("fictional kitchen tiles"),
			pressing("enter"),
		]);
		await grant(task);
		await finished(deps, task);
		expect(browser.done).toEqual(["fictional kitchen tiles", "enter"]);
		expect((await listApprovals(deps, task)).map((row) => row.action)).toEqual([
			"computer_task",
		]);
	});
});
