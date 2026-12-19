// The pretend computer's setup (EXPO_PUBLIC_GANDALF_MOCK=1), answering like the real one
// (src/owner/phone_api/routes_onboard.ts): a fictional website's facts, each accepted or rejected
// by its exact value, a checklist made from what was accepted, and a scripted practice call that
// says only what was accepted. Everything here is fictional; nothing is fetched or sent.

import { ApiError } from "./client";
import type { ImportView, PracticeCall, PracticeList, SetupStep, SetupView, WebsiteFact, WebsiteImport } from "./onboard";

const refuse = (status: number, code: string, message: string): never => {
	throw new ApiError("server", code, message, status);
};

const NOT_KNOWN = "I don't have that information. Someone from the team can follow up with you.";
const NOTE =
	"Practice only: a scripted caller and a scripted receptionist, using your business file as it is now. Nothing reached a phone line or a customer. It shows what your facts make the receptionist say, not how a model talks.";

type Found = Omit<WebsiteFact, "proposal_id" | "state" | "created_at" | "now">;

const SITE_FACTS = (site: string): Found[] => [
	{
		path: "business.name",
		title: "Business name",
		value_json: '"Birchline Builders"',
		shown: "Birchline Builders",
		quote: "Birchline Builders",
		source_url: site,
	},
	{
		path: "website.contact.phone_e164",
		title: "Public phone number",
		value_json: '"+14165550142"',
		shown: "+14165550142",
		quote: "Call us at (416) 555-0142",
		source_url: site,
	},
	{
		path: "hours.weekly",
		title: "Opening hours (for open or closed)",
		value_json:
			'[{"close":"17:00","day":1,"open":"08:00"},{"close":"17:00","day":2,"open":"08:00"},{"close":"17:00","day":3,"open":"08:00"},{"close":"17:00","day":4,"open":"08:00"},{"close":"17:00","day":5,"open":"08:00"}]',
		shown: "Mon 08:00 to 17:00; Tue 08:00 to 17:00; Wed 08:00 to 17:00; Thu 08:00 to 17:00; Fri 08:00 to 17:00; closed Sun, Sat",
		quote: "Monday - Friday: 8:00 AM - 5:00 PM; Saturday and Sunday: Closed",
		source_url: `${site}contact`,
	},
	{
		path: "topics.services",
		title: "Services",
		value_json: '{"answer":"Kitchen renovations, Decks & fences, Roof repairs.","approved_by":"owner, from the website","approved_on":"2026-12-13"}',
		shown: "Kitchen renovations, Decks & fences, Roof repairs.",
		quote: "Kitchen renovations; Decks & fences; Roof repairs",
		source_url: site,
	},
	{
		path: "topics.service_area",
		title: "Service area",
		value_json: '{"answer":"We serve Guelph, Kitchener-Waterloo and Cambridge.","approved_by":"owner, from the website","approved_on":"2026-12-13"}',
		shown: "We serve Guelph, Kitchener-Waterloo and Cambridge.",
		quote: "We serve Guelph, Kitchener-Waterloo and Cambridge.",
		source_url: `${site}contact`,
	},
	{
		path: "topics.warranty",
		title: "Warranty",
		value_json:
			'{"answer":"Every job comes with a two-year workmanship warranty on labour.","approved_by":"owner, from the website","approved_on":"2026-12-13"}',
		shown: "Every job comes with a two-year workmanship warranty on labour.",
		quote: "Every job comes with a two-year workmanship warranty on labour.",
		source_url: site,
	},
];

const QUESTIONS: { name: string; topic: string; question: string }[] = [
	{ name: "services", topic: "topics.services", question: "What kind of work do you do?" },
	{ name: "service-area", topic: "topics.service_area", question: "Which areas do you work in?" },
	{ name: "hours", topic: "topics.hours", question: "When are you open?" },
	{ name: "warranty", topic: "topics.warranty", question: "What warranty do you give?" },
	{ name: "payment-methods", topic: "topics.payment_methods", question: "How can I pay?" },
];

export class MockOnboard {
	private facts: WebsiteFact[] = [];
	private last: WebsiteImport | null = null;
	/** The pretend business file: path to value_json. */
	private readonly file = new Map<string, string>();
	private n = 0;

	constructor(private readonly now: () => Date) {}

	private shownNow(path: string): string {
		const v = this.file.get(path);
		if (v === undefined) return "Not known";
		const parsed = JSON.parse(v) as unknown;
		return typeof parsed === "string"
			? parsed
			: typeof parsed === "object" && parsed !== null && "answer" in parsed
				? String((parsed as { answer: unknown }).answer)
				: v;
	}

	private withNow(f: WebsiteFact): WebsiteFact {
		return { ...f, now: this.shownNow(f.path) };
	}

