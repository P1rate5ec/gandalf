// A pretend computer, so the app runs with no computer at all (EXPO_PUBLIC_GANDALF_MOCK=1).
// Everything here is fictional: the business, the people, the numbers and the addresses.
// It answers like the real API as built (same shapes, same refusals, same rules): simulation is
// on, nothing is "sent", every yes is checked against what the phone saw.

import { amountText, containsCardNumber, minorDigits, redactCards } from "../lib/format";
import { sha256Hex } from "../lib/sha";
import type { AskConversation, AskConversationPage, AskConversationView } from "./chats";
import { ApiError, MAX_CAPTION, MAX_PHOTO_BYTES } from "./client";
import { JOB_NOTE_MAX, type JobNote, type JobNoteAdded, type NoteSource, REPLAY_KEY, type Replay } from "./field";
import type { TextBackSending } from "./livecalls";
import { MockConnections } from "./mockConnections";
import { MockJobsched } from "./mockJobsched";
import { MockLiveCalls } from "./mockLiveCalls";
import { MockOnboard } from "./mockOnboard";
import { MOCK_PHOTOS } from "./mockPhotos";
import { MockQuotes } from "./mockQuotes";
import { MockReviews } from "./mockReviews";
import { MockRoutines } from "./mockRoutines";
import { MockStyle } from "./mockStyle";
import type { WebsiteFact } from "./onboard";
import type { AudioSourceSpec, AudioUpload, Heard, PushStatus, VoiceStatus } from "./pushvoice";
import type { BuilderLine, NewQuote, QuoteRevision } from "./quotes";
import type { ReportPeriod } from "./reviews";
import type { RoutineProposal } from "./routines";
import type { StyleOverrides } from "./style";
import type {
	Approval,
	ApprovalAnswer,
	AskStep,
	AskTask,
	AssistantQuestion,
	Automation,
	Call,
	CallSpam,
	ContactDetail,
	DocChannel,
	Estimate,
	EstimateStep,
	GandalfApi,
	GandalfEvent,
	Health,
	Invoice,
	Job,
	JobPhotoStage,
	Lead,
	LoadedPhoto,
	Me,
	Money,
	MoneyView,
	NeedsYou,
	OwnerAlert,
	PayLink,
	PayLinkChannel,
	PaymentMethod,
	PhotoOwner,
	PhotoUpload,
	SeenEstimate,
	SeenInvoice,
	SeenRequest,
	SeenTask,
	SpamActionResult,
	StockDetail,
	StockItem,
	StockRequest,
	StockRequestStatus,
	Task,
	Thread,
	ThreadItem,
	ThreadSummary,
	Today,
	UnansweredQuestion,
	Visit,
	WrittenChannel,
} from "./types";
import type { CapUse, Usage } from "./usage";

/** What an invoice shows before any pay link (the practice computer has a provider: "Send pay link" works). */
const NO_PAY_LINK: PayLink = { state: "none", available: true, amount: null, created_at: null, expires_at: null, settled_at: null, seen: true };

const CAD = (minor: number): Money => ({ minor, currency: "CAD" });

/** Fictional ids in the computer's uuid form. */
const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;

function iso(base: Date, minutes: number): string {
	return new Date(base.getTime() + minutes * 60_000).toISOString();
}

/** Today at a given wall-clock hour in Toronto, as UTC (good enough for fictional data). */
function torontoToday(now: Date, hour: number, minute = 0, dayOffset = 0): string {
	const ymd = new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Toronto",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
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
	d.setUTCDate(d.getUTCDate() + dayOffset);
	d.setUTCHours(hour + offset, minute, 0, 0);
	return d.toISOString();
}

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}

type MockMessage = {
	id: string;
	contact_id: string;
	channel: WrittenChannel;
	to: string;
	name: string | null;
	template: string;
	body: string;
	document?: { kind: string; number: number; version: number; total: Money };
};

type MockState = {
	threads: Thread[];
	messages: MockMessage[];
	others: Approval[];
	automations: Automation[];
	tasks: Map<string, { task: AskTask; polls: number; script: AskStep[]; reply: string; stopped: boolean; text: string; at: string; ended: string | null }>;
	ownerTasks: Task[];
	alerts: OwnerAlert[];
	questions: AssistantQuestion[];
	contacts: ContactDetail[];
	calls: Call[];
	estimates: Estimate[];
	invoices: Invoice[];
	stock: StockDetail[];
	stockAsking: Map<string, { offers: number }>;
	requests: StockRequest[];
	seq: number;
	lastEvent: number;
	jobPhotos: Map<string, Job["photos"]>;
};

/** Which practice picture each fictional photo id shows; a photo added in practice shows the tile. */
const PICTURE_OF: Record<string, string> = { p1: "room", p2: "tile", p3: "wood", p4: "stone", ph1: "wood", ph2: "room" };

export type MockOptions = { now?: () => Date; delayMs?: number; startPaired?: boolean };

/** The words a yes covers, made the way the computer makes them (src/owner/phone_api/approvals.ts). */
function messagePayload(m: MockMessage): string {
	const who = m.name === null ? m.to : `${m.name} (${m.to})`;
	const doc = m.document;
	return [
		`Send by ${m.channel} to ${who}`,
		`Template: ${m.template}`,
		...(doc ? [`With ${doc.kind} ${doc.number}, version ${doc.version}, total ${doc.total.currency} ${amountText(doc.total)}`] : []),
		"",
		m.body,
	].join("\n");
}

export class MockGandalf implements GandalfApi {
	private readonly now: () => Date;
	private readonly delayMs: number;
	private readonly state: MockState;
	private readonly writing: MockStyle;
	private readonly desk: MockRoutines;
	private readonly quotes: MockQuotes;
	private readonly links: MockConnections;
	private readonly onboard: MockOnboard;
	private readonly liveDesk: MockLiveCalls;
	private readonly reviewDesk: MockReviews;
	private readonly jobWork: MockJobsched;

	constructor(opts: MockOptions = {}) {
		this.now = opts.now ?? (() => new Date());
		this.delayMs = opts.delayMs ?? 250;
		this.state = seed(this.now());
		this.links = new MockConnections(this.now);
		this.reviewDesk = new MockReviews(this.now, this.links);
		// Practice job types (fictional): the two remodels share one, so a saved checklist can be tried.
		const TYPES: Record<string, string> = { j_okafor: "remodel", j_cho: "remodel" };
		this.jobWork = new MockJobsched(this.now, (id) => (JOBS(this.now()).some((j) => j.id === id) ? (TYPES[id] ?? null) : undefined));
		this.writing = new MockStyle(this.now);
		this.desk = new MockRoutines(this.now);
		this.onboard = new MockOnboard(this.now);
		this.liveDesk = new MockLiveCalls(this.now);
		this.quotes = new MockQuotes(
			this.now,
			this.state.estimates,
			(id) => {
				const c = this.state.contacts.find((x) => x.id === id);
				return c === undefined ? undefined : c.name;
			},
			() => this.event(),
		);
	}

	// onboard (D-164): src/api/mockOnboard.ts
	async setup() {
		return this.wait(this.onboard.setup());
	}
	async websiteImport() {
		return this.wait(this.onboard.view());
	}
	async importWebsite(address: string) {
		await this.wait(null);
		return this.onboard.read(address);
	}
	async acceptFact(fact: WebsiteFact) {
		await this.wait(null);
		return this.onboard.accept(fact);
	}
	async rejectFact(id: string) {
		await this.wait(null);
		return this.onboard.reject(id);
	}
	async practiceQuestions() {
		return this.wait(this.onboard.questions());
	}
	async practiceCall(name: string) {
		await this.wait(null);
		return this.onboard.call(name);
	}

	// livecalls (D-165)
	async live() {
		return this.wait(this.liveDesk.live());
	}
	async liveCall(id: string, after?: number) {
		return this.wait(this.liveDesk.one(id, after));
	}
	async liveCallback(id: string) {
		return this.wait(this.liveDesk.callback(id));
	}
	async liveSay(id: string, text: string) {
		return this.wait(this.liveDesk.say(id, text));
	}
	async liveTakeOver(id: string) {
		return this.wait(this.liveDesk.hold(id, "take_over"));
	}
	async liveHandBack(id: string) {
		return this.wait(this.liveDesk.hold(id, "hand_back"));
	}
	async textBack() {
		return this.wait(this.liveDesk.textBack(0));
	}
	async setTextBack(change: { on?: boolean; sending?: TextBackSending }) {
		this.liveDesk.setTextBack(change);
		return this.textBack();
	}
	async saveTextBackWords(body: string) {
		this.liveDesk.saveWords(body);
		return this.textBack();
	}
	/** As the computer: only in reply to a text they sent; the draft waits in Approve. */
	async replyInThread(contactId: string, body: string) {
		const th = this.state.threads.find((x) => x.contact.id === contactId);
		const c = this.state.contacts.find((x) => x.id === contactId);
		if (!th && !c) refuse(404, "not_found", "There is no such contact.");
		const lastIn = [...(th?.items ?? [])].reverse().find((it) => it.direction === "in" && it.channel === "sms");
		if (!lastIn) refuse(409, "nothing_to_reply_to", "They haven't texted. Use Write a message instead.");
		const drafted = await this.draftMessage(contactId, "sms", body.trim());
		const m = this.state.messages.find((x) => `message:${x.id}` === drafted.approval_id);
		return { ...drafted, body: m?.body ?? body.trim(), in_reply_to: lastIn.id };
	}

	// quotes (D-166)
	async quotePriceBook(q: string) {
		return this.wait(this.quotes.priceBook(q));
	}
	async quoteSubjects(contactId: string) {
		return this.wait(this.quotes.subjects(contactId));
	}
	async priceQuote(lines: BuilderLine[]) {
		return this.wait(this.quotes.price(lines));
	}
	async createQuote(q: NewQuote) {
		return this.wait(this.quotes.create(q));
	}
	async reviseQuote(id: string, r: QuoteRevision) {
		return this.wait(this.quotes.revise(id, r));
	}
	async quoteForEdit(id: string) {
		return this.wait(this.quotes.forEdit(id));
	}
	async quotePreview(id: string) {
		return this.wait(this.quotes.preview(id));
	}
	async quoteTemplates() {
		return this.wait(this.quotes.listTemplates());
	}
	async quoteTemplate(id: string) {
		return this.wait(this.quotes.template(id));
	}
	async saveQuoteTemplate(estimateId: string, name: string) {
		return this.wait(this.quotes.saveTemplate(estimateId, name));
	}
	async archiveQuoteTemplate(id: string) {
		return this.wait(this.quotes.archiveTemplate(id));
	}
	async draftQuote(words: string) {
		return this.wait(this.quotes.draft(words));
	}
	async quoteAnswers(which: { unseen: true } | { estimate_id: string }) {
		return this.wait(this.quotes.listAnswers(which));
	}
	async markQuoteAnswersSeen(ids: string[]) {
		return this.wait(this.quotes.markSeen(ids));
	}

