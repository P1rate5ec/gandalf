import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { VoiceAdapter } from "../../adapters/voice/port.js";
import type { AssistantSurface } from "../../domain/owner_agent/surface.js";
import { OWNER_CSS, ownerPage } from "./page.js";
import { CAPTURE_JS, OWNER_JS } from "./page_script.js";

/**
 * The owner's own server: the assistant by voice and by text, on this machine only. Separate
 * from the receptionist's brain and from the inspection UI, with its own token and port
 * (invariant 1). Every route that reads or does anything needs the bearer token; the page
 * itself holds no data. The token comes in the address's fragment (never sent to a server),
 * is kept for the tab, and goes out as a header, so no other site can use it.
 */

export interface OwnerAppDeps {
	/** The address the browser uses: `127.0.0.1:<port>`. */
	readonly host: string;
	readonly token: string;
	readonly surface: AssistantSurface;
	readonly model: string;
	readonly voice?: VoiceAdapter | undefined;
	readonly ready: () => Promise<boolean>;
	readonly poll_ms?: number;
	/** Says the briefing on the pages, in code's words; needs no model. */
	readonly brief?: (kind: "briefing" | "debrief") => Promise<string>;
	/** Told how many pages are open whenever that changes. */
	readonly on_pages?: (open: number) => void;
	/**
	 * Makes one phone pairing code when the owner presses "Pair a phone" (D-175). Absent: the page
	 * has no such button. Wired by `pnpm owner:server` with the owner's database role.
	 */
	readonly pair?: () => Promise<PhonePairOffer>;
}

/** What the "Pair a phone" button shows: the QR's modules, the code to type and the address. */
export type PhonePairOffer =
	| {
			readonly ok: true;
			readonly url: string;
			readonly code: string;
			readonly expires_at: string;
			readonly qr: readonly (readonly boolean[])[];
	  }
	| { readonly ok: false; readonly problem: string };

const HOST = /^127\.0\.0\.1:\d{1,5}$/;
export const MIN_TOKEN = 32;
const MAX_WAV = 8 * 1024 * 1024;
const SPEECH_TIMEOUT_MS = 30_000;
const MAX_STREAMS = 6;
const STOP = /^(please )?(stop|stop it|stop everything|stop that)[.!]?$/i;

