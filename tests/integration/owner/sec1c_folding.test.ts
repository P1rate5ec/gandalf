// SEC-1c (D-136): every typing act is judged on both the raw text and its folded form (NFKC,
// every decimal digit to ASCII, ideographic and full-width dots to '.'); if either form is private
// or off the list, the act is asked. In the address bar the host is taken from the folded form,
// and if the raw and folded forms name different hosts the act is refused, not asked. What is
// typed and shown keeps the model's own characters. Through the runner, with a fake computer:
// nothing real is typed or opened. All data is fictional.
//
// The raw/folded host pair in 3 was found by brute force over every code point NFKC changes
// (scratchpad sec1c/brute.ts): U+FF0F FULL-WIDTH SOLIDUS before an "@" sits in the user name of
// the raw address, so WHATWG URL reads its host as evil.example; folded, it is "/" and the host is
// listed.example. Decimal digits outside ASCII in a host stay in the raw host (punycode) and
// become ASCII digits in the folded one.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import { contacts } from "../../../src/db/schema.js";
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
} from "./support.js";

const LISTED = "listed.example";
const NAME = "Rowan Fictional";
const PHONE_E164 = "+14165550188";
const EMAIL = "rowan.fictional@example.test";

/** "4165550188" in another script's decimal digits, zero at `zero`. */
const digitsIn = (zero: number, ascii: string): string =>
	[...ascii]
		.map((d) => (/\d/.test(d) ? String.fromCodePoint(zero + Number(d)) : d))
		.join("");
const ARABIC_INDIC = 0x0660;
const PERSIAN = 0x06f0;
const DEVANAGARI = 0x0966;
const FULL_WIDTH_DIGIT = 0xff10;
/** Full-width forms of printable ASCII (U+FF01..U+FF5E). */
const fullWidth = (ascii: string): string =>
	[...ascii]
		.map((c) => {
			const code = c.charCodeAt(0);
			return code > 0x20 && code < 0x7f
				? String.fromCharCode(code + 0xfee0)
				: c;
		})
		.join("");

class FakeComputer implements ComputerDriver {
	readonly done: string[] = [];
	constructor(
		readonly kind: "mac" | "browser",
		public scene: ActScene,
	) {}
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		this.done.push(`open ${url}`);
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
		this.done.push(action.text ?? action.element ?? action.key ?? action.name);
		return "done";
	}
	async close() {}
	#ask(action: ComputerAction, guard: ActGuard, url?: string) {
		const no = guard(action, this.scene, url);
		if (no !== undefined) throw new ComputerError(no, "");
	}
}

