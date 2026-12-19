import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type {
	CarrierProtocol,
	FormParams,
} from "../../adapters/carrier/port.js";
import type {
	PaymentEvent,
	PaymentWebhookPort,
} from "../../adapters/payments/port.js";
import type { BrainPort } from "./brain.js";
import { CLOSE } from "./frames.js";
import type { RelayTimer } from "./keypad.js";
import type { CarrierSettings, LeadDeps } from "./settings.js";
import { inboundText, type TextPorts, Texts } from "./texts.js";
import { type Answer, VoiceCalls } from "./voice_calls.js";
import {
	handshakeAccept,
	refuseUpgrade,
	ServerSocket,
	type SocketOptions,
} from "./websocket.js";

/**
 * The carrier server (`pnpm carrier`): where the phone company's requests arrive. It is a client
 * of the brain over HTTP and holds no public, owner or vendor code; the carrier's own formats
 * come in through a port.
 *
 *   POST /twilio/voice           a call rang                  -> the relay document, or the fallback
 *   WS   /twilio/relay           the call's speech, as text
 *   POST /twilio/after           the relay ended              -> transfer, voicemail, hang up, fallback
 *   POST /twilio/dial-answered   the transfer was picked up
 *   POST /twilio/dial-result     the transfer's outcome       -> hang up, or back to the receptionist
 *   POST /twilio/voicemail       the recording ended          -> hang up
 *   POST /twilio/recording       a recording exists
 *   POST /twilio/status          the call's last word
 *   POST /twilio/sms             a text or a WhatsApp message
 *   POST /twilio/message-status  what became of one we sent
 *   POST /email/status           the same for an email
 *   POST /payments/events        a payment provider's signed event about a pay link (D-182)
 *   GET  /healthz                liveness, no data
 *
 * Every POST and the socket's upgrade carry the carrier's signature, checked over the configured
 * public address (never a request header) before anything is read from them; then the account
 * and the business number must be the configured ones. Anything else is 403 with no words.
 * Voice and texts each have their own switch; off is 404.
 */

export interface EmailStatusPort {
	/** A verified event, "ignored" for one that says nothing of delivery, undefined when refused. */
	read(input: {
		readonly raw: string;
		readonly headers: Readonly<Record<string, string | undefined>>;
	}):
		| {
				readonly provider_message_id: string;
				readonly status: string;
		  }
		| "ignored"
		| undefined;
}

export interface DeliveryStatusPort {
	update(status: {
		readonly provider: "twilio" | "resend";
		/** The delivery this server asked to be told about, when the callback names it. */
		readonly delivery_id: string | undefined;
		readonly provider_message_id: string;
		readonly status: string;
		readonly error_code: string | undefined;
	}): Promise<void>;
}

/**
 * A payment provider's signed events (D-182). The line only writes an event down, once by its id;
 * the owner's side applies it to the invoice. Absent (no signing secret): the route is 404.
 */
export interface PaymentEventsPort {
	readonly webhook: PaymentWebhookPort;
	record(event: PaymentEvent): Promise<"recorded" | "duplicate">;
}

export interface CarrierAppDeps extends LeadDeps, TextPorts {
	readonly settings: CarrierSettings;
	readonly protocol: CarrierProtocol;
	readonly brain: BrainPort;
	readonly timer: RelayTimer;
	readonly ticket: () => string;
	/** Reads a form body as received; undefined when it is malformed. */
	readonly parse_form: (body: string) => FormParams | undefined;
	readonly delivery_status: DeliveryStatusPort;
	readonly email_status?: EmailStatusPort | undefined;
	readonly payment_events?: PaymentEventsPort | undefined;
	readonly socket?: Partial<SocketOptions>;
	/** How long a new socket has to say which call it is. */
	readonly setup_ms?: number;
}

export type CarrierApp = FastifyInstance & {
	carrier: { readonly voice: VoiceCalls; readonly texts: Texts };
};

const MAX_BODY = 64 * 1024;
const SETUP_MS = 5_000;
/** Sockets that have not yet said which call they are. */
const MAX_WAITING_SOCKETS = 20;
const SIGNATURE = "x-twilio-signature";
const XML = "text/xml; charset=utf-8";
const ID = /^[A-Za-z0-9]{2,64}$/;

const one = (params: FormParams, name: string): string | undefined => {
	const values = params.get(name);
	return values?.length === 1 ? values[0] : undefined;
};
const headerOf = (
	headers: IncomingMessage["headers"],
	name: string,
): string | undefined => {
	const value = headers[name];
	return typeof value === "string" ? value : undefined;
};

