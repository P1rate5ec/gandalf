import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { guardLoopback } from "./door.js";
import { DUE_CSS, duePage, refusalWords } from "./due_page.js";

/*
 * The test drive's follow-up page (`pnpm testdrive`): move the engine's clock forward, run
 * what is due, try one function on fictional people, and read the simulated outbox. Loopback
 * only, over the test drive's own database; nothing on it can send anything. It is handed
 * functions and imports no owner code.
 */

export interface DueFunction {
	readonly number: number;
	readonly name: string;
	readonly state: "simulated" | "owner_task" | "inbound" | "waiting";
	readonly waiting_for: string | null;
	readonly switch_on: boolean;
}

export interface DueView {
	readonly now: Date;
	readonly ahead_minutes: number;
	readonly functions: readonly DueFunction[];
	readonly outbox: readonly {
		readonly id: string;
		readonly trigger_id: string;
		readonly function_number: number | null;
		readonly channel: string;
		readonly to: string;
		readonly at: Date;
		readonly body: string;
	}[];
	/** Booked visits to come, and whether a written message about one may go. */
	readonly visits: readonly {
		readonly id: string;
		readonly who: string;
		readonly starts_at: Date;
		readonly consent: "none" | "recorded" | "no_address";
	}[];
}

export type Tried =
	| { outcome: "simulated" }
	| { outcome: "owner_task" }
	| { outcome: "refused"; reason: string };

export interface DueAppDeps {
	/** The address the browser uses: `127.0.0.1:<port>`. */
	readonly host: string;
	readonly timezone: string;
	readonly view: () => Promise<DueView>;
	readonly advance: (minutes: number) => void;
	readonly run: () => Promise<{ sent: number; awaiting: number }>;
	readonly try: (functionNumber: number) => Promise<Tried>;
	readonly turn: (functionNumber: number, on: boolean) => Promise<void>;
	readonly consent: (visitId: string) => Promise<boolean>;
}

const HEADERS: Readonly<Record<string, string>> = {
	"content-security-policy":
		"default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
	"permissions-policy": "camera=(), microphone=(), geolocation=()",
	"cross-origin-resource-policy": "same-origin",
	"cross-origin-opener-policy": "same-origin",
	"x-content-type-options": "nosniff",
	// With no-referrer a browser sends `Origin: null` with a form, and the door refuses it.
	"referrer-policy": "same-origin",
	"cache-control": "no-store",
	"x-frame-options": "DENY",
};

const functionParams = z.object({
	number: z
		.string()
		.regex(/^\d{1,2}$/)
		.transform(Number)
		.pipe(z.number().min(1).max(30)),
});
const advanceBody = z.strictObject({
	minutes: z
		.string()
		.regex(/^\d{1,6}$/)
		.transform(Number)
		.pipe(z.number().min(1).max(576_000)),
});
const visitParams = z.object({ id: z.uuid() });
const turnBody = z.strictObject({ to: z.enum(["on", "off"]) });

function saidOf(number: number, tried: Tried): string {
	if (tried.outcome === "simulated")
		return `Function ${number}: one message in the outbox. SIMULATED, NOT SENT.`;
	if (tried.outcome === "owner_task")
		return `Function ${number}: a task for the owner was raised. Nothing is sent for it.`;
	return `Function ${number}: no message. ${refusalWords(tried.reason)}`;
}

export function buildDueApp(deps: DueAppDeps): FastifyInstance {
	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: 4096,
	});
	app.removeAllContentTypeParsers();
	app.addContentTypeParser(
		"application/x-www-form-urlencoded",
		{ parseAs: "string" },
		(_request, body, done) =>
			done(null, Object.fromEntries(new URLSearchParams(String(body)))),
	);
	guardLoopback(app, deps.host, HEADERS);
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

	let said = "";
	const bad = { code: "bad_request" };
	app.get("/", async (_req, reply) =>
		reply
			.type("text/html; charset=utf-8")
			.send(duePage(await deps.view(), deps.timezone, said)),
	);
	app.get("/due.css", async (_req, reply) =>
		reply.type("text/css; charset=utf-8").send(DUE_CSS),
	);
	app.post("/advance", async (req, reply) => {
		const body = advanceBody.safeParse(req.body ?? {});
		if (!body.success) return reply.code(400).send(bad);
		deps.advance(body.data.minutes);
		said =
			"The clock moved. What is due goes to the outbox (SIMULATED, NOT SENT) when its clock next runs, or at once if you run it.";
		return reply.redirect("/", 303);
	});
	app.post("/run", async (_req, reply) => {
		const done = await deps.run();
		said = `Run: ${done.sent} in the outbox (SIMULATED, NOT SENT), ${done.awaiting} waiting for the owner.`;
		return reply.redirect("/", 303);
	});
	app.post("/functions/:number/try", async (req, reply) => {
		const params = functionParams.safeParse(req.params);
		if (!params.success) return reply.code(400).send(bad);
		const { number } = params.data;
		said = saidOf(number, await deps.try(number));
		return reply.redirect("/", 303);
	});
	app.post("/functions/:number/turn", async (req, reply) => {
		const params = functionParams.safeParse(req.params);
		const body = turnBody.safeParse(req.body ?? {});
		if (!params.success || !body.success) return reply.code(400).send(bad);
		const on = body.data.to === "on";
		await deps.turn(params.data.number, on);
		said = `Function ${params.data.number} is ${on ? "on, with starter settings and wording" : "off"}.`;
		return reply.redirect("/", 303);
	});
	app.post("/visits/:id/consent", async (req, reply) => {
		const params = visitParams.safeParse(req.params);
		if (!params.success) return reply.code(400).send(bad);
		said = (await deps.consent(params.data.id))
			? "A FICTIONAL consent is recorded, for messages about that visit only. Nobody agreed to anything: it is for this test drive."
			: "Nothing is recorded: there is no such coming visit with an address to write to.";
		return reply.redirect("/", 303);
	});
	return app;
}
