import Fastify, {
	type FastifyInstance,
	type FastifyReply,
	type FastifyRequest,
} from "fastify";
import { z } from "zod";
import type { VoiceAdapter } from "../../adapters/voice/port.js";
import type { AssistantSurface } from "../../domain/owner_agent/surface.js";
import { PhoneEvents } from "./events.js";
import { isWholeWav } from "./wav.js";

/*
 * `owner:phone` (D-140, plan 2026-11-30 Task 5; contract docs/phone/contract.md): the owner's
 * paired phone talks to his assistant here. Owner world only (invariant 1): nothing public
 * imports this folder. On every request, in this order: the Host must be the configured one
 * exactly (421); every route but /healthz and /phone/pair needs the paired phone's secret as a
 * Bearer, checked before the body is read: the right one is let in whatever came before (behind
 * `tailscale serve` every caller is 127.0.0.1, and a 256-bit secret needs no throttle), and only
 * failures are counted: an address with five failed authentications in the last minute is
 * answered 429, otherwise 401. /phone/pair waits (429) on the same count. A removed phone is out
 * on its next request. A broken upload is never heard. Nothing is logged: the pairing answer and
 * the secret pass through no logger.
 */

/** 16 kHz mono 16-bit PCM: about 131 s of speech. */
export const MAX_WAV = 4 * 1024 * 1024;
const MAX_JSON = 16 * 1024;
const MAX_SAY = 2000;
const MAX_STREAMS = 4;
const FAIL_WINDOW_MS = 60_000;
const MAX_FAILS = 5;
const MAX_ADDRESSES = 1000;
const STREAM_RECHECK_MS = 5_000;
const KEEPALIVE_MS = 15_000;
const SPEECH_TIMEOUT_MS = 30_000;
const LIVE: ReadonlySet<string> = new Set([
	"running",
	"waiting_approval",
	"waiting_owner",
]);

/** The paired phone as the server sees it; key and point are absent only in a fake. */
export interface PhoneDeviceView {
	readonly id: string;
	readonly name: string;
	readonly key_id: string | null;
	readonly pub: Uint8Array | null;
}

export type PhoneDecision = {
	approval_id: string;
	device_id: string;
	decision: "approve" | "decline";
	key_id?: string;
	signature?: Uint8Array;
};

export interface PhoneAppDeps {
	/** Task 4's lookup: the one active phone whose secret this is. */
	deviceBySecret(secret: string): Promise<PhoneDeviceView | null>;
	readonly surface: AssistantSurface;
	readonly voice?: VoiceAdapter | undefined;
	/** Milliseconds; the server's clock. */
	readonly now?: () => number;
	readonly poll_ms?: number;
	/** Task 4's completePairing. Absent: pairing is off here. */
	readonly pair?: (input: {
		code: string;
		device_name: string;
		key_id: string;
		pub: string;
	}) => Promise<
		| { device_id: string; secret: string; name: string; key_id: string }
		| { refused: string }
	>;
	/** Task 6's decidePhoneApproval. Absent: the phone answers nothing. */
	readonly decide?: (
		input: PhoneDecision,
	) => Promise<{ ok: true; state: string } | { ok: false; code: string }>;
	/** The signed request and what runs, for an open approval this phone may answer. */
	readonly approvalFor?: (
		approval_id: string,
		device_id: string,
	) => Promise<object | undefined>;
}

