import {
	type FetchImpl,
	failureOf,
	field,
	request,
	text,
} from "../oauth/http.js";
import type { AccessToken, ApiResult } from "../oauth/port.js";
import type { GmailDraftInput, GmailMessage, GmailPort } from "./port.js";

/*
 * Gmail API v1 over HTTPS (sources in docs/research/2026-12-13-connections.md): users.getProfile,
 * users.labels.list, users.messages.list (labelIds and q), users.messages.get (format=full), and
 * users.drafts.create with message.raw (RFC 2822, base64url) and threadId; a reply keeps the thread
 * only with threadId, In-Reply-To and References set and a matching Subject. Nothing here sends.
 */

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_TEXT = 20_000;

const oneLine = (value: string, max = 500) =>
	value
		.replace(/[\r\n\t\p{Cc}]+/gu, " ")
		.trim()
		.slice(0, max);

/** RFC 2047 for a header that is not plain ASCII. */
function headerWord(value: string): string {
	const line = oneLine(value, 300);
	return /^[\x20-\x7e]*$/.test(line)
		? line
		: `=?UTF-8?B?${Buffer.from(line, "utf8").toString("base64")}?=`;
}

/** The draft as RFC 2822 text: plain text only, UTF-8, the body base64 in lines of 76. */
export function rawDraft(input: GmailDraftInput): string {
	const body = Buffer.from(input.body.replace(/\r?\n/g, "\r\n"), "utf8")
		.toString("base64")
		.replace(/.{1,76}/g, "$&\r\n");
	const headers = [
		`To: ${oneLine(input.to, 254)}`,
		`Subject: ${headerWord(input.subject)}`,
		...(input.in_reply_to === null
			? []
			: [`In-Reply-To: ${oneLine(input.in_reply_to)}`]),
		...(input.references === null && input.in_reply_to === null
			? []
			: [
					`References: ${oneLine([input.references, input.in_reply_to].filter((x) => x !== null).join(" "), 2000)}`,
				]),
		"MIME-Version: 1.0",
		'Content-Type: text/plain; charset="UTF-8"',
		"Content-Transfer-Encoding: base64",
	];
	return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

const decode = (data: unknown): string | null =>
	typeof data === "string"
		? Buffer.from(data, "base64url").toString("utf8")
		: null;

/** The first text/plain part, depth first. */
function plainText(part: unknown, depth = 0): string | null {
	if (depth > 8 || typeof part !== "object" || part === null) return null;
	if (text(part, "mimeType") === "text/plain") {
		const got = decode(field(field(part, "body"), "data"));
		if (got !== null) return got;
	}
	const parts = field(part, "parts");
	if (Array.isArray(parts))
		for (const child of parts) {
			const got = plainText(child, depth + 1);
			if (got !== null) return got;
		}
	return null;
}

function header(payload: unknown, name: string): string | null {
	const headers = field(payload, "headers");
	if (!Array.isArray(headers)) return null;
	const found = headers.find(
		(h) => text(h, "name")?.toLowerCase() === name.toLowerCase(),
	);
	return found === undefined ? null : text(found, "value");
}

export function parseMessage(json: unknown): GmailMessage | undefined {
	const id = text(json, "id");
	const thread = text(json, "threadId");
	const payload = field(json, "payload");
	const internal = text(json, "internalDate");
	if (
		id === null ||
		thread === null ||
		!ID.test(id) ||
		!ID.test(thread) ||
		internal === null ||
		!/^\d{1,15}$/.test(internal)
	)
		return undefined;
	const from = header(payload, "From");
	if (from === null) return undefined;
	const body = plainText(payload) ?? text(json, "snippet") ?? "";
	return {
		id,
		thread_id: thread,
		from: oneLine(from),
		subject: oneLine(header(payload, "Subject") ?? "", 300),
		message_id: header(payload, "Message-ID") ?? header(payload, "Message-Id"),
		references: header(payload, "References"),
		received_at: new Date(Number(internal)),
		text: body.slice(0, MAX_TEXT),
	};
}

export class HttpGmail implements GmailPort {
	constructor(
		private readonly token: AccessToken,
		private readonly fetchImpl: FetchImpl = fetch,
		private readonly base = API,
	) {}

	private async call<T>(
		method: "GET" | "POST",
		path: string,
		read: (json: unknown) => T | undefined,
		body?: unknown,
	): Promise<ApiResult<T>> {
		const answer = await request(this.fetchImpl, `${this.base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${await this.token()}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		if (!answer.ok) return answer;
		if (answer.status < 200 || answer.status >= 300)
			return { ok: false, code: failureOf(answer.status) };
		const value = read(answer.json);
		return value === undefined
			? { ok: false, code: "bad_answer" }
			: { ok: true, value };
	}

	profile() {
		return this.call("GET", "/profile", (json) => {
			const email = text(json, "emailAddress");
			return email === null ? undefined : { email };
		});
	}

	labels() {
		return this.call("GET", "/labels", (json) => {
			const list = field(json, "labels");
			if (!Array.isArray(list)) return undefined;
			return list.flatMap((l) => {
				const id = text(l, "id");
				const name = text(l, "name");
				return id === null || name === null
					? []
					: [{ id, name: oneLine(name, 100) }];
			});
		});
	}

	messageIds(input: {
		label_id: string;
		newer_than_days: number;
		max: number;
	}) {
		const query = new URLSearchParams({
			labelIds: input.label_id,
			q: `newer_than:${Math.max(1, Math.trunc(input.newer_than_days))}d -from:me`,
			maxResults: String(Math.min(100, Math.max(1, Math.trunc(input.max)))),
		});
		return this.call("GET", `/messages?${query}`, (json) => {
			const list = field(json, "messages");
			if (list === undefined || list === null) return [];
			if (!Array.isArray(list)) return undefined;
			return list.flatMap((m) => {
				const id = text(m, "id");
				return id !== null && ID.test(id) ? [id] : [];
			});
		});
	}

	message(id: string) {
		if (!ID.test(id))
			return Promise.resolve({
				ok: false as const,
				code: "not_found" as const,
			});
		return this.call("GET", `/messages/${id}?format=full`, parseMessage);
	}

	createDraft(input: GmailDraftInput) {
		return this.call(
			"POST",
			"/drafts",
			(json) => {
				const id = text(json, "id");
				return id === null ? undefined : { draft_id: id };
			},
			{
				message: {
					raw: Buffer.from(rawDraft(input), "utf8").toString("base64url"),
					...(input.thread_id === null ? {} : { threadId: input.thread_id }),
				},
			},
		);
	}
}
