import { bytesToBase64 } from "../lib/base64";
import { checkAddress, originOf } from "./address";
import type { AskConversationPage, AskConversationView } from "./chats";
import { type JobNote, type JobNoteAdded, type NoteSource, REPLAY_KEY, type Replay } from "./field";
import type { ChecklistAdded, ChecklistTicked, ClockedIn, ClockedOut, JobChecklist, JobTime, TimeEntry } from "./jobsched";
import type { LiveAsked, LiveCallSummary, LiveCallView, ReplyDrafted, TextBackSending, TextBackView } from "./livecalls";
import type { ImportView, PracticeCall, PracticeList, SetupView, WebsiteFact } from "./onboard";
import type { AudioSourceSpec, AudioUpload, Heard, PushStatus, VoiceStatus } from "./pushvoice";
import type {
	BuilderLine,
	NewQuote,
	PriceBookItem,
	Priced,
	QuoteAnswer,
	QuoteDraft,
	QuoteForEdit,
	QuoteMade,
	QuotePreview,
	QuoteRevision,
	QuoteSubjects,
	QuoteTemplate,
	QuoteTemplateDetail,
} from "./quotes";
import type { Report, ReportPeriod, Review, ReviewsView, WeeklyBrief } from "./reviews";
import type { Routine, RoutineProposal, RoutineRun } from "./routines";
import type { StyleOverrides, StylePreview, StyleView } from "./style";
import type {
	ApiErrorBody,
	Approval,
	ApprovalAnswer,
	ApprovalOutcome,
	AskTask,
	AssistantQuestion,
	Automation,
	Call,
	CallSummary,
	ChangeResult,
	Connection,
	ConnectionGone,
	ConnectionSync,
	ConnectionsList,
	ContactDetail,
	ContactSummary,
	DocChannel,
	DraftResult,
	Estimate,
	EstimateStep,
	EstimateSummary,
	GandalfApi,
	GandalfEvent,
	Health,
	Invoice,
	InvoiceSummary,
	Job,
	JobPhotoStage,
	JobSummary,
	Lead,
	LoadedPhoto,
	Me,
	Money,
	MoneyView,
	OwnerAlert,
	PayLinkChannel,
	PaymentMethod,
	PhotoOwner,
	PhotoUpload,
	QuickBooksInvoice,
	RunResult,
	SeenEstimate,
	SeenInvoice,
	SeenRequest,
	SeenTask,
	SpamActionResult,
	StockDetail,
	StockItem,
	StockRequest,
	StockRequestStatus,
	StopResult,
	Task,
	Thread,
	ThreadSummary,
	Today,
	TryResult,
	UnansweredQuestion,
	Visit,
	WrittenChannel,
} from "./types";
import type { Usage } from "./usage";

/** The computer refuses a photo over 8 MB (contract v2); the phone refuses it first. */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** A caption the computer keeps: at most 300 characters. */
export const MAX_CAPTION = 300;

/** The picture's own first bytes say what it is; the phone shows only JPEG, PNG or WebP. */
export function sniffImage(b: Uint8Array): LoadedPhoto["type"] | null {
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)
		return "image/png";
	if (b.length >= 12 && String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === "RIFF" && String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!) === "WEBP")
		return "image/webp";
	return null;
}

/** Why a call failed, in a form the screens can act on. */
export type ApiErrorKind = "unpaired" | "offline" | "server" | "bad_answer" | "local";

export class ApiError extends Error {
	readonly kind: ApiErrorKind;
	readonly status: number | null;
	readonly code: string;

	constructor(kind: ApiErrorKind, code: string, message: string, status: number | null) {
		super(message);
		this.name = "ApiError";
		this.kind = kind;
		this.code = code;
		this.status = status;
	}
}

