import type { ChatsApi } from "./chats";
import type { FieldApi, Replay } from "./field";
import type { JobschedApi } from "./jobsched";
import type { LiveCallsApi } from "./livecalls";
import type { ImportView, PracticeCall, PracticeList, SetupView, WebsiteFact } from "./onboard";

import type { QuotesApi } from "./quotes";
import type { RoutinesApi } from "./routines";
import type { StyleOverrides, StylePreview, StyleView } from "./style";
// Shapes of the phone API: contract v1 "as built" and v2 (docs/mobile/api-contract.md). Keep in
// step with that file: a change here is a change to the contract. Times are ISO 8601 UTC strings; money is integer
// minor units with a currency. The app formats both and never computes prices.

import type { PushVoiceApi } from "./pushvoice";
import type { ReviewsApi } from "./reviews";
import type { LeadWonSuggestion, UsageApi } from "./usage";

export type Money = { minor: number; currency: string };

export type DriverState = "on" | "simulated" | "off";

export type Me = {
	device_id: string;
	device_name: string;
	business: { name: string | null; timezone: string; phone: string | null };
	/**
	 * True while nothing real can be sent. Since 2026-12-13 the computer says true unless sending is
	 * positively on (review m3); the app treats anything but `false` as simulation.
	 */
	simulation: boolean;
	/** Whether sending is on, when the computer says (review m3). `not_known`: a stale or unreadable heartbeat. */
	sending?: "on" | "off" | "not_known";
	drivers: { name: string; state: DriverState }[];
};

/**
 * Where a link points. Since 2026-12-13 every `/today` link carries an `id`, and `tasks`, `alerts`
 * and `unanswered` are tabs too. A tab the app doesn't know falls back to Today.
 */
export type TabLink = {
	tab: "approve" | "inbox" | "jobs" | "money" | "ask" | "tasks" | "alerts" | "unanswered" | "quotes" | "reviews" | (string & {});
	id?: string;
};

export type NeedsYou = {
	id: string;
	kind: "approval" | "question" | "callback" | "lead" | "estimate" | "invoice" | "task" | "alert" | "unanswered";
	title: string;
	detail: string;
	at: string;
	link: TabLink;
};

export type Appointment = {
	id: string;
	contact: string;
	what: string;
	starts_at: string;
	address: string | null;
};

export type Today = {
	greeting: string;
	brief: string;
	needs_you: NeedsYou[];
	appointments: Appointment[];
	counts: {
		calls_today: number;
		new_leads: number;
		approvals: number;
		unpaid_invoices: number;
		/** Unacknowledged owner alerts (since 2026-12-13; absent from an older computer). */
		alerts?: number;
		/** Open unanswered caller questions (since 2026-12-13). */
		unanswered?: number;
	};
};

export type Channel = "call" | "sms" | "whatsapp" | "email" | "web_chat";

export type ThreadSummary = {
	contact_id: string;
	name: string | null;
	phone: string | null;
	last_channel: Channel;
	last_text: string;
	last_at: string;
	unread: boolean;
	needs_reply: boolean;
};

export type ItemState = "draft" | "awaiting_approval" | "sent" | "simulated" | "failed";

export type ThreadItem = {
	id: string;
	channel: Channel;
	direction: "in" | "out" | "note";
	text: string;
	at: string;
	state?: ItemState;
};

export type Contact = {
	id: string;
	name: string | null;
	phone: string | null;
	email: string | null;
	address: string | null;
};

export type Thread = {
	contact: Contact;
	items: ThreadItem[];
	open_jobs: JobSummary[];
};

/** As built: `assistant`, `message`, `follow_up`, `campaign`. Other words are shown as they come. */
export type ApprovalKind = "assistant" | "message" | "follow_up" | "campaign" | "connection" | "review";

export type Approval = {
	/** `<kind>:<uuid>`, e.g. `message:4f0c…`. */
	id: string;
	kind: ApprovalKind | (string & {});
	title: string;
	summary: string;
	/** The exact bytes that will be acted on, never cut. */
	payload: string;
	payload_sha256: string;
	/** Null: it waits until answered (an outgoing message). */
	expires_at: string | null;
	money?: Money;
	/** True when money moves, something is deleted, or something is sent to a customer. */
	needs_face_id: boolean;
};