export function buildCarrierApp(deps: CarrierAppDeps): CarrierApp {
	const { settings, protocol } = deps;
	if (!/^https:\/\/[^/?#@\s]+$/.test(settings.public_url))
		throw new Error(
			"the carrier's public address must be a plain https origin",
		);
	const voice = new VoiceCalls(deps);
	const texts = new Texts(deps);
	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: MAX_BODY,
	});
	app.removeAllContentTypeParsers();
	for (const type of ["application/x-www-form-urlencoded", "application/json"])
		app.addContentTypeParser(type, { parseAs: "string" }, (_req, body, done) =>
			done(null, body),
		);
	app.addHook("onRequest", async (_req, reply) => {
		reply.header("cache-control", "no-store");
	});
	app.setNotFoundHandler((_req, reply) => reply.code(404).send());
	app.setErrorHandler((error, _req, reply) => {
		const status = (error as { statusCode?: number }).statusCode ?? 500;
		const code = status >= 400 && status < 500 ? status : 500;
		if (code === 500) deps.log("carrier_request_failed");
		return reply.code(code).send();
	});

	const xml = (reply: FastifyReply, body: string) => reply.type(XML).send(body);
	const answer = (reply: FastifyReply, result: Answer) =>
		result.ok ? xml(reply, result.document) : reply.code(result.status).send();

	type Handler = (
		form: FormParams,
		reply: FastifyReply,
		query: URLSearchParams,
	) => Promise<unknown>;
	/** A signed form POST of the configured account, and nothing else. */
	const signed = (path: string, on: boolean, handler: Handler): void => {
		app.post(path, async (req, reply) => {
			if (!on) return reply.code(404).send();
			const form =
				typeof req.body === "string" &&
				(req.headers["content-type"] ?? "").startsWith(
					"application/x-www-form-urlencoded",
				)
					? deps.parse_form(req.body)
					: undefined;
			const url = req.raw.url ?? "";
			const ok =
				form !== undefined &&
				protocol.verifyForm({
					url: `${settings.public_url}${url}`,
					params: form,
					signature: headerOf(req.headers, SIGNATURE),
				}) &&
				one(form, "AccountSid") === settings.account_id;
			if (!ok || form === undefined) {
				deps.log("request_refused", { path });
				return reply.code(403).send();
			}
			return handler(form, reply, new URL(url, "https://x").searchParams);
		});
	};
	const sidOf = (form: FormParams, name = "CallSid"): string | undefined => {
		const sid = one(form, name);
		return sid !== undefined && ID.test(sid) ? sid : undefined;
	};
	/** A call to this business, from the carrier's own id for it. */
	const callOf = (form: FormParams) => {
		const sid = sidOf(form);
		return sid === undefined
			? undefined
			: {
					sid,
					from: one(form, "From") ?? null,
					to: one(form, "To") ?? null,
				};
	};

	signed("/twilio/voice", settings.voice, async (form, reply) => {
		const call = callOf(form);
		if (call === undefined || call.to !== settings.phone_number)
			return reply.code(403).send();
		return answer(reply, await voice.answer(call));
	});
	signed("/twilio/after", settings.voice, async (form, reply) => {
		const call = callOf(form);
		if (call === undefined) return reply.code(403).send();
		return answer(
			reply,
			await voice.after({ ...call, status: one(form, "SessionStatus") }),
		);
	});
	signed("/twilio/dial-answered", settings.voice, async (form, reply) => {
		const parent = sidOf(form, "ParentCallSid");
		if (parent !== undefined && one(form, "CallStatus") === "in-progress")
			await voice.dialAnswered({ parent_sid: parent });
		return xml(reply, protocol.documents.empty());
	});
	signed("/twilio/dial-result", settings.voice, async (form, reply) => {
		const call = callOf(form);
		if (call === undefined) return reply.code(403).send();
		return answer(
			reply,
			await voice.dialResult({
				sid: call.sid,
				status: one(form, "DialCallStatus"),
			}),
		);
	});
	signed("/twilio/voicemail", settings.voice, async (_form, reply) =>
		xml(reply, protocol.documents.hangup()),
	);
	const recordings = new Set<string>();
	signed("/twilio/recording", settings.voice, async (form, reply) => {
		const call = callOf(form);
		const id = sidOf(form, "RecordingSid");
		const seconds = Number(one(form, "RecordingDuration") ?? "0");
		if (call === undefined || id === undefined) return reply.code(403).send();
		// Told twice of one recording: kept once. An empty one is no message.
		if (
			one(form, "RecordingStatus") === "completed" &&
			Number.isInteger(seconds) &&
			seconds > 0 &&
			!recordings.has(id)
		) {
			recordings.add(id);
			const kept = await voice.recorded({
				...call,
				recording_id: id,
				seconds,
			});
			if (!kept) {
				recordings.delete(id);
				return reply.code(500).send();
			}
		}
		return xml(reply, protocol.documents.empty());
	});
	signed("/twilio/status", settings.voice, async (form, reply) => {
		const call = callOf(form);
		if (call === undefined) return reply.code(403).send();
		await voice.finished({ sid: call.sid, status: one(form, "CallStatus") });
		return xml(reply, protocol.documents.empty());
	});

	signed("/twilio/sms", settings.texts, async (form, reply) => {
		const message = inboundText(settings, {
			id: one(form, "MessageSid"),
			from: one(form, "From"),
			to: one(form, "To"),
			body: one(form, "Body"),
		});
		if (message === undefined) return reply.code(403).send();
		// Not kept anywhere: the carrier is told, so its own log and fallback know.
		if (!(await texts.receive(message))) return reply.code(500).send();
		return xml(reply, protocol.documents.empty());
	});
	// A status is always taken: messages sent before a switch went off still have an outcome.
	signed("/twilio/message-status", true, async (form, reply, query) => {
		const id = sidOf(form, "MessageSid");
		const status = one(form, "MessageStatus");
		if (id === undefined || status === undefined) return reply.code(403).send();
		await deps.delivery_status.update({
			provider: "twilio",
			delivery_id: query.get("d") ?? undefined,
			provider_message_id: id,
			status,
			error_code: one(form, "ErrorCode"),
		});
		return xml(reply, protocol.documents.empty());
	});
	app.post("/email/status", async (req, reply) => {
		if (deps.email_status === undefined) return reply.code(404).send();
		const event =
			typeof req.body === "string"
				? deps.email_status.read({
						raw: req.body,
						headers: {
							"svix-id": headerOf(req.headers, "svix-id"),
							"svix-timestamp": headerOf(req.headers, "svix-timestamp"),
							"svix-signature": headerOf(req.headers, "svix-signature"),
						},
					})
				: undefined;
		if (event === undefined) return reply.code(403).send();
		if (event !== "ignored")
			await deps.delivery_status.update({
				provider: "resend",
				delivery_id: undefined,
				provider_message_id: event.provider_message_id,
				status: event.status,
				error_code: undefined,
			});
		return reply.code(200).send();
	});
	// D-182: verified over the body exactly as received; a failure to write is 500 (told again).
	app.post("/payments/events", async (req, reply) => {
		const port = deps.payment_events;
		if (port === undefined) return reply.code(404).send();
		const event =
			typeof req.body === "string"
				? port.webhook.read({
						raw: req.body,
						headers: {
							"stripe-signature": headerOf(req.headers, "stripe-signature"),
						},
					})
				: undefined;
		if (event === undefined) {
			deps.log("request_refused", { path: "/payments/events" });
			return reply.code(403).send();
		}
		if (event !== "ignored") await port.record(event);
		return reply.code(200).send();
	});
	app.get("/healthz", async () => ({ status: "ok" }));

	const sockets = new Set<ServerSocket>();
	let waiting = 0;
	app.server.on(
		"upgrade",
		(request: IncomingMessage, stream: Duplex, head: Buffer) => {
			if (!settings.voice || request.url !== "/twilio/relay")
				return refuseUpgrade(stream, 404);
			const accept = handshakeAccept(request);
			if (accept === undefined) return refuseUpgrade(stream, 400);
			const trusted = protocol.verifyUpgrade({
				socket_url: voice.socketUrl,
				signature: headerOf(request.headers, SIGNATURE),
			});
			if (!trusted) {
				deps.log("upgrade_refused");
				return refuseUpgrade(stream, 403);
			}
			if (
				waiting >= MAX_WAITING_SOCKETS ||
				sockets.size >= 4 * settings.max_calls
			)
				return refuseUpgrade(stream, 503);
			openRelay(accept, stream, head);
		},
	);

	function openRelay(accept: string, stream: Duplex, head: Buffer): void {
		const socket = new ServerSocket(stream, {
			timer: deps.timer,
			...deps.socket,
		});
		sockets.add(socket);
		waiting++;
		let call: ReturnType<VoiceCalls["connect"]>;
		const settle = (): void => {
			if (setup === undefined) return;
			deps.timer.clear(setup);
			setup = undefined;
			waiting--;
		};
		let setup: unknown = deps.timer.set(deps.setup_ms ?? SETUP_MS, () => {
			deps.log("setup_not_received");
			socket.close(CLOSE.policy);
		});
		socket.open(accept, head, {
			message(text) {
				const message = protocol.parseRelay(text);
				if (message === undefined) {
					deps.log("relay_message_refused");
					socket.close(CLOSE.policy);
				} else if (call !== undefined) {
					// A second setup on a socket in use is a broken contract.
					if (message.type === "setup") socket.close(CLOSE.policy);
					else call.receive(message);
				} else if (message.type === "setup") {
					settle();
					call = voice.connect(message, socket);
					if (call === undefined) {
						deps.log("setup_refused");
						socket.close(CLOSE.policy);
					}
				} else socket.close(CLOSE.policy);
			},
			closed({ code }) {
				settle();
				sockets.delete(socket);
				void call?.closed(code);
			},
		});
	}

	app.addHook("preClose", async () => {
		await voice.endAll();
		for (const socket of sockets) socket.close(CLOSE.going_away);
		await texts.idle();
	});
	app.decorate("carrier", { voice, texts });
	return app as unknown as CarrierApp;
}
