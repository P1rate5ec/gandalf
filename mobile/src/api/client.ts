import type {
	ApiErrorBody,
	Approval,
	ApprovalAnswer,
	ApprovalOutcome,
	AskTask,
	Automation,
	GandalfApi,
	GandalfEvent,
	Job,
	JobSummary,
	Me,
	MoneyView,
	StockItem,
	Thread,
	ThreadSummary,
	Today,
} from "./types";

/** Why a call failed, in a form the screens can act on. */
export type ApiErrorKind = "unpaired" | "offline" | "server" | "bad_answer";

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

export function normalizeBaseUrl(raw: string): string {
	let url = raw.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
	if (!/\/m\/v1$/.test(url)) url = `${url}/m/v1`;
	return url;
}

const PLAIN: Record<ApiErrorKind, string> = {
	unpaired: "This phone is no longer paired with your computer.",
	offline: "Can't reach your computer right now.",
	server: "Your computer had a problem answering.",
	bad_answer: "Your computer sent an answer the app doesn't understand.",
};

/** The typed client for contract v1. One method per route. */
export class GandalfClient implements GandalfApi {
	private readonly baseUrl: string;
	private readonly token: string | null;
	private readonly onUnpaired: (() => void) | undefined;
	private readonly doFetch: FetchLike;
	private readonly timeoutMs: number;

	constructor(opts: ClientOptions) {
		this.baseUrl = normalizeBaseUrl(opts.baseUrl);
		this.token = opts.token;
		this.onUnpaired = opts.onUnpaired;
		this.doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
		this.timeoutMs = opts.timeoutMs ?? 15_000;
	}

	private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
		const headers: Record<string, string> = { Accept: "application/json" };
		if (body !== undefined) headers["Content-Type"] = "application/json";
		if (this.token) headers.Authorization = `Bearer ${this.token}`;

		const controller = typeof AbortController === "undefined" ? null : new AbortController();
		const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
		let res: Response;
		try {
			const init: RequestInit = { method, headers };
			if (body !== undefined) init.body = JSON.stringify(body);
			if (controller) init.signal = controller.signal;
			res = await this.doFetch(`${this.baseUrl}${path}`, init);
		} catch {
			// No detail from the network layer is shown or logged: it can carry the URL and headers.
			throw new ApiError("offline", "offline", PLAIN.offline, null);
		} finally {
			if (timer) clearTimeout(timer);
		}

		if (res.status === 401) {
			this.onUnpaired?.();
			throw new ApiError("unpaired", "unpaired", PLAIN.unpaired, 401);
		}

		let parsed: unknown = null;
		const text = await res.text().catch(() => "");
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = null;
			}
		}

		if (!res.ok) {
			const b = (parsed ?? {}) as Partial<ApiErrorBody>;
			const code = typeof b.error === "string" ? b.error : `http_${res.status}`;
			const message = typeof b.message === "string" && b.message ? b.message : PLAIN.server;
			throw new ApiError("server", code, message, res.status);
		}
		if (parsed === null || typeof parsed !== "object") {
			throw new ApiError("bad_answer", "bad_answer", PLAIN.bad_answer, res.status);
		}
		return parsed as T;
	}

	healthz() {
		return this.request<{ ok: boolean; version: number }>("GET", "/healthz");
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
		return this.request<{ approvals: Approval[] }>("GET", "/approvals");
	}
	answerApproval(id: string, answer: ApprovalAnswer, shownSha256: string) {
		return this.request<{ outcome: ApprovalOutcome }>(
			"POST",
			`/approvals/${encodeURIComponent(id)}`,
			{ answer, shown_sha256: shownSha256 },
		);
	}
	ask(text: string, conversationId?: string) {
		const body: { text: string; conversation_id?: string } = { text };
		if (conversationId) body.conversation_id = conversationId;
		return this.request<{ task_id: string; conversation_id: string }>("POST", "/ask", body);
	}
	askTask(taskId: string) {
		return this.request<AskTask>("GET", `/ask/${encodeURIComponent(taskId)}`);
	}
	stopAsk(taskId: string) {
		return this.request<{ stopped: boolean }>("POST", `/ask/${encodeURIComponent(taskId)}/stop`);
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
	events(after: number) {
		return this.request<{ events: GandalfEvent[]; last_id: number }>(
			"GET",
			`/events?after=${Math.max(0, Math.trunc(after))}`,
		);
	}
	stopEverything() {
		return this.request<{ stopped: true }>("POST", "/stop-everything");
	}
}
