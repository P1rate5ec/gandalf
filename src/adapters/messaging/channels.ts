import { failed, type SendResult } from "./http_outcome.js";
import type {
	DeliveryMessage,
	DeliverySender,
	MessageChannel,
} from "./port.js";

/** One sender per channel; a channel without one refuses. */
export class ChannelSenders implements DeliverySender {
	constructor(
		private readonly senders: Partial<Record<MessageChannel, DeliverySender>>,
	) {}

	async send(message: DeliveryMessage): Promise<SendResult> {
		const sender = this.senders[message.channel];
		return sender === undefined
			? failed("not_configured", `no ${message.channel} sender is configured`)
			: sender.send(message);
	}
}
