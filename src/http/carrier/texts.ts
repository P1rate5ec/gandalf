import { redactCardNumbers } from "../../domain/safety/index.js";
import { callerIdOrNull } from "../../services/caller_id.js";
import type { BrainPort } from "./brain.js";
import { type CarrierSettings, keepLead, type LeadDeps } from "./settings.js";

/**
 * Inbound SMS and WhatsApp messages. The message is kept first (the database's inbound record,
 * which also obeys a STOP, or this server's spool when that fails), then the carrier is answered,
 * and only then is the brain asked. A message id is acted on once.
 */

export interface InboundText {
	readonly id: string;
	readonly channel: "sms" | "whatsapp";
	/** E.164, without the carrier's channel prefix. */
	readonly from: string;
	readonly body: string;
}

export interface ReplyRequest {
	/** Unique to the inbound message and the reply's place in the answer. */
	readonly key: string;
	readonly channel: "sms" | "whatsapp";
	readonly to: string;
	readonly body: string;
	/** True only for the one answer to a STOP. */
	readonly confirms_stop: boolean;
}

export interface TextPorts {
	/** Keeps the message and obeys a STOP; `duplicate` when its id was kept before. */
	record(message: InboundText): Promise<{ readonly duplicate: boolean }>;
	/** Sends one reply if its settings allow it; the delivery's id when it was handed over. */
	reply(request: ReplyRequest): Promise<string | undefined>;
	/** Whether the carrier reported every one of these as delivered to the phone. */
	delivered(delivery_ids: readonly string[]): Promise<boolean>;
}

export interface TextsDeps extends LeadDeps, TextPorts {
	readonly settings: CarrierSettings;
	readonly brain: BrainPort;
}

interface LastReply {
	readonly turn_id: string;
	readonly delivery_ids: readonly string[];
	/** False when some reply of the turn was not handed over. */
	readonly whole: boolean;
}

const MAX_SEEN = 5_000;
const MAX_CONVERSATIONS = 2_000;
const MAX_TEXT = 2_000;

function trim<K, V>(map: Map<K, V> | Set<K>, max: number): void {
	while (map.size > max) {
		const oldest = map.keys().next();
		if (oldest.done === true) return;
		map.delete(oldest.value);
	}
}

export class Texts {
	private readonly seen = new Set<string>();
	private readonly tails = new Map<string, Promise<void>>();
	private readonly last = new Map<string, LastReply>();

	constructor(private readonly deps: TextsDeps) {}

	/** True once the message is kept somewhere durable, or was kept before. */
	async receive(message: InboundText): Promise<boolean> {
		if (this.seen.has(message.id)) return true;
		this.seen.add(message.id);
		trim(this.seen, MAX_SEEN);
		let duplicate = false;
		try {
			({ duplicate } = await this.deps.record(message));
		} catch {
			this.deps.log("inbound_record_failed");
			const kept = await this.spool(message, "inbound_text_not_recorded");
			if (!kept) {
				this.seen.delete(message.id);
				return false;
			}
		}
		// A photo alone has no words for the receptionist; the kept record asks for an answer.
		if (!duplicate && message.body.trim() !== "") this.enqueue(message);
		return true;
	}

	/** Resolves when nothing is waiting (a clean stop, and tests). */
	async idle(): Promise<void> {
		while (this.tails.size > 0) await Promise.all(this.tails.values());
	}

	private enqueue(message: InboundText): void {
		const key = `${message.channel}:${message.from}`;
		const run = (this.tails.get(key) ?? Promise.resolve())
			.then(() => this.answer(key, message))
			.catch(() => this.deps.log("text_turn_failed"));
		this.tails.set(key, run);
		void run.then(() => {
			if (this.tails.get(key) === run) this.tails.delete(key);
		});
	}

	private async answer(key: string, message: InboundText): Promise<void> {
		const before = this.last.get(key);
		let in_reply_to: string | null = null;
		// The brain takes a "yes" to a read-back only when the reply it answers was delivered.
		if (before?.whole === true) {
			const there = await this.deps
				.delivered(before.delivery_ids)
				.catch(() => false);
			if (there) in_reply_to = before.turn_id;
		}
		let answer: Awaited<ReturnType<BrainPort["text"]>>;
		try {
			answer = await this.deps.brain.text({
				conversation_id: key,
				message_id: message.id,
				from_e164: message.from,
				text: message.body.slice(0, MAX_TEXT),
				in_reply_to,
			});
		} catch {
			this.deps.log("brain_text_failed");
			await this.spool(message, "brain_unreachable");
			return;
		}
		const ids: string[] = [];
		let whole = answer.replies.length > 0;
		for (const [index, body] of answer.replies.entries()) {
			const id = await this.deps
				.reply({
					key: `${message.id}:${index}`,
					channel: message.channel,
					to: message.from,
					body,
					confirms_stop: answer.stopped,
				})
				.catch(() => undefined);
			if (id === undefined) whole = false;
			else ids.push(id);
		}
		this.last.delete(key);
		if (answer.turn_id !== null && !answer.ended)
			this.last.set(key, {
				turn_id: answer.turn_id,
				delivery_ids: ids,
				whole,
			});
		trim(this.last, MAX_CONVERSATIONS);
	}

	private spool(message: InboundText, reason: string): Promise<boolean> {
		return keepLead(this.deps, {
			provider: `twilio_${message.channel}`,
			provider_call_id: message.id,
			from: message.from,
			to: null,
			reason,
			need: "A text message could not be answered; its words are in the transcript.",
			said: [{ role: "caller", text: message.body }],
		});
	}
}

const CHANNEL_PREFIX = "whatsapp:";

/** The message a carrier form holds, or undefined when it is not one for this business. */
export function inboundText(
	settings: CarrierSettings,
	form: {
		readonly id: string | undefined;
		readonly from: string | undefined;
		readonly to: string | undefined;
		readonly body: string | undefined;
	},
): InboundText | undefined {
	const { id, from, to } = form;
	if (id === undefined || from === undefined || to === undefined)
		return undefined;
	if (!/^[A-Za-z0-9]{2,64}$/.test(id)) return undefined;
	const whatsapp = from.startsWith(CHANNEL_PREFIX);
	const expected = whatsapp
		? settings.whatsapp_number === undefined
			? undefined
			: `${CHANNEL_PREFIX}${settings.whatsapp_number}`
		: settings.phone_number;
	if (expected === undefined || to !== expected) return undefined;
	const number = callerIdOrNull(
		whatsapp ? from.slice(CHANNEL_PREFIX.length) : from,
	);
	if (number === null) return undefined;
	return {
		id,
		channel: whatsapp ? "whatsapp" : "sms",
		from: number,
		// FL-98, RD-94: the body is kept as screened (normal form, card windows masked), one
		// message at a time (FL-158).
		body: redactCardNumbers(form.body ?? "").text,
	};
}
