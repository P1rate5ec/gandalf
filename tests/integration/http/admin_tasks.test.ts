import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	leads,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import type { LeadStatus } from "../../../src/domain/shared/enums.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { upsertTaskForCall } from "../../../src/services/tasks.js";
import { contactWith, text, type World } from "../follow_ups/support.js";
import {
	addCallOf,
	engineTask,
	heldWorld,
	taskRow,
	taskUnderKey,
	urgentCall,
} from "../office/tasks_world.js";
import { activeContentProblems, structureProblems } from "./page_checks.js";
import {
	buildFixtureLogin,
	checksumDatabase,
	GOOD_AUTH,
	OWN_ORIGIN,
	XSS_SCRIPT,
} from "./support.js";
import { watchWords } from "./words_watch.js";

/*
 * F-03a, Task 7: tasks and leads acted on from the owner's pages. Every act is a plain form,
 * a same-origin POST behind the login (F-04's hook), a strict schema, one service call and a
 * 303 to one of three pages named by `from` (no address of a form is followed). A second click
 * says "Already ..." and writes nothing; a form older than its row says "This changed since you
 * saw it. Look again." and shows the page again. An urgent task closes on its own page; a held
 * STOP is settled on its own page; a lead moves one single step, never to "quoted".
 */

const watch = watchWords(8);
const CHANGED = "This changed since you saw it. Look again.";
const CLOSE_PAGE = "Close this urgent item?";
const COMES_BACK = "It comes back while the cause stands.";
const KEPT_STOP = "This was a stop. Its sender cannot be read, so it stays.";
const BACK = { home: "/", tasks: "/tasks", leads: "/leads" } as const;

let w: World;
let app: FastifyInstance;
let held: Awaited<ReturnType<typeof heldWorld>>;
beforeEach(async () => {
	held = await heldWorld("can you stop by friday?");
	w = held.w;
	app = buildAdminApp({ services: w.deps, login: await buildFixtureLogin() });
	watch(app);
	await app.ready();
});
afterEach(async () => {
	await app.close();
	await w.close();
});

type Form = Record<string, string>;
const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const postRaw = (url: string, payload: string) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...OWN_ORIGIN,
		},
		payload,
	});
const post = (url: string, fields: Form) =>
	postRaw(url, new URLSearchParams(fields).toString());

const plain = (s: string) =>
	s
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");
const strip = (s: string) =>
	plain(s.replace(/<[^>]*>/g, ""))
		.replace(/\s+/g, " ")
		.trim();
const attr = (tag: string, name: string) =>
	new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** One way a form can be sent: its fields with the pressed button's own name and value. */
interface Submit {
	readonly action: string;
	readonly method: string;
	readonly fields: Form;
	readonly label: string;
}
function submitsOf(body: string): Submit[] {
	const out: Submit[] = [];
	for (const m of body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
		const head = m[1] ?? "";
		const inner = m[2] ?? "";
		const fields: Form = {};
		for (const [, tag = ""] of inner.matchAll(/<input\b([^>]*)>/g)) {
			const name = attr(tag, "name");
			if (name !== undefined) fields[name] = plain(attr(tag, "value") ?? "");
		}
		const buttons = [
			...inner.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g),
		];
		const base = {
			action: plain(attr(head, "action") ?? ""),
			method: (attr(head, "method") ?? "").toLowerCase(),
		};
		if (buttons.length === 0) out.push({ ...base, fields, label: "" });
		for (const [, tag = "", label = ""] of buttons) {
			const name = attr(tag, "name");
			out.push({
				...base,
				fields:
					name === undefined
						? { ...fields }
						: { ...fields, [name]: plain(attr(tag, "value") ?? "") },
				label: strip(label),
			});
		}
	}
	return out;
}
async function submitOn(url: string, action: string, label?: string) {
	const { body } = await get(url);
	const found = submitsOf(body).find(
		(s) => s.action === action && (label === undefined || s.label === label),
	);
	if (found === undefined)
		throw new Error(`no form ${action}${label ? ` "${label}"` : ""} on ${url}`);
	expect(found.method, action).toBe("post");
	return found;
}
/** The table row (or list item) of the page that names this id. */
function rowOf(body: string, id: string): string {
	const row = [...body.matchAll(/<tr\b[\s\S]*?<\/tr>/g)]
		.map((m) => m[0])
		.find((one) => one.includes(id));
	if (row === undefined) throw new Error(`no row names ${id}`);
	return row;
}
function linkText(body: string, href: string): string | undefined {
	for (const m of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g))
		if (attr(m[1] ?? "", "href") === href) return strip(m[2] ?? "");
	return undefined;
}
async function nothingMoves(work: () => Promise<void>): Promise<void> {
	const before = await checksumDatabase(w.deps);
	await work();
	expect(await checksumDatabase(w.deps)).toEqual(before);
}
const activeProblems = (body: string) =>
	activeContentProblems(body).filter(
		(problem) =>
			!/^(?:contains|unexpected element) <(?:form|input|button|textarea|label|select|option)\b/.test(
				problem,
			),
	);

