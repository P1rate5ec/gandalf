import Fastify, { type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import type { ReplyJudge } from "../../adapters/reply_judge/port.js";
import type { LeadSpool } from "../../adapters/spool/port.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import type { IoTimer } from "../../receptionist/io_bound.js";
import {
	createOwnerAlerts,
	type OwnerAlerts,
} from "../../receptionist/owner_alerts.js";
import type { CallerInput, SpokenResult } from "../../receptionist/types.js";
import { callerIdOrNull } from "../../services/caller_id.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { LiveRequestsPort } from "../../services/live_requests.js";
import { checkDatabase } from "../../services/readiness.js";
import {
	requirePublicRegistry,
	type ToolRegistry,
} from "../../tools/registry.js";
import { parseBearer, sameSecret } from "../shared/constant_time.js";
import { FailureLimiter } from "../shared/failure_limiter.js";
import { BrainHttpError, describeError } from "./errors.js";
import {
	type BrainLimits,
	type LiveCalls,
	LiveCalls as LiveCallsImpl,
	type LlmSource,
} from "./live_calls.js";
import { ndjsonLine, ndjsonReply, ndjsonStream } from "./ndjson.js";
import {
	callerInputBody,
	endBody,
	MAX_BODY_BYTES,
	parseBody,
	spokenBody,
	startCallBody,
	transferResultBody,
} from "./schemas.js";
import { closeOrphans } from "./session_lost.js";
import { CaptureWork, releaseAfterLastWrite } from "./spool_lock_release.js";
import {
	registerTextRoutes,
	TEXT_MESSAGES_PATH,
	TEXT_UPDATES_PATH,
} from "./text_routes.js";

/**
 * The public "brain" API: the one seam where a voice transport (any vendor, any language)
 * meets the receptionist. It exposes the receptionist session and nothing else: no route
 * lists calls, contacts or any CRM data, and none reaches owner functionality (R-16).
 *
 * Routes (bearer token on all but /healthz; JSON in, NDJSON out for streamed turns):
 *   POST /v1/calls                       start (idempotent) -> {type:"call"} + greeting events
 *   POST /v1/calls/:id/input             one CallerInput    -> OutputEvent lines, flushed as produced
 *   POST /v1/calls/:id/spoken            what was really spoken -> 204. REQUIRED after every
 *                                        assistant turn: a read-back (R-05) can be confirmed,
 *                                        by voice or keypad, only after /spoken reported it as
 *                                        played in full (T-04); without it every confirmation
 *                                        is refused with read_back_not_spoken.
 *                                        K-07: the text must be a word-prefix of what the brain
 *                                        emitted for that turn (case and punctuation ignored)
 *                                        and is stored as the emitted words it covers.
 *                                        404 turn_not_found (no such turn), 422
 *                                        spoken_not_a_prefix, 422 spoken_not_shorter (a later
 *                                        report for a turn may only cover fewer words; an equal
 *                                        one is a no-op 204).
 *                                        Queueing: reports and turns of one call share one
 *                                        lock. A report for a turn still streaming waits until
 *                                        that turn's NDJSON stream has been fully read and the
 *                                        turn has ended. A transport must keep reading /input
 *                                        while its /spoken call is pending; one that waits on
 *                                        /spoken before reading on stalls until its own timeout.
 *                                        Order: the report for a turn must be sent before the
 *                                        next /input of the call. A report that arrives after
 *                                        the next input still applies to its turn's record, but
 *                                        it can no longer make that turn's read-back the
 *                                        awaited one: beginTurn has already ended the wait.
 *                                        Instead of a separate /spoken, the report may ride
 *                                        inside the next input as `spoken` (same schema, same
 *                                        rules), which makes the order atomic. A refused one
 *                                        does not stop the input: it is dropped and the stream's
 *                                        first line is {type:"spoken_report_refused", code}
 *                                        (unknown_turn | not_a_prefix | not_shorter | error).
 *                                        Barge-in (BR-1): an input sent while the call's turn
 *                                        still runs is refused (409 turn_in_progress) unless it
 *                                        says it cuts in: `interrupt: true`, or a `spoken` report
 *                                        of that turn with was_interrupted. The turn's model
 *                                        request is then aborted, its stream ends with turn_end
 *                                        and the input is answered. A stream the transport closes
 *                                        early does the same. What was already sent stays the
 *                                        turn's text, so the heard prefix can be reported.
 *                                        turn_end carries `expect` (open | yes_no | digits |
 *                                        spelled | address | name): what the last question
 *                                        asks for, a hint for how long to wait for the answer.
 *                                        /end does not take the call lock (a stalled stream must
 *                                        never block ending a call), so it can overlap a report
 *                                        already running. When an input's first event fails,
 *                                        the client gets the error answer and does not see the
 *                                        spoken_report_refused line (the audit row still exists).
 *   POST /v1/calls/:id/transfer-result   connected | failed -> OutputEvent lines
 *   POST /v1/calls/:id/end               CallSummary JSON (idempotent)
 *   POST /v1/text/messages               one typed message -> JSON replies (text_routes.ts)
 *   POST /v1/text/updates                a web chat's poll for the owner's word (D-165)
 *   GET  /healthz                        liveness, no data, no auth
 *   GET  /readyz                         database readiness and LLM configured
 *
 * Caller ID: from_e164 / to_e164 accept any string up to 256 characters and are
 * normalised to null unless valid E.164 ("anonymous", SIP URIs, national formats).
 * Auth: the bearer token is read ONLY from the Authorization header (never the query
 * string). After 10 bad tokens from one address in 5 minutes that address gets 429, even
 * with the right token. Addresses listed in `trusted_transport_addresses` (the voice
 * transport's own egress) are exempt from the limiter, so an attacker sharing a NAT
 * address cannot lock the transport out (L-1). `trustProxy` is off: forwarding headers such as
 * X-Forwarded-For are ignored and cannot pick the limiter key. Put the brain behind a
 * proxy only after setting trustProxy to that proxy's address.
 *
 * Live sessions are held in memory in this process (see live_calls.ts): single-process state.
 * One brain process per database: start-up and the idle sweep close the pending read-backs of
 * every open call with no session in this process (task 13), so a second brain would void them.
 */

export interface IdleScheduler {
	/** Runs `run` every `interval_ms` until the returned function is called. */
	every(interval_ms: number, run: () => Promise<void>): () => void;
}

export const realScheduler: IdleScheduler = {
	every(interval_ms, run) {
		const timer = setInterval(() => {
			void run();
		}, interval_ms);
		timer.unref();
		return () => clearInterval(timer);
	},
};

export interface BrainAppDeps {
	readonly services: ServiceDeps;
	/** Absent means "no model configured": calls cannot start and /readyz says so. */
	readonly llm?: LlmSource | undefined;
	readonly registry: ToolRegistry;
	readonly lexicon: EmergencyLexicon;
	readonly spool: LeadSpool;
	readonly api_token: string;
	/** The website's own token: POST /v1/text/messages and /v1/text/updates, web chat only, and nothing else. */
	readonly site_token?: string | undefined;
	readonly logger?: Logger;
	readonly monotonic_ms: () => number;
	readonly llm_timeout_ms: number;
	/** See CallSessionDeps. */
	readonly model_failures_tolerated?: number;
	/** Absent means "no reply judge configured": as with `llm`, calls cannot start (K-04). */
	readonly reply_judge?: ReplyJudge | undefined;
	readonly reply_judge_timeout_ms: number;
	readonly limits?: BrainLimits;
	readonly scheduler?: IdleScheduler;
	/** ER-1: bounds every spool append and capture retry; a real timer when absent. */
	readonly io_timer?: IoTimer;
	/** Remote addresses (exact match on request.ip) the failure limiter never throttles. */
	readonly trusted_transport_addresses?: readonly string[];
	/** D-030 round 3: the owner alerts in flight; default one of the app's own. Closed at close. */
	readonly owner_alerts?: OwnerAlerts;
	/** SB-1: the spool directory's start-up lock (`pnpm brain`); released last at close. */
	readonly spool_lock?: { release(): Promise<void> };
	/** SB-1 r2 C1: the capture work that release waits for (capture_work.ts); default the app's. */
	readonly capture_work?: CaptureWork;
	/**
	 * D-165: the owner's requests into live calls; `pnpm brain` passes the database's
	 * (src/services/live_requests.ts). Absent: nothing from the owner reaches a call.
	 */
	readonly live_requests?: LiveRequestsPort;
}

export interface BrainControl {
	activeCalls(): number;
	sweepIdle(): Promise<void>;
	endAll(): Promise<void>;
}

export type BrainApp = FastifyInstance & { brain: BrainControl };

const JSON_TYPE = "application/json; charset=utf-8";

interface IdParams {
	Params: { id: string };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function callIdOf(params: { id: string }): string {
	if (!UUID.test(params.id)) throw new BrainHttpError(404, "call_not_found");
	return params.id;
}

const SPOKEN_REFUSALS: Readonly<
	Record<Exclude<SpokenResult, { ok: true }>["code"], [number, string]>
> = {
	unknown_turn: [404, "turn_not_found"],
	not_a_prefix: [422, "spoken_not_a_prefix"],
	not_shorter: [422, "spoken_not_shorter"],
};

function spokenRefusal(
	code: Exclude<SpokenResult, { ok: true }>["code"],
): BrainHttpError {
	const [status, answer] = SPOKEN_REFUSALS[code];
	return new BrainHttpError(status, answer);
}

export function buildBrainApp(deps: BrainAppDeps): BrainApp {
	const registry = requirePublicRegistry(deps.registry); // D-030: first, before anything else
	if (typeof deps.api_token !== "string" || deps.api_token.trim() === "") {
		throw new Error(
			"BRAIN_API_TOKEN is not configured: refusing to build the brain API",
		);
	}
	const token = deps.api_token;
	const siteToken = deps.site_token;
	if (siteToken !== undefined && (siteToken === token || siteToken.length < 16))
		throw new Error(
			"BRAIN_SITE_TOKEN is too short or the same as BRAIN_API_TOKEN: refusing to build the brain API",
		);
	/** Requests let in by the website's token; they may only be web chat. */
	const fromSite = new WeakSet<object>();
	const { services, logger } = deps;
	const limiter = new FailureLimiter(services.clock);
	const trusted = new Set(deps.trusted_transport_addresses ?? []);
	const ownerAlerts =
		deps.owner_alerts ??
		createOwnerAlerts(logger === undefined ? {} : { logger });
	// Live calls exist only when both the model and the reply judge are configured.
	const live: LiveCalls | undefined =
		deps.llm === undefined || deps.reply_judge === undefined
			? undefined
			: new LiveCallsImpl({
					services,
					llm: deps.llm,
					registry,
					lexicon: deps.lexicon,
					spool: deps.spool,
					monotonic_ms: deps.monotonic_ms,
					llm_timeout_ms: deps.llm_timeout_ms,
					...(deps.model_failures_tolerated === undefined
						? {}
						: { model_failures_tolerated: deps.model_failures_tolerated }),
					reply_judge: deps.reply_judge,
					reply_judge_timeout_ms: deps.reply_judge_timeout_ms,
					...(logger === undefined ? {} : { logger }),
					...(deps.limits === undefined ? {} : { limits: deps.limits }),
					...(deps.io_timer === undefined ? {} : { io_timer: deps.io_timer }),
					owner_alerts: ownerAlerts,
					capture_work: deps.capture_work,
					live_requests: deps.live_requests,
				});

	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: MAX_BODY_BYTES,
		routerOptions: { maxParamLength: 512 },
	});

	// JSON only: any other media type (text/plain included) is a 415, not a parse attempt.
	app.removeContentTypeParser("text/plain");

	app.addHook("onRequest", async (request, reply) => {
		reply.header("cache-control", "no-store");
		const config = request.routeOptions.config as { public?: boolean };
		if (config?.public === true) return;
		// L-1: a configured transport address is never throttled by the limiter.
		const exempt = trusted.has(request.ip);
		if (!exempt && limiter.isLimited(request.ip)) {
			return reply
				.code(429)
				.header("retry-after", "300")
				.send({ code: "rate_limited" });
		}
		const header = request.headers.authorization;
		const given = parseBearer(header);
		if (given !== undefined && sameSecret(given, token)) return;
		if (
			given !== undefined &&
			siteToken !== undefined &&
			sameSecret(given, siteToken) &&
			request.method === "POST" &&
			(request.routeOptions.url === TEXT_MESSAGES_PATH ||
				request.routeOptions.url === TEXT_UPDATES_PATH)
		) {
			fromSite.add(request);
			return;
		}
		if (header !== undefined && !exempt) limiter.recordFailure(request.ip);
		return reply.code(401).send({ code: "unauthorized" });
	});

	app.setNotFoundHandler((_request, reply) =>
		reply.code(404).send({ code: "not_found" }),
	);
	app.setErrorHandler((error, request, reply) => {
		const described = describeError(error);
		if (described.log_class !== undefined) {
			logger?.error(
				{
					event: "brain_request_failed",
					route: request.routeOptions.url,
					error_class: described.log_class,
				},
				"brain request failed",
			);
		}
		return reply
			.code(described.status)
			.header("content-type", JSON_TYPE)
			.send(described.body);
	});

	const calls = (): LiveCalls => {
		if (live === undefined) throw new BrainHttpError(503, "llm_not_configured");
		return live;
	};

	app.post("/v1/calls", async (request, reply) => {
		const body = parseBody(startCallBody, request.body);
		const result = await calls().start({
			provider: body.provider,
			provider_call_id: body.provider_call_id,
			from_e164: callerIdOrNull(body.from_e164),
			to_e164: callerIdOrNull(body.to_e164),
		});
		if (result.resumed) {
			logger?.info({ call_id: result.call_id, event: "call_resumed" }, "call");
			ndjsonReply(reply);
			return ndjsonLine({
				type: "call",
				call_id: result.call_id,
				resumed: true,
			});
		}
		logger?.info({ call_id: result.call_id, event: "call_started" }, "call");
		const stream = await ndjsonStream(
			() => [{ type: "call", call_id: result.call_id }],
			result.events,
			streamHooks(result.call_id),
			reply.raw,
		);
		return ndjsonReply(reply).send(stream);
	});

	const streamHooks = (callId: string) => ({
		onError: (error: unknown) => {
			logger?.error(
				{
					call_id: callId,
					event: "turn_stream_failed",
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"turn stream failed",
			);
		},
		onDone: () => {},
	});

	app.post<IdParams>("/v1/calls/:id/input", async (request, reply) => {
		const id = callIdOf(request.params);
		const { spoken, interrupt, ...input } = parseBody(
			callerInputBody,
			request.body,
		);
		const callerInput: CallerInput =
			input.kind === "speech"
				? {
						kind: "speech",
						text: input.text,
						...(input.confidence === undefined
							? {}
							: { confidence: input.confidence }),
					}
				: input;
		const begun = calls().beginInput(id, callerInput, spoken, interrupt);
		// Read once the first event exists, by which time the carried report was applied or dropped.
		const head = () => {
			const code = begun.droppedReport();
			return code === undefined
				? []
				: [{ type: "spoken_report_refused", code }];
		};
		const stream = await ndjsonStream(
			head,
			begun.events,
			streamHooks(id),
			reply.raw,
		);
		return ndjsonReply(reply).send(stream);
	});

	app.post<IdParams>("/v1/calls/:id/spoken", async (request, reply) => {
		const id = callIdOf(request.params);
		const body = parseBody(spokenBody, request.body);
		const result = await calls().noteSpoken(id, body.turn_id, {
			text: body.text,
			was_interrupted: body.was_interrupted,
		});
		if (!result.ok) throw spokenRefusal(result.code);
		return reply.code(204).send();
	});

	app.post<IdParams>(
		"/v1/calls/:id/transfer-result",
		async (request, reply) => {
			const id = callIdOf(request.params);
			const body = parseBody(transferResultBody, request.body);
			const events = calls().transferResult(id, body.result);
			const stream = await ndjsonStream(
				() => [],
				events,
				streamHooks(id),
				reply.raw,
			);
			return ndjsonReply(reply).send(stream);
		},
	);

	app.post<IdParams>("/v1/calls/:id/end", async (request, reply) => {
		const id = callIdOf(request.params);
		const body = parseBody(endBody, request.body);
		const summary = await calls().end(id, body.reason);
		logger?.info({ call_id: id, event: "call_ended" }, "call");
		return reply.header("content-type", JSON_TYPE).send(summary);
	});

	const { lexicon } = deps;
	const conversations = registerTextRoutes(
		app,
		{ services, calls, lexicon, logger },
		(request) => fromSite.has(request),
	);

	app.get("/healthz", { config: { public: true } }, async (_request, reply) =>
		reply.header("content-type", JSON_TYPE).send({ status: "ok" }),
	);
	app.get("/readyz", async (_request, reply) => {
		const database = await checkDatabase(services.db);
		const llmConfigured = live !== undefined;
		const ready = database.ok && llmConfigured;
		return reply
			.code(ready ? 200 : 503)
			.header("content-type", JSON_TYPE)
			.send({
				status: ready ? "ready" : "unavailable",
				database: database.ok ? "ok" : "unavailable",
				llm_configured: llmConfigured,
			});
	});

	const scheduler = deps.scheduler ?? realScheduler;
	const control: BrainControl = {
		activeCalls: () => live?.activeCount() ?? 0,
		sweepIdle: async () => void (await live?.sweepIdle()),
		endAll: async () => void (await live?.endAll("internal_failure")),
	};
	let stopSweeping: () => void = () => {};
	if (live !== undefined) {
		const interval = Math.max(1000, Math.min(30_000, live.idleSessionMs / 4));
		stopSweeping = scheduler.every(interval, () => live.sweepIdle(false));
	}
	// Task 13: a previous process's sessions are gone; their pending actions are closed now.
	app.addHook("onReady", async () => {
		await closeOrphans(services, [], logger);
		// D-175 (FL-261): the web chats the owner holds get their sessions back, still held.
		// Never fails the start: a chat not taken up is answered by the receptionist as before.
		if (live === undefined) return;
		try {
			const restored = await conversations.restoreHeld();
			if (restored > 0)
				logger?.info(
					{ event: "held_chats_restored", count: restored },
					"held web chats taken up after the restart",
				);
		} catch (error) {
			logger?.warn(
				{
					event: "held_chats_unreadable",
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"held web chats could not be read at start-up",
			);
		}
	});
	app.addHook("onClose", async () => {
		stopSweeping();
		await control.endAll();
		await ownerAlerts.close(); // D-030 round 3: after the live calls, bounded
		const capture_work = live?.work ?? deps.capture_work ?? new CaptureWork(); // no calls: none
		await releaseAfterLastWrite({ ...deps, capture_work }, logger); // SB-1 r2 C1: last
	});
	app.decorate("brain", control);
	return app as unknown as BrainApp;
}