	// recurring (D-156)
	async routines() {
		return this.wait(this.desk.all());
	}
	async routine(id: string) {
		return this.wait(this.desk.one(id));
	}
	async proposeRoutine(words: string) {
		return this.wait(await this.desk.propose(words));
	}
	async saveRoutine(p: RoutineProposal) {
		return this.wait(await this.desk.save(p));
	}
	async pauseRoutine(id: string) {
		return this.wait(this.desk.pause(id));
	}
	async resumeRoutine(id: string) {
		return this.wait(this.desk.resume(id));
	}
	async runRoutine(id: string) {
		return this.wait(this.desk.run(id));
	}
	async deleteRoutine(id: string) {
		return this.wait(this.desk.remove(id));
	}

	// --- field (D-168): job notes, and replay keys on the safe actions, as the computer keeps them.
	private readonly replays = new Map<string, { what: string; answer: unknown }>();
	private readonly notes = new Map<string, JobNote[]>();

	/** Answers a safe action once per key: the same key and words get the first answer back. */
	private async replayed<T>(opts: Replay | undefined, what: string, work: () => Promise<T>): Promise<T> {
		const key = opts?.key;
		if (key === undefined) return work();
		if (!REPLAY_KEY.test(key)) refuse(400, "bad_request", "The Idempotency-Key must be 16 to 64 letters, digits, - or _.");
		const kept = this.replays.get(key);
		if (kept) {
			if (kept.what !== what) refuse(422, "key_reused", "This key was already used for something else. Nothing was done.");
			return this.wait(kept.answer as T);
		}
		const answer = await work();
		this.replays.set(key, { what, answer });
		return answer;
	}
	/** How many safe actions were done (tests: a replay does nothing again). */
	get replayKeys(): number {
		return this.replays.size;
	}

	closeTask(id: string, seen: SeenTask, opts?: Replay) {
		return this.replayed(opts, `close:${id}:${seen?.updated_at}`, () => this.closeTaskNow(id, seen));
	}
	ackAlert(id: string, opts?: Replay) {
		return this.replayed(opts, `ack:${id}`, () => this.ackAlertNow(id));
	}
	draftMessage(contactId: string, channel: WrittenChannel, body: string, opts?: Replay) {
		return this.replayed(opts, `draft:${contactId}:${channel}:${body}`, () => this.draftMessageNow(contactId, channel, body));
	}
	addJobPhoto(id: string, photo: PhotoUpload, stage: JobPhotoStage, caption: string, opts?: Replay) {
		return this.replayed(opts, `job_photo:${id}:${photo.name}:${photo.size}:${stage}:${caption}`, () => this.addJobPhotoNow(id, photo, stage, caption));
	}
	stockIntake(photo: PhotoUpload, words: string, opts?: Replay) {
		return this.replayed(opts, `intake:${photo.name}:${photo.size}:${words}`, () => this.stockIntakeNow(photo, words));
	}
	async jobNotes(jobId: string): Promise<{ notes: JobNote[] }> {
		return this.wait({ notes: [...(this.notes.get(jobId) ?? [])].reverse() });
	}
	addJobNote(jobId: string, text: string, source: NoteSource, opts?: Replay): Promise<JobNoteAdded> {
		return this.replayed(opts, `note:${jobId}:${source}:${text}`, async () => {
			if (!JOBS(this.now()).some((j) => j.id === jobId)) refuse(404, "not_found", "There is no such job.");
			const words = text.trim();
			if (words.length === 0 || words.length > JOB_NOTE_MAX) refuse(422, "bad_words", `A note is 1 to ${JOB_NOTE_MAX} characters.`);
			if (containsCardNumber(words)) refuse(422, "bad_words", "A card number or a control character is never kept. Change the words.");
			const note: JobNote = { id: U(1500 + ++this.state.seq), job_id: jobId, text: words, source, at: this.now().toISOString() };
			this.notes.set(jobId, [...(this.notes.get(jobId) ?? []), note]);
			this.event();
			return this.wait({ note_id: note.id, job_id: jobId, at: note.at });
		});
	}

	// jobsched (D-185, D-186): src/api/mockJobsched.ts. The four queueable changes take a replay key.
	async jobChecklist(jobId: string) {
		return this.wait(this.jobWork.checklist(jobId));
	}
	addChecklistItem(jobId: string, label: string, opts?: Replay) {
		return this.replayed(opts, `checklist:${jobId}:${label}`, async () => this.wait(this.jobWork.add(jobId, label)));
	}
	tickChecklistItem(jobId: string, itemId: string, done: boolean, at: string, opts?: Replay) {
		return this.replayed(opts, `tick:${jobId}:${itemId}:${done}:${at}`, async () => this.wait(this.jobWork.tick(jobId, itemId, done, at)));
	}
	async reorderChecklist(jobId: string, itemIds: string[]) {
		await this.wait(null);
		return this.jobWork.reorder(jobId, itemIds);
	}
	async removeChecklistItem(jobId: string, itemId: string) {
		await this.wait(null);
		return this.jobWork.remove(jobId, itemId);
	}
	async saveChecklistTemplate(jobId: string) {
		await this.wait(null);
		return this.jobWork.saveTemplate(jobId);
	}
	async applyChecklistTemplate(jobId: string) {
		await this.wait(null);
		return this.jobWork.applyTemplate(jobId);
	}
	async jobTime(jobId: string) {
		return this.wait(this.jobWork.time(jobId));
	}
	clockIn(jobId: string, at: string, opts?: Replay) {
		return this.replayed(opts, `clock_in:${jobId}:${at}`, async () => this.wait(this.jobWork.clockIn(jobId, at)));
	}
	clockOut(jobId: string, at: string, opts?: Replay) {
		return this.replayed(opts, `clock_out:${jobId}:${at}`, async () => this.wait(this.jobWork.clockOut(jobId, at)));
	}
	async editTimeEntry(jobId: string, entryId: string, startedAt: string, endedAt: string | null) {
		await this.wait(null);
		return this.jobWork.edit(jobId, entryId, startedAt, endedAt);
	}
	async removeTimeEntry(jobId: string, entryId: string) {
		await this.wait(null);
		return this.jobWork.removeEntry(jobId, entryId);
	}

	private async wait<T>(value: T): Promise<T> {
		if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
		return structuredCloneSafe(value);
	}

	private event() {
		this.state.lastEvent += 1;
	}

	// --- pushvoice (D-158): the practice computer keeps the token and sends nothing. ---------
	private push: PushStatus = { sending: "off", registered: false, urgent_only: false, platform: null, dropped: null };
	/** What the practice computer "hears": a real computer hears the recording itself. */
	heardWords = "What's on tomorrow?";

	async pushStatus(): Promise<PushStatus> {
		return this.wait(this.push);
	}
	async registerPush(token: string, platform: "ios" | "android", urgentOnly: boolean): Promise<PushStatus> {
		if (!/^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/.test(token))
			refuse(400, "bad_request", "Send the phone's Expo push token and its platform (ios or android).");
		this.push = { sending: "off", registered: true, urgent_only: urgentOnly, platform, dropped: null };
		return this.wait(this.push);
	}
	async pushSettings(urgentOnly: boolean): Promise<PushStatus> {
		if (!this.push.registered) refuse(409, "not_registered", "Alerts are not on for this phone. Turn them on first.");
		this.push = { ...this.push, urgent_only: urgentOnly };
		return this.wait(this.push);
	}
	async pushOff(): Promise<PushStatus> {
		this.push = { ...this.push, registered: false, dropped: this.push.registered ? "turned_off" : this.push.dropped };
		return this.wait(this.push);
	}
	async pushTest(): Promise<{ sent: true }> {
		return refuse(503, "push_off", "The computer is not sending alerts yet. See the app's guide to turn them on.");
	}
	async voiceStatus(): Promise<VoiceStatus> {
		return this.wait({ hear: true, speak: false, max_seconds: 60, max_bytes: 2_500_000, formats: ["audio/wav", "audio/mp4"] });
	}
	async hear(clip: AudioUpload): Promise<Heard> {
		if (clip.type !== "audio/wav" && clip.type !== "audio/mp4") refuse(415, "not_audio", "That recording could not be read. Try again.");
		return this.wait({ text: this.heardWords, seconds: 2.4 });
	}
	voiceReplySource(): AudioSourceSpec | null {
		return null;
	}

	async healthz(): Promise<Health> {
		return this.wait({ ok: true, version: 2, versions: [1, 2] });
	}

