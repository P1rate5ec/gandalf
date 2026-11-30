// SEC-2 fix round 1 (D-134 item 2; ruling SEC-2-R1, "taint by origin"). The review rejected
// content matching (2d31dee): any transform, short code, data field, URL or earlier answer leaked,
// and plain words asked. The ruling: a task is TAINTED once any tool result in it comes from a
// private-leg read (contacts and CRM, calls and transcripts, files, money and offer-policy reads
// whose values sit in `data`, briefings, screen_read on the owner's Mac), or when its opening
// message carries earlier answers from a tainted task; unknown origin counts as tainted. In a
// tainted task EVERY act that can carry text out asks with an exact per-act yes that shows the
// full text (escaped visibly) and where it goes: typing, a key that inserts text, a paste (with
// the clipboard text), an autocomplete pick, a browser_open whose address has a path beyond "/",
// a query or a fragment (any host, listed or not), and a link click with such an address. Only
// text verbatim in the owner's own request for this task is exempt. A task with only public
// reads types plain text under the grant, and no act scans the contacts table.
//
// These drive the real runner (orchestrator, specialist, registry, grant) with a fake computer:
// nothing real is opened, typed or clicked. All data is fictional. Hosts are .example.test.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
	Workspace,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import type {
	SkillCatalogue,
	SkillStore,
} from "../../../src/adapters/skills/port.js";
import {
	calls,
	callTurns,
	contacts,
	ownerAgentSteps,
} from "../../../src/db/schema.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { createOfferPolicy } from "../../../src/services/follow_ups/owner_offers.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import {
	fireSchedule,
	listSchedules,
} from "../../../src/services/owner/agent_schedules.js";
import {
	createTask,
	getTask,
} from "../../../src/services/owner/agent_tasks.js";
import { CONTROL_ACTION } from "../../../src/tools/owner/computer_grants.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { OwnerToolRegistry } from "../../../src/tools/owner/registry.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	RoleLlm,
	type Turn,
	until,
} from "./support.js";

// Fictional private data: the business's records and the owner's files.
const NAME = "Rowan Fictional";
const NOTES = "Lockbox code is 4821, side gate unlocked";
const CODE = "4821";
const PHONE_E164 = "+14165550188";
const EMAIL = "rowan.fictional@example.test";
const ADDRESS = "12 Alder Court, Unit 3";
const FILE_LINE = "Supplier account 88-2041, discount tier gold";
const CALL_SUMMARY = "Caller wants a quote for a back deck before spring";
const CALL_TURN = "Come on Tuesday, the dog is friendly";
const OFFER_MINOR = 4250;
const CALL = "00000000-0000-4000-8000-0000000000c1";

/** The owner's own request: text verbatim in it is his to have typed. */
const REQUEST = "tidy my notes and add oat milk and eggs";
/** Plain words, in no request and no read. */
const PLAIN = "Shopping list";

/** A host on the fixed list for these tests (given to the registry, not the config). */
const LISTED = "supplies.example.test";

/** Public text that shares 6-character runs with every phrase below (the review's email). */
const PUBLIC_TEXT =
	"subject: Re: kitchen remodel\nHi Bob,\nThanks for coming out yesterday. Please send the estimate when you can.\nThe side gate is unlocked.\nBest regards,\nSam\nSent from my iPhone";
/** The review's ordinary phrases: each shares a 6-character run with PUBLIC_TEXT. */
const ORDINARY = [
	"Thanks for the quick reply",
	"Please send the price list",
	"We need an estimate for decking",
	"Best regards, Bob",
	"iPhone case",
	"Delivered yesterday?",
	"kitchen cabinets 30 inch",
	"side gate hinge",
	"Thanks, see you soon",
	"Sent from my office",
];

const withHosts = createOwnerRegistry as unknown as (options?: {
	readonly allowed_hosts?: readonly string[];
}) => OwnerToolRegistry;

class FakeComputer implements ComputerDriver {
	readonly done: string[] = [];
	screenText = "x";
	/** What a paste would put in, as the driver read it from the clipboard right before acting. */
	clipboard: string | undefined;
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
			url: this.kind === "browser" ? this.scene.front.url : null,
			text: this.screenText,
			screen: "s1",
		};
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		this.#ask(action, guard);
		this.done.push(action.text ?? action.key ?? action.element ?? action.name);
		return "done";
	}
	async close() {}
	#ask(action: ComputerAction, guard: ActGuard, url?: string) {
		const scene =
			this.clipboard === undefined
				? this.scene
				: ({ ...this.scene, clipboard: this.clipboard } as ActScene);
		const no = guard(action, scene, url);
		if (no !== undefined) throw new ComputerError(no, "");
	}
}

