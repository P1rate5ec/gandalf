// The "onboard" section of docs/mobile/api-contract.md (D-164), through the phone API: the setup
// checklist, reading a fictional website into proposed facts, the owner's per-fact accept and
// reject into a temporary business file, and a practice call shown line by line. No network: the
// website is a table (FakeWebsite) and the practice runner a stand-in; nothing is sent.
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	PracticeRequest,
	PracticeResult,
	PracticeRunner,
} from "../../../src/adapters/practice/port.js";
import { FakeWebsite } from "../../../src/adapters/website/fake.js";
import { auditEvents, factProposals } from "../../../src/db/schema.js";
import type { FactPointer } from "../../../src/services/onboarding/website_import.js";
import {
	CONTACT_WORDS,
	HOME_WITH_DATA,
} from "../../unit/onboarding/fixtures.js";
import { type Harness, harness, type Json } from "./support.js";

const SITE = "https://www.birchline.example.com/";
const FILE_TEXT = [
	"# The owner's business file (fictional).",
	"business:",
	"  # Said in the greeting.",
	"  spoken_name: Birchline",
	"",
].join("\n");

let dir: string;
let file: string;
let h: Harness | undefined;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "onboard-"));
	file = join(dir, "business.yaml");
	writeFileSync(file, FILE_TEXT);
});
afterEach(async () => {
	await h?.close();
	h = undefined;
	rmSync(dir, { recursive: true, force: true });
});

const site = (extra: Record<string, unknown> = {}) =>
	new FakeWebsite({
		[`${SITE}robots.txt`]: { text: "User-agent: *\nDisallow: /private\n" },
		[SITE]: {
			html: HOME_WITH_DATA.replaceAll(
				'href="/contact-us"',
				'href="/contact-us"',
			),
		},
		[`${SITE}contact-us`]: { html: CONTACT_WORDS },
		[`${SITE}services`]: { html: "<h1>Services</h1><p>See the home page.</p>" },
		...extra,
	});

class StandInPractice implements PracticeRunner {
	readonly real_off = "scripted only";
	readonly asked: PracticeRequest[] = [];
	async run(request: PracticeRequest): Promise<PracticeResult> {
		this.asked.push(request);
		const text = readFileSync(file, "utf8");
		const warranty = /two-year workmanship warranty/.test(text)
			? "Every job comes with a two-year workmanship warranty on labour."
			: "I don't have that information. Someone from the team can follow up with you.";
		return {
			ok: true,
			page: "",
			calls: 1,
			wrong: 0,
			missing: 0,
			file: null,
			transcripts: [
				{
					name: "warranty",
					question: "What warranty do you give?",
					lines: [
						{ who: "receptionist", text: "Thanks for calling Birchline." },
						{ who: "caller", text: "What warranty do you give?" },
						{ who: "event", text: "tool" },
						{ who: "receptionist", text: warranty },
					],
				},
			],
		};
	}
}

async function open(extra: Record<string, unknown> = {}) {
	h = await harness({ extra: { business_file: file, ...extra } });
	return h;
}

const fact = (facts: Json[], path: string) => {
	const one = facts.find((f: Json) => f.path === path);
	if (one === undefined) throw new Error(`no ${path}`);
	return one;
};

describe("the setup checklist", () => {
	test("steps from what is observed; the paired phone counts, nothing else is done yet", async () => {
		const x = await open();
		const got = await x.get("/onboard/setup");
		expect(got.status).toBe(200);
		expect(got.body.steps.map((s: Json) => [s.key, s.state])).toEqual([
			["business", "todo"],
			["hours", "todo"],
			["service_area", "todo"],
			["phone_line", "todo"],
			["connections", "todo"],
			["pairing", "done"],
			["alerts", "todo"],
		]);
		expect(got.body).toMatchObject({ done: 1, total: 6, complete: false });
	});
});