/** Asked for by name, the briefing comes from code at once. */
const BRIEFING =
	/^(please )?((give me|read me|read|what is|what's) )?(the |my )?(morning |daily )?briefing( please)?[.!?]?$/i;
const DEBRIEF =
	/^(please )?((give me|read me|read|what is|what's) )?(the |my )?(evening |daily )?debrief( please)?[.!?]?$/i;

const LIVE: ReadonlySet<string> = new Set([
	"running",
	"waiting_approval",
	"waiting_owner",
]);

const HEADERS: Readonly<Record<string, string>> = {
	"content-security-policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"permissions-policy": "camera=(), microphone=(self), geolocation=()",
	"cross-origin-resource-policy": "same-origin",
	"cross-origin-opener-policy": "same-origin",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
	"x-frame-options": "DENY",
};

const uuid = z.uuid();
const sayBody = z.strictObject({
	text: z.string().trim().min(1).max(8000),
	conversation_id: uuid.optional(),
	source: z.enum(["voice", "assistant_page"]),
});
const decideBody = z.strictObject({
	answer: z.enum(["approve", "decline"]),
	shown_sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const same = (a: string, b: string): boolean =>
	timingSafeEqual(
		createHash("sha256").update(a).digest(),
		createHash("sha256").update(b).digest(),
	);

export function buildOwnerApp(deps: OwnerAppDeps): FastifyInstance {
	if (!HOST.test(deps.host))
		throw new Error("the owner server only serves a loopback address");
	if (deps.token.length < MIN_TOKEN)
		throw new Error("the owner server needs a token of at least 32 characters");
	const { surface } = deps;
	const origin = `http://${deps.host}`;
	const streams = new Set<() => void>();
	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: 64 * 1024,
	});
	app.removeContentTypeParser("text/plain");
	app.addContentTypeParser(
		"audio/wav",
		{ parseAs: "buffer", bodyLimit: MAX_WAV },
		(_request, body, done) => done(null, body),
	);

	const OPEN = new Set([
		"/",
		"/owner.js",
		"/capture.js",
		"/owner.css",
		"/healthz",
		"/readyz",
	]);
	app.addHook("onRequest", async (req, reply) => {
		for (const [name, value] of Object.entries(HEADERS))
			reply.header(name, value);
		if (req.headers.host !== deps.host)
			return reply.code(421).send({ code: "wrong_host" });
		const site = req.headers["sec-fetch-site"];
		const opened =
			req.method === "GET" &&
			req.url === "/" &&
			req.headers["sec-fetch-mode"] === "navigate";
		if (
			site !== undefined &&
			site !== "same-origin" &&
			site !== "none" &&
			!opened
		)
			return reply.code(403).send({ code: "refused" });
		if (req.method !== "GET" && req.headers.origin !== origin)
			return reply.code(403).send({ code: "refused" });
		if (req.method === "GET" && OPEN.has(req.url)) return;
		const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
		if (given === undefined || !same(given, deps.token))
			return reply.code(401).send({ code: "unauthorized" });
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

	const asset = (path: string, type: string, body: string): void => {
		app.get(path, async (_req, reply) => reply.type(type).send(body));
	};
	asset("/", "text/html; charset=utf-8", ownerPage());
	asset("/owner.js", "text/javascript; charset=utf-8", OWNER_JS);
	asset("/capture.js", "text/javascript; charset=utf-8", CAPTURE_JS);
	asset("/owner.css", "text/css; charset=utf-8", OWNER_CSS);
	app.get("/healthz", async () => ({ status: "ok" }));
	app.get("/readyz", async (_req, reply) => {
		const ok = (await deps.ready()) && surface.off_reason === undefined;
		return reply
			.code(ok ? 200 : 503)
			.send({ status: ok ? "ready" : "unavailable" });
	});

	app.get("/api/config", async () => ({
		model: deps.model,
		off_reason: surface.off_reason ?? null,
		voice: deps.voice !== undefined,
		pair: deps.pair !== undefined,
		drivers: surface.drivers,
	}));
	/** A new phone pairing code, shown once on the page that asked (behind the token and origin checks). */
	app.post("/api/phone/pair", async (req, reply) => {
		reply.header("cache-control", "no-store");
		if (deps.pair === undefined)
			return reply.code(404).send({ code: "not_found" });
		if (!z.strictObject({}).safeParse(req.body).success)
			return reply.code(400).send({ code: "bad_request" });
		const offer = await deps.pair();
		if (!offer.ok)
			return reply.code(409).send({ code: "refused", problem: offer.problem });
		return {
			url: offer.url,
			code: offer.code,
			expires_at: offer.expires_at,
			qr: offer.qr,
		};
	});
	app.get("/api/state", async () => ({
		tasks: await surface.tasks(),
		approvals: await surface.approvals(),
		questions: await surface.questions(),
		control: await surface.control(),
	}));
	app.get<{ Params: { id: string } }>("/api/tasks/:id", async (req, reply) => {
		const task = await surface.task(req.params.id);
		return task ?? reply.code(404).send({ code: "not_found" });
	});

	const stopAll = async (): Promise<number> => {
		surface.endControl();
		let stopped = 0;
		for (const task of await surface.tasks())
			if (LIVE.has(task.state) && (await surface.stop(task.id))) stopped++;
		return stopped;
	};
	/** What the owner typed, or said when it answered nothing that was asked. */
	app.post("/api/say", async (req, reply) => {
		const body = sayBody.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		const { text, source, conversation_id } = body.data;
		if (STOP.test(text)) return { stopped: await stopAll() };
		if (deps.brief !== undefined) {
			const kind = BRIEFING.test(text)
				? "briefing"
				: DEBRIEF.test(text)
					? "debrief"
					: undefined;
			// The words reach the page as an event, like everything that is spoken.
			if (kind !== undefined) {
				await deps.brief(kind);
				return { briefed: kind };
			}
		}
		const made = await surface.submit(text, source, conversation_id);
		return made.ok
			? { task_id: made.task_id }
			: reply.code(409).send({ code: made.code });
	});
	app.post<{ Params: { id: string } }>("/api/tasks/:id/stop", async (req) => ({
		stopped: await surface.stop(req.params.id),
	}));
	app.post<{ Params: { id: string } }>(
		"/api/approvals/:id",
		async (req, reply) => {
			const body = decideBody.safeParse(req.body);
			if (!body.success) return reply.code(400).send({ code: "bad_request" });
			const done = await surface.decide({
				approval_id: req.params.id,
				...body.data,
				via: "inspection_ui",
			});
			return done.ok ? { ok: true } : reply.code(409).send({ code: done.code });
		},
	);
	app.post<{ Params: { id: string } }>(
		"/api/questions/:id",
		async (req, reply) => {
			const body = z
				.strictObject({ answer: z.string().trim().min(1).max(4000) })
				.safeParse(req.body);
			if (!body.success) return reply.code(400).send({ code: "bad_request" });
			const done = await surface.answer({
				question_id: req.params.id,
				answer: body.data.answer,
				via: "inspection_ui",
			});
			return done.ok ? { ok: true } : reply.code(409).send({ code: done.code });
		},
	);

	app.post("/api/voice/next", async () => ({
		asked: (await surface.voice.next()) ?? null,
	}));
	app.post("/api/voice/spoken", async (req, reply) => {
		const body = z
			.strictObject({ request_id: z.string().max(64) })
			.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		return { listening: surface.voice.spoken(body.data.request_id) };
	});
	app.post("/api/speak", async (req, reply) => {
		const body = z
			.strictObject({ text: z.string().trim().min(1).max(2000) })
			.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: "bad_request" });
		if (deps.voice === undefined)
			return reply.code(503).send({ code: "no_voice" });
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
	/**
	 * The one way a voice answer comes in: sound, heard here, matched here to the request that
	 * was read out (x-asked). No text route can decide as the owner's voice.
	 */
	app.post("/api/hear", { bodyLimit: MAX_WAV }, async (req, reply) => {
		if (deps.voice === undefined)
			return reply.code(503).send({ code: "no_voice" });
		if (!Buffer.isBuffer(req.body))
			return reply.code(415).send({ code: "bad_request" });
		let text: string;
		try {
			text = (
				await deps.voice.transcribe({
					audio: req.body,
					signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
				})
			)
				.trim()
				.slice(0, 4000);
		} catch {
			return reply.code(502).send({ code: "voice_failed" });
		}
		if (text === "") return { text };
		if (STOP.test(text)) return { text, stopped: await stopAll() };
		const asked = req.headers["x-asked"];
		if (typeof asked !== "string" || asked === "") return { text };
		return { text, outcome: await surface.voice.heard(asked, text) };
	});

	app.get("/api/events", async (req, reply) => {
		if (streams.size >= MAX_STREAMS)
			return reply.code(429).send({ code: "too_many_streams" });
		const from = await firstEvent(req, surface);
		reply.hijack();
		const raw = reply.raw;
		raw.writeHead(200, {
			...HEADERS,
			"content-type": "text/event-stream; charset=utf-8",
		});
		let after = from;
		let busy = false;
		let quiet = 0;
		raw.write(`: from ${after}\n\n`);
		const tick = async (): Promise<void> => {
			if (busy) return;
			busy = true;
			try {
				const rows = await surface.events(after);
				for (const row of rows) {
					after = row.id;
					raw.write(`id: ${row.id}\ndata: ${JSON.stringify(row)}\n\n`);
				}
				quiet = rows.length === 0 ? quiet + 1 : 0;
				if (quiet % 30 === 29) raw.write(": still here\n\n");
			} catch {
				end();
			} finally {
				busy = false;
			}
		};
		const timer = setInterval(() => void tick(), deps.poll_ms ?? 400);
		const end = (): void => {
			clearInterval(timer);
			streams.delete(end);
			deps.on_pages?.(streams.size);
			raw.end();
		};
		streams.add(end);
		deps.on_pages?.(streams.size);
		raw.on("close", end);
		await tick();
	});
	app.addHook("preClose", async () => {
		for (const end of [...streams]) end();
	});
	return app;
}

/** From the last event the client saw; a new client starts at now, and reads open items. */
async function firstEvent(
	req: FastifyRequest,
	surface: AssistantSurface,
): Promise<number> {
	const last = req.headers["last-event-id"];
	return typeof last === "string" && /^\d{1,15}$/.test(last)
		? Number(last)
		: surface.last_event_id();
}
