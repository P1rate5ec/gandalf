// N-6 (re-check of 2026-11-25; D-099, FL-82): `pnpm deliver --approve` is the owner's release, so
// the database refuses it to the runtime role and lets the office role do it, as
// docs/database_roles.md and docs/runbooks/carrier.md say. One scratch database per kind of role;
// the grants are the ones `pnpm db:grant-runtime` gives.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import type { DeliverySender } from "../../src/adapters/messaging/port.js";
import { runDeliver } from "../../src/cli/deliver.js";
import { loadEnv } from "../../src/config/env.js";
import {
	applyRuntimeGrants,
	type RuntimeKind,
} from "../../src/db/runtime_role.js";
import {
	contacts,
	estimates,
	leads,
	outboundApprovals,
	outboundMessages,
} from "../../src/db/schema.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import {
	draftEstimate,
	sendEstimate,
	stepEstimate,
} from "../../src/services/office/estimates.js";
import { OWNER_PAGE } from "../../src/services/office/owner_words.js";
import {
	approveOutboundMessage,
	listWaitingMessages,
} from "../../src/services/owner/outbound_approval.js";
import { must } from "../integration/follow_ups/support.js";
import { ownerLine, TAXED } from "../integration/office/support.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

interface World {
	scratch: ScratchPg;
	/** As the role under test. */
	deps: ServiceDeps;
	/** As the owner of the tables: for the seed and for what is on record. */
	owner: ServiceDeps;
}

async function world(kind: RuntimeKind): Promise<World> {
	const scratch = await createScratchPg(ADMIN);
	try {
		const c = await scratch.client("owner");
		try {
			const granted = await applyRuntimeGrants(
				c,
				{ runtime_role: scratch.runtime_role, owner_role: scratch.owner_role },
				kind,
			);
			expect(granted).toEqual({ ok: true, statements: 10 });
		} finally {
			await c.end();
		}
		const deps = (as: "owner" | "runtime") => ({
			...pgServiceDeps(scratch.connect(as, 2).db, TAXED),
			ids: new RandomIdGenerator(),
		});
		return { scratch, deps: deps("runtime"), owner: deps("owner") };
	} catch (error) {
		await scratch.drop();
		throw error;
	}
}

/** A message with an estimate that waits for its release, and one that carries nothing. */
async function waiting({ owner }: World) {
	const [who] = await owner.db
		.insert(contacts)
		.values({
			fullName: "Pat Example",
			phoneE164: "+14165550123",
			phoneOwnership: "caller_id",
			email: "pat@example.test",
		})
		.returning({ id: contacts.id });
	if (who === undefined) throw new Error("no contact");
	const [lead] = await owner.db
		.insert(leads)
		.values({
			contactId: who.id,
			kind: "construction",
			jobType: "Deck",
			locationText: "12 Sample Street",
			timingText: "spring",
		})
		.returning({ id: leads.id });
	const made = await must(
		draftEstimate(
			owner,
			{
				contact_id: who.id,
				lead_id: lead?.id ?? "",
				product_request_id: "",
				title: "Deck",
				notes: "",
				valid_until: "2030-01-31",
				lines: [ownerLine({ quantity: "1", amount: "1000" })],
			},
			OWNER_PAGE,
		),
	);
	const seen = {
		estimate_id: made.estimate_id,
		version: 1,
		total_minor: made.total_minor,
	};
	await must(stepEstimate(owner, { ...seen, to: "approved" }));
	await must(sendEstimate(owner, { ...seen, channel: "email" }));
	const [plain] = await owner.db
		.insert(outboundMessages)
		.values({
			contactId: who.id,
			channel: "email",
			toAddress: "pat@example.test",
			template: "note",
			body: "See you on Monday.",
			status: "pending_approval",
			idempotencyKey: "note-1",
		})
		.returning({ id: outboundMessages.id });
	const all = await listWaitingMessages(owner);
	const carrying = all.find((m) => m.id !== plain?.id);
	if (plain === undefined || carrying === undefined || all.length !== 2)
		throw new Error("the two messages are not waiting");
	return { plain: plain.id, carrying: carrying.id, estimate: made.estimate_id };
}

async function onRecord({ owner }: World) {
	const [estimate] = await owner.db.select().from(estimates);
	return {
		messages: (await owner.db.select().from(outboundMessages))
			.map((m) => m.status)
			.sort(),
		approvals: (await owner.db.select().from(outboundApprovals)).length,
		estimate: estimate?.state,
	};
}

/** `pnpm deliver --approve <id> --by Bobby` over this role's connection. */
async function command(w: World, id: string): Promise<[number, string]> {
	let said = "";
	const out = (text: string) => {
		said += text;
	};
	const code = await runDeliver(["--approve", id, "--by", "Bobby"], {
		deps: w.deps,
		env: loadEnv({}),
		sender: {
			send: () => {
				throw new Error("an approval sends nothing");
			},
		} as unknown as DeliverySender,
		stdout: out,
		stderr: out,
		wait: async () => false,
	});
	return [code, said];
}

const codeOf = async (work: Promise<unknown>): Promise<string> =>
	work.then(
		() => "done",
		(error: unknown) => errorCode(error) ?? "no code",
	);

describe("the owner's release of a message, by database role", () => {
	let runtime: World;
	let office: World;
	beforeAll(async () => {
		runtime = await world("public");
		office = await world("office");
	});
	afterAll(async () => {
		await runtime?.scratch.drop();
		await office?.scratch.drop();
	});

	test("the runtime role is refused, and nothing is half released", async () => {
		const ids = await waiting(runtime);
		const before = await onRecord(runtime);
		expect(before).toEqual({
			messages: ["pending_approval", "pending_approval"],
			approvals: 0,
			estimate: "awaiting_release",
		});
		for (const message_id of [ids.plain, ids.carrying]) {
			expect(
				await codeOf(
					approveOutboundMessage(runtime.deps, { message_id, by: "Bobby" }),
				),
			).toBe("42501");
			expect(await codeOf(command(runtime, message_id))).toBe("42501");
		}
		expect(await onRecord(runtime)).toEqual(before);
	});

	test("the office role is allowed: the message by the service, the estimate by the command", async () => {
		const ids = await waiting(office);
		expect(
			await approveOutboundMessage(office.deps, {
				message_id: ids.plain,
				by: "Bobby",
			}),
		).toEqual({ ok: true, value: { message_id: ids.plain } });
		expect(await command(office, ids.carrying)).toEqual([
			0,
			`deliver: approved ${ids.carrying}\n`,
		]);
		expect(await onRecord(office)).toEqual({
			messages: ["approved", "approved"],
			approvals: 2,
			estimate: "sent",
		});
	});
});