/* What the acts are made on. */

async function plainTask(title = "Ring back about the deck", body?: string) {
	const { call_id } = await addCallOf(w.deps);
	const { task_id } = await upsertTaskForCall(w.deps, call_id, {
		kind: "callback",
		title,
		...(body === undefined ? {} : { body }),
	});
	return task_id;
}
let holds = 0;
/** Another person held by an uncertain STOP, with the engine's task over it. */
async function newHold(body = "can you stop by monday?") {
	const person = await contactWith(w);
	holds++;
	const message = await text(w, person.phone, body, `hold-${holds}`);
	expect(message.classification).toBe("stop_uncertain");
	const task_id = await engineTask(w.deps, {
		key: `claim:review_after_completion:subject:${randomUUID()}:opt_out_uncertain`,
		reason: "opt_out_uncertain",
		title: "Follow-up held: a message may be a STOP. Clear it or opt them out",
		contact_id: person.id,
	});
	return { task_id, message_id: message.message_id, person };
}
async function alertOnly() {
	const u = await urgentCall(w.deps, { name: "Robin Example" });
	await w.deps.db
		.update(tasks)
		.set({ status: "done" })
		.where(eq(tasks.id, u.task_id));
	return u;
}
async function leadAt(
	status: LeadStatus,
	over: Partial<typeof leads.$inferInsert> = {},
) {
	const [row] = await w.deps.db
		.insert(leads)
		.values({
			kind: "construction",
			status,
			contactId: held.contact.id,
			jobType: "Deck",
			locationText: "12 Sample Street",
			timingText: "spring",
			createdAt: w.now(),
			updatedAt: w.now(),
			...over,
		})
		.returning({ id: leads.id });
	if (row === undefined) throw new Error("no lead");
	return row.id;
}
const addForm = async (over: Form = {}): Promise<Form> => {
	const found = await submitOn("/tasks", "/tasks/add");
	expect(found.fields.form_id).toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
	);
	return {
		form_id: found.fields.form_id ?? "",
		kind: "callback",
		title: "Ring the supplier",
		body: "About the cedar order.",
		due_on: "",
		...over,
	};
};