const HEADERS: Readonly<Record<string, string>> = {
	"cache-control": "no-store",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cross-origin-resource-policy": "same-origin",
	"content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

/** Routes that need no Bearer (the Host rule and the rate limit still hold). */
const OPEN: ReadonlySet<string> = new Set(["GET /healthz", "POST /phone/pair"]);
/** A pairing refused for its code counts as a failed authentication. */
const CODE_FAILURES: ReadonlySet<string> = new Set([
	"bad_code",
	"used",
	"expired",
]);

const BASE64 = /^[A-Za-z0-9+/]{1,400}={0,2}$/;
const keyId = z.string().regex(/^[0-9a-f]{16}$/);
const base64 = z.string().max(400).regex(BASE64);
const sayBody = z.strictObject({ text: z.string().min(1).max(MAX_SAY) });
const pairBody = z.strictObject({
	code: z.string().min(1).max(100),
	device_name: z.string().min(1).max(80),
	key_id: z.string().min(1).max(64),
	pub: z.string().min(1).max(200),
});
const keyBody = z.strictObject({ key_id: keyId, pub: base64 });
const decideBody = z.strictObject({
	decision: z.enum(["approve", "decline"]),
	key_id: keyId.optional(),
	signature: base64.optional(),
});
const resumeBody = z.strictObject({ key_id: keyId, signature: base64 });
const UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TURN_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Strict base64 to bytes, or undefined. */
function bytesOf(text: string): Buffer | undefined {
	const bytes = Buffer.from(text, "base64");
	return bytes.toString("base64") === text ? bytes : undefined;
}

export function buildPhoneApp(
	deps: PhoneAppDeps,
	options: { host: string },
): FastifyInstance {
	const host = options.host;
	if (typeof host !== "string" || !/^[A-Za-z0-9.:[\]-]{1,253}$/.test(host))
		throw new Error("the phone server needs its exact host name");
	const now = deps.now ?? Date.now;
	const { surface } = deps;
	const events = new PhoneEvents({
		surface,
		voice: deps.voice,
		now,
		poll_ms: deps.poll_ms ?? 400,
		approvalFor: deps.approvalFor,
	});
	const devices = new WeakMap<FastifyRequest, PhoneDeviceView>();
	const secrets = new WeakMap<FastifyRequest, string>();
	const failures = new Map<string, number[]>();
	const closers = new Set<() => void>();

	const recent = (address: string): number[] => {
		const since = now() - FAIL_WINDOW_MS;
		const kept = (failures.get(address) ?? []).filter((at) => at > since);
		if (kept.length === 0) failures.delete(address);
		else failures.set(address, kept);
		return kept;
	};
	const fail = (address: string): void => {
		if (failures.size >= MAX_ADDRESSES)
			for (const key of [...failures.keys()]) recent(key);
		// Still full: the oldest address is forgotten, never the memory unbounded.
		const oldest = failures.keys().next().value;
		if (failures.size >= MAX_ADDRESSES && oldest !== undefined)
			failures.delete(oldest);
		failures.set(address, [...recent(address), now()]);
	};

	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: MAX_JSON,
		requestTimeout: 60_000,
	});
	app.removeContentTypeParser("text/plain");
	app.addContentTypeParser(
		"audio/wav",
		{ parseAs: "buffer", bodyLimit: MAX_WAV },
		(_request, body, done) => done(null, body),
	);
	// Every route has its own limit, so the audio parser's is only ever /phone/hear's.
	app.addHook("onRoute", (route) => {
		route.bodyLimit ??= MAX_JSON;
	});

	app.addHook("onRequest", async (req, reply) => {
		for (const [name, value] of Object.entries(HEADERS))
			reply.header(name, value);
		if (req.headers.host !== host)
			return reply.code(421).send({ code: "wrong_host" });
		const address = req.ip;
		const route = `${req.method} ${req.routeOptions.url ?? ""}`;
		if (route === "GET /healthz") return;
		const held = (): boolean => recent(address).length >= MAX_FAILS;
		if (OPEN.has(route)) {
			if (held()) return reply.code(429).send({ code: "rate_limited" });
			return;
		}
		// The right Bearer first: the paired phone (and its Stop) is never held by others' failures.
		const given = /^Bearer ([A-Za-z0-9_-]{1,128})$/.exec(
			req.headers.authorization ?? "",
		)?.[1];
		const device =
			given === undefined ? null : await deps.deviceBySecret(given);
		if (device === null) {
			if (held()) return reply.code(429).send({ code: "rate_limited" });
			fail(address);
			return reply.code(401).send({ code: "unauthorized" });
		}
		devices.set(req, device);
		secrets.set(req, given as string);
	});
	app.setNotFoundHandler((_req, reply) =>
		reply.code(404).send({ code: "not_found" }),
	);
	app.setErrorHandler((error, _req, reply) => {
		const status = (error as { statusCode?: number }).statusCode ?? 500;
		if (status === 413) return reply.code(413).send({ code: "too_large" });
		if (status >= 400 && status < 500)
			return reply.code(status).send({ code: "bad_request" });
		return reply.code(500).send({ code: "failed" });
	});

	const deviceOf = (req: FastifyRequest): PhoneDeviceView => {
		const device = devices.get(req);
		// The hook set it for every Bearer route; anything else is refused, never guessed.
		if (device === undefined) throw new Error("no device on a Bearer route");
		return device;
	};

	/** A turn: its id at once, `status thinking` on the stream, the reply when the task ends. */
	const turn = async (
		reply: FastifyReply,
		text: string,
		source: "voice" | "assistant_page",
	): Promise<{ turn_id: string } | undefined> => {
		const turn_id = await events.newTurn();
		const made = await surface.submit(text, source).catch(() => undefined);
		if (made === undefined || !made.ok) {
			events.abandon(turn_id, "idle");
			await reply.code(409).send({ code: made?.code ?? "failed" });
			return undefined;
		}
		events.started(turn_id, made.task_id);
		return { turn_id };
	};

	app.get("/healthz", async () => ({ status: "ok" }));

	app.post("/phone/pair", async (req, reply) => {
		const body = pairBody.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		if (deps.pair === undefined)
			return reply.code(503).send({ code: "pairing_off" });
		const done = await deps.pair(body.data);
		if ("refused" in done) {
			if (CODE_FAILURES.has(done.refused)) fail(req.ip);
			return reply.code(409).send({ code: done.refused });
		}
		return {
			device_id: done.device_id,
			secret: done.secret,
			name: done.name,
			// D-149: the key fingerprint stored for this phone, which the phone shows to compare.
			key_id: done.key_id,
		};
	});

	app.post("/phone/key", async (req, reply) => {
		const body = keyBody.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		const device = deviceOf(req);
		const pub = bytesOf(body.data.pub);
		// A key is registered at pairing only; this says whether the phone still holds it.
		const same =
			pub !== undefined &&
			device.pub !== null &&
			device.key_id === body.data.key_id &&
			Buffer.from(device.pub).equals(pub);
		return same ? { ok: true } : reply.code(409).send({ code: "key_conflict" });
	});

	app.post("/phone/say", async (req, reply) => {
		const body = sayBody.safeParse(req.body);
		const text = body.success ? body.data.text.trim() : "";
		if (text === "") return reply.code(400).send({ code: "bad_request" });
		deviceOf(req);
		return (await turn(reply, text, "assistant_page")) ?? reply;
	});

	app.post("/phone/hear", { bodyLimit: MAX_WAV }, async (req, reply) => {
		deviceOf(req);
		if (!Buffer.isBuffer(req.body))
			return reply.code(415).send({ code: "bad_request" });
		if (!isWholeWav(req.body))
			return reply.code(400).send({ code: "bad_audio" });
		if (deps.voice === undefined)
			return reply.code(503).send({ code: "no_voice" });
		let text: string;
		try {
			text = (
				await deps.voice.transcribe({
					audio: req.body,
					signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
				})
			)
				.trim()
				.slice(0, MAX_SAY);
		} catch {
			return reply.code(502).send({ code: "voice_failed" });
		}
		if (text === "") {
			const turn_id = await events.newTurn();
			events.abandon(turn_id, "didnt_catch");
			return { turn_id, text };
		}
		const started = await turn(reply, text, "voice");
		return started === undefined ? reply : { ...started, text };
	});

	app.get("/phone/events", async (req, reply) => {
		const device = deviceOf(req);
		const secret = secrets.get(req) ?? "";
		if (events.streams >= MAX_STREAMS)
			return reply.code(429).send({ code: "too_many_streams" });
		await events.start();
		reply.hijack();
		const raw = reply.raw;
		let checked = now();
		let ended = false;
		const end = (): void => {
			if (ended) return;
			ended = true;
			clearInterval(timer);
			closers.delete(end);
			unsubscribe();
			raw.end();
		};
		const unsubscribe = events.subscribe({
			device_id: device.id,
			send: (event, data) => {
				if (!ended)
					raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
			},
		});
		// Subscribed first: whatever a request causes once the phone sees the stream is on it.
		raw.writeHead(200, {
			...HEADERS,
			"content-type": "text/event-stream; charset=utf-8",
			connection: "keep-alive",
		});
		raw.write(": connected\n\n");
		// A phone removed at the Mac stops hearing anything within seconds.
		const timer = setInterval(
			() => {
				if (now() - checked < STREAM_RECHECK_MS) {
					raw.write(": still here\n\n");
					return;
				}
				checked = now();
				void deps
					.deviceBySecret(secret)
					.then((still) => {
						if (still === null || still.id !== device.id) end();
					})
					.catch(end);
			},
			Math.min(KEEPALIVE_MS, STREAM_RECHECK_MS),
		);
		closers.add(end);
		raw.on("close", end);
	});

	app.get<{ Params: { turn_id: string } }>(
		"/phone/speech/:turn_id",
		async (req, reply) => {
			deviceOf(req);
			const id = req.params.turn_id;
			const found = TURN_ID.test(id)
				? events.speech(id)
				: ({ state: "none" } as const);
			if (found.state !== "ready")
				return reply.code(404).send({ code: "not_found" });
			if (deps.voice === undefined)
				return reply.code(503).send({ code: "no_voice" });
			const audio = await found.audio;
			if (audio === undefined)
				return reply.code(502).send({ code: "voice_failed" });
			return reply.type("audio/wav").send(Buffer.from(audio));
		},
	);

	// No file is sent on the stream yet (owner files are a later task): every id is unknown.
	app.get<{ Params: { id: string } }>(
		"/phone/files/:id",
		async (req, reply) => {
			deviceOf(req);
			return reply.code(404).send({ code: "not_found" });
		},
	);

	app.post<{ Params: { id: string } }>(
		"/phone/approvals/:id",
		async (req, reply) => {
			const device = deviceOf(req);
			const body = decideBody.safeParse(req.body);
			if (!body.success) return reply.code(400).send({ code: "bad_request" });
			if (!UUID.test(req.params.id))
				return reply.code(404).send({ code: "not_found" });
			const signature =
				body.data.signature === undefined
					? undefined
					: bytesOf(body.data.signature);
			if (body.data.signature !== undefined && signature === undefined)
				return reply.code(400).send({ code: "bad_request" });
			if (deps.decide === undefined)
				return reply.code(503).send({ code: "approvals_off" });
			const done = await deps.decide({
				approval_id: req.params.id,
				device_id: device.id,
				decision: body.data.decision,
				...(body.data.key_id === undefined ? {} : { key_id: body.data.key_id }),
				...(signature === undefined ? {} : { signature }),
			});
			if (done.ok) return { state: done.state };
			return reply
				.code(done.code === "not_found" ? 404 : 409)
				.send({ code: done.code });
		},
	);

	/** Stop: Mac control ends at once, then every live task is stopped. */
	app.post("/phone/stop", async (req, reply) => {
		deviceOf(req);
		const empty =
			req.body === undefined ||
			req.body === null ||
			z.strictObject({}).safeParse(req.body).success;
		if (!empty) return reply.code(400).send({ code: "bad_request" });
		surface.endControl();
		for (const task of await surface.tasks())
			if (LIVE.has(task.state)) await surface.stop(task.id);
		events.broadcast("stopped", {});
		return { stopped: true };
	});

	// Resume needs the phone's signature over the resume request: plan Task 10, not built yet.
	app.post("/phone/resume", async (req, reply) => {
		deviceOf(req);
		const body = resumeBody.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		return reply.code(501).send({ code: "not_built" });
	});

	app.addHook("preClose", async () => {
		for (const end of [...closers]) end();
		events.stop();
	});
	return app;
}
