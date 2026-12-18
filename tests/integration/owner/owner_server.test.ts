// The owner's own server: token, origin, the event stream, and a whole spoken exchange over real
// HTTP with a fake voice box and a scripted model.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { VoiceAdapter } from "../../../src/adapters/voice/port.js";
import {
	ownerModelSettings,
	resolveOwnerModels,
} from "../../../src/cli/owner_models.js";
import { ownerServerSettings } from "../../../src/cli/owner_server.js";
import { appointments, auditEvents, contacts } from "../../../src/db/schema.js";
import { OwnerSetupError, workspaceRoot } from "../../../src/owner/compose.js";
import { buildOwnerApp } from "../../../src/owner/http/app.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { createSurface } from "../../../src/owner/surface.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import { createRunner, delegate, finished, RoleLlm, until } from "./support.js";

const TOKEN = "test-only-".repeat(5);
const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const args = {
	contact_id: CONTACT,
	starts_at: "2030-01-08T15:00:00Z",
	purpose: "visit",
};

/** The words "in" the next clip. */
let words = "";
const spoken: string[] = [];
const voice: VoiceAdapter = {
	async synthesize({ text }) {
		spoken.push(text);
		return new Uint8Array([1]);
	},
	async transcribe() {
		return words;
	},
};
const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() =>
				resolve(typeof address === "object" && address ? address.port : 0),
			);
		});
	});

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let app: FastifyInstance | undefined;
let origin = "";
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	await deps.db
		.insert(contacts)
		.values({ id: CONTACT, fullName: "Pat Example" });
	spoken.length = 0;
});
afterEach(async () => {
	await app?.close();
	await runner?.close();
	await deps.close();
});
async function serve(
	llm: RoleLlm,
	pair?: Parameters<typeof buildOwnerApp>[0]["pair"],
): Promise<void> {
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	runner = createRunner(deps, llm);
	app = buildOwnerApp({
		host: `127.0.0.1:${port}`,
		token: TOKEN,
		surface: createSurface({ deps, runner, drivers: [] }),
		model: "scripted",
		voice,
		ready: async () => true,
		poll_ms: 20,
		...(pair === undefined ? {} : { pair }),
	});
	await app.listen({ host: "127.0.0.1", port });
}
const send = (
	path: string,
	body?: unknown,
	headers: Record<string, string> = {},
) =>
	fetch(`${origin}${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers: {
			authorization: `Bearer ${TOKEN}`,
			...(body === undefined
				? {}
				: { origin, "content-type": "application/json" }),
			...headers,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
const post = async (path: string, body: unknown) =>
	(await send(path, body)).json() as Promise<Record<string, unknown>>;
const hear = async (text: string, asked = "") => {
	words = text;
	const answer = await fetch(`${origin}/api/hear`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${TOKEN}`,
			origin,
			"content-type": "audio/wav",
			"x-asked": asked,
		},
		body: new Uint8Array([1, 2, 3]),
	});
	return (await answer.json()) as {
		text: string;
		outcome?: string;
		stopped?: number;
	};
};

