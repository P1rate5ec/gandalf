import {
	MAX_PUSH_BATCH,
	MAX_RECEIPT_IDS,
	type PushMessage,
	type PushReceipt,
	type PushSender,
	type PushTicket,
	PushUnavailable,
} from "./port.js";

/**
 * A push sender with no network, for tests and the simulator. It keeps every message it was given,
 * answers `ok` with a counted id, and lets a test say which tokens are dead, which receipts to give,
 * and when the whole service is down.
 */
export class FakePushSender implements PushSender {
	readonly sent: PushMessage[] = [];
	/** Tokens whose ticket is DeviceNotRegistered at once. */
	readonly deadAtSend = new Set<string>();
	/** Receipts to answer, by id; an id not here has no receipt yet. */
	readonly receiptsById = new Map<string, PushReceipt>();
	readonly asked: string[][] = [];
	/** Set to make every request fail as a whole. */
	down: PushUnavailable | undefined;
	private next = 0;

	async send(messages: readonly PushMessage[]): Promise<PushTicket[]> {
		if (messages.length > MAX_PUSH_BATCH)
			throw new PushUnavailable("PUSH_TOO_MANY_NOTIFICATIONS", false);
		if (this.down !== undefined) throw this.down;
		return messages.map((message) => {
			this.sent.push(message);
			if (this.deadAtSend.has(message.to))
				return { ok: false, dead: true, error: "DeviceNotRegistered" };
			this.next += 1;
			return { ok: true, id: `ticket-${this.next}` };
		});
	}

	async receipts(
		ids: readonly string[],
	): Promise<ReadonlyMap<string, PushReceipt>> {
		if (ids.length > MAX_RECEIPT_IDS)
			throw new PushUnavailable("PUSH_TOO_MANY_RECEIPTS", false);
		if (this.down !== undefined) throw this.down;
		this.asked.push([...ids]);
		const out = new Map<string, PushReceipt>();
		for (const id of ids) {
			const receipt = this.receiptsById.get(id);
			if (receipt !== undefined) out.set(id, receipt);
		}
		return out;
	}
}
