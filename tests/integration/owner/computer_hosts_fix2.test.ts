// SEC-1 fix round 2 (D-134 item 1): what the re-review of 9c3c50c found, through the runner.
// (1, 2) An open on a listed host whose address forwards elsewhere once a browser strips tab,
// line feed and carriage return, or whose fragment holds another address, is asked. (3c) The
// typed text the owner is shown writes tab, line feed, carriage return, bidi controls and
// zero-width characters visibly, as [U+XXXX], never raw. (3d) Text typed in the address bar that
// the browser opens as an address is named by its host, never as words for a search engine. A
// fake browser: nothing is opened, typed or clicked. Fictional hosts and words.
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

const searchPage = (url: string): ActScene => ({
	front: { bundle: "browser", app: "Browser", title: "Results", url },
	point: [{ role: "AXButton", texts: ["Search"] }],
	focus: [{ role: "AXTextField", texts: ["Search"] }],
});

/** Chrome on the Mac with the keyboard in its own address bar, on a listed page. */
const addressBar = (): ActScene => ({
	front: {
		bundle: "com.google.Chrome",
		app: "Google Chrome",
		title: "Prices",
		url: "https://listed.example/prices",
	},
	point: [],
	focus: [{ role: "AXTextField", texts: ["Address and search bar"] }],
});

class FakeBrowser implements ComputerDriver {
	readonly kind: "browser" | "mac";
	readonly done: string[] = [];
	scene: ActScene;
	constructor(kind: "browser" | "mac", scene: ActScene) {
		this.kind = kind;
		this.scene = scene;
	}
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		this.done.push(`open ${url}`);
		this.scene = searchPage(url);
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
	browser = new FakeBrowser("browser", searchPage("https://listed.example/"));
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

describe("1, 2. an open on a listed host that forwards elsewhere once stripped, or in its fragment", () => {
	test.each([
		"https://listed.example/r?next=/%09/evil.example",
		"https://listed.example/r?next=%2F%0A%2Fevil.example",
		"https://listed.example/r?next=ht%09tp:evil.example",
		"https://listed.example/#next=https://evil.example/x",
		"https://listed.example/r#/%09/evil.example",
	])("%s is asked, and opens nothing on a no", async (url) => {
		const task = await start([opening(url)]);
		await grant(task);
		const asked = await mustAsk("browser_open", task);
		expect(JSON.parse(asked.payload_text)).toMatchObject({ url });
		await answer(deps, asked, "decline");
		await finished(deps, task);
		expect(browser.done).toEqual([]);
	});
});

describe("3c. the typed text shown to the owner writes invisible and line-ending characters visibly", () => {
	test.each([
		["right-to-left override", "[U+202E]", "\u202E"],
		["left-to-right embedding", "[U+202A]", "\u202A"],
		["first strong isolate", "[U+2068]", "\u2068"],
		["pop directional isolate", "[U+2069]", "\u2069"],
		["zero-width space", "[U+200B]", "\u200B"],
		["zero-width joiner", "[U+200D]", "\u200D"],
		["byte order mark", "[U+FEFF]", "\uFEFF"],
	])(
		"%s typed off the list, then Return: the ask shows it as %s",
		async (_what, shown, char) => {
			browser.scene = searchPage("https://new-shop.example/search");
			const text = `fictional${char}tiles`;
			const task = await start([typing(text), pressing("enter")]);
			await grant(task);
			const asked = await mustAsk("computer_act", task);
			expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "key" });
			expect(asked.summary).toContain("new-shop.example");
			expect(asked.summary).toContain(shown);
			expect(asked.summary).not.toContain(char);
			await answer(deps, asked, "decline");
			await finished(deps, task);
			expect(browser.done).toEqual([text]);
		},
	);

	test.each([
		["tab", "[U+0009]", "\t"],
		["line feed", "[U+000A]", "\n"],
		["carriage return", "[U+000D]", "\r"],
	])(
		"%s typed off the list: the ask shows it as %s, not as a space",
		async (_what, shown, char) => {
			browser.scene = searchPage("https://new-shop.example/search");
			const task = await start([typing(`fictional${char}tiles`)]);
			await grant(task);
			const asked = await mustAsk("computer_act", task);
			expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "type" });
			expect(asked.summary).toContain(shown);
			expect(asked.summary).not.toContain(char);
			expect(asked.summary).not.toContain("fictional tiles");
			await answer(deps, asked, "decline");
			await finished(deps, task);
			expect(browser.done).toEqual([]);
		},
	);
});

describe("3d. address-bar text the browser opens as an address is named by its host", () => {
	test.each([
		["evil/x", "evil"],
		["localhost/x", "localhost"],
		["[::1]/x", "[::1]"],
	])(
		"typing %s in the address bar is asked, naming %s, never a search engine",
		async (typed, host) => {
			browser = new FakeBrowser("mac", addressBar());
			const task = await start([typing(typed)]);
			await grant(task);
			const asked = await mustAsk("computer_act", task);
			expect(JSON.parse(asked.payload_text)).toMatchObject({ name: "type" });
			expect(asked.summary).not.toMatch(/search engine/i);
			// Named by the code's own words, not only by echoing the typed text.
			expect(asked.summary.replaceAll(typed, "")).toContain(host);
			await answer(deps, asked, "decline");
			await finished(deps, task);
			expect(browser.done).toEqual([]);
		},
	);

	test("words typed in the address bar still say they go to the search engine (guard)", async () => {
		browser = new FakeBrowser("mac", addressBar());
		const task = await start([typing("fictional kitchen tiles")]);
		await grant(task);
		const asked = await mustAsk("computer_act", task);
		expect(asked.summary).toMatch(/search engine/i);
		await answer(deps, asked, "decline");
		await finished(deps, task);
	});
});