interface Act {
	readonly name: string;
	/** Makes what it acts on; gives the form as the page shows it. */
	form(): Promise<{ url: string; fields: Form; bump?: () => Promise<void> }>;
	readonly already: RegExp;
	readonly audit: string;
}
const bumpTask = (id: string) => async () => {
	w.advance(1000);
	await w.deps.db
		.update(tasks)
		.set({ updatedAt: w.now() })
		.where(eq(tasks.id, id));
};
const ACTS: readonly Act[] = [
	{
		name: "done",
		audit: "task_completed",
		already: /Already done\./,
		async form() {
			const id = await plainTask();
			const s = await submitOn("/tasks", `/tasks/${id}/done`);
			return { url: s.action, fields: s.fields, bump: bumpTask(id) };
		},
	},
	{
		name: "cancel",
		audit: "task_cancelled",
		already: /Already cancelled\./,
		async form() {
			const id = await plainTask();
			const s = await submitOn("/tasks", `/tasks/${id}/cancel`);
			return { url: s.action, fields: s.fields, bump: bumpTask(id) };
		},
	},
	{
		name: "close by task",
		audit: "urgent_call_acknowledged",
		already: /Already closed\./,
		async form() {
			const u = await urgentCall(w.deps, { name: "Robin Example" });
			const s = await submitOn(
				`/urgent/task/${u.task_id}`,
				`/urgent/task/${u.task_id}/close`,
				"Yes, close it",
			);
			return { url: s.action, fields: s.fields, bump: bumpTask(u.task_id) };
		},
	},
	{
		name: "close by alert",
		audit: "urgent_call_acknowledged",
		already: /Already closed\./,
		async form() {
			const u = await alertOnly();
			const s = await submitOn(
				`/urgent/alert/${u.alert_id}`,
				`/urgent/alert/${u.alert_id}/close`,
				"Yes, close it",
			);
			return {
				url: s.action,
				fields: s.fields,
				bump: async () => {
					w.advance(1000);
					await w.deps.db
						.update(ownerAlerts)
						.set({ updatedAt: w.now() })
						.where(eq(ownerAlerts.id, u.alert_id));
				},
			};
		},
	},
	{
		name: "clear",
		audit: "opt_out_recorded",
		already: /Already/,
		async form() {
			const h = await newHold();
			const s = await submitOn(
				`/tasks/${h.task_id}/hold`,
				`/tasks/${h.task_id}/hold/clear`,
				"It was not a stop",
			);
			expect(s.fields.message_id).toBe(h.message_id);
			return { url: s.action, fields: s.fields, bump: bumpTask(h.task_id) };
		},
	},
	{
		name: "stop",
		audit: "opt_out_recorded",
		already: /Already/,
		async form() {
			const h = await newHold();
			const s = await submitOn(
				`/tasks/${h.task_id}/hold`,
				`/tasks/${h.task_id}/hold/stop`,
				"Stop messages to them",
			);
			expect(s.fields.channel).toBe("sms");
			return { url: s.action, fields: s.fields, bump: bumpTask(h.task_id) };
		},
	},
	{
		name: "step",
		audit: "lead_status_changed",
		already: /Already moved\./,
		async form() {
			const id = await leadAt("new");
			const s = await submitOn("/leads", `/leads/${id}/step`, "Contacted");
			expect(s.fields.to).toBe("contacted");
			return {
				url: s.action,
				fields: s.fields,
				bump: async () => {
					w.advance(1000);
					await w.deps.db
						.update(leads)
						.set({ updatedAt: w.now() })
						.where(eq(leads.id, id));
				},
			};
		},
	},
	{
		name: "add",
		audit: "task_created",
		already: /Already added\./,
		async form() {
			return { url: "/tasks/add", fields: await addForm() };
		},
	},
];

describe("the acts", () => {
	test("every act: a double submit writes once and says so; a stale form is refused and shown again", async () => {
		for (const act of ACTS) {
			const { url, fields } = await act.form();
			const first = await post(url, fields);
			expect(first.statusCode, act.name).toBe(303);
			if (fields.from !== undefined)
				expect(first.headers.location, act.name).toBe(
					BACK[fields.from as keyof typeof BACK],
				);
			const after = await checksumDatabase(w.deps);
			const again = await post(url, fields);
			expect(again.statusCode, act.name).toBe(409);
			expect(again.body, act.name).toMatch(act.already);
			expect(await checksumDatabase(w.deps), act.name).toEqual(after);
		}
		for (const act of ACTS) {
			const { url, fields, bump } = await act.form();
			if (bump === undefined) continue;
			await bump();
			const before = await checksumDatabase(w.deps);
			const stale = await post(url, fields);
			expect(stale.statusCode, act.name).toBe(409);
			expect(stale.body, act.name).toContain(CHANGED);
			expect(stale.body, act.name).toContain("<form");
			expect(await checksumDatabase(w.deps), act.name).toEqual(before);
		}
	});

	test("each act leaves one audit row by the owner with no person's words", async () => {
		for (const act of ACTS) {
			const { url, fields } = await act.form();
			const before = (await w.deps.db.select().from(auditEvents)).length;
			expect((await post(url, fields)).statusCode, act.name).toBe(303);
			const added = (await w.deps.db.select().from(auditEvents)).slice(before);
			const own = added.filter((a) => a.action === act.audit);
			expect(own, act.name).toHaveLength(1);
			expect(own[0]?.actorType, act.name).toBe("owner");
			const said = JSON.stringify(added);
			for (const words of [
				"Ring back about the deck",
				"Ring the supplier",
				"cedar order",
				"can you stop by monday",
				"Robin Example",
				"Pat Example",
				"Water coming through",
			])
				expect(said, `${act.name}: ${words}`).not.toContain(words);
			expect(said, act.name).not.toMatch(/\+1416555\d{4}/);
		}
	});
});

