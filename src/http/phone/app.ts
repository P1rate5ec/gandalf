import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { VoiceAdapter } from "../../adapters/voice/port.js";
import type { Result } from "../../domain/shared/result.js";
import type { CallRecord } from "../../services/call_record.js";
import { CAPTURE_JS } from "./capture_script.js";
import { phonePage } from "./page.js";
import { PHONE_JS } from "./phone_script.js";
import { PHONE_CSS } from "./styles.js";

/**
 * The test phone (`pnpm testdrive`): one web page on this machine that places calls to the
 * brain the way a voice transport does, over the brain's own HTTP API, and shows what the call
 * put on the record. It is a developer's tool over a fictional business, never a product
 * surface: its command refuses NODE_ENV=production, and this builder refuses any host but
 * loopback.
 *
 * There is no login, so the door is the address:
 * - Host must be exactly the address it was built for (a rebound DNS name is refused);
 * - a write must come from this page's own origin and be JSON (or WAV for speech), so no other
 *   site can send one; a read another site's page starts is refused as well;
 * - the brain's bearer token stays in this process and is never sent to the browser.
 * It imports no public folder (receptionist, public tools, brain) and no owner code.
 */

export interface PhoneAppDeps {
	/** The address the browser uses: `127.0.0.1:<port>`. */
	readonly host: string;
	readonly brain_url: string;
	readonly brain_token: string;
	/** The caller ID the test phone presents. */
	readonly caller_id: string;
	readonly business_name: string;
	readonly timezone: string;
	/** The dialogue model's id, shown on the page. */
	readonly model: string;
	/** The inspection UI's address, when it is running. */
	readonly inspection_url?: string | undefined;
	readonly voice?: VoiceAdapter | undefined;
	readonly record: (
		call_id: string,
	) => Promise<Result<CallRecord, { code: "not_found" }>>;
	readonly fetch_impl?: typeof fetch;
}

const HOST = /^127\.0\.0\.1:\d{1,5}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORWARDED = new Set(["input", "spoken", "transfer-result", "end"]);
const MAX_JSON = 64 * 1024;
const MAX_WAV = 8 * 1024 * 1024;
const SPEECH_TIMEOUT_MS = 30_000;

const HEADERS: Readonly<Record<string, string>> = {
	"content-security-policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src blob:; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"permissions-policy": "camera=(), microphone=(self), geolocation=()",
	"cross-origin-resource-policy": "same-origin",
	"cross-origin-opener-policy": "same-origin",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
	"x-frame-options": "DENY",
};

const startBody = z.strictObject({ withheld: z.boolean().optional() });
const speakBody = z.strictObject({ text: z.string().trim().min(1).max(2000) });