test("a whole spoken exchange: task, unprompted approval, yes, answer aloud", async () => {
	const llm = new RoleLlm({
		orchestrator: [
			...delegate("booker", ["book_appointment"]),
			"The visit is booked.",
		],
		booker: [{ calls: [{ name: "book_appointment", args }] }, "ok"],
	});
	await serve(llm);
	const stream = await send("/api/events");
	const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
	let seen = "";
	void (async () => {
		for (;;) {
			const part = await reader
				.read()
				.catch(() => ({ done: true, value: undefined }));
			if (part.done) return;
			seen += new TextDecoder().decode(part.value);
		}
	})();
	const event = (kind: string) =>
		until(kind, async () =>
			seen
				.split("\n")
				.filter((l) => l.startsWith("data: "))
				.map((l) => JSON.parse(l.slice(6)) as { kind: string; speak: string })
				.find((e) => e.kind === kind),
		);
	const heard = await hear("book Pat a visit");
	expect(heard).toEqual({ text: "book Pat a visit" });
	const { task_id } = await post("/api/say", {
		text: heard.text,
		source: "voice",
	});
	// Nobody asked for it: the approval arrives on the stream with the words to say.
	expect((await event("approval_requested")).speak).toContain(
		"Do you approve?",
	);
	const asked = (await post("/api/voice/next", {})).asked as unknown as {
		request_id: string;
		speak: string;
	};
	expect(
		(await send("/api/speak", { text: asked.speak })).headers.get(
			"content-type",
		),
	).toBe("audio/wav");
	expect(spoken[0]).toContain("Tuesday, January 8, 2030 at 10:00 AM");
	// Still speaking: nothing it hears counts.
	expect((await hear("yes", asked.request_id)).outcome).toBe("ignored");
	await post("/api/voice/spoken", { request_id: asked.request_id });
	expect((await hear("yes", asked.request_id)).outcome).toBe("approved");
	await finished(deps, task_id as string);
	expect((await event("task_finished")).speak).toBe("The visit is booked.");
	expect(await deps.db.select().from(appointments)).toHaveLength(1);
	const audit = await deps.db.select().from(auditEvents);
	expect(
		audit.find((row) => row.action === "owner_approval_approved")?.data,
	).toMatchObject({ via: "owner_voice" });
});

test("no token, another token, another origin, another host: nothing; and no text can answer as a voice", async () => {
	await serve(new RoleLlm({ orchestrator: ["hi"] }));
	const body = { text: "x", source: "voice" };
	expect((await fetch(`${origin}/api/state`)).status).toBe(401);
	expect(
		(
			await send("/api/say", body, {
				authorization: `Bearer ${"b".repeat(50)}`,
			})
		).status,
	).toBe(401);
	expect(
		(await send("/api/say", body, { origin: "http://127.0.0.1:1" })).status,
	).toBe(403);
	expect(
		(await send("/api/state", undefined, { "sec-fetch-site": "cross-site" }))
			.status,
	).toBe(403);
	const rebound = await app?.inject({
		url: "/api/state",
		headers: { host: "evil.example", authorization: `Bearer ${TOKEN}` },
	});
	expect(rebound?.statusCode).toBe(421);
	expect(
		(await send("/api/voice/heard", { request_id: "x", utterance: "yes" }))
			.status,
	).toBe(404);
	// The page and health need no token and hold no data or token.
	const page = await (await fetch(origin)).text();
	expect(page).not.toContain(TOKEN);
	expect((await fetch(`${origin}/healthz`)).status).toBe(200);
	expect((await fetch(`${origin}/readyz`)).status).toBe(200);
});

test("a spoken stop ends running work, even while something is asked", async () => {
	await serve(
		new RoleLlm({
			orchestrator: [...delegate("booker", ["book_appointment"]), "end"],
			booker: [{ calls: [{ name: "book_appointment", args }] }, "ok"],
		}),
	);
	const { task_id } = await post("/api/say", { text: "book", source: "voice" });
	const asked = await until(
		"asked",
		async () =>
			((await post("/api/voice/next", {})).asked as unknown as {
				request_id: string;
			} | null) || undefined,
	);
	await post("/api/voice/spoken", { request_id: asked.request_id });
	expect((await hear("Stop.", asked.request_id)).stopped).toBe(1);
	expect((await finished(deps, task_id as string)).state).toBe("stopped");
	expect(await deps.db.select().from(appointments)).toHaveLength(0);
});

