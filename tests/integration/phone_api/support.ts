import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { VoiceAdapter } from "../../../src/adapters/voice/port.js";
import { messagePort } from "../../../src/cli/message_port.js";
import {
	appointments,
	calls,
	contacts,
	estimates,
	inboundMessages,
	invoices,
	jobSites,
	jobs,
	leads,
	products,
	stockItems,
	tasks,
} from "../../../src/db/schema.js";
import type { AssistantSurface } from "../../../src/domain/owner_agent/surface.js";
import {
	buildPhoneApi,
	type PhoneApiDeps,
} from "../../../src/owner/phone_api/app.js";
import { buildPhoneApi } from "../../../src/owner/phone_api/app.js";
import type { PushNotifier } from "../../../src/owner/push/notifier.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { createSurface } from "../../../src/owner/surface.js";
import {
	createPairingCode,
	redeemPairingCode,
} from "../../../src/services/owner/phone_pairing.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";

export const random = (n: number) => new Uint8Array(randomBytes(n));
/** The owner's pairing key in these tests (src/owner/phone_api/pairing_key.ts makes the real one). */
export const KEY = new Uint8Array(randomBytes(32));

export const CONTACT = "00000000-0000-4000-8000-0000000000c1";
export const OTHER = "00000000-0000-4000-8000-0000000000c2";
export const CALL = "00000000-0000-4000-8000-0000000000a1";
export const JOB = "00000000-0000-4000-8000-0000000000b1";
export const INVOICE = "00000000-0000-4000-8000-0000000000d1";
export const ESTIMATE = "00000000-0000-4000-8000-0000000000e1";
export const VISIT = "00000000-0000-4000-8000-0000000000f1";
export const ITEM = "00000000-0000-4000-8000-000000000101";
export const PRODUCT = "00000000-0000-4000-8000-000000000102";

/** A JSON answer, read loosely by the tests. */
// biome-ignore lint/suspicious/noExplicitAny: the tests read answers as the phone would, unchecked
export type Json = any;

export interface Harness {
	readonly deps: TestDeps;
	readonly app: FastifyInstance;
	readonly surface: AssistantSurface;
	token: string;
	get(path: string): Promise<{ status: number; body: Json }>;
	post(path: string, body?: unknown): Promise<{ status: number; body: Json }>;
	close(): Promise<void>;
}

export async function harness(
	options: {
		runner?: (deps: TestDeps) => OwnerRunner;
		photos?: unknown;
		job_photos?: unknown;
		/** More of the server's options (the Host check, limits, logger, clock). */
		extra?: Partial<PhoneApiDeps>;
		/** The connections' kit (D-157), fakes in tests. */
		connections?: unknown;
		/** Lane pushvoice: a notifier built on the harness's own services and surface. */
		push?: (sources: {
			services: TestDeps;
			surface: AssistantSurface;
			messages: ReturnType<typeof messagePort>;
		}) => PushNotifier;
		voice?: VoiceAdapter;
	} = {},
): Promise<Harness> {
	const deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
	});
	const runner = options.runner?.(deps);
	const surface = createSurface({
		deps,
		drivers: [],
		...(runner === undefined ? {} : { runner }),
	});
	const messages = messagePort(deps);
	const push = options.push?.({ services: deps, surface, messages });
	const app = buildPhoneApi({
		...(push === undefined ? {} : { push }),
		...(options.voice === undefined ? {} : { voice: options.voice }),
		services: {
			...deps,
			...(options.photos === undefined
				? {}
				: { photos: options.photos as never }),
		},
		surface,
		messages,
		random,
		pairing_key: () => KEY,
		...(options.job_photos === undefined
			? {}
			: { job_photos: options.job_photos as never }),
		...options.extra,
		...(options.connections === undefined
			? {}
			: { connections: options.connections as never }),
	});
	const h: Harness = {
		deps,
		app,
		surface,
		token: "",
		async get(path) {
			const res = await app.inject({
				method: "GET",
				url: `/m/v1${path}`,
				headers: { authorization: `Bearer ${h.token}` },
			});
			return {
				status: res.statusCode,
				body: res.body === "" ? null : res.json(),
			};
		},
		async post(path, body) {
			const res = await app.inject({
				method: "POST",
				url: `/m/v1${path}`,
				headers: {
					authorization: `Bearer ${h.token}`,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
				...(body === undefined ? {} : { payload: JSON.stringify(body) }),
			});
			return {
				status: res.statusCode,
				body: res.body === "" ? null : res.json(),
			};
		},
		async close() {
			await app.close();
			await runner?.close();
			await deps.close();
		},
	};
	const { code } = await createPairingCode(deps, random, KEY);
	const paired = await redeemPairingCode(
		deps,
		{ code, device_name: "Test phone" },
		random,
		KEY,
	);
	if (!paired.ok) throw new Error("could not pair");
	h.token = paired.value.token;
	return h;
}