export function buildPhoneApp(deps: PhoneAppDeps): FastifyInstance {
	if (!HOST.test(deps.host))
		throw new Error("the test phone only serves a loopback address");
	const origin = `http://${deps.host}`;
	const request = deps.fetch_impl ?? fetch;
	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: MAX_JSON,
	});
	app.removeContentTypeParser("text/plain");
	app.addContentTypeParser(
		"audio/wav",
		{ parseAs: "buffer", bodyLimit: MAX_WAV },
		(_request, body, done) => done(null, body),
	);

	app.addHook("onRequest", async (req, reply) => {
		for (const [name, value] of Object.entries(HEADERS))
			reply.header(name, value);
		if (req.headers.host !== deps.host)
			return reply.code(421).send({ code: "wrong_host" });
		const site = req.headers["sec-fetch-site"];
		// The page itself may be opened from a link: it carries no data and cannot be framed.
		const opened =
			req.method === "GET" &&
			req.url === "/" &&
			req.headers["sec-fetch-mode"] === "navigate" &&
			req.headers["sec-fetch-dest"] === "document";
		if (
			site !== undefined &&
			site !== "same-origin" &&
			site !== "none" &&
			!opened
		)
			return reply.code(403).send({ code: "refused" });
		if (req.method !== "GET" && req.headers.origin !== origin)
			return reply.code(403).send({ code: "refused" });
	});
	app.setNotFoundHandler((_req, reply) =>
		reply.code(404).send({ code: "not_found" }),
	);
	app.setErrorHandler((error, _req, reply) => {
		const status = (error as { statusCode?: number }).statusCode ?? 500;
		const code = status >= 400 && status < 500 ? status : 500;
		return reply
			.code(code)
			.send({ code: code === 500 ? "failed" : "bad_request" });
	});

	app.get("/", async (_req, reply) =>
		reply.type("text/html; charset=utf-8").send(phonePage(deps.business_name)),
	);
	const asset = (path: string, type: string, body: string): void => {
		app.get(path, async (_req, reply) => reply.type(type).send(body));
	};
	asset("/phone.js", "text/javascript; charset=utf-8", PHONE_JS);
	asset("/capture.js", "text/javascript; charset=utf-8", CAPTURE_JS);
	asset("/phone.css", "text/css; charset=utf-8", PHONE_CSS);
	app.get("/api/config", async () => ({
		business_name: deps.business_name,
		caller_id: deps.caller_id,
		timezone: deps.timezone,
		model: deps.model,
		voice: deps.voice !== undefined,
		inspection_url: deps.inspection_url ?? null,
	}));

	/** One request to the brain; its answer is streamed back as it is produced. */
	const toBrain = async (
		path: string,
		body: unknown,
		reply: { code(n: number): { send(b: unknown): unknown } } & {
			type(t: string): unknown;
		},
	) => {
		let answer: Response;
		try {
			answer = await request(`${deps.brain_url}${path}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${deps.brain_token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify(body ?? {}),
			});
		} catch {
			return reply.code(502).send({ code: "brain_unreachable" });
		}
		if (answer.status === 204 || answer.body === null)
			return reply.code(answer.status).send(null);
		reply.type(
			answer.headers.get("content-type") ?? "application/octet-stream",
		);
		return reply
			.code(answer.status)
			.send(
				Readable.fromWeb(
					answer.body as unknown as Parameters<typeof Readable.fromWeb>[0],
				),
			);
	};

	app.post("/api/calls", async (req, reply) => {
		const body = startBody.safeParse(req.body ?? {});
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		return toBrain(
			"/v1/calls",
			{
				provider: "testphone",
				provider_call_id: randomUUID(),
				from_e164: body.data.withheld === true ? null : deps.caller_id,
				to_e164: null,
			},
			reply,
		);
	});
	app.post<{ Params: { id: string; what: string } }>(
		"/api/calls/:id/:what",
		async (req, reply) => {
			const { id, what } = req.params;
			if (!UUID.test(id) || !FORWARDED.has(what))
				return reply.code(404).send({ code: "not_found" });
			return toBrain(`/v1/calls/${id}/${what}`, req.body, reply);
		},
	);
	app.get<{ Params: { id: string } }>(
		"/api/calls/:id/record",
		async (req, reply) => {
			const found = await deps.record(req.params.id);
			return found.ok
				? found.value
				: reply.code(404).send({ code: "not_found" });
		},
	);

	app.post("/api/speak", async (req, reply) => {
		if (deps.voice === undefined)
			return reply.code(503).send({ code: "no_voice" });
		const body = speakBody.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		try {
			const audio = await deps.voice.synthesize({
				text: body.data.text,
				signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
			});
			return reply.type("audio/wav").send(Buffer.from(audio));
		} catch {
			return reply.code(502).send({ code: "voice_failed" });
		}
	});
	app.post("/api/hear", { bodyLimit: MAX_WAV }, async (req, reply) => {
		if (deps.voice === undefined)
			return reply.code(503).send({ code: "no_voice" });
		if (!Buffer.isBuffer(req.body))
			return reply.code(415).send({ code: "bad_request" });
		try {
			const text = await deps.voice.transcribe({
				audio: req.body,
				signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
			});
			return { text };
		} catch {
			return reply.code(502).send({ code: "voice_failed" });
		}
	});
	return app as unknown as FastifyInstance;
}