export type ApprovalAnswer = "approve" | "decline";
/** `refused` is accepted too, in case the computer answers a refusal as an outcome (nothing was done). */
export type ApprovalOutcome = "approved" | "declined" | "changed" | "expired" | "refused";
/**
 * The computer's refusals of `POST /approvals/:id` (4xx/5xx with these error codes). `refused`: the
 * computer would not do it for another reason (review m7; it no longer reports those as `changed`).
 */
export type ApprovalRefusal = "not_found" | "already_answered" | "unavailable" | "holds_card" | "refused";

export type AskState = "running" | "waiting_approval" | "waiting_owner" | "done" | "failed" | "stopped";

export type AskStep = { kind: string; text: string; at: string };

export type AskTask = {
	task_id: string;
	conversation_id: string | null;
	state: AskState;
	reply: string | null;
	steps: AskStep[];
};

export type JobSummary = {
	id: string;
	title: string;
	contact: string | null;
	stage: string;
	next_date: string | null;
	value: Money | null;
};

export type Job = JobSummary & {
	address: string | null;
	notes: string[];
	estimates: { id: string; number: string; total: Money; state: string }[];
	invoices: {
		id: string;
		number: string;
		total: Money;
		balance: Money;
		state: string;
		due_at: string | null;
	}[];
	photos: { id: string; caption: string | null; at: string }[];
};

/**
 * The `GET /money` screen shape (the contract calls it Money; renamed to keep `Money` the amount).
 * As built, a sum is null when the office cannot total it or no currency is set ("Not known").
 */
export type MoneyView = {
	owed_to_you: Money | null;
	overdue: Money | null;
	paid_this_month: Money | null;
	invoices: {
		id: string;
		number: string;
		contact: string | null;
		balance: Money;
		due_at: string | null;
		overdue: boolean;
	}[];
};

export type StockItem = {
	id: string;
	title: string;
	state: string;
	asking: Money | null;
	offers: number;
};

export type Automation = {
	number: number;
	name: string;
	plain: string;
	group: string;
	on: boolean;
	runnable: boolean;
	last_run_at: string | null;
};

/** `GET /healthz`: the highest version served, and (since 2026-12-13) every version served. */
export type Health = { ok: boolean; version: number; versions?: number[] };

/**
 * `POST /stop-everything`. As first built `{ stopped: true }`; after review m4 it also counts what
 * stopped in the API's own process (`stopped_here`) and what another process will stop at its next
 * beat (`pending_elsewhere`). Read defensively: any count may be missing.
 */
export type StopResult = { stopped: boolean | number; stopped_here?: number; pending_elsewhere?: number };

export type GandalfEvent = { id: number; kind: string; speak: string; link?: TabLink };

export type ApiErrorBody = { error: string; message?: string };

// ---------------------------------------------------------------------------------------------
// v2

export type CallSummary = {
	id: string;
	started_at: string;
	ended_at: string | null;
	direction: "in" | "out";
	from: string | null;
	contact_id: string | null;
	contact: string | null;
	urgent: boolean;
	simulated: boolean;
	end_reason: string | null;
	/** D-188: why code screened it as spam ("blocked_number", "repeat_caller", "spam_phrase"); null when not. Older servers omit it. */
	spam?: string | null;
};

/** D-188: the spam part of a call's page. */
export type CallSpam = {
	reason: string | null;
	/** Code's words for the reason; null when the call is not spam. */
	words: string | null;
	/** The number this call came from is blocked now. */
	blocked: boolean;
	/** False on an urgent call or one with no number. */
	can_block: boolean;
};

export type SpamActionResult = { first: boolean; spam: CallSpam | null } & ({ blocked: boolean } | { cleared: true });

export type Call = Omit<CallSummary, "spam"> & {
	/** Older servers omit it. */
	spam?: CallSpam | null;
	note: { left: string | null; summary: string | null; ended: boolean };
	turns: { role: "caller" | "assistant"; text: string; at: string }[];
};

export type ContactSummary = { id: string; name: string | null; phone: string | null; email: string | null; created_at: string };