describe("tasks", () => {
	test("an urgent row has no Done form and no Cancel; its Done link opens the second page; a direct post shows that page and writes nothing", async () => {
		const u = await urgentCall(w.deps, { name: "Robin Example" });
		const list = (await get("/tasks")).body;
		expect(submitsOf(list).filter((s) => s.action.includes(u.task_id))).toEqual(
			[],
		);
		expect(linkText(list, `/urgent/task/${u.task_id}`)).toBe("Done");
		expect(strip(rowOf(list, u.task_id))).not.toMatch(/\bCancel\b/);
		const page = await get(`/urgent/task/${u.task_id}`);
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain(CLOSE_PAGE);
		expect(page.body).toContain("Robin Example");
		expect(submitsOf(page.body).map((s) => [s.action, s.label])).toEqual([
			[`/urgent/task/${u.task_id}/close`, "Yes, close it"],
		]);
		expect(page.body).toMatch(/<a\b[^>]*href="\/(?:tasks)?"/);
		// Q-65: a closed emergency stays closed; nothing here says it may come back.
		expect(page.body).not.toContain("It may come back");
		expect(page.body).not.toContain(COMES_BACK);
		expect(activeProblems(page.body)).toEqual([]);
		expect(structureProblems(page.body)).toEqual([]);
		const seen = String((await taskRow(w.deps, u.task_id)).updatedAt.getTime());
		await nothingMoves(async () => {
			for (const answer of ["done", "cancel"]) {
				const direct = await post(`/tasks/${u.task_id}/${answer}`, {
					seen,
					from: "tasks",
				});
				expect(direct.statusCode, answer).toBe(409);
				expect(direct.body, answer).toContain(CLOSE_PAGE);
			}
		});
		expect((await taskRow(w.deps, u.task_id)).status).toBe("open");
	});

	test("a hold row says Settle this, and a definite unreadable STOP has no button", async () => {
		const list = (await get("/tasks")).body;
		const row = rowOf(list, held.task_id);
		expect(linkText(row, `/tasks/${held.task_id}/hold`)).toBe("Settle this");
		expect(
			submitsOf(list).filter((s) =>
				s.action.startsWith(`/tasks/${held.task_id}`),
			),
		).toEqual([]);
		const page = await get(`/tasks/${held.task_id}/hold`);
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain(
			'<span class="said">can you stop by friday?</span>',
		);
		expect(
			submitsOf(page.body)
				.map((s) => s.label)
				.sort(),
		).toEqual(["It was not a stop", "Stop messages to them"]);
		expect(activeProblems(page.body)).toEqual([]);
		expect(structureProblems(page.body)).toEqual([]);

		const stop = await text(w, "5550100", "STOP");
		const kept = await taskUnderKey(
			w.deps,
			`inbound:unreadable:${stop.message_id}`,
		);
		if (kept === undefined) throw new Error("no unreadable task");
		const keptPage = await get(`/tasks/${kept}/hold`);
		expect(keptPage.statusCode).toBe(200);
		expect(keptPage.body).toContain(KEPT_STOP);
		expect(
			submitsOf(keptPage.body).filter((s) => /\/hold\//.test(s.action)),
		).toEqual([]);
		const again = (await get("/tasks")).body;
		expect(linkText(rowOf(again, kept), `/tasks/${kept}/hold`)).toBe(
			"Settle this",
		);
		expect(
			submitsOf(again).filter((s) => s.action.startsWith(`/tasks/${kept}/`)),
		).toEqual([]);
	});

	test("a row whose reason comes back says so", async () => {
		const refused = await engineTask(w.deps, {
			key: "claim:review_after_completion:subject:s9:claim_refused",
			reason: "claim_refused",
			title: "A follow-up was refused: unusable data",
		});
		const skipped = await engineTask(w.deps, {
			key: `claim:owner_alert:subject:${randomUUID()}`,
			reason: "owner_alert_skipped",
			// The engine's own title ("Emergency alert was not sent") trips the page's claims
			// check on /tasks today; the line under test hangs on the reason, not the title.
			title: "Emergency alert",
			urgent: true,
		});
		const plainId = await plainTask();
		const list = (await get("/tasks")).body;
		const refusedRow = rowOf(list, refused);
		expect(strip(refusedRow)).toContain(COMES_BACK);
		expect(
			submitsOf(refusedRow).map((s) => [s.action, s.label]),
		).toContainEqual([`/tasks/${refused}/done`, "Done"]);
		const skippedRow = rowOf(list, skipped);
		expect(strip(skippedRow)).toContain(COMES_BACK);
		expect(linkText(skippedRow, `/urgent/task/${skipped}`)).toBe("Done");
		expect(strip(rowOf(list, plainId))).not.toContain(COMES_BACK);
	});

	test("done rows have no buttons", async () => {
		const id = await plainTask();
		const s = await submitOn("/tasks", `/tasks/${id}/done`, "Done");
		expect((await post(s.action, s.fields)).statusCode).toBe(303);
		const list = (await get("/tasks")).body;
		expect(submitsOf(rowOf(list, id))).toEqual([]);
	});
});

describe("leads", () => {
	test("no page has a button named quoted, and to=quoted is 422", async () => {
		const ids: Record<string, string> = {};
		for (const status of [
			"new",
			"contacted",
			"qualified",
			"estimate_scheduled",
			"quoted",
			"won",
			"lost",
		] as const)
			ids[status] = await leadAt(status);
		for (const url of ["/leads", "/tasks", `/contacts/${held.contact.id}`]) {
			const { body } = await get(url);
			for (const s of submitsOf(body)) {
				expect(s.fields.to, url).not.toBe("quoted");
				expect(s.label, url).not.toMatch(/quoted/i);
			}
		}
		const steps = submitsOf((await get("/leads")).body).filter((s) =>
			s.action.endsWith("/step"),
		);
		expect(steps.length).toBeGreaterThan(0);
		const qualified = await submitOn(
			"/leads",
			`/leads/${ids.qualified}/step`,
			"Estimate visit booked",
		);
		await nothingMoves(async () => {
			const res = await post(qualified.action, {
				...qualified.fields,
				to: "quoted",
			});
			expect(res.statusCode).toBe(422);
		});
		// Q-67: the follow-ups page keeps its own "Estimate sent today".
		expect((await get("/follow-ups")).body).toContain("Estimate sent today");
	});

	test("a won lead has no button; a lost one has only Reopen", async () => {
		const won = await leadAt("won");
		const lost = await leadAt("lost");
		const fresh = await leadAt("new");
		const all = submitsOf((await get("/leads")).body);
		expect(all.filter((s) => s.action === `/leads/${won}/step`)).toEqual([]);
		expect(
			all
				.filter((s) => s.action === `/leads/${lost}/step`)
				.map((s) => [s.label, s.fields.to]),
		).toEqual([["Reopen", "new"]]);
		expect(
			all
				.filter((s) => s.action === `/leads/${fresh}/step`)
				.map((s) => s.label)
				.sort(),
		).toEqual(["Contacted", "Lost", "Qualified"]);
	});

	test("a missing detail is said and nothing moves", async () => {
		const id = await leadAt("new", { locationText: null, timingText: null });
		const s = await submitOn("/leads", `/leads/${id}/step`, "Qualified");
		await nothingMoves(async () => {
			const res = await post(s.action, s.fields);
			expect(res.statusCode).toBe(422);
			expect(res.body).toContain(
				"Add where the work is and when they want it first.",
			);
		});
	});
});

describe("the forms are strict", () => {
	/** A valid form of each of the five routes, as its page gives it. */
	async function fiveForms() {
		const done = await ACTS[0]?.form();
		const close = await ACTS[2]?.form();
		const clear = await ACTS[4]?.form();
		const step = await ACTS[6]?.form();
		const add = await ACTS[7]?.form();
		if (!done || !close || !clear || !step || !add) throw new Error("no acts");
		return [done, close, clear, step, add];
	}
	const BAD_VALUES: Record<string, string[]> = {
		seen: [
			"",
			"123",
			"abc",
			"18940284000000",
			"1894028400000.5",
			"-189402840000",
		],
		from: ["", "evil", "approvals", "/tasks"],
		to: ["", "quoted", "bogus", "won "],
		message_id: ["", "not-a-uuid"],
		channel: ["", "fax", "SMS"],
		kind: ["", "urgent", "estimate_request"],
		form_id: ["", "not-a-uuid"],
		due_on: ["2030-02-31", "tomorrow"],
	};

	test("fields missing, added, doubled or malformed: 422, nothing written", async () => {
		for (const { url, fields } of await fiveForms()) {
			const tries: [string, string, string][] = [];
			const encode = (f: Form) => new URLSearchParams(f).toString();
			for (const key of Object.keys(fields)) {
				const { [key]: _gone, ...rest } = fields;
				tries.push([`missing ${key}`, url, encode(rest)]);
				tries.push([
					`doubled ${key}`,
					url,
					`${encode(fields)}&${encode({ [key]: fields[key] ?? "" })}`,
				]);
				for (const bad of BAD_VALUES[key] ?? [])
					tries.push([`${key}=${bad}`, url, encode({ ...fields, [key]: bad })]);
			}
			tries.push(["added", url, encode({ ...fields, extra: "1" })]);
			if (url !== "/tasks/add")
				tries.push([
					"a path id that is no uuid",
					url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, "not-a-uuid"),
					encode(fields),
				]);
			await nothingMoves(async () => {
				for (const [name, to, payload] of tries) {
					const res = await postRaw(to, payload);
					expect(res.statusCode, `${url}: ${name}`).toBe(422);
				}
			});
		}
	});

	test.each(["//evil.example", "https://evil.example", "/calls", ""])(
		"from %s is refused",
		async (from) => {
			const id = await plainTask();
			const s = await submitOn("/tasks", `/tasks/${id}/done`, "Done");
			await nothingMoves(async () => {
				const res = await post(s.action, { ...s.fields, from });
				expect(res.statusCode).toBe(422);
				expect(res.headers.location).toBeUndefined();
			});
			expect((await taskRow(w.deps, id)).status).toBe("open");
		},
	);

	test("a title, body, message and name with markup are shown as text; a 2,000 character body keeps the page usable", async () => {
		const title = `Fix <b>rail</b> ${XSS_SCRIPT}`;
		const long = `${"<i>x</i>".repeat(249)}12345678`;
		expect(long).toHaveLength(2000);
		const made = await addForm({ title, body: long });
		expect((await post("/tasks/add", made)).statusCode).toBe(303);
		const list = await get("/tasks");
		expect(list.body).not.toContain(XSS_SCRIPT);
		expect(list.body).not.toContain("<b>rail</b>");
		expect(list.body).toContain("&lt;b&gt;rail&lt;/b&gt;");
		expect(list.body).not.toContain("<i>x</i>");
		expect(submitsOf(list.body).some((s) => s.action === "/tasks/add")).toBe(
			true,
		);
		expect(activeProblems(list.body)).toEqual([]);
		expect(structureProblems(list.body)).toEqual([]);

		const tooLong = await addForm({ body: "y".repeat(2001) });
		await nothingMoves(async () => {
			expect((await post("/tasks/add", tooLong)).statusCode).toBe(422);
		});

		const h = await newHold(`can you stop <b>by</b> friday? ${XSS_SCRIPT}`);
		const page = (await get(`/tasks/${h.task_id}/hold`)).body;
		expect(page).not.toContain(XSS_SCRIPT);
		expect(page).not.toContain("<b>by</b>");
		expect(page).toContain(
			'<span class="said">can you stop &lt;b&gt;by&lt;/b&gt; friday?',
		);
		expect(activeProblems(page)).toEqual([]);

		const u = await urgentCall(w.deps, { name: `Robin ${XSS_SCRIPT}` });
		const second = (await get(`/urgent/task/${u.task_id}`)).body;
		expect(second).toContain(CLOSE_PAGE);
		expect(second).not.toContain(XSS_SCRIPT);
		expect(second).toContain("Robin &lt;script&gt;");
	});
});