	async pair(code: string, deviceName: string) {
		if (deviceName.length > 60) refuse(400, "bad_request", "The phone's name is too long.");
		if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code)) {
			refuse(403, "pair_refused", "That code is wrong, used, expired or locked. Run pnpm phone:pair on the computer for a new one.");
		}
		return this.wait({ device_id: U(900), token: "mock-token-not-secret" });
	}

	async me(): Promise<Me> {
		return this.wait({
			device_id: U(900),
			device_name: "Sam's iPhone",
			business: { name: "Cedar & Stone Renovations", timezone: "America/Toronto", phone: null },
			simulation: true,
			drivers: [
				{ name: "Phone calls", state: "simulated" },
				{ name: "Text messages", state: "simulated" },
				{ name: "Email", state: "simulated" },
				{ name: "Calendar", state: "on" },
				{ name: "Payments", state: "off" },
			],
		});
	}

	private async approvalList(): Promise<Approval[]> {
		const fromMessages = await Promise.all(
			this.state.messages.map(async (m): Promise<Approval> => {
				const payload = messagePayload(m);
				return {
					id: `message:${m.id}`,
					kind: "message",
					title: "Send this message?",
					summary: `${m.channel} to ${m.name ?? "someone without a name"}`,
					payload,
					payload_sha256: await sha256Hex(payload),
					expires_at: null,
					...(m.document ? { money: m.document.total } : {}),
					needs_face_id: true,
				};
			}),
		);
		for (const a of this.state.others) if (!a.payload_sha256) a.payload_sha256 = await sha256Hex(a.payload);
		return [...fromMessages, ...this.state.others, ...(await this.reviewDesk.approvals())];
	}

	async today(): Promise<Today> {
		const now = this.now();
		const approvals = await this.approvalList();
		const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Toronto", hour: "numeric", hourCycle: "h23" }).format(now));
		const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
		const open = this.state.ownerTasks.filter((t) => t.status === "open" || t.status === "in_progress");
		const alerts = this.state.alerts.filter((a) => a.acknowledged_at === null);
		const unanswered = this.unansweredList();
		// As built since 2026-12-13 (contract v1 as built 19): approvals, alerts, questions, tasks,
		// unanswered caller questions, overdue invoices; every link with an id.
		const needs: NeedsYou[] = [
			...approvals.map((a) => ({
				id: a.id,
				kind: "approval" as const,
				title: a.title,
				detail: a.summary,
				at: a.expires_at ?? now.toISOString(),
				link: { tab: "approve" as const, id: a.id },
			})),
			...alerts.map((a) => ({
				id: `alert:${a.id}`,
				kind: "alert" as const,
				title: "Urgent call",
				detail: "A caller said it can't wait. Tap to see the call and mark it seen.",
				at: a.at,
				link: { tab: "alerts" as const, id: a.id },
			})),
			...this.state.questions.map((q) => ({
				id: `question:${q.id}`,
				kind: "question" as const,
				title: "Your assistant asks",
				detail: q.question,
				at: now.toISOString(),
				link: { tab: "ask" as const, id: q.id },
			})),
			...open.map((t) => ({
				id: `task:${t.id}`,
				kind: t.kind === "callback" || t.kind === "urgent" ? ("callback" as const) : ("task" as const),
				title: t.title,
				detail: t.body ?? "",
				at: t.created_at,
				link: { tab: "tasks" as const, id: t.id },
			})),
			...unanswered.map((q) => ({
				id: `unanswered:${q.id}`,
				kind: "unanswered" as const,
				title: q.label,
				detail: `${q.label} (asked ${q.count} ${q.count === 1 ? "time" : "times"})`,
				at: q.last_at,
				link: { tab: "unanswered" as const, id: q.id },
			})),
			...this.state.invoices
				.filter((i) => i.overdue && i.balance.minor > 0)
				.map((i) => ({
					id: `invoice:${i.id}`,
					kind: "invoice" as const,
					title: `Invoice ${i.number} is overdue`,
					detail: i.contact ?? "",
					at: i.due_at ?? now.toISOString(),
					link: { tab: "money" as const, id: i.id },
				})),
		];
		const t: Today = {
			greeting,
			brief:
				"Quiet night: 2 calls after hours, both handled. You have 3 visits today, starting with the Okafor kitchen at 9 a.m. " +
				`Waiting for your OK: ${approvals.length}. The Lindqvist invoice is 12 days late.`,
			needs_you: needs,
			appointments: [
				{ id: U(301), contact: "Ada Okafor", what: "Kitchen cabinets: final fit", starts_at: torontoToday(now, 9), address: "48 Larch Street" },
				{ id: U(302), contact: "Priya Raman", what: "Leak inspection", starts_at: torontoToday(now, 13, 30), address: "112 Ferncliff Road" },
				{ id: U(303), contact: "Marco Bellini", what: "Basement estimate visit", starts_at: torontoToday(now, 16), address: null },
			],
			counts: {
				calls_today: 6,
				new_leads: 2,
				approvals: approvals.length,
				unpaid_invoices: this.state.invoices.filter((i) => i.balance.minor > 0 && i.state !== "void" && i.state !== "draft").length,
				alerts: alerts.length,
				unanswered: unanswered.length,
			},
		};
		return this.wait(t);
	}

	async inbox(): Promise<{ threads: ThreadSummary[] }> {
		const threads = this.state.threads.map((t): ThreadSummary => {
			const said = t.items.filter((i) => i.direction !== "note");
			const last = said[said.length - 1];
			const needs = last?.direction === "in";
			return {
				contact_id: t.contact.id,
				name: t.contact.name,
				phone: t.contact.phone,
				last_channel: last?.channel ?? "call",
				last_text: last?.text ?? "",
				last_at: last?.at ?? this.now().toISOString(),
				// As built: no read marks; unread means the last word is the customer's.
				unread: needs,
				needs_reply: needs,
			};
		});
		threads.sort((a, b) => b.last_at.localeCompare(a.last_at));
		return this.wait({ threads });
	}

	async thread(contactId: string): Promise<Thread> {
		const t = this.state.threads.find((x) => x.contact.id === contactId);
		if (!t) refuse(404, "not_found", "There is no such contact.");
		return this.wait(t);
	}

	async approvals() {
		return this.wait({ approvals: await this.approvalList() });
	}

	async answerApproval(id: string, answer: ApprovalAnswer, shownSha256: string) {
		const list = await this.approvalList();
		const a = list.find((x) => x.id === id);
		if (!a) refuse(404, "not_found", "There is no such approval.");
		if (a.payload_sha256 !== shownSha256) return this.wait({ outcome: "changed" as const });
		if (a.expires_at !== null && a.expires_at <= this.now().toISOString()) return this.wait({ outcome: "expired" as const });
		if (a.kind === "review") {
			const outcome = this.reviewDesk.decide(id, answer);
			this.event();
			return this.wait({ outcome });
		}
		if (a.kind === "message") {
			const mid = id.slice("message:".length);
			this.state.messages = this.state.messages.filter((m) => m.id !== mid);
			for (const th of this.state.threads) for (const it of th.items) if (it.id === mid) it.state = answer === "approve" ? "simulated" : "failed";
		} else {
			this.state.others = this.state.others.filter((x) => x.id !== id);
		}
		this.event();
		return this.wait({ outcome: answer === "approve" ? ("approved" as const) : ("declined" as const) });
	}

	async ask(text: string, conversationId?: string) {
		const id = U(5000 + ++this.state.seq);
		const conv = conversationId ?? U(6000 + this.state.seq);
		const { script, reply } = answerFor(text, this.now());
		this.state.tasks.set(id, {
			task: { task_id: id, conversation_id: conv, state: "running", reply: null, steps: [] },
			polls: 0,
			script,
			reply,
			stopped: false,
			text: text.trim(),
			at: this.now().toISOString(),
			ended: null,
		});
		return this.wait({ task_id: id, conversation_id: conv });
	}

	/** The practice computer's chats, as the real one lists them (contract section "chats"). */
	async askConversations(opts?: { before?: string; limit?: number }): Promise<AskConversationPage> {
		const by = new Map<string, AskConversation>();
		for (const e of this.state.tasks.values()) {
			const id = e.task.conversation_id;
			if (!id) continue;
			const last = e.ended ?? e.at;
			const had = by.get(id);
			const one = redactCards(e.text).replace(/\s+/g, " ").trim();
			if (!had) by.set(id, { id, title: one.length > 80 ? `${one.slice(0, 79)}…` : one, last_at: last, turns: 1, state: e.task.state });
			// biome-ignore lint/complexity/useMathMinMax: ISO time strings, not numbers
			else by.set(id, { ...had, last_at: last > had.last_at ? last : had.last_at, turns: had.turns + 1, state: e.task.state });
		}
		const mark = (c: AskConversation) => `${c.last_at}_${c.id}`;
		const all = [...by.values()].sort((a, b) => (mark(a) < mark(b) ? 1 : -1)).filter((c) => !opts?.before || mark(c) < opts.before);
		const limit = Math.min(Math.max(1, opts?.limit ?? 20), 50);
		const page = all.slice(0, limit);
		return this.wait({ conversations: page, next_before: all.length > limit ? mark(page[page.length - 1]!) : null });
	}

	async askConversation(id: string): Promise<AskConversationView> {
		const turns = [...this.state.tasks.values()]
			.filter((e) => e.task.conversation_id === id)
			.map((e) => ({ task_id: e.task.task_id, text: redactCards(e.text), asked_at: e.at, state: e.task.state, reply: e.task.reply, finished_at: e.ended }));
		if (turns.length === 0) refuse(404, "not_found", "There is no such chat.");
		return this.wait({ conversation_id: id, turns, more: false });
	}

	async askTask(taskId: string): Promise<AskTask> {
		const entry = this.state.tasks.get(taskId);
		if (!entry) refuse(404, "not_found", "There is no such request.");
		if (!entry.stopped && entry.task.state === "running") {
			entry.polls += 1;
			const shown = Math.min(entry.polls, entry.script.length);
			entry.task.steps = entry.script.slice(0, shown);
			if (entry.polls > entry.script.length) {
				entry.task.state = "done";
				entry.task.reply = entry.reply;
				entry.ended = this.now().toISOString();
			}
		}
		return this.wait(entry.task);
	}

	async stopAsk(taskId: string) {
		const entry = this.state.tasks.get(taskId);
		if (entry?.task.state !== "running") return this.wait({ stopped: false });
		entry.stopped = true;
		entry.task.state = "stopped";
		entry.ended = this.now().toISOString();
		return this.wait({ stopped: true });
	}

	async jobs() {
		return this.wait({ jobs: JOBS(this.now()).map(({ address: _a, notes: _n, estimates: _e, invoices: _i, photos: _p, ...s }) => s) });
	}

	async job(id: string): Promise<Job> {
		const j = JOBS(this.now()).find((x) => x.id === id);
		if (!j) refuse(404, "not_found", "There is no such job.");
		j.photos = [...j.photos, ...(this.state.jobPhotos.get(id) ?? [])];
		return this.wait(j);
	}

	async money(): Promise<MoneyView> {
		const open = this.state.invoices.filter((i) => i.state !== "void" && i.state !== "draft" && i.balance.minor > 0);
		const sum = (xs: Invoice[]) => CAD(xs.reduce((n, i) => n + i.balance.minor, 0));
		return this.wait({
			owed_to_you: sum(open),
			overdue: sum(open.filter((i) => i.overdue)),
			paid_this_month: CAD(2_214_075),
			invoices: open.map((i) => ({ id: i.id, number: String(i.number), contact: i.contact, balance: i.balance, due_at: i.due_at, overdue: i.overdue })),
		});
	}

	async stock(): Promise<{ items: StockItem[] }> {
		return this.wait({
			items: this.state.stock.map((s) => ({
				id: s.id,
				title: s.title,
				state: s.state,
				asking: s.asking,
				offers: this.state.stockAsking.get(s.id)?.offers ?? 0,
			})),
		});
	}

	async automations() {
		return this.wait({ automations: this.state.automations });
	}

	async switchAutomation(num: number, on: boolean) {
		const a = this.state.automations.find((x) => x.number === num);
		if (!a) refuse(404, "not_found", "There is no such automation.");
		a.on = on;
		return this.wait(a);
	}

	async events(after?: number): Promise<{ events: GandalfEvent[]; last_id: number }> {
		if (after === undefined) return this.wait({ events: [], last_id: this.state.lastEvent });
		const fresh: GandalfEvent[] =
			after < this.state.lastEvent ? [{ id: this.state.lastEvent, kind: "changed", speak: "Something changed on the computer." }] : [];
		// As built: an `after` past the newest id (a replaced database) answers the newest: continue from there.
		return this.wait({ events: fresh, last_id: this.state.lastEvent });
	}

	async stopEverything() {
		let here = 0;
		for (const entry of this.state.tasks.values()) {
			if (entry.task.state === "running") {
				entry.stopped = true;
				entry.task.state = "stopped";
				here += 1;
			}
		}
		// The practice computer pretends one task runs in its other process (FL-160).
		return this.wait({ stopped: true, stopped_here: here, pending_elsewhere: 1 });
	}

	async unpairSelf() {
		return this.wait({ unpaired: true });
	}

	// --- v2 -------------------------------------------------------------------------------
	async calls(before?: string) {
		const list = this.state.calls
			.filter((c) => !before || c.started_at < before)
			.sort((a, b) => b.started_at.localeCompare(a.started_at))
			.map(({ note: _n, turns: _t, spam, ...c }) => ({ ...c, spam: spam?.reason ?? null }));
		return this.wait({ calls: list.slice(0, 50), next_before: list.length > 50 ? (list[49]?.started_at ?? null) : null });
	}

	async call(id: string): Promise<Call> {
		const c = this.state.calls.find((x) => x.id === id);
		if (!c) refuse(404, "not_found", "There is no such call.");
		return this.wait({ ...c, spam: this.spamOf(c) });
	}

	/** D-188: numbers blocked on the practice computer, and calls screened as spam. */
	private blocked = new Set<string>();
	private spamCalls = new Map<string, string>();
	private spamOf(c: Call): CallSpam {
		const reason = c.urgent ? null : (this.spamCalls.get(c.id) ?? null);
		const words: Record<string, string> = {
			blocked_number: "Spam: a number you blocked.",
			repeat_caller: "Spam: repeated empty calls from one number.",
			spam_phrase: "Spam: a sales or robocall script.",
		};
		return {
			reason,
			words: reason ? (words[reason] ?? null) : null,
			blocked: c.from !== null && this.blocked.has(c.from),
			can_block: c.from !== null && !c.urgent,
		};
	}
	private spamCall(id: string): Call {
		const c = this.state.calls.find((x) => x.id === id);
		if (!c) refuse(404, "not_found", "There is no such call.");
		return c;
	}
	async blockNumber(callId: string): Promise<SpamActionResult> {
		const c = this.spamCall(callId);
		if (c.from === null) refuse(422, "no_number", "This call came with no number, so there is nothing to block.");
		if (c.urgent) refuse(409, "urgent_call", "This call was urgent, so its number is not blocked from it.");
		const first = !this.blocked.has(c.from);
		this.blocked.add(c.from);
		if (first && c.ended_at !== null && !this.spamCalls.has(c.id)) this.spamCalls.set(c.id, "blocked_number");
		return this.wait({ blocked: true, first, spam: this.spamOf(c) });
	}
	async unblockNumber(callId: string): Promise<SpamActionResult> {
		const c = this.spamCall(callId);
		if (c.from === null) refuse(422, "no_number", "This call came with no number, so there is nothing to block.");
		const first = this.blocked.delete(c.from);
		if (first) for (const x of this.state.calls) if (x.from === c.from && this.spamCalls.get(x.id) === "blocked_number") this.spamCalls.delete(x.id);
		return this.wait({ blocked: false, first, spam: this.spamOf(c) });
	}
	async callNotSpam(callId: string): Promise<SpamActionResult> {
		const c = this.spamCall(callId);
		const first = this.spamCalls.delete(c.id);
		return this.wait({ cleared: true as const, first, spam: this.spamOf(c) });
	}

	async contacts(q?: string) {
		const needle = q?.trim().toLowerCase() ?? "";
		const list = this.state.contacts
			.filter((c) => !needle || [c.name, c.phone, c.email].some((v) => v?.toLowerCase().includes(needle)))
			.map((c, n) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, created_at: iso(this.now(), -n * 1440 - 60) }));
		return this.wait({ contacts: list });
	}

	async contact(id: string): Promise<ContactDetail> {
		const c = this.state.contacts.find((x) => x.id === id);
		if (!c) refuse(404, "not_found", "There is no such contact.");
		return this.wait(c);
	}

	async editContact(id: string, change: { name?: string; notes?: string }) {
		const c = this.state.contacts.find((x) => x.id === id);
		if (!c) refuse(404, "not_found", "There is no such contact.");
		// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point of this check
		const bad = (s: string, max: number) => s.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s);
		if ((change.name !== undefined && bad(change.name, 200)) || (change.notes !== undefined && bad(change.notes, 4000))) {
			refuse(422, "bad_words", "These words cannot be kept: too long, control characters, or a card number.");
		}
		if (change.name !== undefined) c.name = change.name.trim() || null;
		if (change.notes !== undefined) c.notes = change.notes.trim() || null;
		const th = this.state.threads.find((x) => x.contact.id === id);
		if (th && change.name !== undefined) th.contact.name = c.name;
		this.event();
		return this.wait(c);
	}

	async leads(): Promise<{ leads: Lead[] }> {
		const now = this.now();
		return this.wait({
			leads: [
				{
					id: U(401),
					created_at: iso(now, -180),
					kind: "service",
					status: "new",
					contact: "Marco Bellini",
					job_type: "Basement finishing",
					where: "Scarborough",
					when: "Before March",
					budget: "About $35,000",
					details: "600 sq ft, wants a bathroom rough-in too.",
					verified: true,
					call_id: null,
					source: "homestars",
					source_words: "HomeStars",
				},
				{
					id: U(402),
					created_at: iso(now, -100),
					kind: "service",
					status: "contacted",
					contact: "Priya Raman",
					job_type: "Leak repair",
					where: "112 Ferncliff Road",
					when: "Today",
					budget: null,
					details: "Water stain spreading under the upstairs bathroom.",
					verified: true,
					call_id: U(501),
					source: "phone",
					source_words: "Phone",
				},
				{
					id: U(403),
					created_at: iso(now, -2900),
					kind: "service",
					status: "new",
					contact: null,
					job_type: null,
					where: null,
					when: null,
					budget: null,
					details: "Missed call, no message.",
					verified: false,
					call_id: U(506),
					source: "phone",
					source_words: "Phone",
				},
				{
					id: U(404),
					created_at: iso(now, -4300),
					kind: "product",
					status: "won",
					contact: "Hannah Cho",
					job_type: "Quartz offcut",
					where: null,
					when: null,
					budget: "$300",
					details: "Asked to hold the grey offcut.",
					verified: true,
					call_id: null,
					source: null,
					source_words: "Unknown",
				},
			],
		});
	}

	async appointments(): Promise<{ appointments: Visit[] }> {
		const now = this.now();
		const v = (n: number, h: number, m: number, d: number, what: string, who: string, status = "booked"): Visit => ({
			id: U(n),
			starts_at: torontoToday(now, h, m, d),
			ends_at: torontoToday(now, h + 1, m, d),
			status,
			what,
			contact: who,
		});
		return this.wait({
			appointments: [
				v(301, 9, 0, 0, "Kitchen cabinets: final fit", "Ada Okafor"),
				v(302, 13, 30, 0, "Leak inspection", "Priya Raman"),
				v(303, 16, 0, 0, "Basement estimate visit", "Marco Bellini"),
				v(304, 8, 30, 1, "Bathroom: tile day", "Hannah Cho"),
				v(305, 14, 0, 1, "Deck quote", "The Nguyens"),
				v(306, 10, 0, -3, "Deck final walkthrough", "Erik Lindqvist", "completed"),
				v(307, 15, 0, -6, "Estimate visit", "Dana Whitfield", "no_show"),
			],
		});
	}

	async tasks() {
		const order = (t: Task) => (t.status === "open" || t.status === "in_progress" ? 0 : 1);
		return this.wait({ tasks: [...this.state.ownerTasks].sort((a, b) => order(a) - order(b)) });
	}

	private async closeTaskNow(id: string, seen: SeenTask) {
		if (!seen || typeof seen.updated_at !== "string") refuse(400, "bad_request", "Say which version of the task you saw.");
		const t = this.state.ownerTasks.find((x) => x.id === id);
		if (!t) refuse(404, "not_found", "There is no such task.");
		if (t.updated_at !== seen.updated_at) refuse(409, "changed", "This task changed since you saw it.");
		if (t.status !== "open" && t.status !== "in_progress") refuse(409, "not_open", "This task is not open.");
		t.status = "done";
		t.updated_at = this.now().toISOString();
		this.event();
		return this.wait({ closed: true as const });
	}

	private unansweredList(): UnansweredQuestion[] {
		const now = this.now();
		return [
			{
				id: U(701),
				kind: "fact",
				label: "Do you do heated floors?",
				count: 3,
				first_at: iso(now, -9 * 1440),
				last_at: iso(now, -200),
				example_call_id: U(502),
			},
			{
				id: U(702),
				kind: "fact",
				label: "Are you open on Saturdays?",
				count: 2,
				first_at: iso(now, -4 * 1440),
				last_at: iso(now, -1500),
				example_call_id: U(503),
			},
			{
				id: U(703),
				kind: "price",
				label: "How much is a deck per square foot?",
				count: 1,
				first_at: iso(now, -2 * 1440),
				last_at: iso(now, -2 * 1440),
				example_call_id: null,
			},
		];
	}

	async unanswered(): Promise<{ questions: UnansweredQuestion[] }> {
		return this.wait({ questions: this.unansweredList() });
	}

	async alerts() {
		return this.wait({ alerts: this.state.alerts });
	}

	private async ackAlertNow(id: string) {
		const a = this.state.alerts.find((x) => x.id === id);
		if (!a) refuse(404, "not_found", "There is no such alert.");
		const first = a.acknowledged_at === null;
		if (first) a.acknowledged_at = this.now().toISOString();
		this.event();
		return this.wait({ acknowledged: true as const, first });
	}

	private async draftMessageNow(contactId: string, channel: WrittenChannel, body: string) {
		const th = this.state.threads.find((x) => x.contact.id === contactId);
		const c = this.state.contacts.find((x) => x.id === contactId);
		if (!th && !c) refuse(404, "not_found", "There is no such contact.");
		const to = channel === "sms" ? (c?.phone ?? th?.contact.phone) : (c?.email ?? th?.contact.email);
		if (!to) refuse(422, "no_address", `This contact has no ${channel === "sms" ? "number" : "email"}.`);
		if (body.trim().length === 0 || body.length > 4000) refuse(400, "bad_request", "Say sms or email, and 1 to 4000 characters.");
		const id = U(8000 + ++this.state.seq);
		this.state.messages.push({
			id,
			contact_id: contactId,
			channel,
			to: channel === "sms" ? to.replace(/[^\d+]/g, "") : to,
			name: c?.name ?? th?.contact.name ?? null,
			template: "owner_message",
			body,
		});
		const target = th ?? this.newThread(contactId);
		target.items.push({ id, channel, direction: "out", text: body, at: this.now().toISOString(), state: "awaiting_approval" });
		this.event();
		return this.wait({ approval_id: `message:${id}`, state: "awaiting_approval" as const });
	}

	private newThread(contactId: string): Thread {
		const c = this.state.contacts.find((x) => x.id === contactId)!;
		const th: Thread = { contact: { id: c.id, name: c.name, phone: c.phone, email: c.email, address: c.address }, items: [], open_jobs: [] };
		this.state.threads.push(th);
		return th;
	}

	async changeMessage(messageId: string, shownSha256: string, body: string) {
		const m = this.state.messages.find((x) => x.id === messageId);
		if (!m) refuse(404, "not_found", "No such message waits.");
		if (m.document) refuse(409, "has_document", "This message carries a document: make a new version of it.");
		if ((await sha256Hex(messagePayload(m))) !== shownSha256) return this.wait({ outcome: "changed" as const });
		if (body.trim().length === 0 || body.length > 4000) refuse(422, "bad_words", "These words cannot be used: 1 to 4000 characters, no card number.");
		m.body = body;
		for (const th of this.state.threads) for (const it of th.items) if (it.id === messageId) it.text = body;
		this.event();
		return this.wait({ outcome: "changed_words" as const, approval_id: `message:${messageId}` });
	}

	async estimates() {
		return this.wait({
			estimates: this.state.estimates.map((e) => ({
				id: e.id,
				number: e.number,
				version: e.version,
				state: e.state,
				title: e.title,
				contact: e.contact,
				job_id: e.job_id,
				total: e.total,
				valid_until: e.valid_until,
				sent_at: e.state === "sent" || e.state === "accepted" ? iso(this.now(), -3 * 1440) : null,
			})),
		});
	}

	async estimate(id: string): Promise<Estimate> {
		const e = this.state.estimates.find((x) => x.id === id);
		if (!e) refuse(404, "not_found", "There is no such estimate.");
		return this.wait({ ...e, suggestion: this.leadWonOffer(e) });
	}

	// Lane settler (FL-273): an accepted estimate with no job yet offers one tap until it is used.
	private readonly leadsWon = new Set<string>();
	private leadWonOffer(e: Estimate): Estimate["suggestion"] {
		if (e.state !== "accepted" || e.job_id !== null || this.leadsWon.has(e.id)) return null;
		return {
			kind: "mark_lead_won",
			lead_id: `lead_${e.contact_id}`,
			title: "Mark lead won",
			detail: "The customer accepted this estimate. The lead is still open.",
		};
	}
	async markLeadWon(estimateId: string) {
		const e = this.state.estimates.find((x) => x.id === estimateId);
		if (!e) refuse(404, "not_found", "There is no such estimate.");
		if (e.state !== "accepted") refuse(409, "not_allowed", "Only an accepted estimate's lead can be marked won from here.");
		this.leadsWon.add(e.id);
		this.event();
		return this.wait({ lead_id: `lead_${e.contact_id}`, status: "won" as const });
	}

	// Lane settler (D-184): this month's usage; the demo is well inside every cap.
	async usage(): Promise<Usage> {
		const now = this.now();
		const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 5));
		const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 5));
		const cap = (key: CapUse["key"], label: string, used: number, limit: number): CapUse => ({
			key,
			label,
			used,
			limit,
			pct: Math.floor((used * 100) / limit),
			warn: used * 100 >= limit * 80,
		});
		return this.wait({
			month: { key: start.toISOString().slice(0, 7), starts_at: start.toISOString(), ends_at: end.toISOString() },
			timezone: "America/Toronto",
			calls: { handled: 64, simulated: 3, web_chats: 9 },
			messages_sent: 41,
			model: { assistant: { turns: 118, input_tokens: 412_300, output_tokens: 38_900 }, receptionist_tokens: null, spend: null },
			caps: [
				cap("max_calls_per_day", "Calls with a caller ID", 7, 500),
				cap("max_calls_per_number_per_day", "Calls from the busiest number", 2, 20),
				cap("max_withheld_calls_per_day", "Calls with no caller ID", 1, 50),
				cap("max_web_chats_per_day", "Website chats", 0, 50),
			],
			warn_at_pct: 80,
			warning: null,
			as_of: now.toISOString(),
		});
	}

	private seenEstimate(id: string, seen: SeenEstimate): Estimate {
		const e = this.state.estimates.find((x) => x.id === id);
		if (!e) refuse(404, "not_found", "There is no such estimate.");
		if (e.version !== seen.version || e.total.minor !== seen.total_minor || e.number !== seen.number)
			refuse(409, "changed", "This estimate changed since you saw it.");
		return e;
	}

	async sendEstimate(id: string, seen: SeenEstimate, channel: DocChannel, byOwner: boolean) {
		const e = this.seenEstimate(id, seen);
		if (e.state !== "approved" && e.state !== "awaiting_release")
			refuse(409, "invalid_transition", `An estimate that is ${e.state} cannot be sent. Approve it first.`);
		let message_id: string | null = null;
		if ((channel === "sms" || channel === "email") && !byOwner) {
			const c = this.state.contacts.find((x) => x.id === e.contact_id);
			const to = channel === "sms" ? c?.phone : c?.email;
			if (!to) refuse(422, "invalid_input", `This customer has no ${channel === "sms" ? "number" : "email"}.`);
			message_id = U(8000 + ++this.state.seq);
			this.state.messages.push({
				id: message_id,
				contact_id: e.contact_id,
				channel,
				to: channel === "sms" ? to.replace(/[^\d+]/g, "") : to,
				name: e.contact,
				template: "estimate_send",
				body: `Hi ${e.contact?.split(" ")[0] ?? "there"}, here is estimate ${e.number} for ${e.title.toLowerCase()}. Reply here with any questions.`,
				document: { kind: "estimate", number: e.number, version: e.version, total: e.total },
			});
			e.state = "awaiting_release";
		} else {
			e.state = "sent";
		}
		this.event();
		return this.wait({ estimate_id: e.id, message_id, quote_event_id: null });
	}

	async stepEstimate(id: string, seen: SeenEstimate, to: EstimateStep) {
		const e = this.seenEstimate(id, seen);
		const edges: Record<string, string[]> = {
			draft: ["approved", "expired"],
			approved: ["expired"],
			awaiting_release: ["approved", "expired"],
			sent: ["accepted", "declined", "expired"],
		};
		if (!(edges[e.state] ?? []).includes(to)) refuse(409, "invalid_transition", `An estimate that is ${e.state} cannot be ${to}.`);
		e.state = to;
		this.event();
		return this.wait({ estimate_id: e.id, state: e.state });
	}

	async invoices() {
		return this.wait({
			invoices: this.state.invoices.map((i) => ({
				id: i.id,
				number: i.number,
				state: i.state,
				kind: i.kind,
				title: i.title,
				contact: i.contact,
				job_id: i.job_id,
				total: i.total,
				balance: i.balance,
				due_at: i.due_at,
				overdue: i.overdue,
				disputed: i.disputed,
			})),
		});
	}

	async invoice(id: string) {
		const i = this.state.invoices.find((x) => x.id === id);
		if (!i) refuse(404, "not_found", "There is no such invoice.");
		return this.wait({ ...i, pay_link: i.pay_link ?? NO_PAY_LINK });
	}

	private seenInvoice(id: string, seen: SeenInvoice): Invoice {
		const i = this.state.invoices.find((x) => x.id === id);
		if (!i) refuse(404, "not_found", "There is no such invoice.");
		if (i.total.minor !== seen.total_minor || i.number !== seen.number) refuse(409, "changed", "That is not this invoice's total.");
		return i;
	}

	async issueInvoice(id: string, seen: SeenInvoice, dueOn: string, channel: DocChannel, byOwner: boolean) {
		const i = this.seenInvoice(id, seen);
		if (i.state !== "draft" && i.state !== "awaiting_release") refuse(409, "invalid_transition", `An invoice that is ${i.state} cannot be issued again.`);
		i.due_at = `${dueOn}T23:59:59.000Z`;
		let message_id: string | null = null;
		if ((channel === "sms" || channel === "email") && !byOwner) {
			const c = this.state.contacts.find((x) => x.id === i.contact_id);
			const to = channel === "sms" ? c?.phone : c?.email;
			if (!to) refuse(422, "invalid_input", `This customer has no ${channel === "sms" ? "number" : "email"}.`);
			message_id = U(8000 + ++this.state.seq);
			this.state.messages.push({
				id: message_id,
				contact_id: i.contact_id,
				channel,
				to: channel === "sms" ? to.replace(/[^\d+]/g, "") : to,
				name: i.contact,
				template: "invoice_send",
				body: `Hi ${i.contact?.split(" ")[0] ?? "there"}, here is invoice ${i.number}. Thank you!`,
				document: { kind: "invoice", number: i.number, version: 1, total: i.total },
			});
			i.state = "awaiting_release";
		} else {
			i.state = "issued";
			i.issued_at = this.now().toISOString();
		}
		this.event();
		return this.wait({ invoice_id: i.id, message_id });
	}

	async recordPayment(id: string, seen: SeenInvoice, amount: Money, method: PaymentMethod, receivedOn: string) {
		// As built since 2026-12-13: the office ledger keeps hundredths; other minor units are refused.
		if (minorDigits(amount.currency) !== 2) refuse(422, "unsupported_currency", "Record a payment in this currency on the computer.");
		const i = this.seenInvoice(id, seen);
		if (amount.currency !== i.total.currency) refuse(422, "invalid_input", "The payment is not in the invoice's currency.");
		if (i.state !== "issued" && i.state !== "part_paid") refuse(409, "invalid_transition", `An invoice that is ${i.state} takes no payment.`);
		if (amount.minor > i.balance.minor) refuse(409, "not_allowed", "That is more than is owed on this invoice.");
		const pid = U(9000 + ++this.state.seq);
		i.payments.push({ id: pid, amount, method, received_at: `${receivedOn}T12:00:00.000Z`, reversed: false, reverses_id: null });
		i.paid = CAD(i.paid.minor + amount.minor);
		i.balance = CAD(i.balance.minor - amount.minor);
		i.state = i.balance.minor === 0 ? "paid" : "part_paid";
		if (i.balance.minor === 0) i.overdue = false;
		this.event();
		return this.wait({ payment_id: pid, state: i.state, due_minor: i.balance.minor, due: i.balance });
	}

	async voidInvoice(id: string, seen: SeenInvoice) {
		const i = this.seenInvoice(id, seen);
		if (i.state === "void" || i.state === "part_paid" || i.state === "paid")
			refuse(409, "invalid_transition", `An invoice that is ${i.state.replace("_", " ")} cannot be voided. Take the payments back first.`);
		i.state = "void";
		i.balance = CAD(0);
		i.overdue = false;
		this.event();
		return this.wait({ invoice_id: i.id });
	}

	/** As built 2026-12-19 (D-181): a practice page for what is owed; the message waits in Approve. */
	async sendPayLink(id: string, seen: SeenInvoice, balanceMinor: number, channel: PayLinkChannel) {
		const i = this.seenInvoice(id, seen);
		if (i.state !== "issued" && i.state !== "part_paid") refuse(409, "invalid_transition", "Only an issued invoice that is not fully paid gets a pay link.");
		if (i.balance.minor !== balanceMinor) refuse(409, "changed", "What is owed has changed since you saw it.");
		const c = this.state.contacts.find((x) => x.id === i.contact_id);
		const to = channel === "sms" ? c?.phone : c?.email;
		if (!to) refuse(422, "invalid_input", `This customer has no ${channel === "sms" ? "number" : "email"}.`);
		const link_id = U(8500 + ++this.state.seq);
		const message_id = U(8000 + ++this.state.seq);
		const url = `https://pay.example.test/c/practice_${this.state.seq}`;
		this.state.messages.push({
			id: message_id,
			contact_id: i.contact_id,
			channel,
			to: channel === "sms" ? to.replace(/[^\d+]/g, "") : to,
			name: i.contact,
			template: "invoice_pay_link",
			body: `You can pay invoice no. ${i.number} online:\n${url}\nThe card is typed on the payment page only. Please never send a card number by message.`,
			document: { kind: "invoice", number: i.number, version: 1, total: i.total },
		});
		const now = this.now();
		const expires_at = new Date(now.getTime() + 23 * 3_600_000).toISOString();
		i.pay_link = { state: "waiting", available: true, amount: i.balance, created_at: now.toISOString(), expires_at, settled_at: null, seen: true };
		this.event();
		return this.wait({ invoice_id: i.id, link_id, message_id, amount: i.balance, expires_at });
	}

	async payLinkSeen(id: string) {
		const i = this.state.invoices.find((x) => x.id === id);
		const unseen = i?.pay_link && !i.pay_link.seen ? 1 : 0;
		if (i?.pay_link) i.pay_link = { ...i.pay_link, seen: true };
		return this.wait({ seen: unseen });
	}

	async disputeInvoice(id: string, disputed: boolean) {
		const i = this.state.invoices.find((x) => x.id === id);
		if (!i) refuse(404, "not_found", "There is no such invoice.");
		i.disputed = disputed;
		this.event();
		return this.wait({ invoice_id: i.id });
	}

	async stockItem(id: string) {
		const s = this.state.stock.find((x) => x.id === id);
		if (!s) refuse(404, "not_found", "There is no such item.");
		return this.wait(s);
	}

	private checkPhoto(photo: PhotoUpload) {
		if (photo.size !== null && photo.size > MAX_PHOTO_BYTES) refuse(400, "bad_request", "Send one photo, and a few words of what it is.");
		if (!["image/jpeg", "image/png", "image/webp"].includes(photo.type)) refuse(422, "not_a_photo", "That isn't a JPEG, PNG or WebP photo.");
	}

	async photo(owner: PhotoOwner, ownerId: string, photoId: string): Promise<LoadedPhoto> {
		const mine =
			owner === "stock"
				? this.state.stock.find((s) => s.id === ownerId)?.photos.some((p) => p.id === photoId)
				: [...(JOBS(this.now()).find((j) => j.id === ownerId)?.photos ?? []), ...(this.state.jobPhotos.get(ownerId) ?? [])].some((p) => p.id === photoId);
		if (!mine) refuse(404, "not_found", "There is no such photo.");
		const b64 = MOCK_PHOTOS[PICTURE_OF[photoId] ?? "tile"]!;
		return this.wait({ uri: `data:image/png;base64,${b64}`, type: "image/png" as const, bytes: Math.floor((b64.length * 3) / 4) });
	}

	private async addJobPhotoNow(id: string, photo: PhotoUpload, stage: JobPhotoStage, caption: string) {
		this.checkPhoto(photo);
		if (!JOBS(this.now()).some((j) => j.id === id)) refuse(404, "not_found", "There is no such job.");
		if (!["before", "during", "after", "issue", "delivery"].includes(stage) || caption.length > MAX_CAPTION)
			refuse(422, "invalid_input", "Say before, during, after, issue or delivery, and keep the caption to 300 characters.");
		const photo_id = U(1400 + ++this.state.seq);
		const list = this.state.jobPhotos.get(id) ?? [];
		list.push({ id: photo_id, caption: caption.trim() || null, at: this.now().toISOString() });
		this.state.jobPhotos.set(id, list);
		this.event();
		return this.wait({ job_id: id, photo_id });
	}

	private async stockIntakeNow(photo: PhotoUpload, words: string) {
		this.checkPhoto(photo);
		const id = U(1100 + ++this.state.seq);
		const photo_id = U(1200 + this.state.seq);
		const now = this.now().toISOString();
		this.state.stock.unshift({
			id,
			title: words.trim() || "Untitled item",
			state: "proposed",
			category: null,
			condition: null,
			measurements: null,
			location: null,
			owner_words: words.trim() || null,
			quantity: { on_hand: 0, held: 0, sold: 0, returned: 0 },
			asking: null,
			unit_cost: null,
			confirmed_at: null,
			photos: [{ id: photo_id, media_type: photo.type, at: now }],
			movements: [],
		});
		this.event();
		return this.wait({ item_id: id, photo_id, state: "proposed" as const, note: "A proposal only: it reaches the catalogue when you confirm its facts." });
	}

	async addStockPhoto(id: string, photo: PhotoUpload) {
		this.checkPhoto(photo);
		const s = this.state.stock.find((x) => x.id === id);
		if (!s) refuse(404, "not_found", "There is no such item.");
		const photo_id = U(1200 + ++this.state.seq);
		s.photos.push({ id: photo_id, media_type: photo.type, at: this.now().toISOString() });
		this.event();
		return this.wait({ item_id: id, photo_id });
	}

	async stockRequests(status: StockRequestStatus = "pending_owner_approval") {
		const ok = (r: StockRequest) =>
			status === "all" || r.status === status || (status === "open" && (r.status === "pending_owner_approval" || r.status === "approved"));
		return this.wait({ requests: this.state.requests.filter(ok) });
	}

	private seenRequest(id: string, seen: SeenRequest): StockRequest {
		const r = this.state.requests.find((x) => x.id === id);
		if (!r) refuse(404, "not_found", "There is no such request.");
		if (r.quantity !== seen.quantity || (r.unit_price?.minor ?? null) !== seen.unit_price_minor || (r.unit_price?.currency ?? null) !== seen.currency) {
			refuse(409, "changed", "This request changed since you saw it.");
		}
		return r;
	}

	async decideStockRequest(id: string, answer: ApprovalAnswer, seen: SeenRequest, holdUntil?: string) {
		const r = this.seenRequest(id, seen);
		if (r.status !== "pending_owner_approval") refuse(409, "invalid_transition", "This request is not waiting for a yes.");
		if (answer === "approve" && (!holdUntil || holdUntil <= this.now().toISOString()))
			refuse(422, "no_hold_end", "Say until when it is held: a time that is still to come.");
		r.status = answer === "approve" ? "approved" : "rejected";
		r.hold_ends = answer === "approve" ? holdUntil! : null;
		this.event();
		return this.wait({ outcome: answer === "approve" ? ("approved" as const) : ("declined" as const), held: answer === "approve" ? r.quantity : 0 });
	}

	async cancelStockRequest(id: string, seen: SeenRequest) {
		const r = this.seenRequest(id, seen);
		if (r.status !== "approved" && r.status !== "pending_owner_approval") refuse(409, "invalid_transition", "This request is already closed.");
		const released = r.status === "approved" ? r.quantity : 0;
		r.status = "cancelled";
		r.hold_ends = null;
		this.event();
		return this.wait({ outcome: "cancelled" as const, released });
	}

	async askQuestions() {
		return this.wait({ questions: this.state.questions });
	}

	async answerAskQuestion(id: string, answer: string) {
		const q = this.state.questions.find((x) => x.id === id);
		if (!q) refuse(404, "not_found", "This question is not waiting.");
		if (!answer.trim()) refuse(400, "bad_request", "Type an answer, up to 4000 characters.");
		this.state.questions = this.state.questions.filter((x) => x.id !== id);
		this.event();
		return this.wait({ answered: true as const });
	}

	async tryAutomation(num: number) {
		const a = this.state.automations.find((x) => x.number === num);
		if (!a) refuse(404, "not_found", "There is no such automation.");
		if (!a.runnable) refuse(409, "refused", "This one runs during calls; it can't be tried here.");
		if (!a.on) refuse(409, "refused", "Turn it on first, then try it.");
		a.last_run_at = this.now().toISOString();
		return this.wait({ simulated: 2, awaiting_approval: 1, owner_tasks: 0, note: "Into the simulated outbox: nothing was sent." });
	}

	async runAutomations() {
		return this.wait({ simulated: 3, awaiting_approval: 1, skipped: 2, failed: 0, note: "Into the simulated outbox: nothing was sent." });
	}

	// style (D-155)
	async style() {
		return this.wait(this.writing.view());
	}
	async saveStyle(overrides: StyleOverrides) {
		return this.wait(this.writing.save(overrides));
	}
	async switchStyle(on: boolean) {
		return this.wait(this.writing.switch(on));
	}
	async resetStyle() {
		return this.wait(this.writing.reset());
	}
	async addStyleSample(text: string) {
		return this.wait(this.writing.sample(text));
	}
	async previewStyle(text: string, _channel: WrittenChannel) {
		return this.wait(this.writing.preview(text));
	}
	// connections (D-157): src/api/mockConnections.ts
	async connections() {
		return this.wait(this.links.all());
	}
	async switchConnection(name: string, on: boolean) {
		return this.wait(this.links.switch(name, on));
	}
	async setConnectionUses(name: string, uses: string[]) {
		return this.wait(this.links.setUses(name, uses));
	}
	async syncConnection(name: string) {
		return this.wait(this.links.sync(name));
	}
	async disconnectConnection(name: string) {
		return this.wait(this.links.disconnect(name));
	}
	async quickBooksInvoices() {
		return this.wait(this.links.quickBooks());
	}
	// reviews (D-167): src/api/mockReviews.ts
	async reviews() {
		return this.wait(await this.reviewDesk.view());
	}
	async reviewSeen(id: string) {
		return this.wait(this.reviewDesk.seen(id));
	}
	async writeReview(id: string) {
		return this.wait(await this.reviewDesk.write(id));
	}
	async replyReview(id: string, text: string, replacing: { approval_id: string; shown_sha256: string } | null) {
		return this.wait(await this.reviewDesk.reply(id, text, replacing));
	}
	async reports(period: ReportPeriod, count?: number) {
		return this.wait(this.reviewDesk.report(period, count));
	}
	async weeklyBrief() {
		return this.wait(this.reviewDesk.weeklyBrief());
	}
	async setWeeklyBrief(s: { enabled: boolean; weekday: number; at: string }) {
		return this.wait(this.reviewDesk.setWeeklyBrief(s));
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
			"Here's what I found: 3 visits today, 2 new leads this week and some things waiting for your OK. This is the practice computer, so I can only show made-up examples.",
	};
}