/** A small fictional business: a customer, a call, a text, a job, an estimate, an invoice, stock. */
export async function seed(deps: TestDeps): Promise<void> {
	const now = deps.clock.now();
	const hour = (h: number) => new Date(now.getTime() + h * 3_600_000);
	await deps.db.insert(contacts).values([
		{
			id: CONTACT,
			fullName: "Pat Example",
			phoneE164: "+14165550101",
			email: "pat@example.com",
		},
		{ id: OTHER, fullName: "Sam Other", phoneE164: "+14165550102" },
	]);
	await deps.db
		.insert(jobSites)
		.values({ contactId: CONTACT, addressText: "12 Cedar Lane" });
	await deps.db.insert(calls).values({
		id: CALL,
		direction: "inbound",
		provider: "sim",
		providerCallId: "sim-1",
		fromE164: "+14165550101",
		contactId: CONTACT,
		startedAt: hour(-2),
		summary: `Wants a deck. Read out card ${TEST_CARD}.`,
	});
	await deps.db.insert(inboundMessages).values({
		channel: "sms",
		provider: "sim",
		providerMessageId: "m-1",
		fromAddress: "+14165550102",
		contactId: OTHER,
		body: "Are you open Saturday?",
		classification: "other",
		receivedAt: hour(-1),
	});
	await deps.db.insert(leads).values({
		contactId: CONTACT,
		callId: CALL,
		kind: "construction",
		createdAt: now,
	});
	await deps.db.insert(tasks).values({
		kind: "callback",
		title: "Call Pat back",
		contactId: CONTACT,
		callId: CALL,
		createdAt: now,
	});
	await deps.db
		.insert(jobs)
		.values({ id: JOB, contactId: CONTACT, status: "in_progress" });
	await deps.db.insert(estimates).values({
		id: ESTIMATE,
		contactId: CONTACT,
		jobId: JOB,
		title: "Cedar deck",
		state: "accepted",
		approvedAt: now,
		approvedBy: "owner",
		closedAt: now,
		currency: "CAD",
		subtotalMinor: 1_250_000,
		taxStatus: "unknown",
		totalMinor: 1_250_000,
	});
	await deps.db.insert(invoices).values({
		id: INVOICE,
		contactId: CONTACT,
		jobId: JOB,
		kind: "deposit",
		state: "issued",
		title: "Deck deposit",
		currency: "CAD",
		subtotalMinor: 250_001,
		taxStatus: "unknown",
		totalMinor: 250_001,
		dueOn: "2030-01-01",
		dueAt: new Date("2030-01-02T05:00:00Z"),
		issuedAt: new Date("2029-12-20T15:00:00Z"),
	});
	await deps.db.insert(appointments).values({
		id: VISIT,
		contactId: CONTACT,
		resourceId: "estimator",
		startsAt: hour(3),
		endsAt: hour(4),
		purpose: "Measure the deck",
		visitNumber: "12345678",
	});
	await deps.db.insert(products).values({
		id: PRODUCT,
		sku: "SKU-1",
		name: "Cedar boards",
		listPriceCents: 4_599,
		currency: "CAD",
	});
	await deps.db.insert(stockItems).values({
		id: ITEM,
		productId: PRODUCT,
		state: "available",
		title: "Cedar boards, 20",
		quantityOnHand: 20,
		confirmedAt: now,
	});
}