export type ContactDetail = {
	id: string;
	name: string | null;
	phone: string | null;
	email: string | null;
	address: string | null;
	notes: string | null;
	jobs: JobSummary[];
	calls: { id: string; started_at: string; urgent: boolean }[];
};

export type Lead = {
	id: string;
	created_at: string;
	kind: string;
	status: string;
	contact: string | null;
	job_type: string | null;
	where: string | null;
	when: string | null;
	budget: string | null;
	details: string | null;
	verified: boolean;
	call_id: string | null;
	/** Where it came from (D-187), e.g. "phone" or "homestars"; null when not recorded. Older servers omit it. */
	source?: string | null;
	/** Fixed words for the source from the server ("HomeStars", "Unknown"). */
	source_words?: string;
};

export type Visit = { id: string; starts_at: string; ends_at: string; status: string; what: string | null; contact: string | null };

export type Task = {
	id: string;
	kind: string;
	status: string;
	priority: string;
	title: string;
	body: string | null;
	created_at: string;
	/** Sent back as `seen.updated_at` when closing: the computer answers `409 changed` if it moved. */
	updated_at: string;
	call_id: string | null;
};

/** What the phone saw of a task when closing it (required since 2026-12-13). */
export type SeenTask = { updated_at: string };

export type UnansweredQuestion = {
	id: string;
	kind: string;
	label: string;
	count: number;
	first_at: string;
	last_at: string;
	example_call_id: string | null;
};

export type OwnerAlert = {
	id: string;
	kind: string;
	status: string;
	call_id: string | null;
	task_id: string | null;
	at: string;
	acknowledged_at: string | null;
};

export type WrittenChannel = "sms" | "email";
export type DocChannel = "sms" | "email" | "paper" | "in_person";

/** `body` and `styled` since the style section (D-155): the words that wait, after his style. */
export type DraftResult = { approval_id: string; state: "awaiting_approval"; body?: string; styled?: boolean };
export type ChangeResult = { outcome: "changed_words"; approval_id: string } | { outcome: "changed" };

export type Line = { description: string; unit: string; quantity: string; unit_price: Money; amount: Money };

export type EstimateSummary = {
	id: string;
	number: number;
	version: number;
	state: string;
	title: string;
	contact: string | null;
	job_id: string | null;
	total: Money;
	valid_until: string | null;
	sent_at: string | null;
};

export type Estimate = {
	id: string;
	number: number;
	version: number;
	state: string;
	title: string;
	notes: string | null;
	/** Since lane quotes (D-166); older computers leave it out. */
	terms?: string | null;
	contact_id: string;
	contact: string | null;
	job_id: string | null;
	subtotal: Money;
	tax_status: "unknown" | "included" | "added";
	tax: Money | null;
	total: Money;
	valid_until: string | null;
	lines: Line[];
	/** Lane settler (FL-273): "Mark lead won" once accepted while the lead is open; older computers leave it out. */
	suggestion?: LeadWonSuggestion | null;
};

/** What the phone saw of a document; the computer refuses (`409 changed`) if it says something else now. */
export type SeenEstimate = { version: number; total_minor: number; number: number };
export type SeenInvoice = { total_minor: number; number: number };
export type EstimateStep = "approved" | "accepted" | "declined" | "expired";

export type InvoiceSummary = {
	id: string;
	number: number;
	state: string;
	kind: string;
	title: string;
	contact: string | null;
	job_id: string | null;
	total: Money;
	balance: Money;
	due_at: string | null;
	overdue: boolean;
	disputed: boolean;
};

export type Payment = { id: string; amount: Money; method: string; received_at: string; reversed: boolean; reverses_id: string | null };

/**
 * Online payment by link (contract section "payments", D-181). `waiting`: its message is in Approve;
 * `approved`: approved, not delivered yet; `sent`: delivered; `paid_online`: paid on the provider's
 * page and recorded on the invoice; `paid_unapplied`: paid there but NOT recorded (the owner looks).
 */
export type PayLinkState = "none" | "waiting" | "approved" | "sent" | "expired" | "paid_online" | "paid_unapplied";
export type PayLink = {
	state: PayLinkState;
	/** A payment provider is set up on the computer: "Send pay link" can work. */
	available: boolean;
	amount: Money | null;
	created_at: string | null;
	expires_at: string | null;
	settled_at: string | null;
	/** False: a payment came in on it that the owner has not looked at. */
	seen: boolean;
};
export type PayLinkChannel = "sms" | "email";