	setup(): SetupView {
		const has = (p: string) => this.file.has(p);
		const step = (s: SetupStep) => s;
		const steps: SetupStep[] = [
			step({
				key: "business",
				title: "Business facts",
				state: has("business.name") && has("topics.services") ? "done" : "todo",
				detail: `${this.file.size} of 20 facts are in.`,
				optional: false,
				action: "import",
			}),
			step({
				key: "hours",
				title: "Opening hours",
				state: "todo",
				detail: has("hours.weekly")
					? "Hours are in but the time zone is not, so open or closed is not known yet."
					: "No hours yet: callers are told someone will follow up.",
				optional: false,
				action: "import",
			}),
			step({
				key: "service_area",
				title: "Service area",
				state: has("topics.service_area") ? "done" : "todo",
				detail: has("topics.service_area") ? "Where you work is in." : "Where you work is not in yet.",
				optional: false,
				action: "import",
			}),
			step({
				key: "phone_line",
				title: "Phone line",
				state: "todo",
				detail: "No real call has reached Gandalf yet. Connecting your phone number is done with Bobby; until then, try it with a practice call.",
				optional: false,
				action: "practice",
			}),
			step({
				key: "connections",
				title: "Connections",
				state: "todo",
				detail: "Gmail, Calendar or QuickBooks: none is on. This step is optional.",
				optional: true,
				action: "connections",
			}),
			step({ key: "pairing", title: "Phone paired", state: "done", detail: "1 phone is paired.", optional: false, action: "pairing" }),
			step({
				key: "alerts",
				title: "Alerts",
				state: "todo",
				detail: "No phone takes alerts yet. Turn them on in Settings on the phone.",
				optional: false,
				action: "alerts",
			}),
		];
		const required = steps.filter((s) => !s.optional);
		const done = required.filter((s) => s.state === "done").length;
		return { steps, done, total: required.length, complete: done === required.length };
	}

	view(): ImportView {
		return { import: this.last, facts: this.facts.map((f) => this.withNow(f)), on: true };
	}

	read(address: string): ImportView {
		const typed = address.trim();
		const host = /^(?:https?:\/\/)?([^/:?#\s]+)/i.exec(typed)?.[1]?.toLowerCase() ?? "";
		if (
			typed.length < 3 ||
			typed.length > 300 ||
			/\s/.test(typed) ||
			!/\./.test(host) ||
			/^\d+(\.\d+){3}$/.test(host) ||
			host === "localhost" ||
			/\.(local|internal|lan)$/.test(host)
		)
			refuse(422, "bad_address", "That is not an address Gandalf reads. Use your public website, such as https://www.example.com.");
		if (host.startsWith("intranet.")) refuse(422, "blocked_address", "That address leads inside a private network, so it is not read.");
		const site = `https://${host}/`;
		const at = this.now().toISOString();
		this.facts = this.facts.map((f) => (f.state === "proposed" ? { ...f, state: "superseded" } : f));
		const fresh = SITE_FACTS(site)
			.filter((f) => this.file.get(f.path) !== f.value_json)
			.map(
				(f): WebsiteFact => ({
					...f,
					proposal_id: `00000000-0000-4000-8000-${String(++this.n).padStart(12, "0")}`,
					state: "proposed",
					created_at: at,
					now: this.shownNow(f.path),
				}),
			);
		this.facts = [...fresh, ...this.facts.filter((f) => f.state !== "superseded")];
		this.last = {
			import_id: `00000000-0000-4000-9000-${String(this.n).padStart(12, "0")}`,
			address: site,
			state: "done",
			outcome: null,
			failure_words: null,
			pages: [
				{ url: site, result: "read" },
				{ url: `${site}contact`, result: "read" },
			],
			facts: fresh.length,
			used_model: false,
			finished_at: at,
		};
		return { import: this.last, facts: fresh, skipped: [] };
	}

	accept(fact: WebsiteFact): { fact: WebsiteFact; note: string } {
		const one = this.facts.find((f) => f.proposal_id === fact.proposal_id);
		if (!one) return refuse(404, "not_found", "There is no such fact.");
		if (one.state !== "proposed") return refuse(409, "not_open", "This fact was already decided or replaced by a newer one.");
		if (one.value_json !== fact.value_json || one.path !== fact.path) return refuse(409, "changed", "This fact changed since it was shown. Look again.");
		this.file.set(one.path, one.value_json);
		one.state = "confirmed";
		return { fact: this.withNow(one), note: "The receptionist and this assistant use it after their next restart, not before." };
	}

	reject(id: string): { fact: WebsiteFact } {
		const one = this.facts.find((f) => f.proposal_id === id);
		if (!one) return refuse(404, "not_found", "There is no such fact.");
		if (one.state !== "proposed") return refuse(409, "not_open", "This fact was already decided or replaced by a newer one.");
		one.state = "declined";
		return { fact: this.withNow(one) };
	}

	questions(): PracticeList {
		return { on: true, questions: QUESTIONS.map(({ name, question }) => ({ name, question })), note: NOTE };
	}

	call(name: string): PracticeCall {
		const q = QUESTIONS.find((x) => x.name === name);
		if (!q) return refuse(404, "not_found", "There is no such practice question.");
		const greeting = this.file.has("business.name")
			? `Thanks for calling ${this.shownNow("business.name")}. This is an automated assistant. How can I help?`
			: "Thanks for calling. This is an automated assistant. How can I help?";
		const answer = this.file.has(q.topic) ? this.shownNow(q.topic) : NOT_KNOWN;
		return {
			practice: true,
			name: q.name,
			question: q.question,
			lines: [
				{ who: "receptionist", text: greeting },
				{ who: "caller", text: q.question },
				{ who: "receptionist", text: answer },
			],
			wrong: 0,
			note: NOTE,
		};
	}
}