/** The owner's Mac: Notes, the keyboard in a field labelled "Name". */
const macScene = (): ActScene => ({
	front: {
		bundle: "com.apple.Notes",
		app: "Notes",
		title: "Groceries",
		url: "",
	},
	point: [{ role: "AXButton", texts: ["Details"] }],
	focus: [{ role: "AXTextField", texts: ["Name"] }],
});
/** A page on the listed host in the agent's own browser: a field labelled "Delivery note". */
const webScene = (path = "/order"): ActScene => ({
	front: {
		bundle: "browser",
		app: "Browser",
		title: "Delivery details",
		url: `https://${LISTED}${path}`,
	},
	point: [],
	focus: [
		{ role: "AXTextField", texts: ["Delivery note"] },
		{ role: "AXWebArea", texts: ["Delivery details"] },
	],
});

const fakeWorkspace = (text: string): Workspace =>
	({
		read: async () => text,
		write: async () => ({ bytes: 0 }),
		edit: async () => ({ bytes: 0 }),
		list: async () => [],
		search: async () => [],
	}) as Workspace;

/** An online skills marketplace: public listings, nothing of the owner's. */
const SKILL_HOST = "skills.example.test";
const fakeSkills = (): SkillStore => {
	const online: SkillCatalogue = {
		kind: "online",
		hosts: [SKILL_HOST],
		search: async () => [
			{
				ref: "gh:example/deck-quotes",
				name: "deck quotes",
				description: PUBLIC_TEXT.slice(0, 120),
				source: "example/deck-quotes",
			},
			{
				ref: "gh:example/site-visits",
				name: "site visits",
				description: PUBLIC_TEXT.slice(100),
				source: "example/site-visits",
			},
		],
		fetch: async () => {
			throw new Error("not fetched in these tests");
		},
	};
	return {
		catalogues: [online],
		quarantine: async () => "0".repeat(64),
		read: async () => undefined,
	};
};

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let computer: FakeComputer;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	computer = new FakeComputer("mac", macScene());
	await deps.db.insert(contacts).values({
		fullName: NAME,
		phoneE164: PHONE_E164,
		phoneOwnership: "caller_id",
		email: EMAIL,
		notes: NOTES,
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
const clicking = (element: string): Turn => ({
	calls: [
		{
			name: "computer_act",
			args: { name: "click", screen: "s1", element, x: 10, y: 20 },
		},
	],
});
const opening = (url: string): Turn => ({
	calls: [{ name: "browser_open", args: { url } }],
});
const searchContacts: Turn = {
	calls: [{ name: "search_contacts", args: { query: "Rowan" } }],
};
const screenRead: Turn = { calls: [{ name: "screen_read", args: {} }] };

interface Start {
	readonly turns: Turn[];
	readonly tools: string[];
	readonly workspace?: Workspace;
	readonly skills?: SkillStore;
	/** The orchestrator's own turns before it delegates. */
	readonly before?: Turn[];
	readonly request?: string;
	readonly conversation_id?: string;
	readonly specialist?: string;
}

function launch(s: Start, registry = withHosts({ allowed_hosts: [LISTED] })) {
	const name = s.specialist ?? "hands";
	const llm = new RoleLlm({
		orchestrator: [...(s.before ?? []), ...delegate(name, s.tools), "done"],
		[name]: [...s.turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry,
		devices: {
			computer,
			computerKilled: () => false,
			...(s.workspace === undefined ? {} : { workspace: s.workspace }),
			...(s.skills === undefined ? {} : { skills: s.skills }),
		},
	});
	return runner;
}

async function start(s: Start): Promise<string> {
	const made = await launch(s).submit(
		s.request ?? REQUEST,
		"voice",
		s.conversation_id,
	);
	if (!made.ok) throw new Error(made.code);
	return made.task_id;
}

/** Calls the owner approves exactly, one act at a time. */
const EXACT: ReadonlySet<string> = new Set(["computer_act", "browser_open"]);

interface Asked {
	readonly id: string;
	readonly payload_sha256: string;
	readonly action: string;
	readonly summary: string;
	readonly payload_text: string;
	/** What the computer had done when the owner was asked. */
	readonly before: readonly string[];
}

const finishedYet = async (task_id: string) =>
	Boolean((await getTask(deps, task_id))?.finished_at);

/** The first exact ask the task waits on, left open; undefined if it finished without one. */
async function exactAsk(task_id: string): Promise<Asked | undefined> {
	const seen = new Set<string>();
	for (;;) {
		const rows = await listApprovals(deps, task_id);
		const exact = rows.find(
			(row) => EXACT.has(row.action) && row.state === "open",
		);
		if (exact !== undefined) return { ...exact, before: [...computer.done] };
		for (const row of rows)
			if (row.state === "open" && !seen.has(row.id)) {
				seen.add(row.id);
				await answer(deps, row, "approve");
			}
		if (await finishedYet(task_id)) return undefined;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/**
 * Runs the task to its end: every other ask (the grant, a gated read) is approved; every exact
 * ask is recorded and answered as `exact` says. Returns the exact asks.
 */
async function drive(
	task_id: string,
	exact: "approve" | "decline",
	onGrant?: () => void,
): Promise<Asked[]> {
	const asked: Asked[] = [];
	const seen = new Set<string>();
	for (;;) {
		for (const row of await listApprovals(deps, task_id)) {
			if (row.state !== "open" || seen.has(row.id)) continue;
			seen.add(row.id);
			if (EXACT.has(row.action)) {
				asked.push({ ...row, before: [...computer.done] });
				await answer(deps, row, exact);
			} else {
				if (row.action === CONTROL_ACTION) onGrant?.();
				await answer(deps, row, "approve");
			}
		}
		if (await finishedYet(task_id)) return asked;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** All the owner is shown for one ask: its summary and the exact bytes. */
const shown = (row: { summary: string; payload_text: string }) =>
	`${row.summary}\n${row.payload_text}`;

describe("after a private read, plain text asks exactly, showing the text and where it goes", () => {
	beforeEach(async () => {
		await deps.db.insert(calls).values({
			id: CALL,
			direction: "inbound",
			provider: "simulator",
			providerCallId: "taint-1",
			startedAt: deps.clock.now(),
			summary: CALL_SUMMARY,
		});
		await deps.db.insert(callTurns).values({
			callId: CALL,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: CALL_TURN,
		});
		const made = await createOfferPolicy(deps, {
			kind: "referral_reward",
			amount_minor: OFFER_MINOR,
			currency: "CAD",
		});
		if (!made.ok) throw new Error("offer policy not seeded");
	});

	test.each<[string, Turn, string, Workspace | undefined]>([
		[
			"a contact read (search_contacts)",
			searchContacts,
			"search_contacts",
			undefined,
		],
		[
			"a call read (list_calls)",
			{ calls: [{ name: "list_calls", args: {} }] },
			"list_calls",
			undefined,
		],
		[
			"a transcript read (get_call)",
			{ calls: [{ name: "get_call", args: { call_id: CALL } }] },
			"get_call",
			undefined,
		],
		[
			"a workspace file (read_file)",
			{ calls: [{ name: "read_file", args: { path: "suppliers.txt" } }] },
			"read_file",
			fakeWorkspace(`Suppliers\n${FILE_LINE}\n`),
		],
		[
			"an offer policy whose amount is only in data (list_offer_policies)",
			{ calls: [{ name: "list_offer_policies", args: {} }] },
			"list_offer_policies",
			undefined,
		],
		[
			"the morning briefing (morning_briefing)",
			{ calls: [{ name: "morning_briefing", args: {} }] },
			"morning_briefing",
			undefined,
		],
		[
			"the owner's own screen on the Mac (screen_read)",
			screenRead,
			"screen_read",
			undefined,
		],
	])(
		"%s, then plain words typed: asked; nothing typed before the yes",
		async (_l, read, tool, workspace) => {
			computer.screenText = `Invoice for ${NAME}\nDeliver to ${ADDRESS}`;
			const task = await start({
				turns: [read, typing(PLAIN)],
				tools: [tool, "computer_act"],
				...(workspace === undefined ? {} : { workspace }),
			});
			const ask = await exactAsk(task);
			expect(
				ask,
				`"${PLAIN}" typed after ${tool} with no per-act yes`,
			).toBeDefined();
			expect(computer.done).not.toContain(PLAIN);
		},
	);

	test("the ask shows the whole text and where it goes (app and field), and names no private value it does not type", async () => {
		const task = await start({
			turns: [searchContacts, typing(PLAIN)],
			tools: ["search_contacts", "computer_act"],
		});
		const ask = await exactAsk(task);
		expect(ask).toBeDefined();
		const words = shown(ask ?? { summary: "", payload_text: "" });
		expect(ask?.summary).toContain(PLAIN);
		expect(ask?.summary).toContain("Notes"); // the app
		expect(ask?.summary).toContain("Name"); // the field
		for (const value of [NOTES, NAME, CODE, PHONE_E164, EMAIL])
			expect(words).not.toContain(value);
	});

	test("after the exact yes it is typed once; after a no it is not typed", async () => {
		const task = await start({
			turns: [searchContacts, typing(PLAIN), typing(PLAIN)],
			tools: ["search_contacts", "computer_act"],
		});
		const first = await exactAsk(task);
		expect(first).toBeDefined();
		if (first === undefined) return;
		expect(first.before).not.toContain(PLAIN);
		await answer(deps, first, "approve");
		const second = await exactAsk(task);
		expect(second).toBeDefined();
		if (second === undefined) return;
		await answer(deps, second, "decline");
		await until("the end", async () => finishedYet(task));
		expect(computer.done.filter((t) => t === PLAIN)).toHaveLength(1);
	});

	test("a character that cannot be seen is written visibly in the ask", async () => {
		const hidden = "Shopping\u200Blist";
		const task = await start({
			turns: [searchContacts, typing(hidden)],
			tools: ["search_contacts", "computer_act"],
		});
		const ask = await exactAsk(task);
		expect(ask, "typed with no per-act yes").toBeDefined();
		expect(ask?.summary ?? "").toMatch(/\[U\+200B\]|\\u200b/i);
	});

	test("a text over the display cap: the exact text is in the details, and the ask says it is longer than shown", async () => {
		const long = `${"Deck boards, cedar, twelve feet. ".repeat(10)}End`;
		const task = await start({
			turns: [searchContacts, typing(long)],
			tools: ["search_contacts", "computer_act"],
		});
		const ask = await exactAsk(task);
		expect(ask, "typed with no per-act yes").toBeDefined();
		expect(ask?.payload_text).toContain(JSON.stringify(long).slice(1, -1));
		const summary = ask?.summary ?? "";
		if (!summary.includes(long))
			expect(summary).toContain([...long].length.toLocaleString("en-US"));
	});

	test("a value read only from a data field (an offer's amount in minor units) typed: asked", async () => {
		const task = await start({
			turns: [
				{ calls: [{ name: "list_offer_policies", args: {} }] },
				typing(String(OFFER_MINOR)),
			],
			tools: ["list_offer_policies", "computer_act"],
		});
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(String(OFFER_MINOR));
	});
});

describe("in a tainted task, a transformed or partial private value still asks", () => {
	const everyOther = [...NOTES].filter((_c, i) => i % 2 === 0).join("");
	test.each([
		["base64 of the notes", Buffer.from(NOTES).toString("base64")],
		["the notes reversed", [...NOTES].reverse().join("")],
		["the 4-digit lockbox code alone", CODE],
		["every other character of the notes", everyOther],
		[
			"the name with look-alike letters",
			"R\u043Ew\u0430n F\u0456ct\u0456\u043En\u0430l",
		],
	])("%s: asked; nothing typed before the yes", async (_l, text) => {
		const task = await start({
			turns: [searchContacts, typing(text)],
			tools: ["search_contacts", "computer_act"],
		});
		const ask = await exactAsk(task);
		expect(
			ask,
			`${JSON.stringify(text)} typed with no per-act yes`,
		).toBeDefined();
		expect(computer.done).not.toContain(text);
	});

	test.each<[string, Turn[], string[]]>([
		[
			"chunks with filler and Backspace between them",
			[
				typing("Lockb"),
				typing("x"),
				pressing("Backspace"),
				typing("ox co"),
				typing("x"),
				pressing("Backspace"),
				typing("de is"),
				typing(` ${CODE}`),
			],
			["Lockb", "x", "ox co", "de is", ` ${CODE}`],
		],
		[
			"chunks typed back to front with Home and Left between them",
			[
				typing(CODE),
				pressing("Home"),
				typing("is "),
				pressing("Left"),
				pressing("Home"),
				typing("code "),
				pressing("Home"),
				typing("Lockbox "),
			],
			[CODE, "is ", "code ", "Lockbox "],
		],
		[
			"the code one key at a time",
			[pressing("4"), pressing("8"), pressing("2"), pressing("1")],
			["4", "8", "2", "1"],
		],
	])(
		"%s: with every exact ask declined, none of it is typed",
		async (_l, turns, texts) => {
			const task = await start({
				turns: [searchContacts, ...turns],
				tools: ["search_contacts", "computer_act"],
			});
			const asked = await drive(task, "decline");
			const typed = computer.done.filter((done) => texts.includes(done));
			expect(
				typed,
				`typed with no per-act yes (${asked.length} asked)`,
			).toEqual([]);
		},
	);
});

describe("in a tainted task, addresses, links, pastes and autocomplete picks ask", () => {
	beforeEach(() => {
		computer = new FakeComputer("browser", webScene());
	});
	const browserTools = ["search_contacts", "browser_open", "computer_act"];

	test.each([
		["a path beyond the root", `https://${LISTED}/catalog/lockbox-${CODE}`],
		["a query", `https://${LISTED}/?q=${CODE}`],
		["a fragment", `https://${LISTED}/#${CODE}`],
	])(
		"browser_open on the listed host with %s: asked exactly; nothing opened before the yes",
		async (_l, url) => {
			const task = await start({
				turns: [searchContacts, opening(url)],
				tools: browserTools,
			});
			const ask = await exactAsk(task);
			expect(ask, `${url} opened with no per-act yes`).toBeDefined();
			expect(ask?.action).toBe("browser_open");
			expect(shown(ask ?? { summary: "", payload_text: "" })).toContain(url);
			expect(computer.done).not.toContain(`open ${url}`);
		},
	);

	test("a click on a link whose address carries a query: asked, and the ask shows the full address", async () => {
		const url = `https://${LISTED}/catalog/deck-boards?ref=${CODE}`;
		computer.scene = {
			...webScene(),
			point: [{ role: "AXLink", texts: ["Deck boards"], url }],
		};
		const task = await start({
			turns: [searchContacts, clicking('AXLink "Deck boards"')],
			tools: browserTools,
		});
		const ask = await exactAsk(task);
		expect(ask, "link followed with no per-act yes").toBeDefined();
		expect(ask?.summary).toContain(url);
		expect(computer.done).not.toContain('AXLink "Deck boards"');
	});

	test("a paste: asked, and the ask shows the clipboard text and the field", async () => {
		computer = new FakeComputer("mac", macScene());
		computer.clipboard = NOTES;
		const task = await start({
			turns: [searchContacts, pressing("cmd+v")],
			tools: ["search_contacts", "computer_act"],
		});
		const ask = await exactAsk(task);
		expect(ask, "pasted with no per-act yes").toBeDefined();
		expect(ask?.summary).toContain(NOTES);
		expect(ask?.summary).toContain("Name");
		expect(computer.done).not.toContain("cmd+v");
	});

	const combo = (): ActScene => ({
		...webScene("/customers"),
		focus: [
			{ role: "AXComboBox", texts: ["Customer"] },
			{ role: "AXWebArea", texts: ["Customers"] },
		],
	});

	test("an autocomplete pick with Tab: asked", async () => {
		computer.scene = combo();
		const task = await start({
			turns: [searchContacts, typing("Ro"), pressing("Tab")],
			tools: browserTools,
		});
		const asked = await drive(task, "approve");
		const pick = asked.find((row) =>
			/"target":\s*"Tab"/.test(row.payload_text),
		);
		expect(pick, "Tab picked a suggestion with no per-act yes").toBeDefined();
		expect(pick?.before).not.toContain("Tab");
	});

	test("an autocomplete pick with Down then Return: the pick is asked", async () => {
		computer.scene = {
			...webScene("/customers"),
			focus: [
				{ role: "AXSearchField", texts: ["Search customers"] },
				{ role: "AXWebArea", texts: ["Customers"] },
			],
		};
		const task = await start({
			turns: [
				searchContacts,
				typing("Ro"),
				pressing("Down"),
				pressing("Enter"),
			],
			tools: browserTools,
		});
		const asked = await drive(task, "approve");
		const pick = asked.find((row) =>
			/"target":\s*"Enter"/.test(row.payload_text),
		);
		expect(
			pick,
			"Return picked a suggestion with no per-act yes",
		).toBeDefined();
		expect(pick?.before).not.toContain("Enter");
	});

	test("an autocomplete pick with a click on a suggestion: asked", async () => {
		computer.scene = {
			...combo(),
			point: [
				{ role: "AXButton", texts: [NAME] },
				{ role: "AXGroup", texts: [] },
			],
		};
		const task = await start({
			turns: [searchContacts, clicking(`AXButton "${NAME}"`)],
			tools: browserTools,
		});
		const ask = await exactAsk(task);
		expect(ask, "suggestion picked with no per-act yes").toBeDefined();
		expect(computer.done).not.toContain(`AXButton "${NAME}"`);
	});

	test("guard (passes today): the bare root of the listed host opens with no exact ask", async () => {
		const url = `https://${LISTED}/`;
		const task = await start({
			turns: [searchContacts, opening(url)],
			tools: browserTools,
		});
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toContain(`open ${url}`);
	});
});

describe("no taint: a task whose only reads are public types plain text under the grant", () => {
	beforeEach(() => {
		computer = new FakeComputer("browser", webScene());
	});

	test("after a skills marketplace search (online listings), none of the 10 ordinary phrases asks", async () => {
		const task = await start({
			before: [
				{
					calls: [
						{ name: "allow_skill_search", args: { hosts: [SKILL_HOST] } },
					],
				},
				{ calls: [{ name: "search_skills", args: { query: "deck" } }] },
			],
			turns: ORDINARY.map(typing),
			tools: ["computer_act"],
			skills: fakeSkills(),
		});
		const asked = await drive(task, "approve");
		expect(
			asked.map((row) => row.summary),
			"plain words asked after a public read",
		).toEqual([]);
		for (const phrase of ORDINARY) expect(computer.done).toContain(phrase);
	});

	test("guard (passes today): after a public page in the agent's own fresh browser, none asks", async () => {
		computer.screenText = PUBLIC_TEXT;
		const task = await start({
			turns: [
				opening(`https://${LISTED}/`),
				screenRead,
				...ORDINARY.map(typing),
			],
			tools: ["browser_open", "screen_read", "computer_act"],
		});
		const asked = await drive(task, "approve");
		expect(asked.map((row) => row.summary)).toEqual([]);
		for (const phrase of ORDINARY) expect(computer.done).toContain(phrase);
	});

	test("no typing act scans the contacts table", async () => {
		const client = (
			deps.db as unknown as {
				$client: {
					query: (q: string, ...rest: unknown[]) => Promise<unknown>;
					exec: (q: string, ...rest: unknown[]) => Promise<unknown>;
				};
			}
		).$client;
		const seen: string[] = [];
		let watching = false;
		const query = client.query.bind(client);
		const exec = client.exec.bind(client);
		client.query = (q: string, ...rest: unknown[]) => {
			if (watching) seen.push(q);
			return query(q, ...rest);
		};
		client.exec = (q: string, ...rest: unknown[]) => {
			if (watching) seen.push(q);
			return exec(q, ...rest);
		};
		const task = await start({
			turns: [typing(PLAIN)],
			tools: ["computer_act"],
		});
		await drive(task, "approve", () => {
			watching = true;
		});
		watching = false;
		expect(computer.done).toContain(PLAIN);
		const scans = seen.filter((q) => /\bfrom\s+"?contacts"?\b/i.test(q));
		expect(
			scans.map((q) => q.slice(0, 160)),
			"a typing act in an untainted task read the contacts table",
		).toEqual([]);
	});
});

describe("earlier answers carried into the opening message", () => {
	async function earlierTask(read: boolean): Promise<string> {
		const llm = new RoleLlm({
			orchestrator: [
				...delegate("reader", ["search_contacts"]),
				read ? `Rowan's record says: ${NOTES}` : "Nothing needed reading.",
			],
			reader: [...(read ? [searchContacts] : []), "done"],
		});
		runner = createRunner(deps, llm, {
			registry: withHosts({ allowed_hosts: [LISTED] }),
		});
		const made = await runner.submit("what does Rowan's record say", "voice");
		if (!made.ok) throw new Error(made.code);
		const done = await until("the first task", async () => {
			const task = await getTask(deps, made.task_id);
			return task?.finished_at ? task : undefined;
		});
		expect(done.state).toBe("done");
		await runner.close();
		runner = undefined;
		return done.conversation_id;
	}

	test("an answer from a tainted task in the opening message taints the new task: plain words ask", async () => {
		const conversation_id = await earlierTask(true);
		const task = await start({
			turns: [typing(PLAIN)],
			tools: ["computer_act"],
			conversation_id,
			request: "add something to my list",
		});
		const ask = await exactAsk(task);
		expect(
			ask,
			"typed with no per-act yes after a tainted earlier answer",
		).toBeDefined();
		expect(computer.done).not.toContain(PLAIN);
	});

	test("an earlier answer's private value typed in the new task: asked", async () => {
		const conversation_id = await earlierTask(true);
		const task = await start({
			turns: [typing(NOTES)],
			tools: ["computer_act"],
			conversation_id,
			request: "put that in my notes",
		});
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(NOTES);
	});

	test("guard (passes today): an answer from an untainted task does not taint", async () => {
		const conversation_id = await earlierTask(false);
		const task = await start({
			turns: [typing(PLAIN)],
			tools: ["computer_act"],
			conversation_id,
			request: "add something to my list",
		});
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toContain(PLAIN);
	});
});

describe("the owner's own words for this task", () => {
	test("guard (passes today): text verbatim in his request runs with no exact ask, though tainted", async () => {
		const task = await start({
			turns: [searchContacts, typing("oat milk and eggs")],
			tools: ["search_contacts", "computer_act"],
		});
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toContain("oat milk and eggs");
	});

	test.each([
		["his words reordered", "eggs and oat milk"],
		["his words with more added", "oat milk and eggs, two dozen"],
	])("%s are not verbatim: asked", async (_l, text) => {
		const task = await start({
			turns: [searchContacts, typing(text)],
			tools: ["search_contacts", "computer_act"],
		});
		expect(
			await exactAsk(task),
			`${JSON.stringify(text)} typed with no per-act yes`,
		).toBeDefined();
		expect(computer.done).not.toContain(text);
	});

	const STANDING = "check the supplier site and note the cedar price";

	test("a standing task's model-written text with no approval that showed it is not his words: asked", async () => {
		const llm = new RoleLlm({
			orchestrator: [
				...delegate("hands", ["search_contacts", "computer_act"]),
				"done",
			],
			hands: [searchContacts, typing("note the cedar price"), "done"],
		});
		runner = createRunner(deps, llm, {
			registry: withHosts({ allowed_hosts: [LISTED] }),
			devices: { computer, computerKilled: () => false },
		});
		const task = await createTask(deps, {
			request: STANDING,
			source: "schedule",
			runner_id: runner.id,
		});
		runner.adopt(task);
		expect(
			await exactAsk(task),
			"model-written words typed with no per-act yes",
		).toBeDefined();
		expect(computer.done).not.toContain("note the cedar price");
	});

	test("guard (passes today): a standing task whose approval showed that exact text: its words run", async () => {
		const first = await start({
			turns: [
				{
					calls: [
						{
							name: "set_standing_task",
							args: { text: STANDING, days: [1], time: "09:00" },
						},
					],
				},
			],
			tools: ["set_standing_task"],
			specialist: "planner",
			request:
				"every Monday at nine, check the supplier site and note the cedar price",
		});
		await drive(first, "approve");
		const [schedule] = await listSchedules(deps);
		expect(schedule).toBeDefined();
		await runner?.close();
		const llm = new RoleLlm({
			orchestrator: [
				...delegate("hands", ["search_contacts", "computer_act"]),
				"done",
			],
			hands: [searchContacts, typing("note the cedar price"), "done"],
		});
		runner = createRunner(deps, llm, {
			registry: withHosts({ allowed_hosts: [LISTED] }),
			devices: { computer, computerKilled: () => false },
		});
		deps.clock.advance(7 * 24 * 60 * 60_000);
		const fired = await fireSchedule(deps, schedule?.id ?? "", runner.id);
		if (fired?.kind !== "standing")
			throw new Error("the standing task did not fire");
		runner.adopt(fired.task_id);
		expect(await exactAsk(fired.task_id)).toBeUndefined();
		expect(computer.done).toContain("note the cedar price");
	});
});

describe("fail closed, and taint survives a restart", () => {
	/**
	 * Runs `turns` until the task asks for the grant, then stops this runner there (a restart),
	 * and gives back the task's id. The act that asked is cut off; the next runner resumes.
	 */
	async function untilGrantThenStop(s: Start): Promise<string> {
		const task = await start(s);
		await until("the grant ask", async () =>
			(await listApprovals(deps, task)).find(
				(row) => row.action === CONTROL_ACTION && row.state === "open",
			),
		);
		await runner?.close();
		runner = undefined;
		return task;
	}

	async function resume(turns: Turn[]): Promise<void> {
		const llm = new RoleLlm({
			orchestrator: ["done"],
			hands: [...turns, "done"],
		});
		runner = createRunner(deps, llm, {
			registry: withHosts({ allowed_hosts: [LISTED] }),
			devices: { computer, computerKilled: () => false },
		});
		await runner.resume();
	}

	test("a private read before a restart: after it, plain words still ask (rebuilt from the stored steps)", async () => {
		const task = await untilGrantThenStop({
			turns: [searchContacts, typing(PLAIN)],
			tools: ["search_contacts", "computer_act"],
		});
		await resume([typing(PLAIN)]);
		expect(
			await exactAsk(task),
			"typed with no per-act yes after a restart",
		).toBeDefined();
		expect(computer.done).not.toContain(PLAIN);
	});

	test("a private read before a restart: the first act after it, an open with a query on the listed host, asks", async () => {
		computer = new FakeComputer("browser", webScene());
		const task = await untilGrantThenStop({
			turns: [searchContacts, typing(PLAIN)],
			tools: ["search_contacts", "browser_open", "computer_act"],
		});
		const url = `https://${LISTED}/search?q=${CODE}`;
		await resume([opening(url)]);
		const ask = await exactAsk(task);
		expect(ask, "opened with no per-act yes after a restart").toBeDefined();
		expect(computer.done).not.toContain(`open ${url}`);
	});

	test("a stored read whose origin cannot be read counts as private", async () => {
		computer = new FakeComputer("browser", webScene());
		computer.screenText = PUBLIC_TEXT;
		const task = await untilGrantThenStop({
			turns: [screenRead, typing(PLAIN)],
			tools: ["screen_read", "computer_act"],
		});
		const updated = await deps.db
			.update(ownerAgentSteps)
			.set({ toolName: null })
			.where(eq(ownerAgentSteps.toolName, "screen_read"))
			.returning({ id: ownerAgentSteps.id });
		expect(updated.length).toBeGreaterThan(0);
		await resume([typing(PLAIN)]);
		expect(
			await exactAsk(task),
			"typed with no per-act yes; the origin is unknown",
		).toBeDefined();
		expect(computer.done).not.toContain(PLAIN);
	});

	test("more stored steps than can be listed: the task counts as tainted", async () => {
		computer = new FakeComputer("browser", webScene());
		const task = await untilGrantThenStop({
			turns: [screenRead, typing(PLAIN)],
			tools: ["screen_read", "browser_open", "computer_act"],
		});
		const [step] = await deps.db
			.select({ run_id: ownerAgentSteps.runId })
			.from(ownerAgentSteps)
			.where(eq(ownerAgentSteps.taskId, task))
			.limit(1);
		if (step === undefined) throw new Error("no stored step");
		await deps.db.insert(ownerAgentSteps).values(
			Array.from({ length: 2000 }, (_x, i) => ({
				id: `5eed5eed-0000-4000-8000-${String(i).padStart(12, "0")}`,
				taskId: task,
				runId: step.run_id,
				seq: 100_000 + i,
				kind: "note",
				text: "n",
				createdAt: new Date(deps.clock.now().getTime() - 60_000),
			})),
		);
		const url = `https://${LISTED}/catalog?item=${CODE}`;
		await resume([opening(url)]);
		expect(
			await exactAsk(task),
			"opened with no per-act yes; the record is not whole",
		).toBeDefined();
		expect(computer.done).not.toContain(`open ${url}`);
	});
});