export type Invoice = {
	id: string;
	number: number;
	state: string;
	kind: string;
	title: string;
	contact_id: string;
	contact: string | null;
	job_id: string | null;
	subtotal: Money;
	tax_status: string;
	tax: Money | null;
	credited: Money;
	total: Money;
	paid: Money;
	balance: Money;
	due_at: string | null;
	issued_at: string | null;
	overdue: boolean;
	disputed: boolean;
	lines: Line[];
	payments: Payment[];
	/** Absent on a computer from before online payment (2026-12-19). */
	pay_link?: PayLink;
};

export type PaymentMethod = "cash" | "cheque" | "e_transfer" | "bank_transfer" | "other";

export type StockDetail = {
	id: string;
	title: string;
	state: string;
	category: string | null;
	condition: string | null;
	measurements: string | null;
	location: string | null;
	owner_words: string | null;
	quantity: { on_hand: number; held: number; sold: number; returned: number };
	asking: Money | null;
	unit_cost: Money | null;
	confirmed_at: string | null;
	photos: { id: string; media_type: string; at: string }[];
	movements: { kind: string; at: string }[];
};

/** `GET /stock/requests?status=` (2026-12-13). Without `status` the computer lists `pending_owner_approval`. */
export type StockRequestStatus = "pending_owner_approval" | "approved" | "rejected" | "cancelled" | "fulfilled" | "open" | "all";

export type StockRequest = {
	id: string;
	/** Each row's own status (`pending_owner_approval`, `approved`, …); absent from an older computer. */
	status?: string;
	/** When an approved hold ends, else null. */
	hold_ends?: string | null;
	product: string;
	quantity: number;
	kind: string;
	unit_price: Money | null;
	at: string;
	needs_face_id: true;
};

/** What a yes or a cancel covers: sent back so the computer can refuse if it changed. */
export type SeenRequest = { quantity: number; unit_price_minor: number | null; currency: string | null };

/** A photo ready to upload: already resized and re-encoded on the phone. */
export type PhotoUpload = {
	uri: string;
	name: string;
	type: "image/jpeg" | "image/png" | "image/webp";
	/** Bytes, when known; the client refuses more than 8 MB before sending. */
	size: number | null;
	/** Web: the bytes themselves. Native uploads by `uri`. */
	blob?: Blob;
};

/** Where a photo belongs: a stock item's or a job's. */
export type PhotoOwner = "stock" | "jobs";

/** A photo's bytes as a `data:` URI the image component can show (fetched with the bearer header). */
export type LoadedPhoto = { uri: string; type: "image/jpeg" | "image/png" | "image/webp"; bytes: number };

export type JobPhotoStage = "before" | "during" | "after" | "issue" | "delivery";

export type AssistantQuestion = { id: string; from: string; question: string };

export type TryResult = { simulated: number; awaiting_approval: number; owner_tasks: number; note: string };
export type RunResult = { simulated: number; awaiting_approval: number; skipped: number; failed: number; note: string };

/** Section "connections" (D-157): Gmail, Google Calendar, QuickBooks Online. */
export type ConnectionName = "gmail" | "calendar" | "quickbooks" | "google_business";
export type ConnectionState = "not_connected" | "off" | "on" | "needs_reconnect";
export type ConnectionUse = { key: string; title: string; plain: string; on: boolean; granted: boolean };
export type Connection = {
	name: ConnectionName | (string & {});
	title: string;
	about: string;
	state: ConnectionState;
	account: string | null;
	uses: ConnectionUse[];
	scopes: string[];
	settings: {
		gmail_label: string | null;
		calendars: number;
		write_calendar: string | null;
		environment: "sandbox" | "production" | null;
		/** Google reviews: the business whose reviews are read (section "reviews"); absent on an older computer. */
		business?: string | null;
	};
	connected_at: string | null;
	last_sync_at: string | null;
	last_sync: "ok" | "failed" | "never";
	last_sync_note: string | null;
	/** What to run on the computer to connect it; connecting never happens on the phone. */
	connect_command: string;
	/** Drafts from it waiting in Approve. */
	waiting: number;
};
export type ConnectionsList = { connections: Connection[]; how_to_connect: string; can_reach_providers: boolean };
export type ConnectionSync = { outcome: "ok" | "failed" | "skipped"; note: string; connection: Connection };
export type ConnectionGone = {
	disconnected: true;
	revoked: "revoked" | "shared_grant_kept" | "already_gone" | "failed" | "no_grant" | "not_set_up";
	note: string;
};
export type QuickBooksInvoice = {
	id: string;
	number: string | null;
	customer: string | null;
	balance: Money;
	total: Money;
	due_on: string | null;
	overdue: boolean;
};

