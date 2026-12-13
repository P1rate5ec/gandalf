// A pretend computer, so the app runs with no computer at all (EXPO_PUBLIC_GANDALF_MOCK=1).
// Everything here is fictional: the business, the people, the numbers and the addresses.
// It answers like the real API (same shapes, same rules): simulation is on, nothing is "sent".

import { sha256Hex } from "../lib/sha";
import { ApiError } from "./client";
import type {
	Approval,
	ApprovalAnswer,
	AskStep,
	AskTask,
	Automation,
	GandalfApi,
	GandalfEvent,
	Job,
	Me,
	Money,
	MoneyView,
	StockItem,
	Thread,
	ThreadSummary,
	Today,
} from "./types";

const CAD = (minor: number): Money => ({ minor, currency: "CAD" });


function iso(base: Date, minutes: number): string {
	return new Date(base.getTime() + minutes * 60_000).toISOString();
}

/** Today at a given wall-clock hour in Toronto, as UTC (good enough for fictional data). */
function torontoToday(now: Date, hour: number, minute = 0): string {
	const ymd = new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Toronto",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
	// Toronto is UTC-5 in winter and UTC-4 in summer; find the offset for that day.
	const probe = new Date(`${ymd}T12:00:00Z`);
	const hourThere = Number(
		new Intl.DateTimeFormat("en-US", {
			timeZone: "America/Toronto",
			hour: "numeric",
			hourCycle: "h23",
		}).format(probe),
	);
	const offset = 12 - hourThere;
	const d = new Date(`${ymd}T00:00:00Z`);
	d.setUTCHours(hour + offset, minute, 0, 0);
	return d.toISOString();
}

type MockState = {
	threads: Thread[];
	approvals: Approval[];
	automations: Automation[];
	tasks: Map<string, { task: AskTask; polls: number; script: AskStep[]; reply: string; stopped: boolean }>;
	seq: number;
};

export type MockOptions = { now?: () => Date; delayMs?: number; startPaired?: boolean };

export class MockGandalf implements GandalfApi {
	private readonly now: () => Date;
	private readonly delayMs: number;
	private readonly state: MockState;

	constructor(opts: MockOptions = {}) {
		this.now = opts.now ?? (() => new Date());
		this.delayMs = opts.delayMs ?? 250;
		this.state = seed(this.now());
	}

	private async wait<T>(value: T): Promise<T> {
		if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
		return structuredCloneSafe(value);
	}

	async healthz() {
		return this.wait({ ok: true, version: 1 });
	}

	async pair(code: string, _deviceName: string) {
		if (!/^[A-Z0-9]{8}$/.test(code)) {
			throw new ApiError("server", "bad_code", "That code isn't right or has run out. Make a new one on the computer.", 400);
		}
		return this.wait({ device_id: "dev_mock_01", token: "mock-token-not-secret" });
	}

	async me(): Promise<Me> {
		return this.wait({
			device_id: "dev_mock_01",
			device_name: "Sam's iPhone",
			business: { name: "Cedar & Stone Renovations", timezone: "America/Toronto", phone: "+1 416 555 0142" },
			simulation: true,
			drivers: [
				{ name: "Phone calls", state: "simulated" },
				{ name: "Text messages", state: "simulated" },
				{ name: "WhatsApp", state: "off" },
				{ name: "Email", state: "simulated" },
				{ name: "Calendar", state: "on" },
				{ name: "Payments", state: "off" },
			],
		});
	}