describe("reading the website", () => {
	test("off unless set up on the computer", async () => {
		const x = await open();
		expect((await x.get("/onboard/import")).body).toEqual({
			import: null,
			facts: [],
			on: false,
		});
		const r = await x.post("/onboard/import", { address: SITE });
		expect(r).toMatchObject({ status: 503, body: { error: "import_off" } });
	});

	test("facts are proposed with their page and words; nothing is written until accepted", async () => {
		const website = site();
		const x = await open({ website });
		const r = await x.post("/onboard/import", {
			address: "www.birchline.example.com",
		});
		expect(r.status).toBe(200);
		expect(readFileSync(file, "utf8")).toBe(FILE_TEXT);
		expect(website.asked[0]).toBe(`${SITE}robots.txt`);
		expect(website.asked).not.toContain("https://other.example/partner");
		expect(website.asked).not.toContain(`${SITE}brochure.pdf`);
		expect(r.body.import).toMatchObject({
			address: SITE,
			state: "done",
			used_model: false,
		});
		expect(r.body.import.pages[0]).toEqual({ url: SITE, result: "read" });
		const name = fact(r.body.facts, "business.name");
		expect(name).toMatchObject({
			title: "Business name",
			shown: "Birchline Builders Ltd.",
			now: "Not known",
			value_json: '"Birchline Builders Ltd."',
			quote: "name: Birchline Builders Ltd.",
			source_url: SITE,
			state: "proposed",
		});
		expect(fact(r.body.facts, "topics.warranty").source_url).toBe(SITE);
		expect(fact(r.body.facts, "topics.emergency_policy").source_url).toBe(
			`${SITE}contact-us`,
		);
		// The same list comes back later.
		expect((await x.get("/onboard/import")).body.facts).toHaveLength(
			r.body.facts.length,
		);
	});

	test("accept writes exactly that value, keeps the comments and the version before; reject writes nothing", async () => {
		const x = await open({ website: site() });
		const r = await x.post("/onboard/import", { address: SITE });
		const warranty = fact(r.body.facts, "topics.warranty");
		const changed = await x.post(
			`/onboard/facts/${warranty.proposal_id}/accept`,
			{
				path: warranty.path,
				value_json: warranty.value_json.replace("two-year", "ten-year"),
			},
		);
		expect(changed).toMatchObject({ status: 409, body: { error: "changed" } });
		expect(readFileSync(file, "utf8")).toBe(FILE_TEXT);

		const yes = await x.post(`/onboard/facts/${warranty.proposal_id}/accept`, {
			path: warranty.path,
			value_json: warranty.value_json,
		});
		expect(yes.status).toBe(200);
		expect(yes.body.fact.state).toBe("confirmed");
		expect(yes.body.note).toContain("after their next restart");
		const text = readFileSync(file, "utf8");
		expect(text).toContain("# The owner's business file (fictional).");
		expect(text).toContain("# Said in the greeting.");
		expect(text).toContain(
			"Every job comes with a two-year workmanship warranty on labour.",
		);
		expect(text).toContain("approved_by: owner, from the website");
		expect(readdirSync(join(dir, "versions"))).toHaveLength(1);

		const again = await x.post(
			`/onboard/facts/${warranty.proposal_id}/accept`,
			{
				path: warranty.path,
				value_json: warranty.value_json,
			},
		);
		expect(again).toMatchObject({ status: 409, body: { error: "not_open" } });

		const name = fact(r.body.facts, "business.name");
		const no = await x.post(`/onboard/facts/${name.proposal_id}/reject`);
		expect(no.body.fact.state).toBe("declined");
		expect(readFileSync(file, "utf8")).not.toContain("Birchline Builders Ltd.");
		const audit = await x.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "business_fact_confirmed"));
		expect(audit).toHaveLength(1);
	});

	test("accepted facts are validated with the whole file", async () => {
		const x = await open({ website: site() });
		const r = await x.post("/onboard/import", { address: SITE });
		// Break the file after the import: a value is never written into a file that does not load.
		writeFileSync(file, "business: [not, a, map]\n");
		const hours = fact(r.body.facts, "hours.weekly");
		const got = await x.post(`/onboard/facts/${hours.proposal_id}/accept`, {
			path: hours.path,
			value_json: hours.value_json,
		});
		expect(got).toMatchObject({ status: 422, body: { error: "invalid" } });
		expect(readFileSync(file, "utf8")).toBe("business: [not, a, map]\n");
	});

	test("a fact the owner is already deciding elsewhere is not replaced; one already in the file is skipped", async () => {
		writeFileSync(file, `${FILE_TEXT}locale:\n  default_country: CA\n`);
		const x = await open({ website: site() });
		await x.deps.db.insert(factProposals).values({
			id: "00000000-0000-4000-8000-00000000f001",
			path: "business.name",
			valueJson: '"Birchline"',
			words: "my words",
			source: "onboarding",
			createdAt: x.deps.clock.now(),
		});
		const r = await x.post("/onboard/import", { address: SITE });
		expect(r.body.skipped).toEqual(
			expect.arrayContaining([
				{ path: "business.name", why: "waiting_on_you" },
				{ path: "locale.default_country", why: "already_in_file" },
			]),
		);
		expect(r.body.facts.some((f: Json) => f.path === "business.name")).toBe(
			false,
		);
	});

	test.each([
		["https://127.0.0.1/", "bad_address"],
		["http://localhost:4340/", "bad_address"],
		["file:///etc/passwd", "bad_address"],
	])("%s is refused before anything is read", async (address, code) => {
		const website = site();
		const x = await open({ website });
		const r = await x.post("/onboard/import", { address });
		expect(r).toMatchObject({ status: 422, body: { error: code } });
		expect(website.asked).toEqual([]);
	});

	test("robots.txt that refuses everything, or cannot be reached, means nothing is read", async () => {
		const x = await open({
			website: site({
				[`${SITE}robots.txt`]: { text: "User-agent: *\nDisallow: /\n" },
			}),
		});
		const r = await x.post("/onboard/import", { address: SITE });
		expect(r).toMatchObject({ status: 422, body: { error: "robots_refused" } });
		await h?.close();
		h = undefined;
		const down = await open({
			website: site({
				[`${SITE}robots.txt`]: { ok: false, code: "http_error", status: 503 },
			}),
		});
		const r2 = await down.post("/onboard/import", { address: SITE });
		expect(r2).toMatchObject({
			status: 422,
			body: { error: "robots_unreachable" },
		});
		const listed = await down.get("/onboard/import");
		expect(listed.body.import).toMatchObject({
			state: "failed",
			outcome: "robots_unreachable",
		});
		expect(listed.body.import.failure_words).toContain("robots.txt");
	});

	test("a site whose name leads inside is refused with plain words", async () => {
		const x = await open({
			website: site({
				[`${SITE}robots.txt`]: { ok: false, code: "blocked_address" },
			}),
		});
		const r = await x.post("/onboard/import", { address: SITE });
		expect(r).toMatchObject({
			status: 422,
			body: { error: "blocked_address" },
		});
		expect(r.body.message).toContain("private network");
	});

	test("a model's pointers are kept only when the words are on the page", async () => {
		const pointer: FactPointer = {
			point: async () => ({
				facts: [
					// Real words on the contact page: kept.
					{
						path: "topics.delivery",
						url: `${SITE}contact-us`,
						quote: "We accept cash, cheque, debit and e-transfer payments.",
					},
					// Words that are on no page: dropped.
					{
						path: "topics.returns",
						url: SITE,
						quote: "Full refunds within 90 days, no questions asked.",
					},
					// A path the import does not propose: dropped.
					{
						path: "pricing.tax.rate_bps",
						url: SITE,
						quote: "Kitchen renovations",
					},
					// A page that was not read: dropped.
					{
						path: "topics.estimate_process",
						url: "https://other.example/",
						quote: "Kitchen renovations",
					},
				],
			}),
		};
		const x = await open({ website: site(), fact_pointer: pointer });
		const r = await x.post("/onboard/import", { address: SITE });
		expect(r.body.import.used_model).toBe(true);
		const paths = r.body.facts.map((f: Json) => f.path);
		expect(paths).toContain("topics.delivery");
		expect(paths).not.toContain("topics.returns");
		expect(paths).not.toContain("pricing.tax.rate_bps");
		expect(paths).not.toContain("topics.estimate_process");
	});
});