/** Every call the app makes. The real client and the mock both implement it. */
export interface GandalfApi extends RoutinesApi, PushVoiceApi, LiveCallsApi, QuotesApi, ReviewsApi, FieldApi, ChatsApi, UsageApi, JobschedApi {
	healthz(): Promise<Health>;
	pair(code: string, deviceName: string): Promise<{ device_id: string; token: string }>;
	me(): Promise<Me>;
	today(): Promise<Today>;
	inbox(): Promise<{ threads: ThreadSummary[] }>;
	thread(contactId: string): Promise<Thread>;
	approvals(): Promise<{ approvals: Approval[]; unreadable?: string[] }>;
	answerApproval(id: string, answer: ApprovalAnswer, shownSha256: string): Promise<{ outcome: ApprovalOutcome }>;
	ask(text: string, conversationId?: string): Promise<{ task_id: string; conversation_id: string | null }>;
	askTask(taskId: string): Promise<AskTask>;
	stopAsk(taskId: string): Promise<{ stopped: boolean }>;
	jobs(): Promise<{ jobs: JobSummary[] }>;
	job(id: string): Promise<Job>;
	money(): Promise<MoneyView>;
	stock(): Promise<{ items: StockItem[] }>;
	automations(): Promise<{ automations: Automation[] }>;
	switchAutomation(num: number, on: boolean): Promise<Automation>;
	/** Without `after`: no events, and the id to start from (as built). */
	events(after?: number): Promise<{ events: GandalfEvent[]; last_id: number }>;
	stopEverything(): Promise<StopResult>;
	/** `POST /unpair`: revokes this phone's own token on the computer (review n4). */
	unpairSelf(): Promise<{ unpaired: boolean }>;