	async today(): Promise<Today> {
		const now = this.now();
		const approvals = this.state.approvals.length;
		const hour = Number(
			new Intl.DateTimeFormat("en-US", { timeZone: "America/Toronto", hour: "numeric", hourCycle: "h23" }).format(now),
		);
		const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
		const t: Today = {
			greeting,
			brief:
				"Quiet night: 2 calls after hours, both handled. You have 3 visits today, starting with the Okafor kitchen at 9 a.m. " +
				`Waiting for your OK: ${approvals}. The Lindqvist invoice is 12 days late.`,
			needs_you: [
				...(approvals > 0
					? [
							{
								id: "ny1",
								kind: "approval" as const,
								title: `${approvals} waiting for your OK`,
								detail: "A deposit invoice, a reply to a customer and a supplier order.",
								at: iso(now, -40),
								link: { tab: "approve" as const },
							},
						]
					: []),
				{
					id: "ny2",
					kind: "callback",
					title: "Call back Priya Raman",
					detail: "Water stain spreading on the ceiling. She asked for a call before noon.",
					at: iso(now, -95),
					link: { tab: "inbox", id: "c_raman" },
				},
				{
					id: "ny3",
					kind: "invoice",
					title: "Lindqvist invoice is 12 days late",
					detail: "INV-1043, $3,180.00 still owed.",
					at: iso(now, -600),
					link: { tab: "money" },
				},
				{
					id: "ny4",
					kind: "lead",
					title: "New lead: basement finishing",
					detail: "Marco Bellini wants a quote for a 600 sq ft basement.",
					at: iso(now, -180),
					link: { tab: "inbox", id: "c_bellini" },
				},
			],
			appointments: [
				{ id: "a1", contact: "Ada Okafor", what: "Kitchen cabinets: final fit", starts_at: torontoToday(now, 9), address: "48 Larch Street" },
				{ id: "a2", contact: "Priya Raman", what: "Leak inspection", starts_at: torontoToday(now, 13, 30), address: "112 Ferncliff Road" },
				{ id: "a3", contact: "Marco Bellini", what: "Basement estimate visit", starts_at: torontoToday(now, 16), address: null },
			],
			counts: { calls_today: 6, new_leads: 2, approvals, unpaid_invoices: 4 },
		};
		return this.wait(t);
	}

	async inbox(): Promise<{ threads: ThreadSummary[] }> {
		const threads = this.state.threads.map((t): ThreadSummary => {
			const said = t.items.filter((i) => i.direction !== "note");
			const last = said[said.length - 1];
			return {
				contact_id: t.contact.id,
				name: t.contact.name,
				phone: t.contact.phone,
				last_channel: last?.channel ?? "call",
				last_text: last?.text ?? "",
				last_at: last?.at ?? this.now().toISOString(),
				unread: t.contact.id === "c_raman" || t.contact.id === "c_bellini",
				needs_reply: t.contact.id === "c_raman" || t.contact.id === "c_bellini",
			};
		});
		threads.sort((a, b) => b.last_at.localeCompare(a.last_at));
		return this.wait({ threads });
	}

	async thread(contactId: string): Promise<Thread> {
		const t = this.state.threads.find((x) => x.contact.id === contactId);
		if (!t) throw new ApiError("server", "not_found", "That conversation isn't on the computer any more.", 404);
		return this.wait(t);
	}

	async approvals() {
		// Like the server: the digest is of the exact payload bytes.
		for (const a of this.state.approvals) {
			if (!a.payload_sha256) a.payload_sha256 = await sha256Hex(a.payload);
		}
		return this.wait({ approvals: this.state.approvals });
	}

	async answerApproval(id: string, answer: ApprovalAnswer, shownSha256: string) {
		const a = this.state.approvals.find((x) => x.id === id);
		if (a && !a.payload_sha256) a.payload_sha256 = await sha256Hex(a.payload);
		if (!a) return this.wait({ outcome: "expired" as const });
		if (a.payload_sha256 !== shownSha256) return this.wait({ outcome: "changed" as const });
		this.state.approvals = this.state.approvals.filter((x) => x.id !== id);
		return this.wait({ outcome: answer === "approve" ? ("approved" as const) : ("declined" as const) });
	}