describe("pages of what is not there", () => {
	test("GET pages of something gone, done or not urgent: 404, no form", async () => {
		const done = await urgentCall(w.deps);
		await w.deps.db
			.update(tasks)
			.set({ status: "done" })
			.where(eq(tasks.id, done.task_id));
		await w.deps.db
			.update(ownerAlerts)
			.set({ acknowledgedAt: w.now(), acknowledgedBy: "owner" })
			.where(eq(ownerAlerts.id, done.alert_id));
		const callback = await plainTask();
		for (const url of [
			`/urgent/task/${randomUUID()}`,
			"/urgent/task/not-a-uuid",
			`/urgent/task/${done.task_id}`,
			`/urgent/task/${callback}`,
			`/urgent/alert/${randomUUID()}`,
			`/urgent/alert/${done.alert_id}`,
			`/urgent/other/${done.task_id}`,
			`/tasks/${callback}/hold`,
			`/tasks/${randomUUID()}/hold`,
			"/tasks/not-a-uuid/hold",
		]) {
			const res = await get(url);
			expect(res.statusCode, url).toBe(404);
			expect(submitsOf(res.body), url).toEqual([]);
		}
		for (const url of ["/tasks", "/leads"])
			expect((await get(url)).statusCode, url).toBe(200);
		// Control: the pages of what is there.
		const open = await urgentCall(w.deps);
		expect((await get(`/urgent/task/${open.task_id}`)).statusCode).toBe(200);
		expect((await get(`/tasks/${held.task_id}/hold`)).statusCode).toBe(200);
	});
});
