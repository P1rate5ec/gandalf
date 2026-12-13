import {
	MAX_PUSH_BATCH,
	MAX_RECEIPT_IDS,
	type PushMessage,
	type PushReceipt,
	type PushSender,
	type PushTicket,
	PushUnavailable,
	pushErrorCode,
} from "./port.js";

/**
 * The Expo push service (https://docs.expo.dev/push-notifications/sending-notifications, read
 * 2026-12-13): `POST /--/api/v2/push/send` with up to 100 messages, then `getReceipts` with up to
 * 1000 ticket ids about 15 minutes later. Expo hands the message to Apple (APNs) or Google (FCM)
 * with the credentials Bobby uploads to his Expo project; this adapter holds none of those.
 *
 * The access token (EXPO_ACCESS_TOKEN, made by Bobby on expo.dev when he turns on enhanced push
 * security) is sent only as the Authorization header, never in a URL, a log line or an error. Off
 * by default: `pnpm phone:api` builds this adapter only when PHONE_PUSH=expo.
 */

const BASE = "https://exp.host/--/api/v2/push";
export const EXPO_TIMEOUT_MS = 10_000;

export interface ExpoPushOptions {
	/** Absent: the request is sent without one (a project without enhanced push security). */
	readonly accessToken?: string | undefined;
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
}

/** One message as the Expo push service reads it. */
export function expoMessage(message: PushMessage): Record<string, unknown> {
	return {
		to: message.to,
		title: message.title,
		body: message.body,
		data: {
			v: 1,
			urgent: message.urgent,
			...(message.link === undefined ? {} : { link: message.link }),
		},
		sound: "default",
		priority: message.urgent ? "high" : "default",
		interruptionLevel: message.urgent ? "time-sensitive" : "active",
		channelId: message.urgent ? "urgent" : "default",
		ttl: message.ttl_seconds,
		...(message.badge === undefined ? {} : { badge: message.badge }),
		...(message.collapse_id === undefined
			? {}
			: { collapseId: message.collapse_id }),
	};
}

type Answer = { status?: unknown; id?: unknown; details?: { error?: unknown } };

function outcomeOf(answer: Answer | undefined): PushReceipt {
	if (answer?.status === "ok") return { ok: true };
	const error = pushErrorCode(answer?.details?.error);
	return { ok: false, dead: error === "DeviceNotRegistered", error };
}

export class ExpoPushSender implements PushSender {
	private readonly fetchImpl: typeof fetch;

	constructor(private readonly options: ExpoPushOptions = {}) {
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async send(messages: readonly PushMessage[]): Promise<PushTicket[]> {
		if (messages.length === 0) return [];
		if (messages.length > MAX_PUSH_BATCH)
			throw new PushUnavailable("PUSH_TOO_MANY_NOTIFICATIONS", false);
		const body = await this.post("/send", messages.map(expoMessage));
		const data = Array.isArray(body.data) ? (body.data as Answer[]) : [];
		if (data.length !== messages.length)
			throw new PushUnavailable("bad_answer", true);
		return data.map((answer): PushTicket => {
			if (
				answer?.status === "ok" &&
				typeof answer.id === "string" &&
				answer.id.length > 0 &&
				answer.id.length <= 200
			)
				return { ok: true, id: answer.id };
			const outcome = outcomeOf(answer);
			return outcome.ok
				? { ok: false, dead: false, error: "bad_answer" }
				: outcome;
		});
	}

	async receipts(
		ids: readonly string[],
	): Promise<ReadonlyMap<string, PushReceipt>> {
		const out = new Map<string, PushReceipt>();
		if (ids.length === 0) return out;
		if (ids.length > MAX_RECEIPT_IDS)
			throw new PushUnavailable("PUSH_TOO_MANY_RECEIPTS", false);
		const body = await this.post("/getReceipts", { ids });
		const data =
			body.data !== null && typeof body.data === "object"
				? (body.data as Record<string, Answer>)
				: {};
		for (const id of ids)
			if (Object.hasOwn(data, id)) out.set(id, outcomeOf(data[id]));
		return out;
	}

	private async post(
		path: string,
		payload: unknown,
	): Promise<{ data?: unknown }> {
		const headers: Record<string, string> = {
			accept: "application/json",
			"content-type": "application/json",
		};
		if (this.options.accessToken)
			headers.authorization = `Bearer ${this.options.accessToken}`;
		let response: Response;
		try {
			response = await this.fetchImpl(`${BASE}${path}`, {
				method: "POST",
				headers,
				body: JSON.stringify(payload),
				redirect: "error",
				signal: AbortSignal.timeout(this.options.timeoutMs ?? EXPO_TIMEOUT_MS),
			});
		} catch {
			throw new PushUnavailable("network", true);
		}
		if (response.status === 429 || response.status >= 500)
			throw new PushUnavailable(`http_${response.status}`, true);
		let parsed: { data?: unknown; errors?: unknown };
		try {
			parsed = (await response.json()) as typeof parsed;
		} catch {
			throw new PushUnavailable("bad_answer", response.ok);
		}
		if (!response.ok) {
			const first = Array.isArray(parsed?.errors)
				? (parsed.errors[0] as { code?: unknown } | undefined)
				: undefined;
			throw new PushUnavailable(pushErrorCode(first?.code), false);
		}
		if (parsed === null || typeof parsed !== "object")
			throw new PushUnavailable("bad_answer", true);
		return parsed;
	}
}