	async ask(text: string, conversationId?: string) {
		const id = `task_${++this.state.seq}`;
		const conv = conversationId ?? `conv_${this.state.seq}`;
		const { script, reply } = answerFor(text, this.now());
		this.state.tasks.set(id, {
			task: { task_id: id, conversation_id: conv, state: "running", reply: null, steps: [] },
			polls: 0,
			script,
			reply,
			stopped: false,
		});
		return this.wait({ task_id: id, conversation_id: conv });
	}

	async askTask(taskId: string): Promise<AskTask> {
		const entry = this.state.tasks.get(taskId);
		if (!entry) throw new ApiError("server", "not_found", "That question isn't on the computer any more.", 404);
		if (!entry.stopped && entry.task.state === "running") {
			entry.polls += 1;
			const shown = Math.min(entry.polls, entry.script.length);
			entry.task.steps = entry.script.slice(0, shown);
			if (entry.polls > entry.script.length) {
				entry.task.state = "done";
				entry.task.reply = entry.reply;
			}
		}
		return this.wait(entry.task);
	}

	async stopAsk(taskId: string) {
		const entry = this.state.tasks.get(taskId);
		if (!entry || entry.task.state !== "running") return this.wait({ stopped: false });
		entry.stopped = true;
		entry.task.state = "stopped";
		return this.wait({ stopped: true });
	}

	async jobs() {
		return this.wait({ jobs: JOBS(this.now()).map(({ address: _a, notes: _n, estimates: _e, invoices: _i, photos: _p, ...s }) => s) });
	}

	async job(id: string): Promise<Job> {
		const j = JOBS(this.now()).find((x) => x.id === id);
		if (!j) throw new ApiError("server", "not_found", "That job isn't on the computer any more.", 404);
		return this.wait(j);
	}

	async money(): Promise<MoneyView> {
		const now = this.now();
		return this.wait({
			owed_to_you: CAD(1_486_250),
			overdue: CAD(498_000),
			paid_this_month: CAD(2_214_075),
			invoices: [
				{ id: "i1043", number: "INV-1043", contact: "Erik Lindqvist", balance: CAD(318_000), due_at: iso(now, -12 * 1440), overdue: true },
				{ id: "i1047", number: "INV-1047", contact: "Hannah Cho", balance: CAD(180_000), due_at: iso(now, -3 * 1440), overdue: true },
				{ id: "i1051", number: "INV-1051", contact: "Ada Okafor", balance: CAD(650_000), due_at: iso(now, 6 * 1440), overdue: false },
				{ id: "i1052", number: "INV-1052", contact: "Priya Raman", balance: CAD(48_250), due_at: iso(now, 14 * 1440), overdue: false },
				{ id: "i1053", number: "INV-1053", contact: null, balance: CAD(290_000), due_at: null, overdue: false },
			],
		});
	}

	async stock(): Promise<{ items: StockItem[] }> {
		return this.wait({
			items: [
				{ id: "s1", title: "Shaker cabinet set, white, 10 pieces (ex-showroom)", state: "Listed", asking: CAD(240_000), offers: 2 },
				{ id: "s2", title: "Quartz offcut, 1.2 m, grey veined", state: "On hold for a buyer", asking: CAD(32_500), offers: 1 },
				{ id: "s3", title: "Cordless mitre saw, 254 mm, lightly used", state: "Listed", asking: CAD(41_000), offers: 0 },
				{ id: "s4", title: "Engineered oak flooring, 14 boxes", state: "Draft listing", asking: null, offers: 0 },
				{ id: "s5", title: "Vanity with vessel sink, 900 mm", state: "Sold", asking: CAD(55_000), offers: 0 },
			],
		});
	}

	async automations() {
		return this.wait({ automations: this.state.automations });
	}

	async switchAutomation(num: number, on: boolean) {
		const a = this.state.automations.find((x) => x.number === num);
		if (!a) throw new ApiError("server", "not_found", "That automation isn't on the computer.", 404);
		a.on = on;
		return this.wait(a);
	}