	// v2
	calls(before?: string): Promise<{ calls: CallSummary[]; next_before: string | null }>;
	call(id: string): Promise<Call>;
	/** D-188: block or unblock the number a call came from; say a screened call is not spam. */
	blockNumber(callId: string): Promise<SpamActionResult>;
	unblockNumber(callId: string): Promise<SpamActionResult>;
	callNotSpam(callId: string): Promise<SpamActionResult>;
	contacts(q?: string): Promise<{ contacts: ContactSummary[] }>;
	contact(id: string): Promise<ContactDetail>;
	editContact(id: string, change: { name?: string; notes?: string }): Promise<ContactDetail>;
	leads(): Promise<{ leads: Lead[] }>;
	appointments(): Promise<{ appointments: Visit[] }>;
	tasks(): Promise<{ tasks: Task[] }>;
	/** A safe action (lane field): `opts.key` is sent as the Idempotency-Key. */
	closeTask(id: string, seen: SeenTask, opts?: Replay): Promise<{ closed: true }>;
	unanswered(): Promise<{ questions: UnansweredQuestion[] }>;
	alerts(): Promise<{ alerts: OwnerAlert[] }>;
	ackAlert(id: string, opts?: Replay): Promise<{ acknowledged: true; first: boolean }>;
	draftMessage(contactId: string, channel: WrittenChannel, body: string, opts?: Replay): Promise<DraftResult>;
	changeMessage(messageId: string, shownSha256: string, body: string): Promise<ChangeResult>;
	estimates(): Promise<{ estimates: EstimateSummary[] }>;
	estimate(id: string): Promise<Estimate>;
	sendEstimate(
		id: string,
		seen: SeenEstimate,
		channel: DocChannel,
		byOwner: boolean,
	): Promise<{ estimate_id: string; message_id: string | null; quote_event_id?: string | null }>;
	stepEstimate(id: string, seen: SeenEstimate, to: EstimateStep): Promise<{ estimate_id: string; state: string }>;
	invoices(): Promise<{ invoices: InvoiceSummary[] }>;
	invoice(id: string): Promise<Invoice>;
	issueInvoice(
		id: string,
		seen: SeenInvoice,
		dueOn: string,
		channel: DocChannel,
		byOwner: boolean,
	): Promise<{ invoice_id: string; message_id?: string | null }>;
	recordPayment(
		id: string,
		seen: SeenInvoice,
		amount: Money,
		method: PaymentMethod,
		receivedOn: string,
	): Promise<{ payment_id: string; state: string; due_minor: number; due: Money }>;
	voidInvoice(id: string, seen: SeenInvoice): Promise<{ invoice_id: string }>;
	disputeInvoice(id: string, disputed: boolean): Promise<{ invoice_id: string }>;
	sendPayLink(
		id: string,
		seen: SeenInvoice,
		balanceMinor: number,
		channel: PayLinkChannel,
	): Promise<{ invoice_id: string; link_id: string; message_id: string; amount: Money; expires_at: string }>;
	payLinkSeen(id: string): Promise<{ seen: number }>;
	stockItem(id: string): Promise<StockDetail>;
	/** `GET /stock/:id/photos/:photo_id` or `GET /jobs/:id/photos/:photo_id`, with the token in the header, never in a URL. */
	photo(owner: PhotoOwner, ownerId: string, photoId: string): Promise<LoadedPhoto>;
	/** `POST /jobs/:id/photos` (multipart `photo`, `stage`, `caption`). */
	addJobPhoto(id: string, photo: PhotoUpload, stage: JobPhotoStage, caption: string, opts?: Replay): Promise<{ job_id: string; photo_id: string }>;
	stockIntake(photo: PhotoUpload, words: string, opts?: Replay): Promise<{ item_id: string; photo_id: string; state: "proposed"; note: string }>;
	addStockPhoto(id: string, photo: PhotoUpload): Promise<{ item_id: string; photo_id: string }>;
	stockRequests(status?: StockRequestStatus): Promise<{ requests: StockRequest[] }>;
	decideStockRequest(id: string, answer: ApprovalAnswer, seen: SeenRequest, holdUntil?: string): Promise<{ outcome: "approved" | "declined"; held: number }>;
	cancelStockRequest(id: string, seen: SeenRequest): Promise<{ outcome: "cancelled"; released: number }>;
	askQuestions(): Promise<{ questions: AssistantQuestion[] }>;
	answerAskQuestion(id: string, answer: string): Promise<{ answered: true }>;
	tryAutomation(num: number): Promise<TryResult>;
	runAutomations(): Promise<RunResult>;

	// style (D-155)
	style(): Promise<StyleView>;
	saveStyle(overrides: StyleOverrides): Promise<StyleView>;
	switchStyle(on: boolean): Promise<StyleView>;
	resetStyle(): Promise<StyleView>;
	addStyleSample(text: string): Promise<StyleView>;
	previewStyle(text: string, channel: WrittenChannel): Promise<StylePreview>;
	// connections (D-157)
	connections(): Promise<ConnectionsList>;
	switchConnection(name: string, on: boolean): Promise<Connection>;
	setConnectionUses(name: string, uses: string[]): Promise<Connection>;
	syncConnection(name: string): Promise<ConnectionSync>;
	disconnectConnection(name: string): Promise<ConnectionGone>;
	quickBooksInvoices(): Promise<{ invoices: QuickBooksInvoice[]; as_of: string | null }>;
	// onboard (D-164)
	setup(): Promise<SetupView>;
	websiteImport(): Promise<ImportView>;
	importWebsite(address: string): Promise<ImportView>;
	acceptFact(fact: WebsiteFact): Promise<{ fact: WebsiteFact | null; note: string }>;
	rejectFact(id: string): Promise<{ fact: WebsiteFact | null }>;
	practiceQuestions(): Promise<PracticeList>;
	practiceCall(name: string): Promise<PracticeCall>;
}