test("the server refuses to start half configured, naming variables only", () => {
	const good = {
		OWNER_API_TOKEN: TOKEN,
		OWNER_DATABASE_URL: "postgres://u@127.0.0.1/x",
	};
	expect(ownerServerSettings(good)).toMatchObject({ port: 4320 });
	for (const bad of [
		{ ...good, OWNER_API_TOKEN: "short" },
		{ ...good, OWNER_API_TOKEN: undefined },
		{
			...good,
			OWNER_DATABASE_URL: undefined,
			DATABASE_URL: "postgres://u@127.0.0.1/x",
		},
		{ ...good, BRAIN_API_TOKEN: TOKEN },
		{ ...good, NODE_ENV: "production" },
		{ ...good, OWNER_PORT: "x" },
	])
		expect(() => ownerServerSettings(bad)).toThrow();
});

test("models: Sonnet and Haiku unless named otherwise; no key is off by name; no base address is passed", () => {
	const off = resolveOwnerModels({
		LLM_PROVIDER: "openai_compatible",
		LLM_MODEL: "x",
	});
	expect(off).toMatchObject({ model: "claude-sonnet-5-5" });
	expect(off.llm).toBeUndefined();
	expect(off.off_reason).toContain("ANTHROPIC_API_KEY");
	expect(
		ownerModelSettings({ LLM_EFFORT: "max", LLM_PROVIDER: "x" }, "m"),
	).toEqual({
		LLM_PROVIDER: "anthropic",
		ANTHROPIC_API_KEY: undefined,
		LLM_MODEL: "m",
		LLM_TIMEOUT_MS: "120000",
	});
});

test("the workspace is never a home, a repository, a hidden folder or their parents", () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "owner-home-")));
	try {
		const repo = join(home, "repo");
		const root = (value: string) =>
			workspaceRoot({ OWNER_AGENT_WORKSPACE: value }, repo, home);
		expect(workspaceRoot({}, repo, home)).toBe(
			join(repo, "var/owner_workspace"),
		);
		expect(root(join(home, "work"))).toBe(join(home, "work"));
		for (const bad of [
			home,
			"/",
			repo,
			join(repo, "src"),
			join(repo, "var"),
			join(home, ".ssh"),
			tmpdir(),
		])
			expect(() => root(bad)).toThrow(OwnerSetupError);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("Pair a phone: only with the token and from the page, and only when wired (D-175)", async () => {
	let made = 0;
	await serve(new RoleLlm({}), async () => {
		made++;
		return {
			ok: true,
			url: "http://192.168.1.20:4340/m/v1",
			code: "ABCD-EFGH",
			expires_at: "2030-01-01T00:10:00.000Z",
			qr: [
				[true, false],
				[false, true],
			],
		};
	});
	expect(
		((await (await send("/api/config")).json()) as { pair: boolean }).pair,
	).toBe(true);
	const answer = await send("/api/phone/pair", {});
	expect(answer.status).toBe(200);
	expect(answer.headers.get("cache-control")).toBe("no-store");
	expect(await answer.json()).toEqual({
		url: "http://192.168.1.20:4340/m/v1",
		code: "ABCD-EFGH",
		expires_at: "2030-01-01T00:10:00.000Z",
		qr: [
			[true, false],
			[false, true],
		],
	});
	expect(
		(await send("/api/phone/pair", {}, { authorization: "" })).status,
	).toBe(401);
	expect(
		(await send("/api/phone/pair", {}, { origin: "http://evil.example" }))
			.status,
	).toBe(403);
	expect((await send("/api/phone/pair", { url: "x" })).status).toBe(400);
	expect(made).toBe(1);
});

test("Pair a phone: a refusal says why; no button when not wired", async () => {
	await serve(new RoleLlm({}), async () => ({
		ok: false,
		problem: "bad address",
	}));
	const refused = await send("/api/phone/pair", {});
	expect(refused.status).toBe(409);
	expect(await refused.json()).toEqual({
		code: "refused",
		problem: "bad address",
	});
	await app?.close();
	await runner?.close();
	await serve(new RoleLlm({}));
	expect((await send("/api/phone/pair", {})).status).toBe(404);
	const config = (await (await send("/api/config")).json()) as {
		pair: boolean;
	};
	expect(config.pair).toBe(false);
});