	async events(after: number): Promise<{ events: GandalfEvent[]; last_id: number }> {
		return this.wait({ events: [], last_id: Math.max(after, 0) });
	}

	async stopEverything() {
		for (const entry of this.state.tasks.values()) {
			if (entry.task.state === "running") {
				entry.stopped = true;
				entry.task.state = "stopped";
			}
		}
		return this.wait({ stopped: true as const });
	}
}

function structuredCloneSafe<T>(v: T): T {
	return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function answerFor(text: string, now: Date): { script: AskStep[]; reply: string } {
	const q = text.toLowerCase();
	const at = (s: number) => iso(now, s / 60);
	if (q.includes("owe") || q.includes("money") || q.includes("invoice") || q.includes("paid")) {
		return {
			script: [
				{ kind: "read", text: "Reading unpaid invoices", at: at(1) },
				{ kind: "think", text: "Sorting them by how late they are", at: at(2) },
			],
			reply:
				"You're owed $14,862.50 in total. Two are late: Erik Lindqvist owes $3,180.00 (12 days late) and Hannah Cho owes $1,800.00 (3 days late). Want me to draft a friendly reminder to each? Nothing goes out without your OK.",
		};
	}
	if (q.includes("tomorrow") || q.includes("schedule") || q.includes("calendar")) {
		return {
			script: [{ kind: "read", text: "Checking the calendar", at: at(1) }],
			reply: "Tomorrow you have two visits: the Cho bathroom at 8:30 and a deck quote for the Nguyens at 14:00. The afternoon after 4 is free.",
		};
	}
	return {
		script: [
			{ kind: "read", text: "Looking through your records", at: at(1) },
			{ kind: "think", text: "Putting an answer together", at: at(2) },
		],
		reply:
			"Here's what I found: 3 visits today, 2 new leads this week and 3 things waiting for your OK. This is the practice computer, so I can only show made-up examples.",
	};
}

function JOBS(now: Date): Job[] {
	const day = (d: number) => iso(now, d * 1440);
	return [
		{
			id: "j_okafor",
			title: "Kitchen renovation",
			contact: "Ada Okafor",
			stage: "In progress",
			next_date: day(0),
			value: CAD(2_450_000),
			address: "48 Larch Street",
			notes: ["Cabinets delivered Tuesday.", "Customer wants soft-close hinges on all doors."],
			estimates: [{ id: "e1", number: "EST-2031", total: CAD(2_450_000), state: "Accepted" }],
			invoices: [
				{ id: "i1049", number: "INV-1049", total: CAD(735_000), balance: CAD(0), state: "Paid", due_at: day(-20) },
				{ id: "i1051", number: "INV-1051", total: CAD(650_000), balance: CAD(650_000), state: "Issued", due_at: day(6) },
			],
			photos: [
				{ id: "p1", caption: "Old cabinets removed", at: day(-14) },
				{ id: "p2", caption: "Plumbing rough-in", at: day(-9) },
				{ id: "p3", caption: null, at: day(-2) },
			],
		},
		{
			id: "j_raman",
			title: "Ceiling leak repair",
			contact: "Priya Raman",
			stage: "Booked",
			next_date: day(0),
			value: null,
			address: "112 Ferncliff Road",
			notes: ["Stain spreading under the upstairs bathroom."],
			estimates: [],
			invoices: [],
			photos: [],
		},
		{
			id: "j_cho",
			title: "Main bathroom remodel",
			contact: "Hannah Cho",
			stage: "Waiting on materials",
			next_date: day(1),
			value: CAD(1_820_000),
			address: "9 Birchmount Crescent",
			notes: ["Tile backordered until next week."],
			estimates: [{ id: "e2", number: "EST-2027", total: CAD(1_820_000), state: "Accepted" }],
			invoices: [{ id: "i1047", number: "INV-1047", total: CAD(546_000), balance: CAD(180_000), state: "Part paid", due_at: day(-3) }],
			photos: [{ id: "p4", caption: "Demolition done", at: day(-6) }],
		},
		{
			id: "j_bellini",
			title: "Basement finishing (quote)",
			contact: "Marco Bellini",
			stage: "Estimate visit",
			next_date: day(0),
			value: null,
			address: null,
			notes: [],
			estimates: [{ id: "e3", number: "EST-2035", total: CAD(3_400_000), state: "Draft" }],
			invoices: [],
			photos: [],
		},
		{
			id: "j_lindqvist",
			title: "Deck rebuild",
			contact: "Erik Lindqvist",
			stage: "Done",
			next_date: null,
			value: CAD(1_060_000),
			address: "27 Quarry Lane",
			notes: ["Final walkthrough signed off."],
			estimates: [{ id: "e4", number: "EST-2019", total: CAD(1_060_000), state: "Accepted" }],
			invoices: [{ id: "i1043", number: "INV-1043", total: CAD(1_060_000), balance: CAD(318_000), state: "Overdue", due_at: day(-12) }],
			photos: [],
		},
	];
}

function seed(now: Date): MockState {
	const ago = (m: number) => iso(now, -m);
	const threads: Thread[] = [
		{
			contact: { id: "c_raman", name: "Priya Raman", phone: "+1 416 555 0187", email: "priya.r@example.com", address: "112 Ferncliff Road" },
			items: [
				{ id: "t1", channel: "call", direction: "in", text: "Call, 3 min. Water stain on the ceiling under the upstairs bathroom, getting bigger. Asked for a call before noon.", at: ago(100) },
				{ id: "t2", channel: "sms", direction: "out", text: "Hi Priya, it's Cedar & Stone. We got your call and someone will ring you this morning.", at: ago(98), state: "simulated" },
				{ id: "t3", channel: "sms", direction: "in", text: "Thanks. It's dripping a bit now, should I turn the water off?", at: ago(60) },
				{ id: "t4", channel: "sms", direction: "out", text: "Yes, please turn off the shut-off valve under the bathroom sink. We'll be there at 1:30 today.", at: ago(5), state: "awaiting_approval" },
			],
			open_jobs: [{ id: "j_raman", title: "Ceiling leak repair", contact: "Priya Raman", stage: "Booked", next_date: ago(-200), value: null }],
		},
		{
			contact: { id: "c_bellini", name: "Marco Bellini", phone: "+1 647 555 0123", email: null, address: null },
			items: [
				{ id: "t5", channel: "web_chat", direction: "in", text: "Hi, looking for a quote to finish my basement, about 600 sq ft. Is that something you do?", at: ago(185) },
				{ id: "t6", channel: "web_chat", direction: "out", text: "Yes, we finish basements. I've booked an estimate visit for today at 4 pm.", at: ago(183), state: "simulated" },
				{ id: "t7", channel: "web_chat", direction: "note", text: "Lead from the website. No address yet.", at: ago(182) },
			],
			open_jobs: [{ id: "j_bellini", title: "Basement finishing (quote)", contact: "Marco Bellini", stage: "Estimate visit", next_date: ago(-120), value: null }],
		},
		{
			contact: { id: "c_okafor", name: "Ada Okafor", phone: "+1 416 555 0164", email: "ada.okafor@example.com", address: "48 Larch Street" },
			items: [
				{ id: "t8", channel: "email", direction: "in", text: "Could we switch the hinges to soft-close? Happy to pay the difference.", at: ago(1500) },
				{ id: "t9", channel: "email", direction: "out", text: "Of course. A change order for the hinges is attached for your OK.", at: ago(1440), state: "sent" },
				{ id: "t10", channel: "whatsapp", direction: "in", text: "See you tomorrow at 9!", at: ago(720) },
			],
			open_jobs: [{ id: "j_okafor", title: "Kitchen renovation", contact: "Ada Okafor", stage: "In progress", next_date: ago(-60), value: CAD(2_450_000) }],
		},
		{
			contact: { id: "c_unknown", name: null, phone: "+1 905 555 0199", email: null, address: null },
			items: [
				{ id: "t11", channel: "call", direction: "in", text: "Missed call, no message.", at: ago(2900) },
				{ id: "t12", channel: "sms", direction: "out", text: "Sorry we missed you. Reply here or call back any time.", at: ago(2899), state: "failed" },
			],
			open_jobs: [],
		},
	];
	const approvals: Approval[] = [
		{
			id: "ap1",
			kind: "invoice",
			title: "Send deposit invoice to Marco Bellini",
			summary: "Deposit of 30% on the basement estimate.",
			payload:
				"To: Marco Bellini <text +1 647 555 0123>\nInvoice INV-1054 (deposit)\nBasement finishing, 30% deposit: $10,200.00\nHST 13%: $1,326.00\nTotal due: $11,526.00\nDue: on receipt",
			payload_sha256: "",
			expires_at: iso(now, 22 * 60),
			money: CAD(1_152_600),
			needs_face_id: true,
		},
		{
			id: "ap2",
			kind: "message",
			title: "Text Priya Raman",
			summary: "Reply about turning off the water and the 1:30 visit.",
			payload:
				"To: Priya Raman <text +1 416 555 0187>\nYes, please turn off the shut-off valve under the bathroom sink. We'll be there at 1:30 today.",
			payload_sha256: "",
			expires_at: iso(now, 3 * 60),
			needs_face_id: true,
		},
		{
			id: "ap3",
			kind: "purchase_request",
			title: "Order tile from Northway Supply",
			summary: "Replacement for the backordered tile on the Cho bathroom.",
			payload:
				"To: Northway Supply <orders@example.com>\nPlease quote and hold:\n- 12 boxes porcelain tile 300x600, matte white\n- 2 bags grout, light grey\nJob: Cho bathroom, 9 Birchmount Crescent",
			payload_sha256: "",
			expires_at: iso(now, 48 * 60),
			needs_face_id: false,
		},
	];
	const A = (number: number, name: string, plain: string, group: string, on: boolean, runnable = true, last?: number): Automation => ({
		number,
		name,
		plain,
		group,
		on,
		runnable,
		last_run_at: last === undefined ? null : ago(last),
	});
	const automations: Automation[] = [
		A(1, "Missed-call text-back", "Texts anyone whose call you missed, so they don't ring the next contractor.", "Calls and leads", true, true, 2899),
		A(4, "New lead follow-up", "Follows up with new leads who haven't booked yet.", "Calls and leads", true, true, 600),
		A(16, "First reply to every inquiry", "Answers every new text, email or web chat within a minute.", "Calls and leads", false),
		A(6, "After-hours answering", "The receptionist takes calls after hours and books visits.", "Calls and leads", true, false),
		A(2, "Appointment reminders", "Reminds customers the day before a visit.", "Visits", true, true, 1200),
		A(24, "No-show rebooking", "Offers a new time when someone misses a visit.", "Visits", false),
		A(8, "Estimate follow-up", "Checks in on estimates at day 2, 5 and 10.", "Estimates and jobs", false),
		A(18, "Job status updates", "Tells customers when their job moves to the next step.", "Estimates and jobs", false),
		A(3, "Review request", "Asks for a review after a finished job.", "After the job", false),
		A(22, "Post-job check-in", "Checks in a few weeks after the job, and yearly for maintenance.", "After the job", false),
		A(0, "Invoice reminders", "Drafts a polite reminder when an invoice is due. You OK each one.", "Money", true, true, 1440),
		A(12, "Product hold follow-up", "Reminds buyers before a hold on an item runs out.", "Resale", false),
		A(5, "Past customer reactivation", "A note to past customers. You approve who gets it.", "Campaigns", false),
	];
	return { threads, approvals, automations, tasks: new Map(), seq: 0 };
}
