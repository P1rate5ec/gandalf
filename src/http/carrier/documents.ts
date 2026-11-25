import type { CarrierProtocol } from "../../adapters/carrier/port.js";
import {
	type CarrierSettings,
	fallbackMessage,
	TRANSFER_RING_SECONDS,
	VOICEMAIL_SECONDS,
} from "./settings.js";

/** The documents this server answers the carrier with, from its settings alone. */
export class CallDocumentsFor {
	constructor(
		private readonly settings: CarrierSettings,
		private readonly protocol: CarrierProtocol,
	) {}

	get socketUrl(): string {
		return `${this.settings.public_url.replace(/^https/, "wss")}/twilio/relay`;
	}

	relay(ticket: string): string {
		return this.protocol.documents.relay({
			socket_url: this.socketUrl,
			action_url: this.url("/twilio/after"),
			ticket,
			language: this.settings.language,
			tts_provider: this.settings.tts_provider,
			voice: this.settings.tts_voice,
		});
	}

	/** Undefined when no number is configured to transfer to. */
	dial(): string | undefined {
		const number = this.settings.transfer_number;
		return number === undefined
			? undefined
			: this.protocol.documents.dial({
					number,
					timeout_seconds: TRANSFER_RING_SECONDS,
					action_url: this.url("/twilio/dial-result"),
					answered_url: this.url("/twilio/dial-answered"),
				});
	}

	fallback(caller_known: boolean): string {
		return this.protocol.documents.message({
			text: fallbackMessage(this.settings, caller_known),
			voicemail: this.record(),
		});
	}

	/** The receptionist itself asked for voicemail; it has said so already. */
	voicemail(caller_known: boolean): string {
		const voicemail = this.record();
		return voicemail === undefined
			? this.fallback(caller_known)
			: this.protocol.documents.message({
					text: "Please leave your message after the tone.",
					voicemail,
				});
	}

	hangup(): string {
		return this.protocol.documents.hangup();
	}

	private url(path: string): string {
		return `${this.settings.public_url}${path}`;
	}

	private record() {
		return this.settings.voicemail
			? {
					action_url: this.url("/twilio/voicemail"),
					recorded_url: this.url("/twilio/recording"),
					max_seconds: VOICEMAIL_SECONDS,
				}
			: undefined;
	}
}