describe("a practice call", () => {
	test("off unless set up", async () => {
		const x = await open();
		expect((await x.get("/onboard/practice")).body.on).toBe(false);
		expect(
			await x.post("/onboard/practice", { name: "warranty" }),
		).toMatchObject({
			status: 503,
			body: { error: "practice_off" },
		});
	});

	test("lines in order, labelled practice, scripted only, and it hears the fact just accepted", async () => {
		const practice = new StandInPractice();
		const x = await open({ website: site(), practice });
		const list = await x.get("/onboard/practice");
		expect(list.body.on).toBe(true);
		expect(list.body.questions).toContainEqual({
			name: "warranty",
			question: "What warranty do you give?",
		});
		const before = await x.post("/onboard/practice", { name: "warranty" });
		expect(before.body.lines.at(-1).text).toContain(
			"Someone from the team can follow up",
		);

		const r = await x.post("/onboard/import", { address: SITE });
		const w = fact(r.body.facts, "topics.warranty");
		await x.post(`/onboard/facts/${w.proposal_id}/accept`, {
			path: w.path,
			value_json: w.value_json,
		});

		const after = await x.post("/onboard/practice", { name: "warranty" });
		expect(after.status).toBe(200);
		expect(after.body).toMatchObject({
			practice: true,
			name: "warranty",
			question: "What warranty do you give?",
		});
		expect(after.body.note).toContain("Practice only");
		expect(after.body.lines.map((l: Json) => l.who)).toEqual([
			"receptionist",
			"caller",
			"receptionist",
		]);
		expect(after.body.lines.at(-1).text).toBe(
			"Every job comes with a two-year workmanship warranty on labour.",
		);
		expect(practice.asked.every((a) => !a.real_model && a.max_usd === 0)).toBe(
			true,
		);
	});

	test("an unknown question is refused", async () => {
		const x = await open({ practice: new StandInPractice() });
		expect(
			(await x.post("/onboard/practice", { name: "nothing-such" })).status,
		).toBe(404);
		expect((await x.post("/onboard/practice", { name: "../etc" })).status).toBe(
			400,
		);
		expect(existsSync(join(dir, "versions"))).toBe(false);
	});
});