export function isApiError(e: unknown): e is ApiError {
	return e instanceof ApiError;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ClientOptions = {
	/** Base URL including `/m/v1`, without a trailing slash. */
	baseUrl: string;
	/** Device token; never logged. Null before pairing. */
	token: string | null;
	/** Called once whenever the computer answers 401 (unknown or revoked token). */
	onUnpaired?: () => void;
	fetch?: FetchLike;
	/** Milliseconds before a call counts as offline. */
	timeoutMs?: number;
};

/**
 * The computer's address as `<scheme>://<host>[:port]/…/m/v1`, by the one address rule
 * (`./address.ts`): https, or http only to the computer itself or a private IPv4 address; no user
 * name, query or fragment. Throws a `local` ApiError (`bad_address`) otherwise.
 */
export function normalizeBaseUrl(raw: string): string {
	const c = checkAddress(raw);
	if (!c.ok) throw new ApiError("local", "bad_address", c.why, null);
	return c.url;
}

const PLAIN: Record<ApiErrorKind, string> = {
	unpaired: "This phone is no longer paired with your computer.",
	offline: "Can't reach your computer right now.",
	server: "Your computer had a problem answering.",
	bad_answer: "Your computer sent an answer the app doesn't understand.",
	local: "The phone didn't send this.",
};

const enc = encodeURIComponent;

/**
 * The typed client for contract v1 (as built) and v2. One method per route. A native app's fetch
 * sends no `Origin` and no `Sec-Fetch-Site`, which the computer requires (it refuses browsers).
 */
export class GandalfClient implements GandalfApi {
	/** Null when the stored address breaks the address rule: every call is then refused on the phone. */
	private readonly baseUrl: string | null;
	/** The base's origin: every answer must come from it (re-review R2). */
	private readonly baseOrigin: string | null;
	private readonly token: string | null;
	private readonly onUnpaired: (() => void) | undefined;
	private readonly doFetch: FetchLike;
	private readonly timeoutMs: number;

	constructor(opts: ClientOptions) {
		let base: string | null;
		try {
			base = normalizeBaseUrl(opts.baseUrl);
		} catch {
			base = null;
		}
		this.baseUrl = base;
		this.baseOrigin = base === null ? null : originOf(base);
		this.token = opts.token;
		this.onUnpaired = opts.onUnpaired;
		this.doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
		this.timeoutMs = opts.timeoutMs ?? 15_000;
	}

	private async request<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs?: number, replay?: Replay): Promise<T> {
		const res = await this.send(method, path, body, "application/json", timeoutMs, replay);
		const parsed = await readJson(res);
		if (!res.ok) throw this.refusal(res, parsed);
		if (parsed === null || typeof parsed !== "object") {
			throw new ApiError("bad_answer", "bad_answer", PLAIN.bad_answer, res.status);
		}
		return parsed as T;
	}

	/**
	 * One call. Redirects are refused (`redirect: "error"`, and a redirected answer is refused too),
	 * so the token never follows a 30x to another host (review m2). On a real phone the native layer
	 * follows a 30x before this code sees it, so an answer whose final address is on another origin
	 * is refused as well (re-review R2); whether the platform sent the token there is FL-169.
	 */
	private async send(method: "GET" | "POST", path: string, body: unknown, accept: string, timeoutMs?: number, replay?: Replay): Promise<Response> {
		if (this.baseUrl === null) throw new ApiError("local", "bad_address", "The saved computer address can't be used. Unpair in Settings and pair again.", null);
		const headers: Record<string, string> = { Accept: accept };
		// Lane field (D-168): a safe action's replay key, so sending it again never does it twice.
		if (replay?.key !== undefined) {
			if (!REPLAY_KEY.test(replay.key)) throw new ApiError("local", "bad_key", "The phone made a bad replay key. Nothing was sent.", null);
			headers["Idempotency-Key"] = replay.key;
		}
		const form = typeof FormData !== "undefined" && body instanceof FormData;
		// A form sets its own multipart boundary.
		if (body !== undefined && !form) headers["Content-Type"] = "application/json";
		if (this.token) headers.Authorization = `Bearer ${this.token}`;

		const controller = typeof AbortController === "undefined" ? null : new AbortController();
		const timer = controller ? setTimeout(() => controller.abort(), timeoutMs ?? this.timeoutMs) : null;
		let res: Response;
		try {
			const init: RequestInit = { method, headers, redirect: "error" };
			if (body !== undefined) init.body = form ? (body as FormData) : JSON.stringify(body);
			if (controller) init.signal = controller.signal;
			res = await this.doFetch(`${this.baseUrl}${path}`, init);
		} catch {
			// No detail from the network layer is shown or logged: it can carry the URL and headers.
			// A change that timed out may have reached the computer and been done (D-159): say so.
			if (method === "POST" && controller?.signal.aborted === true) throw new ApiError("offline", "no_answer", "The computer didn't answer in time.", null);
			throw new ApiError("offline", "offline", PLAIN.offline, null);
		} finally {
			if (timer) clearTimeout(timer);
		}

		// Re-review R2: on a phone the native layer follows a 30x itself, so the final address is
		// the only sign. An answer from another origin is refused; an empty address tells nothing.
		const from = typeof res.url === "string" ? res.url : "";
		const elsewhere = from !== "" && (this.baseOrigin === null || originOf(from) !== this.baseOrigin);
		if (elsewhere || res.redirected || (res.status >= 300 && res.status < 400)) {
			throw new ApiError(
				"bad_answer",
				"redirected",
				"That address sent the phone somewhere else. The phone did not follow. Check the computer's address.",
				res.status,
			);
		}
		return res;
	}

	/**
	 * A refusal as an ApiError. Only a 401 whose body is `{"error":"unpaired"}` means the token is
	 * gone and drops the pairing (review n5): a 401 from a proxy or another device on the way is an
	 * ordinary error.
	 */
	private refusal(res: Response, parsed: unknown): ApiError {
		const b = (parsed ?? {}) as Partial<ApiErrorBody>;
		const code = typeof b.error === "string" ? b.error : `http_${res.status}`;
		if (res.status === 401 && code === "unpaired") {
			this.onUnpaired?.();
			return new ApiError("unpaired", "unpaired", PLAIN.unpaired, 401);
		}
		const message = typeof b.message === "string" && b.message ? b.message : PLAIN.server;
		return new ApiError("server", code, message, res.status);
	}

	healthz() {
		return this.request<Health>("GET", "/healthz");
	}
	pair(code: string, deviceName: string) {
		return this.request<{ device_id: string; token: string }>("POST", "/pair", {
			code,
			device_name: deviceName,
		});
	}
	me() {
		return this.request<Me>("GET", "/me");
	}
	today() {
		return this.request<Today>("GET", "/today");
	}
	inbox() {
		return this.request<{ threads: ThreadSummary[] }>("GET", "/inbox");
	}
	thread(contactId: string) {
		return this.request<Thread>("GET", `/inbox/${encodeURIComponent(contactId)}`);
	}
	approvals() {
		return this.request<{ approvals: Approval[]; unreadable?: string[] }>("GET", "/approvals");
	}
	answerApproval(id: string, answer: ApprovalAnswer, shownSha256: string) {
		return this.request<{ outcome: ApprovalOutcome }>("POST", `/approvals/${encodeURIComponent(id)}`, { answer, shown_sha256: shownSha256 });
	}
	ask(text: string, conversationId?: string) {
		const body: { text: string; conversation_id?: string } = { text };
		if (conversationId) body.conversation_id = conversationId;
		return this.request<{ task_id: string; conversation_id: string | null }>("POST", "/ask", body);
	}
	askTask(taskId: string) {
		return this.request<AskTask>("GET", `/ask/${encodeURIComponent(taskId)}`);
	}
	stopAsk(taskId: string) {
		return this.request<{ stopped: boolean }>("POST", `/ask/${encodeURIComponent(taskId)}/stop`);
	}
	askConversations(opts?: { before?: string; limit?: number }) {
		const q = [opts?.limit ? `limit=${opts.limit}` : "", opts?.before ? `before=${encodeURIComponent(opts.before)}` : ""].filter(Boolean).join("&");
		return this.request<AskConversationPage>("GET", `/ask/conversations${q ? `?${q}` : ""}`);
	}
	askConversation(id: string) {
		return this.request<AskConversationView>("GET", `/ask/conversations/${encodeURIComponent(id)}`);
	}
	jobs() {
		return this.request<{ jobs: JobSummary[] }>("GET", "/jobs");
	}
	job(id: string) {
		return this.request<Job>("GET", `/jobs/${encodeURIComponent(id)}`);
	}
	money() {
		return this.request<MoneyView>("GET", "/money");
	}
	stock() {
		return this.request<{ items: StockItem[] }>("GET", "/stock");
	}
	automations() {
		return this.request<{ automations: Automation[] }>("GET", "/automations");
	}
	switchAutomation(num: number, on: boolean) {
		return this.request<Automation>("POST", `/automations/${num}/switch`, { on });
	}
	events(after?: number) {
		const q = after === undefined ? "" : `?after=${Math.max(0, Math.trunc(after))}`;
		return this.request<{ events: GandalfEvent[]; last_id: number }>("GET", `/events${q}`);
	}
	stopEverything() {
		return this.request<StopResult>("POST", "/stop-everything");
	}
	unpairSelf() {
		return this.request<{ unpaired: boolean }>("POST", "/unpair");
	}

	// --- v2 ---------------------------------------------------------------------------------
	calls(before?: string) {
		const q = before ? `?before=${enc(before)}` : "";
		return this.request<{ calls: CallSummary[]; next_before: string | null }>("GET", `/calls${q}`);
	}
	call(id: string) {
		return this.request<Call>("GET", `/calls/${enc(id)}`);
	}
	blockNumber(callId: string) {
		return this.request<SpamActionResult>("POST", `/calls/${enc(callId)}/block`);
	}
	unblockNumber(callId: string) {
		return this.request<SpamActionResult>("POST", `/calls/${enc(callId)}/unblock`);
	}
	callNotSpam(callId: string) {
		return this.request<SpamActionResult>("POST", `/calls/${enc(callId)}/not-spam`);
	}
	contacts(q?: string) {
		const query = q?.trim() ? `?q=${enc(q.trim().slice(0, 100))}` : "";
		return this.request<{ contacts: ContactSummary[] }>("GET", `/contacts${query}`);
	}
	contact(id: string) {
		return this.request<ContactDetail>("GET", `/contacts/${enc(id)}`);
	}
	editContact(id: string, change: { name?: string; notes?: string }) {
		const body: { name?: string; notes?: string } = {};
		if (change.name !== undefined) body.name = change.name;
		if (change.notes !== undefined) body.notes = change.notes;
		return this.request<ContactDetail>("POST", `/contacts/${enc(id)}`, body);
	}
	leads() {
		return this.request<{ leads: Lead[] }>("GET", "/leads");
	}
	appointments() {
		return this.request<{ appointments: Visit[] }>("GET", "/appointments");
	}
	tasks() {
		return this.request<{ tasks: Task[] }>("GET", "/tasks");
	}
	closeTask(id: string, seen: SeenTask, opts?: Replay) {
		return this.request<{ closed: true }>("POST", `/tasks/${enc(id)}/close`, { seen: { updated_at: seen.updated_at } }, undefined, opts);
	}
	unanswered() {
		return this.request<{ questions: UnansweredQuestion[] }>("GET", "/unanswered");
	}
	alerts() {
		return this.request<{ alerts: OwnerAlert[] }>("GET", "/alerts");
	}
	ackAlert(id: string, opts?: Replay) {
		return this.request<{ acknowledged: true; first: boolean }>("POST", `/alerts/${enc(id)}/ack`, undefined, undefined, opts);
	}
	draftMessage(contactId: string, channel: WrittenChannel, body: string, opts?: Replay) {
		return this.request<DraftResult>("POST", `/inbox/${enc(contactId)}/draft`, { channel, body }, undefined, opts);
	}
	changeMessage(messageId: string, shownSha256: string, body: string) {
		return this.request<ChangeResult>("POST", `/messages/${enc(messageId)}/change`, { shown_sha256: shownSha256, body });
	}
	estimates() {
		return this.request<{ estimates: EstimateSummary[] }>("GET", "/estimates");
	}
	estimate(id: string) {
		return this.request<Estimate>("GET", `/estimates/${enc(id)}`);
	}
	sendEstimate(id: string, seen: SeenEstimate, channel: DocChannel, byOwner: boolean) {
		return this.request<{ estimate_id: string; message_id: string | null; quote_event_id?: string | null }>("POST", `/estimates/${enc(id)}/send`, {
			channel,
			by_owner: byOwner,
			version: seen.version,
			total_minor: seen.total_minor,
			number: seen.number,
		});
	}
	stepEstimate(id: string, seen: SeenEstimate, to: EstimateStep) {
		return this.request<{ estimate_id: string; state: string }>("POST", `/estimates/${enc(id)}/step`, {
			to,
			version: seen.version,
			total_minor: seen.total_minor,
			number: seen.number,
		});
	}
	invoices() {
		return this.request<{ invoices: InvoiceSummary[] }>("GET", "/invoices");
	}
	invoice(id: string) {
		return this.request<Invoice>("GET", `/invoices/${enc(id)}`);
	}
	issueInvoice(id: string, seen: SeenInvoice, dueOn: string, channel: DocChannel, byOwner: boolean) {
		return this.request<{ invoice_id: string; message_id?: string | null }>("POST", `/invoices/${enc(id)}/issue`, {
			due_on: dueOn,
			channel,
			by_owner: byOwner,
			total_minor: seen.total_minor,
			number: seen.number,
		});
	}
	recordPayment(id: string, seen: SeenInvoice, amount: Money, method: PaymentMethod, receivedOn: string) {
		if (!Number.isSafeInteger(amount.minor) || amount.minor <= 0) {
			return Promise.reject(new ApiError("local", "invalid_input", "The amount must be more than zero.", null));
		}
		return this.request<{ payment_id: string; state: string; due_minor: number; due: Money }>("POST", `/invoices/${enc(id)}/payment`, {
			amount: { minor: amount.minor, currency: amount.currency },
			method,
			received_on: receivedOn,
			total_minor: seen.total_minor,
			number: seen.number,
		});
	}
	voidInvoice(id: string, seen: SeenInvoice) {
		return this.request<{ invoice_id: string }>("POST", `/invoices/${enc(id)}/void`, { total_minor: seen.total_minor, number: seen.number });
	}
	disputeInvoice(id: string, disputed: boolean) {
		return this.request<{ invoice_id: string }>("POST", `/invoices/${enc(id)}/dispute`, { disputed });
	}
	sendPayLink(id: string, seen: SeenInvoice, balanceMinor: number, channel: PayLinkChannel) {
		return this.request<{ invoice_id: string; link_id: string; message_id: string; amount: Money; expires_at: string }>(
			"POST",
			`/invoices/${enc(id)}/pay-link`,
			{
				total_minor: seen.total_minor,
				number: seen.number,
				balance_minor: balanceMinor,
				channel,
			},
		);
	}
	payLinkSeen(id: string) {
		return this.request<{ seen: number }>("POST", `/invoices/${enc(id)}/pay-link/seen`, {});
	}
	stockItem(id: string) {
		return this.request<StockDetail>("GET", `/stock/${enc(id)}`);
	}
	async stockIntake(photo: PhotoUpload, words: string, opts?: Replay) {
		const form = photoForm(photo);
		form.append("words", words);
		return this.request<{ item_id: string; photo_id: string; state: "proposed"; note: string }>("POST", "/stock/intake", form, undefined, opts);
	}
	async addStockPhoto(id: string, photo: PhotoUpload) {
		return this.request<{ item_id: string; photo_id: string }>("POST", `/stock/${enc(id)}/photos`, photoForm(photo));
	}
	/**
	 * A photo's bytes, fetched with the bearer header like every route, and handed to the image
	 * component as a `data:` URI. The token never goes into a URL (an image given the URL alone gets
	 * 401 anyway). Only JPEG, PNG or WebP bytes are shown, by their own first bytes.
	 */
	async photo(owner: PhotoOwner, ownerId: string, photoId: string): Promise<LoadedPhoto> {
		const res = await this.send("GET", `/${owner}/${enc(ownerId)}/photos/${enc(photoId)}`, undefined, "image/jpeg, image/png, image/webp");
		if (!res.ok) throw this.refusal(res, await readJson(res));
		let bytes: Uint8Array;
		try {
			bytes = new Uint8Array(await res.arrayBuffer());
		} catch {
			throw new ApiError("offline", "offline", PLAIN.offline, null);
		}
		if (bytes.length > MAX_PHOTO_BYTES + 1024 * 1024)
			throw new ApiError("bad_answer", "not_a_photo", "That photo is too big for the phone to show.", res.status);
		const type = sniffImage(bytes);
		if (!type) throw new ApiError("bad_answer", "not_a_photo", "The computer sent something that isn't a photo.", res.status);
		return { uri: `data:${type};base64,${bytesToBase64(bytes)}`, type, bytes: bytes.length };
	}
	async addJobPhoto(id: string, photo: PhotoUpload, stage: JobPhotoStage, caption: string, opts?: Replay) {
		const form = photoForm(photo);
		form.append("stage", stage);
		const words = caption.trim();
		if (words) form.append("caption", words.slice(0, MAX_CAPTION));
		return this.request<{ job_id: string; photo_id: string }>("POST", `/jobs/${enc(id)}/photos`, form, undefined, opts);
	}
	// --- field (D-168) ----------------------------------------------------------------------
	jobNotes(jobId: string) {
		return this.request<{ notes: JobNote[] }>("GET", `/jobs/${enc(jobId)}/notes`);
	}
	addJobNote(jobId: string, text: string, source: NoteSource, opts?: Replay) {
		return this.request<JobNoteAdded>("POST", `/jobs/${enc(jobId)}/notes`, { text, source }, undefined, opts);
	}
	// --- jobsched (D-185, D-186): a job's checklist and time ------------------------------------
	jobChecklist(jobId: string) {
		return this.request<JobChecklist>("GET", `/jobs/${enc(jobId)}/checklist`);
	}
	addChecklistItem(jobId: string, label: string, opts?: Replay) {
		return this.request<ChecklistAdded>("POST", `/jobs/${enc(jobId)}/checklist`, { label }, undefined, opts);
	}
	tickChecklistItem(jobId: string, itemId: string, done: boolean, at: string, opts?: Replay) {
		return this.request<ChecklistTicked>("POST", `/jobs/${enc(jobId)}/checklist/${enc(itemId)}/tick`, { done, at }, undefined, opts);
	}
	reorderChecklist(jobId: string, itemIds: string[]) {
		return this.request<{ job_id: string; count: number }>("POST", `/jobs/${enc(jobId)}/checklist/order`, { item_ids: itemIds });
	}
	removeChecklistItem(jobId: string, itemId: string) {
		return this.request<{ item_id: string; job_id: string; removed: true }>("POST", `/jobs/${enc(jobId)}/checklist/${enc(itemId)}/remove`, {});
	}
	saveChecklistTemplate(jobId: string) {
		return this.request<{ job_type: string; lines: number }>("POST", `/jobs/${enc(jobId)}/checklist/template/save`, {});
	}
	applyChecklistTemplate(jobId: string) {
		return this.request<{ job_id: string; added: number }>("POST", `/jobs/${enc(jobId)}/checklist/template/apply`, {});
	}
	jobTime(jobId: string) {
		return this.request<JobTime>("GET", `/jobs/${enc(jobId)}/time`);
	}
	clockIn(jobId: string, at: string, opts?: Replay) {
		return this.request<ClockedIn>("POST", `/jobs/${enc(jobId)}/time/clock-in`, { at }, undefined, opts);
	}
	clockOut(jobId: string, at: string, opts?: Replay) {
		return this.request<ClockedOut>("POST", `/jobs/${enc(jobId)}/time/clock-out`, { at }, undefined, opts);
	}
	editTimeEntry(jobId: string, entryId: string, startedAt: string, endedAt: string | null) {
		return this.request<TimeEntry>("POST", `/jobs/${enc(jobId)}/time/${enc(entryId)}/edit`, { started_at: startedAt, ended_at: endedAt });
	}
	removeTimeEntry(jobId: string, entryId: string) {
		return this.request<{ entry_id: string; job_id: string; removed: true }>("POST", `/jobs/${enc(jobId)}/time/${enc(entryId)}/remove`, {});
	}
	stockRequests(status?: StockRequestStatus) {
		const q = status ? `?status=${enc(status)}` : "";
		return this.request<{ requests: StockRequest[] }>("GET", `/stock/requests${q}`);
	}
	decideStockRequest(id: string, answer: ApprovalAnswer, seen: SeenRequest, holdUntil?: string) {
		const body: { answer: ApprovalAnswer; seen: SeenRequest; hold_until?: string } = { answer, seen };
		if (holdUntil) body.hold_until = holdUntil;
		return this.request<{ outcome: "approved" | "declined"; held: number }>("POST", `/stock/requests/${enc(id)}`, body);
	}
	cancelStockRequest(id: string, seen: SeenRequest) {
		return this.request<{ outcome: "cancelled"; released: number }>("POST", `/stock/requests/${enc(id)}/cancel`, { seen });
	}
	askQuestions() {
		return this.request<{ questions: AssistantQuestion[] }>("GET", "/ask/questions");
	}
	answerAskQuestion(id: string, answer: string) {
		return this.request<{ answered: true }>("POST", `/ask/questions/${enc(id)}`, { answer });
	}
	tryAutomation(num: number) {
		return this.request<TryResult>("POST", `/automations/${Math.trunc(num)}/try`);
	}
	runAutomations() {
		return this.request<RunResult>("POST", "/automations/run");
	}
	// onboard (D-164): reading a website and a practice call can take a while on the computer.
	setup() {
		return this.request<SetupView>("GET", "/onboard/setup");
	}
	websiteImport() {
		return this.request<ImportView>("GET", "/onboard/import");
	}
	importWebsite(address: string) {
		return this.request<ImportView>("POST", "/onboard/import", { address }, ONBOARD_TIMEOUT_MS);
	}
	acceptFact(fact: WebsiteFact) {
		return this.request<{ fact: WebsiteFact | null; note: string }>("POST", `/onboard/facts/${enc(fact.proposal_id)}/accept`, {
			path: fact.path,
			value_json: fact.value_json,
		});
	}
	rejectFact(id: string) {
		return this.request<{ fact: WebsiteFact | null }>("POST", `/onboard/facts/${enc(id)}/reject`);
	}
	practiceQuestions() {
		return this.request<PracticeList>("GET", "/onboard/practice");
	}
	practiceCall(name: string) {
		return this.request<PracticeCall>("POST", "/onboard/practice", { name }, ONBOARD_TIMEOUT_MS * 2);
	}
	style() {
		return this.request<StyleView>("GET", "/style");
	}
	saveStyle(overrides: StyleOverrides) {
		return this.request<StyleView>("POST", "/style", { overrides });
	}
	switchStyle(on: boolean) {
		return this.request<StyleView>("POST", "/style/switch", { on });
	}
	resetStyle() {
		return this.request<StyleView>("POST", "/style/reset", { confirm: true });
	}
	addStyleSample(text: string) {
		return this.request<StyleView>("POST", "/style/samples", { text });
	}
	previewStyle(text: string, channel: WrittenChannel) {
		return this.request<StylePreview>("POST", "/style/preview", { text, channel });
	}
	// recurring (D-156)
	routines() {
		return this.request<{ routines: Routine[] }>("GET", "/routines");
	}
	routine(id: string) {
		return this.request<{ routine: Routine; runs: RoutineRun[] }>("GET", `/routines/${enc(id)}`);
	}
	proposeRoutine(words: string) {
		return this.request<{ proposal: RoutineProposal }>("POST", "/routines/propose", { words });
	}
	saveRoutine(p: RoutineProposal) {
		return this.request<{ routine: Routine }>("POST", "/routines", {
			schedule: p.schedule,
			instruction: p.instruction,
			read_back_sha256: p.read_back_sha256,
		});
	}
	pauseRoutine(id: string) {
		return this.request<{ routine: Routine }>("POST", `/routines/${enc(id)}/pause`);
	}
	resumeRoutine(id: string) {
		return this.request<{ routine: Routine }>("POST", `/routines/${enc(id)}/resume`);
	}
	runRoutine(id: string) {
		return this.request<{ run: RoutineRun; note: string }>("POST", `/routines/${enc(id)}/run`);
	}
	deleteRoutine(id: string) {
		return this.request<{ deleted: true }>("POST", `/routines/${enc(id)}/delete`);
	}

	// quotes (D-166): the estimate builder; every total is the computer's.
	quotePriceBook(q: string) {
		return this.request<{ currency: string; items: PriceBookItem[] }>("GET", `/quotes/price-book?q=${enc(q.slice(0, 60))}`);
	}
	quoteSubjects(contactId: string) {
		return this.request<QuoteSubjects>("GET", `/quotes/subjects/${enc(contactId)}`);
	}
	priceQuote(lines: BuilderLine[]) {
		return this.request<Priced>("POST", "/quotes/price", { lines });
	}
	createQuote(q: NewQuote) {
		return this.request<QuoteMade>("POST", "/quotes", q);
	}
	reviseQuote(id: string, r: QuoteRevision) {
		return this.request<QuoteMade>("POST", `/quotes/${enc(id)}/revise`, r);
	}
	quoteForEdit(id: string) {
		return this.request<QuoteForEdit>("GET", `/quotes/${enc(id)}/edit`);
	}
	quotePreview(id: string) {
		return this.request<QuotePreview>("GET", `/quotes/${enc(id)}/preview`);
	}
	quoteTemplates() {
		return this.request<{ templates: QuoteTemplate[] }>("GET", "/quotes/templates");
	}
	quoteTemplate(id: string) {
		return this.request<QuoteTemplateDetail>("GET", `/quotes/templates/${enc(id)}`);
	}
	saveQuoteTemplate(estimateId: string, name: string) {
		return this.request<{ template_id: string }>("POST", "/quotes/templates", { estimate_id: estimateId, name });
	}
	archiveQuoteTemplate(id: string) {
		return this.request<{ template_id: string }>("POST", `/quotes/templates/${enc(id)}/archive`);
	}
	draftQuote(words: string) {
		// The drafting help can take a while; the computer stops it at 60 seconds.
		return this.request<QuoteDraft>("POST", "/quotes/draft", { words }, 70_000);
	}
	quoteAnswers(which: { unseen: true } | { estimate_id: string }) {
		const query = "unseen" in which ? "unseen=1" : `estimate_id=${enc(which.estimate_id)}`;
		return this.request<{ answers: QuoteAnswer[] }>("GET", `/quotes/answers?${query}`);
	}
	markQuoteAnswersSeen(ids: string[]) {
		return this.request<{ seen: number }>("POST", "/quotes/answers/seen", { ids });
	}

	// connections (D-157)
	connections() {
		return this.request<ConnectionsList>("GET", "/connections");
	}
	switchConnection(name: string, on: boolean) {
		return this.request<Connection>("POST", `/connections/${enc(name)}/switch`, { on });
	}
	setConnectionUses(name: string, uses: string[]) {
		return this.request<Connection>("POST", `/connections/${enc(name)}/uses`, { uses });
	}
	syncConnection(name: string) {
		return this.request<ConnectionSync>("POST", `/connections/${enc(name)}/sync`);
	}
	disconnectConnection(name: string) {
		return this.request<ConnectionGone>("POST", `/connections/${enc(name)}/disconnect`);
	}
	quickBooksInvoices() {
		return this.request<{ invoices: QuickBooksInvoice[]; as_of: string | null }>("GET", "/connections/quickbooks/invoices");
	}

	// reviews (D-167)
	reviews() {
		return this.request<ReviewsView>("GET", "/reviews");
	}
	reviewSeen(id: string) {
		return this.request<{ seen: true; already: boolean }>("POST", `/reviews/${enc(id)}/seen`, {});
	}
	writeReview(id: string) {
		return this.request<{ review: Review }>("POST", `/reviews/${enc(id)}/write`, {});
	}
	replyReview(id: string, text: string, replacing: { approval_id: string; shown_sha256: string } | null) {
		return this.request<{ review: Review }>("POST", `/reviews/${enc(id)}/reply`, { text, replacing });
	}
	reports(period: ReportPeriod, count?: number) {
		const q = count === undefined ? "" : `&count=${String(count)}`;
		return this.request<Report>("GET", `/reports?period=${enc(period)}${q}`);
	}
	weeklyBrief() {
		return this.request<{ settings: WeeklyBrief; preview: string | null }>("GET", "/reports/weekly-brief");
	}
	setWeeklyBrief(s: { enabled: boolean; weekday: number; at: string }) {
		return this.request<{ settings: WeeklyBrief }>("POST", "/reports/weekly-brief", { enabled: s.enabled, weekday: s.weekday, at: s.at });
	}

	// --- usage and the lead-won tap (lane settler, D-183, D-184) ---------------------------------
	usage() {
		return this.request<Usage>("GET", "/usage");
	}
	markLeadWon(estimateId: string) {
		return this.request<{ lead_id: string; status: "won" }>("POST", `/estimates/${enc(estimateId)}/lead-won`, {});
	}

	// --- pushvoice (D-158) ------------------------------------------------------------------
	pushStatus() {
		return this.request<PushStatus>("GET", "/push");
	}
	registerPush(token: string, platform: "ios" | "android", urgentOnly: boolean) {
		return this.request<PushStatus>("POST", "/push/token", { token, platform, urgent_only: urgentOnly });
	}
	pushSettings(urgentOnly: boolean) {
		return this.request<PushStatus>("POST", "/push/settings", { urgent_only: urgentOnly });
	}
	pushOff() {
		return this.request<PushStatus>("POST", "/push/off");
	}
	pushTest() {
		return this.request<{ sent: true }>("POST", "/push/test");
	}
	voiceStatus() {
		return this.request<VoiceStatus>("GET", "/voice");
	}

	// --- livecalls (D-165) ------------------------------------------------------------------
	live() {
		return this.request<{ calls: LiveCallSummary[] }>("GET", "/live");
	}
	liveCall(id: string, after?: number) {
		const q = after === undefined ? "" : `?after=${after}`;
		return this.request<LiveCallView>("GET", `/live/${enc(id)}${q}`);
	}
	liveCallback(id: string) {
		return this.request<LiveAsked>("POST", `/live/${enc(id)}/callback`);
	}
	liveSay(id: string, text: string) {
		return this.request<LiveAsked>("POST", `/live/${enc(id)}/say`, { text });
	}
	liveTakeOver(id: string) {
		return this.request<LiveAsked>("POST", `/live/${enc(id)}/take-over`);
	}
	liveHandBack(id: string) {
		return this.request<LiveAsked>("POST", `/live/${enc(id)}/hand-back`);
	}
	textBack() {
		return this.request<TextBackView>("GET", "/text-back");
	}
	setTextBack(change: { on?: boolean; sending?: TextBackSending }) {
		return this.request<TextBackView>("POST", "/text-back", change);
	}
	saveTextBackWords(body: string) {
		return this.request<TextBackView>("POST", "/text-back/words", { body });
	}
	replyInThread(contactId: string, body: string) {
		return this.request<ReplyDrafted>("POST", `/inbox/${enc(contactId)}/reply`, { body });
	}
	/** Hearing can take the computer up to 30 seconds: this call waits 40. */
	hear(clip: AudioUpload) {
		const form = new FormData();
		if (clip.blob) form.append("audio", clip.blob, clip.name);
		// React Native's FormData reads a file from this shape.
		else form.append("audio", { uri: clip.uri, name: clip.name, type: clip.type } as unknown as Blob);
		return this.request<Heard>("POST", "/voice/hear", form, HEAR_TIMEOUT_MS);
	}
	voiceReplySource(taskId: string): AudioSourceSpec | null {
		if (this.baseUrl === null || !this.token) return null;
		return {
			uri: `${this.baseUrl}/voice/reply/${enc(taskId)}`,
			headers: { Authorization: `Bearer ${this.token}`, Accept: "audio/mpeg, audio/wav" },
		};
	}
}

/** How long the phone waits for the computer to hear a recording. */
export const HEAR_TIMEOUT_MS = 40_000;
/** Reading a website takes up to a minute on the computer (D-164). */
export const ONBOARD_TIMEOUT_MS = 75_000;

async function readJson(res: Response): Promise<unknown> {
	const text = await res.text().catch(() => "");
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/** One `photo` field: the bytes on web, the file by `uri` on a phone. Over 8 MB is refused here. */
export function photoForm(photo: PhotoUpload): FormData {
	if (photo.size !== null && photo.size > MAX_PHOTO_BYTES) {
		throw new ApiError("local", "too_big", "That photo is over 8 MB even after making it smaller. Try another.", null);
	}
	const form = new FormData();
	if (photo.blob) form.append("photo", photo.blob, photo.name);
	// React Native's FormData reads a file from this shape.
	else form.append("photo", { uri: photo.uri, name: photo.name, type: photo.type } as unknown as Blob);
	return form;
}