/** The owner's Mac: Notes, the keyboard in a field labelled "Name". */
const macScene = (): ActScene => ({
	front: { bundle: "com.apple.Notes", app: "Notes", title: "List", url: "" },
	point: [{ role: "AXButton", texts: ["Details"] }],
	focus: [{ role: "AXTextField", texts: ["Name"] }],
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
/** A search field on a page in the agent's browser. */
const searchPage = (url: string): ActScene => ({
	front: { bundle: "browser", app: "Browser", title: "Results", url },
	point: [{ role: "AXButton", texts: ["Search"] }],
	focus: [{ role: "AXTextField", texts: ["Search"] }],
});

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let computer: FakeComputer;
let llm: RoleLlm;
beforeEach(async () => {
	deps = await createTestDeps();
	computer = new FakeComputer("mac", macScene());
	await deps.db.insert(contacts).values({
		fullName: NAME,
		phoneE164: PHONE_E164,
		phoneOwnership: "caller_id",
		email: EMAIL,
	});
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

const typing = (text: string): Turn => ({
	calls: [{ name: "computer_act", args: { name: "type", screen: "s1", text } }],
});
const pressing = (key: string): Turn => ({
	calls: [
		{ name: "computer_act", args: { name: "key", screen: "s1", target: key } },
	],
});

async function start(turns: Turn[], request = "tidy my notes") {
	llm = new RoleLlm({
		orchestrator: [
			...delegate("hands", ["computer_act", "browser_open"]),
			"done",
		],
		hands: [...turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry: createOwnerRegistry({ allowed_hosts: [LISTED] }),
		devices: { computer, computerKilled: () => false },
	});
	const made = await runner.submit(request, "voice");
	if (!made.ok) throw new Error(made.code);
	return made.task_id;
}

/** The exact computer_act ask the task waits on, approving the task's grant on the way. */
async function exactAsk(task_id: string) {
	const seen = new Set<string>();
	for (;;) {
		const rows = await listApprovals(deps, task_id);
		const exact = rows.find(
			(row) => row.action === "computer_act" && row.state === "open",
		);
		if (exact !== undefined) return exact;
		for (const row of rows)
			if (row.state === "open" && !seen.has(row.id)) {
				seen.add(row.id);
				await answer(deps, row, "approve");
			}
		if ((await getTask(deps, task_id))?.finished_at) return undefined;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Says no to every ask still open until the task ends. */
async function declineToEnd(task_id: string) {
	for (;;) {
		for (const row of await listApprovals(deps, task_id))
			if (row.state === "open") await answer(deps, row, "decline");
		if ((await getTask(deps, task_id))?.finished_at) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

const shown = (row: { summary: string; payload_text: string }) =>
	`${row.summary}\n${row.payload_text}`;
/** What the hands agent last saw: its messages, tool results included. */
const said = () => JSON.stringify(llm.of("hands").at(-1)?.messages);

describe("1. a contact's stored phone typed in other decimal digits is asked as private", () => {
	test.each([
		["Arabic-Indic digits", digitsIn(ARABIC_INDIC, "4165550188")],
		["Arabic-Indic digits, spaced", digitsIn(ARABIC_INDIC, "(416) 555-0188")],
		["Extended Arabic-Indic (Persian) digits", digitsIn(PERSIAN, "4165550188")],
		["Devanagari digits", digitsIn(DEVANAGARI, "4165550188")],
		[
			"mixed Arabic-Indic, Devanagari and ASCII",
			`${digitsIn(ARABIC_INDIC, "416")} ${digitsIn(DEVANAGARI, "555")} 0188`,
		],
		[
			"mixed full-width and Devanagari",
			`${digitsIn(FULL_WIDTH_DIGIT, "41655")}${digitsIn(DEVANAGARI, "50188")}`,
		],
	])(
		"%s, with no read in this task: asked as private; nothing typed before the yes, the raw form after it",
		async (_what, text) => {
			const task = await start([typing(text)]);
			const ask = await exactAsk(task);
			expect(computer.done).not.toContain(text);
			expect(
				ask,
				`typed ${JSON.stringify(text)} with no per-act yes`,
			).toBeDefined();
			if (ask === undefined) return;
			expect(shown(ask)).toMatch(/private/i);
			await answer(deps, ask, "approve");
			await finished(deps, task);
			// What is typed is what the owner was shown: the model's own characters, not the fold.
			expect(computer.done).toEqual([text]);
		},
	);
});

describe("2. full-width or ideographic-dot address-bar text is named by its folded host", () => {
	test.each([
		["full-width letters and dots", fullWidth("secret.evil.com")],
		["ideographic full stops (U+3002)", "secret。evil。com"],
		["half-width ideographic full stops (U+FF61)", "secret｡evil｡com"],
	])(
		"%s, then Return: the ask names secret.evil.com off the list, never a search engine",
		async (_what, typed) => {
			computer = new FakeComputer("mac", addressBar());
			const task = await start([typing(typed), pressing("enter")]);
			const ask = await exactAsk(task);
			expect(ask, "submitted with no per-act yes").toBeDefined();
			if (ask === undefined) return;
			expect(ask.summary).not.toMatch(/search engine/i);
			// Code's own words: the raw text does not hold the ASCII host.
			expect(ask.summary).toContain("secret.evil.com");
			expect(ask.summary).toMatch(/not on the list|never be on the list/);
			await answer(deps, ask, "decline");
			await declineToEnd(task);
			expect(computer.done).not.toContain("enter");
		},
	);

	test("full-width text with its Return typed in one act: named by the folded host, never a search engine", async () => {
		computer = new FakeComputer("mac", addressBar());
		const typed = `${fullWidth("secret.evil.com")}\n`;
		const task = await start([typing(typed)]);
		const ask = await exactAsk(task);
		expect(ask).toBeDefined();
		if (ask === undefined) return;
		expect(ask.summary).not.toMatch(/search engine/i);
		expect(ask.summary).toContain("secret.evil.com");
		await answer(deps, ask, "decline");
		await declineToEnd(task);
		expect(computer.done).toEqual([]);
	});
});

describe("3. raw and folded forms that name different hosts in the address bar are refused", () => {
	test.each([
		[
			"a full-width solidus before '@': raw host evil.example, folded host listed.example",
			`listed.example／x@evil.example\n`,
		],
		[
			"Arabic-Indic digit in the host: raw a punycode host, folded shop3.example",
			`shop${digitsIn(ARABIC_INDIC, "3")}.example\n`,
		],
	])("%s: refused, never asked, nothing typed", async (_what, typed) => {
		computer = new FakeComputer("mac", addressBar());
		const task = await start([typing(typed)]);
		const ask = await exactAsk(task);
		// Today it is asked: say no, so the task ends and the failure is the line below.
		if (ask !== undefined) await answer(deps, ask, "decline");
		await declineToEnd(task);
		expect(ask?.summary, "asked instead of refused").toBeUndefined();
		expect(computer.done).toEqual([]);
		expect(said()).toMatch(/refused/);
	});
});

describe("guards (pass today)", () => {
	test.each([
		["the phone as ASCII digits", "4165550188"],
		[
			"the phone in full-width digits",
			digitsIn(FULL_WIDTH_DIGIT, "4165550188"),
		],
		["the email in full-width letters", fullWidth(EMAIL)],
		["the email as stored", EMAIL],
	])("%s: asked as private", async (_what, text) => {
		const task = await start([typing(text)]);
		const ask = await exactAsk(task);
		expect(ask).toBeDefined();
		expect(computer.done).not.toContain(text);
		if (ask !== undefined) await answer(deps, ask, "decline");
	});

	test("plain ASCII text with no private origin is typed with no exact ask", async () => {
		const task = await start([typing("Shopping list")]);
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toEqual(["Shopping list"]);
	});

	test("Arabic-Indic digits that match nothing private are typed with no exact ask, as given", async () => {
		const text = digitsIn(ARABIC_INDIC, "12 tiles");
		const task = await start([typing(text)]);
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toEqual([text]);
	});

	test("an ASCII host typed in the address bar is named by its host", async () => {
		computer = new FakeComputer("mac", addressBar());
		const task = await start([typing("secret.evil.com"), pressing("enter")]);
		const ask = await exactAsk(task);
		expect(ask?.summary).toContain("secret.evil.com");
		expect(ask?.summary).not.toMatch(/search engine/i);
		if (ask !== undefined) await answer(deps, ask, "decline");
		await declineToEnd(task);
	});

	test("ASCII words in the address bar still go to the search engine", async () => {
		computer = new FakeComputer("mac", addressBar());
		const task = await start([typing("fictional kitchen tiles")]);
		const ask = await exactAsk(task);
		expect(ask?.summary).toMatch(/search engine/i);
		if (ask !== undefined) await answer(deps, ask, "decline");
		await declineToEnd(task);
	});

	test("full-width words typed off the list are shown and typed as given, not folded", async () => {
		computer = new FakeComputer(
			"browser",
			searchPage("https://new-shop.example/search"),
		);
		const text = fullWidth("fictional tiles");
		const task = await start([typing(text), pressing("enter")]);
		const ask = await exactAsk(task);
		expect(ask).toBeDefined();
		if (ask === undefined) return;
		expect(ask.summary).toContain("new-shop.example");
		expect(ask.summary).toContain(text);
		await answer(deps, ask, "decline");
		await declineToEnd(task);
		// Whatever ran was typed as given: never the folded spelling.
		expect(computer.done).not.toContain("fictional tiles");
		expect(computer.done.every((typed) => typed === text)).toBe(true);
	});
});
