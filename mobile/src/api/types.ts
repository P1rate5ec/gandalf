// Shapes of the phone API, contract v1 (docs/mobile/api-contract.md). Keep in step with that file:
// a change here is a change to the contract. Times are ISO 8601 UTC strings; money is integer
// minor units with a currency. The app formats both and never computes prices.

export type Money = { minor: number; currency: string };

export type DriverState = "on" | "simulated" | "off";

export type Me = {
	device_id: string;
	device_name: string;
	business: { name: string | null; timezone: string; phone: string | null };
	/** True while nothing real can be sent. */
	simulation: boolean;
	drivers: { name: string; state: DriverState }[];
};

export type TabLink = {
	tab: "approve" | "inbox" | "jobs" | "money" | "ask";
	id?: string;
};

export type NeedsYou = {
	id: string;
	kind: "approval" | "question" | "callback" | "lead" | "estimate" | "invoice" | "task";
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

export type Approval = {
	id: string;
	kind: string;
	title: string;
	summary: string;
	/** The exact bytes that will be acted on, never cut. */
	payload: string;
	payload_sha256: string;
	expires_at: string;
	money?: Money;
	/** True when money moves, something is deleted, or something is sent to a customer. */
	needs_face_id: boolean;
};

export type ApprovalAnswer = "approve" | "decline";
export type ApprovalOutcome = "approved" | "declined" | "changed" | "expired";

export type AskState =
	| "running"
	| "waiting_approval"
	| "waiting_owner"
	| "done"
	| "failed"
	| "stopped";

export type AskStep = { kind: string; text: string; at: string };

export type AskTask = {
	task_id: string;
	conversation_id: string;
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

/** The `GET /money` screen shape (the contract calls it Money; renamed to keep `Money` the amount). */
export type MoneyView = {
	owed_to_you: Money;
	overdue: Money;
	paid_this_month: Money;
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

export type GandalfEvent = { id: number; kind: string; speak: string; link?: TabLink };

export type ApiErrorBody = { error: string; message?: string };

/** Every call the app makes. The real client and the mock both implement it. */
export interface GandalfApi {
	healthz(): Promise<{ ok: boolean; version: number }>;
	pair(code: string, deviceName: string): Promise<{ device_id: string; token: string }>;
	me(): Promise<Me>;
	today(): Promise<Today>;
	inbox(): Promise<{ threads: ThreadSummary[] }>;
	thread(contactId: string): Promise<Thread>;
	approvals(): Promise<{ approvals: Approval[] }>;
	answerApproval(
		id: string,
		answer: ApprovalAnswer,
		shownSha256: string,
	): Promise<{ outcome: ApprovalOutcome }>;
	ask(text: string, conversationId?: string): Promise<{ task_id: string; conversation_id: string }>;
	askTask(taskId: string): Promise<AskTask>;
	stopAsk(taskId: string): Promise<{ stopped: boolean }>;
	jobs(): Promise<{ jobs: JobSummary[] }>;
	job(id: string): Promise<Job>;
	money(): Promise<MoneyView>;
	stock(): Promise<{ items: StockItem[] }>;
	automations(): Promise<{ automations: Automation[] }>;
	switchAutomation(num: number, on: boolean): Promise<Automation>;
	events(after: number): Promise<{ events: GandalfEvent[]; last_id: number }>;
	stopEverything(): Promise<{ stopped: true }>;
}
