/**
 * What a phone carrier is to the carrier server (src/http/carrier): the proof that a request is
 * the carrier's own, the documents that steer a call, and the messages of its speech relay.
 * The one implementation is ./twilio; nothing here calls a vendor.
 */

/** A form body as received: every value of a repeated name, in order. */
export type FormParams = ReadonlyMap<string, readonly string[]>;

/** What the speech relay tells the server over its socket. */
export type RelayInbound =
	| {
			readonly type: "setup";
			readonly session_id: string;
			readonly account_id: string;
			readonly carrier_call_id: string;
			readonly ticket: string | null;
	  }
	| { readonly type: "prompt"; readonly text: string; readonly last: boolean }
	| { readonly type: "interrupt"; readonly heard: string }
	| { readonly type: "dtmf"; readonly digit: string }
	| { readonly type: "error" }
	/** A message type this server does not use (it is ignored, never an error). */
	| { readonly type: "other" };

/** Where a call goes next, as a document the carrier runs. */
export interface CallDocuments {
	/** Speak and listen through the relay; `action_url` is asked what is next when it ends. */
	relay(input: {
		readonly socket_url: string;
		readonly action_url: string;
		readonly ticket: string;
		readonly language: string;
		readonly tts_provider?: string | undefined;
		readonly voice?: string | undefined;
	}): string;
	/** Ring a configured number; the result goes to `action_url`, its pick-up to `answered_url`. */
	dial(input: {
		readonly number: string;
		readonly timeout_seconds: number;
		readonly action_url: string;
		readonly answered_url: string;
	}): string;
	/** Say a fixed message and, when asked to, take a voicemail. */
	message(input: {
		readonly text: string;
		readonly voicemail?:
			| {
					readonly action_url: string;
					readonly recorded_url: string;
					readonly max_seconds: number;
			  }
			| undefined;
	}): string;
	hangup(): string;
	/** An answer that does nothing. */
	empty(): string;
}

export interface CarrierProtocol {
	readonly documents: CallDocuments;
	/** A signed form POST: the exact public URL, every parameter and the signature header. */
	verifyForm(input: {
		readonly url: string;
		readonly params: FormParams;
		readonly signature: string | undefined;
	}): boolean;
	/** The socket's upgrade request, signed over its public address. */
	verifyUpgrade(input: {
		readonly socket_url: string;
		readonly signature: string | undefined;
	}): boolean;
	/** One relay message, or undefined when it is not one the carrier documents. */
	parseRelay(text: string): RelayInbound | undefined;
	/** Words to speak; `last` ends the reply. */
	sayToken(token: string, last: boolean): string;
	/** End the relay session and hand `data` to its action URL. */
	endSession(data: string): string;
}