function JOBS(now: Date): Job[] {
	const day = (d: number) => iso(now, d * 1440);
	return [
		{
			id: "j_okafor",
			title: "Kitchen renovation",
			contact: "Ada Okafor",
			stage: "in_progress",
			next_date: day(0),
			value: CAD(2_450_000),
			address: "48 Larch Street",
			notes: [`job started ${day(-21)}`, `materials delivered ${day(-7)}`, `phase completed ${day(-2)}`],
			estimates: [{ id: U(201), number: "2031", total: CAD(2_450_000), state: "accepted" }],
			invoices: [
				{ id: U(101), number: "1049", total: CAD(735_000), balance: CAD(0), state: "paid", due_at: day(-20) },
				{ id: U(103), number: "1051", total: CAD(650_000), balance: CAD(650_000), state: "issued", due_at: day(6) },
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
			stage: "booked",
			next_date: day(0),
			value: null,
			address: "112 Ferncliff Road",
			notes: [`job created ${day(0)}`],
			estimates: [],
			invoices: [],
			photos: [],
		},
		{
			id: "j_cho",
			title: "Main bathroom remodel",
			contact: "Hannah Cho",
			stage: "on_hold",
			next_date: day(1),
			value: CAD(1_820_000),
			address: "9 Birchmount Crescent",
			notes: [`job started ${day(-10)}`, `waiting on materials ${day(-4)}`],
			estimates: [{ id: U(202), number: "2027", total: CAD(1_820_000), state: "accepted" }],
			invoices: [{ id: U(102), number: "1047", total: CAD(546_000), balance: CAD(180_000), state: "part_paid", due_at: day(-3) }],
			photos: [{ id: "p4", caption: "Demolition done", at: day(-6) }],
		},
		{
			id: "j_bellini",
			title: "Basement finishing (quote)",
			contact: "Marco Bellini",
			stage: "estimate",
			next_date: day(0),
			value: null,
			address: null,
			notes: [],
			estimates: [{ id: U(203), number: "2035", total: CAD(3_390_000), state: "draft" }],
			invoices: [],
			photos: [],
		},
		{
			id: "j_lindqvist",
			title: "Deck rebuild",
			contact: "Erik Lindqvist",
			stage: "completed",
			next_date: null,
			value: CAD(1_060_000),
			address: "27 Quarry Lane",
			notes: [`job completed ${day(-15)}`],
			estimates: [{ id: U(204), number: "2019", total: CAD(1_060_000), state: "accepted" }],
			invoices: [{ id: U(100), number: "1043", total: CAD(1_060_000), balance: CAD(318_000), state: "part_paid", due_at: day(-12) }],
			photos: [],
		},
	];
}

function seed(now: Date): MockState {
	const ago = (m: number) => iso(now, -m);
	const day = (d: number) => iso(now, d * 1440);
	const DRAFT_ID = U(801);
	const threads: Thread[] = [
		{
			contact: { id: "c_raman", name: "Priya Raman", phone: "+1 416 555 0187", email: "priya.r@example.com", address: "112 Ferncliff Road" },
			items: [
				{
					id: U(501),
					channel: "call",
					direction: "in",
					text: "Urgent call. Water stain on the ceiling under the upstairs bathroom, getting bigger. Asked for a call before noon.",
					at: ago(100),
				},
				{
					id: U(811),
					channel: "sms",
					direction: "out",
					text: "Hi Priya, it's Cedar & Stone. We got your call and someone will ring you this morning.",
					at: ago(98),
					state: "simulated",
				},
				{ id: U(812), channel: "sms", direction: "in", text: "Thanks. It's dripping a bit now, should I turn the water off?", at: ago(60) },
				{
					id: DRAFT_ID,
					channel: "sms",
					direction: "out",
					text: "Yes, please turn off the shut-off valve under the bathroom sink. We'll be there at 1:30 today.",
					at: ago(5),
					state: "awaiting_approval",
				},
			],
			open_jobs: [{ id: "j_raman", title: "Ceiling leak repair", contact: "Priya Raman", stage: "booked", next_date: ago(-200), value: null }],
		},
		{
			contact: { id: "c_bellini", name: "Marco Bellini", phone: "+1 647 555 0123", email: null, address: null },
			items: [
				{
					id: U(813),
					channel: "email",
					direction: "in",
					text: "Hi, looking for a quote to finish my basement, about 600 sq ft. Is that something you do?",
					at: ago(185),
				},
				{
					id: U(814),
					channel: "email",
					direction: "out",
					text: "Yes, we finish basements. I've booked an estimate visit for today at 4 pm.",
					at: ago(183),
					state: "simulated",
				},
				{ id: U(815), channel: "email", direction: "note", text: "Lead from the website. No address yet.", at: ago(182) },
			],
			open_jobs: [{ id: "j_bellini", title: "Basement finishing (quote)", contact: "Marco Bellini", stage: "estimate", next_date: ago(-120), value: null }],
		},
		{
			contact: { id: "c_okafor", name: "Ada Okafor", phone: "+1 416 555 0164", email: "ada.okafor@example.com", address: "48 Larch Street" },
			items: [
				{ id: U(816), channel: "email", direction: "in", text: "Could we switch the hinges to soft-close? Happy to pay the difference.", at: ago(1500) },
				{
					id: U(817),
					channel: "email",
					direction: "out",
					text: "Of course. A change order for the hinges is attached for your OK.",
					at: ago(1440),
					state: "sent",
				},
				{ id: U(818), channel: "sms", direction: "out", text: "See you tomorrow at 9!", at: ago(720), state: "sent" },
			],
			open_jobs: [{ id: "j_okafor", title: "Kitchen renovation", contact: "Ada Okafor", stage: "in_progress", next_date: ago(-60), value: CAD(2_450_000) }],
		},
		{
			contact: { id: "c_unknown", name: null, phone: "+1 905 555 0199", email: null, address: null },
			items: [
				{ id: U(506), channel: "call", direction: "in", text: "Call in.", at: ago(2900) },
				{ id: U(819), channel: "sms", direction: "out", text: "Sorry we missed you. Reply here or call back any time.", at: ago(2899), state: "failed" },
			],
			open_jobs: [],
		},
	];
	const messages: MockMessage[] = [
		{
			id: U(802),
			contact_id: "c_bellini",
			channel: "sms",
			to: "+16475550123",
			name: "Marco Bellini",
			template: "invoice_send",
			body: "Hi Marco, here is the deposit invoice for your basement. 30% now, the rest as we go. Thank you!",
			document: { kind: "invoice", number: 1054, version: 1, total: CAD(1_152_600) },
		},
		{
			id: DRAFT_ID,
			contact_id: "c_raman",
			channel: "sms",
			to: "+14165550187",
			name: "Priya Raman",
			template: "owner_reply",
			body: "Yes, please turn off the shut-off valve under the bathroom sink. We'll be there at 1:30 today.",
		},
	];
	const others: Approval[] = [
		{
			id: `assistant:${U(803)}`,
			kind: "assistant",
			title: "Your assistant asks",
			summary: "Order replacement tile from Northway Supply for the Cho bathroom.",
			payload:
				'{"action":"purchase_request_send","job":"Cho bathroom, 9 Birchmount Crescent","lines":[{"description":"Porcelain tile 300x600, matte white","quantity":"12 boxes"},{"description":"Grout, light grey","quantity":"2 bags"}],"supplier":"Northway Supply","to":"orders@example.com"}',
			payload_sha256: "",
			expires_at: iso(now, 22 * 60),
			needs_face_id: true,
		},
		{
			id: `follow_up:${U(804)}`,
			kind: "follow_up",
			title: "Send this automatic message?",
			summary: "sms to Hannah Cho",
			payload:
				"Send by sms to Hannah Cho (+14165550111)\nAutomation: estimate_follow_up\n\nHi Hannah, just checking you got the tile options we sent. Happy to answer any questions.",
			payload_sha256: "",
			expires_at: iso(now, 5 * 60),
			needs_face_id: true,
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
		A(8, "Estimate follow-up", "Checks in on estimates at day 2, 5 and 10.", "Estimates and jobs", true, true, 300),
		A(18, "Job status updates", "Tells customers when their job moves to the next step.", "Estimates and jobs", false),
		A(3, "Review request", "Asks for a review after a finished job.", "After the job", false),
		A(22, "Post-job check-in", "Checks in a few weeks after the job, and yearly for maintenance.", "After the job", false),
		A(12, "Product hold follow-up", "Reminds buyers before a hold on an item runs out.", "Resale", false),
		A(5, "Past customer reactivation", "A note to past customers. You approve who gets it.", "Campaigns", false),
	];
	const ownerTasks: Task[] = [
		{
			id: U(601),
			kind: "urgent",
			status: "open",
			priority: "high",
			title: "Call back Priya Raman",
			body: "Water stain spreading on the ceiling. She asked for a call before noon.",
			created_at: ago(95),
			updated_at: ago(95),
			call_id: U(501),
		},
		{
			id: U(602),
			kind: "callback",
			status: "open",
			priority: "normal",
			title: "Call back the 905 number",
			body: "Missed call, no message. The text-back didn't go through.",
			created_at: ago(2890),
			updated_at: ago(2890),
			call_id: U(506),
		},
		{
			id: U(603),
			kind: "follow_up",
			status: "open",
			priority: "normal",
			title: "Send Marco Bellini the basement estimate",
			body: "After today's 4 pm visit.",
			created_at: ago(180),
			updated_at: ago(60),
			call_id: null,
		},
		{
			id: U(604),
			kind: "follow_up",
			status: "done",
			priority: "normal",
			title: "Order soft-close hinges for Okafor",
			body: null,
			created_at: ago(1400),
			updated_at: ago(1300),
			call_id: null,
		},
	];
	const alerts: OwnerAlert[] = [
		{ id: U(651), kind: "urgent_call", status: "queued", call_id: U(501), task_id: U(601), at: ago(99), acknowledged_at: null },
		{ id: U(652), kind: "urgent_call", status: "queued", call_id: U(505), task_id: null, at: ago(6000), acknowledged_at: ago(5900) },
	];
	const questions: AssistantQuestion[] = [
		{
			id: U(751),
			from: "Invoice reminders",
			question: "Erik Lindqvist's invoice 1043 is 12 days late. Should I draft a reminder, or are you handling it yourself?",
		},
	];
	const contacts: ContactDetail[] = [
		{
			id: "c_raman",
			name: "Priya Raman",
			phone: "+1 416 555 0187",
			email: "priya.r@example.com",
			address: "112 Ferncliff Road",
			notes: "Prefers texts. Has a dog; knock loudly.",
			jobs: threads[0]!.open_jobs,
			calls: [{ id: U(501), started_at: ago(100), urgent: true }],
		},
		{ id: "c_bellini", name: "Marco Bellini", phone: "+1 647 555 0123", email: null, address: null, notes: null, jobs: threads[1]!.open_jobs, calls: [] },
		{
			id: "c_okafor",
			name: "Ada Okafor",
			phone: "+1 416 555 0164",
			email: "ada.okafor@example.com",
			address: "48 Larch Street",
			notes: "Soft-close hinges on all doors.",
			jobs: threads[2]!.open_jobs,
			calls: [{ id: U(504), started_at: ago(3000), urgent: false }],
		},
		{
			id: "c_cho",
			name: "Hannah Cho",
			phone: "+1 416 555 0111",
			email: "hannah.cho@example.com",
			address: "9 Birchmount Crescent",
			notes: null,
			jobs: [{ id: "j_cho", title: "Main bathroom remodel", contact: "Hannah Cho", stage: "on_hold", next_date: day(1), value: CAD(1_820_000) }],
			calls: [{ id: U(502), started_at: ago(200), urgent: false }],
		},
		{
			id: "c_lindqvist",
			name: "Erik Lindqvist",
			phone: "+1 289 555 0175",
			email: "erik.l@example.com",
			address: "27 Quarry Lane",
			notes: null,
			jobs: [{ id: "j_lindqvist", title: "Deck rebuild", contact: "Erik Lindqvist", stage: "completed", next_date: null, value: CAD(1_060_000) }],
			calls: [{ id: U(505), started_at: ago(6000), urgent: true }],
		},
		{
			id: "c_unknown",
			name: null,
			phone: "+1 905 555 0199",
			email: null,
			address: null,
			notes: null,
			jobs: [],
			calls: [{ id: U(506), started_at: ago(2900), urgent: false }],
		},
	];
	const call = (
		id: number,
		mins: number,
		len: number,
		contact_id: string | null,
		contact: string | null,
		from: string | null,
		urgent: boolean,
		left: string | null,
		summary: string | null,
		turns: ["caller" | "assistant", string][],
		end_reason = "caller_hung_up",
		direction: "in" | "out" = "in",
	): Call => ({
		id: U(id),
		started_at: ago(mins),
		ended_at: ago(mins - len),
		direction,
		from,
		contact_id,
		contact,
		urgent,
		simulated: true,
		end_reason,
		note: { left, summary, ended: true },
		turns: turns.map(([role, text], n) => ({ role, text, at: iso(now, -mins + n * 0.3) })),
	});
	const calls: Call[] = [
		call(
			501,
			100,
			3,
			"c_raman",
			"Priya Raman",
			"+14165550187",
			true,
			"Urgent: owner alerted. Lead: leak repair, 112 Ferncliff Road. Callback task before noon.",
			"Water stain on the ceiling under the upstairs bathroom, spreading. Wants someone today.",
			[
				["assistant", "Cedar & Stone Renovations, this is the assistant. How can I help?"],
				["caller", "Hi, I've got a water stain on my ceiling and it's getting bigger."],
				["assistant", "I'm sorry to hear that. Is water dripping right now?"],
				["caller", "Not yet, but it's spreading. It's under the upstairs bathroom."],
				["assistant", "I'll mark this urgent and have someone call you back before noon. What's the address?"],
				["caller", "112 Ferncliff Road."],
				["assistant", "Thank you. Someone will call you shortly."],
			],
		),
		call(
			502,
			200,
			4,
			"c_cho",
			"Hannah Cho",
			"+14165550111",
			false,
			"Question not answered: heated floors. Noted for you.",
			"Asked about tile delivery and whether we do heated floors.",
			[
				["caller", "When is the tile coming for my bathroom?"],
				["assistant", "It's on order; the team will confirm the delivery day. Anything else?"],
				["caller", "Do you do heated floors?"],
				["assistant", "I don't have that information. Someone will follow up with you."],
			],
		),
		call(503, 1500, 2, null, null, "+16475550133", false, null, "Asked whether we're open Saturdays.", [
			["caller", "Are you open on Saturdays?"],
			["assistant", "I don't have the Saturday hours. Can I take your name and have someone call back?"],
		]),
		call(504, 3000, 6, "c_okafor", "Ada Okafor", "+14165550164", false, "Visit booked for tomorrow 9 a.m.", "Booked the final cabinet fit.", [
			["caller", "Can we book the final fit?"],
			["assistant", "Tomorrow at 9 a.m. works. I've booked it."],
		]),
		call(505, 6000, 5, "c_lindqvist", "Erik Lindqvist", "+12895550175", true, "Urgent: owner alerted.", "Deck board came loose after the storm.", [
			["caller", "A deck board came loose after the storm."],
		]),
		call(506, 2900, 0, "c_unknown", null, "+19055550199", false, "Missed call: text-back tried, didn't go through.", null, [], "no_answer"),
	];
	const line = (description: string, quantity: string, unit: string, unitMinor: number, amountMinor: number) => ({
		description,
		quantity,
		unit,
		unit_price: CAD(unitMinor),
		amount: CAD(amountMinor),
	});
	const estimates: Estimate[] = [
		{
			id: U(203),
			number: 2035,
			version: 2,
			state: "draft",
			title: "Basement finishing",
			notes: "Price assumes the walls are dry. A moisture test is included.",
			contact_id: "c_bellini",
			contact: "Marco Bellini",
			job_id: "j_bellini",
			subtotal: CAD(3_000_000),
			tax_status: "added",
			tax: CAD(390_000),
			total: CAD(3_390_000),
			valid_until: day(30),
			lines: [
				line("Framing and insulation", "600", "sq ft", 1800, 1_080_000),
				line("Drywall, tape and paint", "600", "sq ft", 1500, 900_000),
				line("Laminate flooring, installed", "600", "sq ft", 1200, 720_000),
				line("Bathroom rough-in", "1", "job", 300_000, 300_000),
			],
		},
		{
			id: U(201),
			number: 2031,
			version: 1,
			state: "accepted",
			title: "Kitchen renovation",
			notes: null,
			contact_id: "c_okafor",
			contact: "Ada Okafor",
			job_id: "j_okafor",
			subtotal: CAD(2_168_142),
			tax_status: "added",
			tax: CAD(281_858),
			total: CAD(2_450_000),
			valid_until: null,
			lines: [line("Kitchen renovation, as agreed", "1", "job", 2_168_142, 2_168_142)],
		},
		{
			id: U(205),
			number: 2036,
			version: 1,
			state: "sent",
			title: "Deck rebuild, cedar",
			notes: null,
			contact_id: "c_cho",
			contact: "The Nguyens",
			job_id: null,
			subtotal: CAD(1_150_000),
			tax_status: "unknown",
			tax: null,
			total: CAD(1_150_000),
			valid_until: day(12),
			lines: [line("Cedar deck, 16x12 ft", "1", "job", 1_150_000, 1_150_000)],
		},
		{
			id: U(206),
			number: 2033,
			version: 1,
			state: "approved",
			title: "Powder room refresh",
			notes: null,
			contact_id: "c_cho",
			contact: "Hannah Cho",
			job_id: null,
			subtotal: CAD(420_000),
			tax_status: "added",
			tax: CAD(54_600),
			total: CAD(474_600),
			valid_until: day(20),
			lines: [line("Vanity, toilet and tile", "1", "job", 420_000, 420_000)],
		},
	];
	const inv = (
		id: number,
		number: number,
		state: string,
		kind: string,
		title: string,
		contact_id: string,
		contact: string | null,
		job_id: string | null,
		total: number,
		paid: number,
		dueDays: number | null,
		issuedDays: number | null,
	): Invoice => ({
		id: U(id),
		number,
		state,
		kind,
		title,
		contact_id,
		contact,
		job_id,
		subtotal: CAD(Math.round(total / 1.13)),
		tax_status: "added",
		tax: CAD(total - Math.round(total / 1.13)),
		credited: CAD(0),
		total: CAD(total),
		paid: CAD(paid),
		balance: CAD(total - paid),
		due_at: dueDays === null ? null : day(dueDays),
		issued_at: issuedDays === null ? null : day(issuedDays),
		overdue: dueDays !== null && dueDays < 0 && total - paid > 0 && state !== "draft",
		disputed: false,
		lines: [{ description: title, unit: "job", quantity: "1", unit_price: CAD(Math.round(total / 1.13)), amount: CAD(Math.round(total / 1.13)) }],
		payments:
			paid > 0
				? [{ id: U(id + 50), amount: CAD(paid), method: "e_transfer", received_at: day((issuedDays ?? 0) + 3), reversed: false, reverses_id: null }]
				: [],
	});
	const invoices: Invoice[] = [
		inv(100, 1043, "part_paid", "final", "Deck rebuild, final", "c_lindqvist", "Erik Lindqvist", "j_lindqvist", 1_060_000, 742_000, -12, -42),
		inv(102, 1047, "part_paid", "progress", "Bathroom remodel, progress 1", "c_cho", "Hannah Cho", "j_cho", 546_000, 366_000, -3, -33),
		inv(103, 1051, "issued", "progress", "Kitchen renovation, progress 2", "c_okafor", "Ada Okafor", "j_okafor", 650_000, 0, 6, -24),
		inv(104, 1052, "issued", "other", "Leak inspection", "c_raman", "Priya Raman", "j_raman", 48_250, 0, 14, -1),
		inv(101, 1049, "paid", "deposit", "Kitchen renovation, deposit", "c_okafor", "Ada Okafor", "j_okafor", 735_000, 735_000, -20, -50),
		inv(105, 1055, "draft", "final", "Kitchen renovation, final", "c_okafor", "Ada Okafor", "j_okafor", 1_065_000, 0, null, null),
	];
	const S = (id: number, title: string, state: string, asking: number | null, extra: Partial<StockDetail> = {}): StockDetail => ({
		id: U(id),
		title,
		state,
		category: null,
		condition: null,
		measurements: null,
		location: null,
		owner_words: null,
		quantity: { on_hand: 1, held: 0, sold: 0, returned: 0 },
		asking: asking === null ? null : CAD(asking),
		unit_cost: null,
		confirmed_at: day(-30),
		photos: [],
		movements: [{ kind: "received", at: day(-30) }],
		...extra,
	});
	const stock: StockDetail[] = [
		S(1101, "Shaker cabinet set, white, 10 pieces (ex-showroom)", "listed", 240_000, {
			category: "Cabinets",
			condition: "Like new",
			measurements: "Base 3 m run, uppers 2.4 m",
			location: "Shop, bay 2",
			owner_words: "Showroom set from the Okafor supplier, never installed",
			unit_cost: CAD(90_000),
			photos: [
				{ id: "ph1", media_type: "image/jpeg", at: day(-30) },
				{ id: "ph2", media_type: "image/jpeg", at: day(-30) },
			],
		}),
		S(1102, "Quartz offcut, 1.2 m, grey veined", "held", 32_500, {
			category: "Stone",
			condition: "New",
			measurements: "1200 x 640 x 20 mm",
			quantity: { on_hand: 1, held: 1, sold: 0, returned: 0 },
			movements: [
				{ kind: "received", at: day(-30) },
				{ kind: "hold", at: day(-2) },
			],
		}),
		S(1103, "Cordless mitre saw, 254 mm, lightly used", "listed", 41_000, { category: "Tools", condition: "Good" }),
		S(1104, "Engineered oak flooring, 14 boxes", "confirmed", null, { quantity: { on_hand: 14, held: 0, sold: 0, returned: 0 } }),
		S(1105, "Vanity with vessel sink, 900 mm", "sold", 55_000, {
			quantity: { on_hand: 0, held: 0, sold: 1, returned: 0 },
			movements: [
				{ kind: "received", at: day(-40) },
				{ kind: "sale", at: day(-5) },
			],
		}),
	];
	const requests: StockRequest[] = [
		{
			id: U(1301),
			status: "pending_owner_approval",
			hold_ends: null,
			product: "Shaker cabinet set, white, 10 pieces",
			quantity: 1,
			kind: "hold",
			unit_price: CAD(225_000),
			at: ago(240),
			needs_face_id: true,
		},
		{
			id: U(1302),
			status: "pending_owner_approval",
			hold_ends: null,
			product: "Cordless mitre saw, 254 mm",
			quantity: 1,
			kind: "purchase",
			unit_price: CAD(38_000),
			at: ago(30),
			needs_face_id: true,
		},
		{
			id: U(1303),
			status: "approved",
			hold_ends: day(2),
			product: "Quartz offcut, 1.2 m, grey veined",
			quantity: 1,
			kind: "hold",
			unit_price: CAD(32_500),
			at: day(-2),
			needs_face_id: true,
		},
	];
	return {
		threads,
		messages,
		others,
		automations,
		tasks: new Map(),
		ownerTasks,
		alerts,
		questions,
		contacts,
		calls,
		estimates,
		invoices,
		stock,
		stockAsking: new Map([
			[U(1101), { offers: 2 }],
			[U(1102), { offers: 1 }],
		]),
		requests,
		seq: 0,
		lastEvent: 1,
		jobPhotos: new Map(),
	};
}

export type { ThreadItem };
