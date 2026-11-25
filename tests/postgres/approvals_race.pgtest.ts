// F-04, Task 8: the owner's answers under real connections and as the office role, with the grants
// `pnpm db:grant-runtime` gives. What was shown is read with no lock; every answer locks the document
// before its message, as the document's own acts do, so nothing here can wait for itself.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ManualClock } from "../../src/adapters/clock/manual.js";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import { applyRuntimeGrants } from "../../src/db/runtime_role.js";
import {
	auditEvents,
	campaignRuns,
	outboundApprovals,
	outboundMessages,
	ownerAgentApprovals,
	sendApprovals,
} from "../../src/db/schema.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { campaignSha } from "../../src/services/follow_ups/campaign_shown.js";
import { approveCampaignRun } from "../../src/services/follow_ups/owner_campaigns.js";
import { setSetting } from "../../src/services/follow_ups/owner_switches.js";
import { runFollowUps } from "../../src/services/follow_ups/run.js";
import {
	approveShownFollowUp,
	declineShownFollowUp,
} from "../../src/services/follow_ups/waiting.js";
import { listApprovals } from "../../src/services/office/approvals.js";
import { reviseEstimate } from "../../src/services/office/estimates.js";
import { OWNER_PAGE } from "../../src/services/office/owner_words.js";
import { readCarried } from "../../src/services/office/release.js";
import {
	approveOutboundMessage,
	changeWaitingWords,
	dropOutboundMessage,
	getWaitingMessage,
	listWaitingMessages,
} from "../../src/services/owner/outbound_approval.js";
import type { World } from "../integration/follow_ups/support.js";
import { must } from "../integration/follow_ups/support.js";
import {
	assistantLine,
	waitingCampaign,
	waitingReminder,
} from "../integration/office/approvals_world.js";
import { customer, ownerLine, TAXED } from "../integration/office/support.js";
import {
	documentRow,
	messageRow,
	plainDraft,
	touchDocument,
	waitingDocument,
} from "../integration/office/waiting_documents.js";
import type { TestDeps } from "../integration/services/support.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let scratch: ScratchPg;
/** The inspection server's own role. */
let office: ServiceDeps;
/** The owner of the tables, as the helpers of the other tests know a world. */
let w: World;
let who: { contact_id: string; lead_id: string };

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	const c = await scratch.client("owner");
	try {
		expect(
			await applyRuntimeGrants(
				c,
				{ runtime_role: scratch.runtime_role, owner_role: scratch.owner_role },
				"office",
			),
		).toMatchObject({ ok: true });
	} finally {
		await c.end();
	}
	const ids = new RandomIdGenerator();
	const owner = {
		...pgServiceDeps(scratch.connect("owner", 2).db, TAXED),
		ids,
	};
	office = {
		...pgServiceDeps(scratch.connect("runtime", 12).db, TAXED),
		ids,
		clock: owner.clock,
	};
	const clock = owner.clock as ManualClock;
	w = {
		deps: Object.assign(owner, {
			close: async () => {},
		}) as unknown as TestDeps,
		now: () => clock.now(),
		advance: (ms) => clock.advance(ms),
		run: () => runFollowUps(owner, { now: clock.now() }),
		close: async () => {},
	};
	for (const [key, value] of Object.entries({
		quiet_hours: { start: "21:00", end: "08:00" },
		per_trigger_per_day: 50,
		caps: { invoice_due: { max_sends_per_trigger: 2 } },
		invoice_reminder_days: [0, 7],
	}))
		await must(setSetting(owner, { key, value }));
	who = await customer(w.deps);
});
afterAll(async () => {
	await scratch?.drop();
});

async function seen(message_id: string) {
	const message = await getWaitingMessage(office, message_id);
	if (message === undefined) throw new Error("it does not wait");
	return {
		message_id,
		by: "owner",
		content_sha256: message.content_sha256,
		document: (await readCarried(office, [message_id])).get(message_id) ?? null,
	};
}
const approvalsOf = (id: string) =>
	w.deps.db
		.select()
		.from(outboundApprovals)
		.where(eq(outboundApprovals.messageId, id));
const audits = async (action: string, id: string) =>
	(
		await w.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.entityId, id))
	).filter((row) => row.action === action);
const codes = (said: readonly { ok: boolean; error?: { code: string } }[]) =>
	said.map((one) => (one.ok ? "ok" : (one.error?.code ?? "?"))).sort();

/** Starts `work` while a session holds these rows, and lets go once `waiters` wait for a lock. */
async function atOnce<T>(
	hold: string,
	waiters: number,
	work: () => Promise<T>,
): Promise<T> {
	const c = await scratch.client("owner");
	try {
		await c.query("begin");
		await c.query(hold);
		const going = work();
		going.catch(() => {});
		for (let i = 0; i < 2000; i++) {
			const [row] = await scratch.admin(
				"select count(distinct pid)::int as n from pg_locks where not granted",
			);
			if (Number(row?.n) >= waiters) break;
		}
		await c.query("commit");
		return await going;
	} finally {
		await c.end();
	}
}
const holdMessage = (id: string) =>
	`select 1 from outbound_messages where id = '${id}' for update`;
const holdEstimate = (id: string) =>
	`select 1 from estimates where id = '${id}' for update`;

describe("as the office role", () => {
	test("list, approve with a document, drop, change, a campaign, an automatic message", async () => {
		const plain = await plainDraft(w.deps, who.contact_id, "First words");
		const drop = await plainDraft(w.deps, who.contact_id, "Dropped words");
		const estimate = await waitingDocument(w.deps, "estimate", who);
		const reminder = await waitingReminder(w);
		const campaign = await waitingCampaign(w);
		const { items, failed } = await listApprovals(office, {
			messages: {
				list: () => listWaitingMessages(office),
				approve: (i) => approveOutboundMessage(office, { ...i, by: "owner" }),
				drop: (i) => dropOutboundMessage(office, { ...i, by: "owner" }),
				change: (i) => changeWaitingWords(office, { ...i, by: "owner" }),
			},
		});
		expect(failed).toEqual([]);
		expect(items.map((item) => item.id).sort()).toEqual(
			[plain, drop, estimate.message_id, reminder.queue_id, campaign].sort(),
		);
		const { content_sha256, by } = await seen(plain);
		await must(
			changeWaitingWords(office, {
				message_id: plain,
				by,
				content_sha256,
				body: "Second words",
			}),
		);
		await must(approveOutboundMessage(office, await seen(plain)));
		await must(dropOutboundMessage(office, await seen(drop)));
		await must(approveOutboundMessage(office, await seen(estimate.message_id)));
		await must(
			approveCampaignRun(office, {
				run_id: campaign,
				content_sha256: (await campaignSha(office.db, campaign)) ?? "",
			}),
		);
		const row = items.find((item) => item.id === reminder.queue_id);
		await must(
			approveShownFollowUp(office, {
				queue_id: reminder.queue_id,
				payload_sha256: String(
					(row as { payload_sha256?: unknown } | undefined)?.payload_sha256,
				),
			}),
		);
		expect((await messageRow(w.deps, plain)).body).toBe("Second words");
		expect(
			await documentRow(w.deps, "estimate", estimate.document_id),
		).toMatchObject({ state: "sent" });
	});

	test("no row of the assistant's can be written", async () => {
		const id = await assistantLine(w);
		const code = (work: PromiseLike<unknown>) =>
			Promise.resolve(work).then(
				() => "done",
				(error: unknown) => errorCode(error),
			);
		expect(
			await code(
				office.db
					.update(ownerAgentApprovals)
					.set({ state: "approved" })
					.where(eq(ownerAgentApprovals.id, id)),
			),
		).toBe("42501");
		expect(
			await code(
				office.db
					.delete(ownerAgentApprovals)
					.where(eq(ownerAgentApprovals.id, id)),
			),
		).toBe("42501");
		for (const table of ["owner_agent_tasks", "owner_agent_runs"])
			expect(
				await code(
					office.db.execute(sql.raw(`update ${table} set state = 'done'`)),
				),
				table,
			).toBe("42501");
	});
});

describe("what is shown is read without a lock", () => {
	// Catches: lockCarried used for the list: one open act would stop the page.
	test("while the document and its message are held, they are read at once", async () => {
		const { message_id, document_id } = await waitingDocument(
			w.deps,
			"estimate",
			who,
		);
		const c = await scratch.client("owner");
		try {
			await c.query("begin");
			await c.query(holdEstimate(document_id));
			await c.query(holdMessage(message_id));
			const late = new Promise<"waited">((resolve) => {
				setTimeout(() => resolve("waited"), 10_000).unref();
			});
			const read = await Promise.race([
				readCarried(office, [message_id]),
				late,
			]);
			if (read === "waited") throw new Error("it waited for a lock");
			expect(read.get(message_id)?.id).toBe(document_id);
		} finally {
			await c.query("rollback");
			await c.end();
		}
		// And it holds none itself.
		await readCarried(office, [message_id]);
		const locks = await scratch.admin(
			"select 1 from pg_locks l join pg_class r on r.oid = l.relation where r.relname in ('estimates', 'outbound_messages') and l.mode = 'RowShareLock'",
		);
		expect(locks).toEqual([]);
		await must(dropOutboundMessage(office, await seen(message_id)));
	});
});

describe("at once", () => {
	test("eight approvals of one message: one ok, seven not_waiting, one row, one audit row", async () => {
		for (const kind of ["plain", "estimate"] as const) {
			const made =
				kind === "plain"
					? {
							message_id: await plainDraft(w.deps, who.contact_id, "Words"),
							document_id: "",
						}
					: await waitingDocument(w.deps, "estimate", who);
			const form = await seen(made.message_id);
			const said = await atOnce(
				kind === "plain"
					? holdMessage(made.message_id)
					: holdEstimate(made.document_id),
				8,
				() =>
					Promise.all(
						Array.from({ length: 8 }, () =>
							approveOutboundMessage(office, form),
						),
					),
			);
			expect(codes(said)).toEqual([
				...Array.from({ length: 7 }, () => "not_waiting"),
				"ok",
			]);
			expect(await approvalsOf(made.message_id)).toHaveLength(1);
			expect(
				await audits("outbound_message_approved", made.message_id),
			).toHaveLength(1);
		}
	});

	// Catches: the hash compared before the lock: the yes to the old words then stands over the new.
	test("Approve and Change: the old words were approved, or the new ones wait; never a yes to words not shown", async () => {
		const outcomes = new Set<string>();
		for (let i = 0; i < 10; i++) {
			const id = await plainDraft(w.deps, who.contact_id, "Old words");
			const form = await seen(id);
			const change = () =>
				changeWaitingWords(office, {
					message_id: id,
					by: "owner",
					content_sha256: form.content_sha256,
					body: "New words",
				});
			const yes = () => approveOutboundMessage(office, form);
			const said = await atOnce(holdMessage(id), 2, () =>
				Promise.all(i % 2 === 0 ? [change(), yes()] : [yes(), change()]),
			);
			const row = await messageRow(w.deps, id);
			const approvals = await approvalsOf(id);
			if (row.status === "approved") {
				expect(row.body).toBe("Old words");
				expect(approvals).toMatchObject([
					{ contentSha256: form.content_sha256 },
				]);
				expect(codes(said)).toEqual(["not_waiting", "ok"]);
				outcomes.add("approved");
			} else {
				expect(row).toMatchObject({
					status: "pending_approval",
					body: "New words",
				});
				expect(approvals).toEqual([]);
				expect(codes(said)).toEqual(["changed", "ok"]);
				outcomes.add("changed");
			}
		}
		expect(outcomes.size).toBeGreaterThanOrEqual(1);
	});

	test("eight Changes of one form: one is kept, seven are refused, one audit row", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Old words");
		const { content_sha256 } = await seen(id);
		const said = await atOnce(holdMessage(id), 8, () =>
			Promise.all(
				Array.from({ length: 8 }, (_, i) =>
					changeWaitingWords(office, {
						message_id: id,
						by: "owner",
						content_sha256,
						body: `New words ${i}`,
					}),
				),
			),
		);
		expect(codes(said)).toEqual([
			...Array.from({ length: 7 }, () => "changed"),
			"ok",
		]);
		expect(await audits("outbound_message_changed", id)).toHaveLength(1);
	});

	test("Approve and Drop of an estimate: one answer, and the document follows it", async () => {
		for (let i = 0; i < 6; i++) {
			const made = await waitingDocument(w.deps, "estimate", who);
			const form = await seen(made.message_id);
			const yes = () => approveOutboundMessage(office, form);
			const no = () => dropOutboundMessage(office, form);
			const said = await atOnce(holdEstimate(made.document_id), 2, () =>
				Promise.all(i % 2 === 0 ? [yes(), no()] : [no(), yes()]),
			);
			expect(codes(said)).toEqual(["not_waiting", "ok"]);
			const { status } = await messageRow(w.deps, made.message_id);
			const { state } = await documentRow(w.deps, "estimate", made.document_id);
			expect([status, state === "sent"]).toEqual(
				status === "approved" ? ["approved", true] : ["cancelled", false],
			);
			expect(
				(await audits("outbound_message_approved", made.message_id)).length +
					(await audits("outbound_message_dropped", made.message_id)).length,
			).toBe(1);
		}
	});

	// Catches: the message locked before its document (a deadlock with a revision), and the document
	// compared with one read before its lock.
	test("Approve and a new version of the estimate: no deadlock, one outcome", async () => {
		for (let i = 0; i < 6; i++) {
			const made = await waitingDocument(w.deps, "estimate", who);
			const form = await seen(made.message_id);
			const yes = () => approveOutboundMessage(office, form);
			const revise = () =>
				reviseEstimate(
					office,
					{
						estimate_id: made.document_id,
						title: "Deck",
						notes: "",
						valid_until: "2030-01-31",
						lines: [ownerLine({ quantity: "1", amount: "2000" })],
						reopen: true,
					},
					OWNER_PAGE,
				);
			const [approved] = await atOnce(holdEstimate(made.document_id), 2, () =>
				i % 2 === 0
					? Promise.all([yes(), revise()])
					: Promise.all([revise(), yes()]).then(([b, a]) => [a, b] as const),
			);
			const approvals = await approvalsOf(made.message_id);
			// A yes that came first was for the version that was shown; one that came after is refused.
			expect(approvals).toHaveLength(approved.ok ? 1 : 0);
			if (!approved.ok)
				expect(["changed", "not_waiting"]).toContain(approved.error.code);
		}
	});

	test("Approve while another session changes the document: refused as changed", async () => {
		const made = await waitingDocument(w.deps, "estimate", who);
		const form = await seen(made.message_id);
		const c = await scratch.client("owner");
		try {
			await c.query("begin");
			await c.query(
				"update estimates set total_minor = 1, updated_at = updated_at + interval '1 second' where id = $1",
				[made.document_id],
			);
			const going = approveOutboundMessage(office, form);
			going.catch(() => {});
			for (let i = 0; i < 2000; i++) {
				const [row] = await scratch.admin(
					"select count(*)::int as n from pg_locks where not granted",
				);
				if (Number(row?.n) > 0) break;
			}
			await c.query("commit");
			expect(await going).toEqual({ ok: false, error: { code: "changed" } });
		} finally {
			await c.end();
		}
		expect(await approvalsOf(made.message_id)).toEqual([]);
		await touchDocument(w.deps, "estimate", made.document_id, {
			messageId: null,
		});
	});

	test("eight approvals of one campaign: one", async () => {
		const run_id = await waitingCampaign(w, "stone paths");
		const content_sha256 = (await campaignSha(office.db, run_id)) ?? "";
		const said = await atOnce(
			`select 1 from campaign_runs where id = '${run_id}' for update`,
			8,
			() =>
				Promise.all(
					Array.from({ length: 8 }, () =>
						approveCampaignRun(office, { run_id, content_sha256 }),
					),
				),
		);
		expect(codes(said)).toEqual([
			...Array.from({ length: 7 }, () => "invalid_transition"),
			"ok",
		]);
		expect(await audits("campaign_run_approved", run_id)).toHaveLength(1);
	});

	// Catches: the audience hashed outside the transaction that moves the run.
	test("a campaign whose announcement is rewritten while the yes waits: refused", async () => {
		const run_id = await waitingCampaign(w, "cedar gates");
		const content_sha256 = (await campaignSha(office.db, run_id)) ?? "";
		const c = await scratch.client("owner");
		let said: Awaited<ReturnType<typeof approveCampaignRun>>;
		try {
			await c.query("begin");
			await c.query("select 1 from campaign_runs where id = $1 for update", [
				run_id,
			]);
			await c.query(
				"update announcements set subject = 'half price roofs' where id = (select announcement_id from campaign_runs where id = $1)",
				[run_id],
			);
			const going = approveCampaignRun(office, { run_id, content_sha256 });
			going.catch(() => {});
			for (let i = 0; i < 2000; i++) {
				const [row] = await scratch.admin(
					"select count(*)::int as n from pg_locks where not granted",
				);
				if (Number(row?.n) > 0) break;
			}
			await c.query("commit");
			said = await going;
		} finally {
			await c.end();
		}
		expect(said).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		const [run] = await w.deps.db
			.select()
			.from(campaignRuns)
			.where(eq(campaignRuns.id, run_id));
		expect(run?.status).toBe("prepared");
	});

	test("eight answers to one automatic message, four yes and four no: one stands", async () => {
		const { queue_id } = await waitingReminder(w);
		const [row] = (
			await w.deps.db.execute(
				sql`select payload_sha256 from follow_up_queue where id = ${queue_id}`,
			)
		).rows as { payload_sha256: string }[];
		const payload_sha256 = row?.payload_sha256 ?? "";
		const said = await atOnce(
			`select 1 from follow_up_queue where id = '${queue_id}' for update`,
			8,
			() =>
				Promise.all(
					Array.from({ length: 8 }, (_, i) =>
						i % 2 === 0
							? approveShownFollowUp(office, { queue_id, payload_sha256 })
							: declineShownFollowUp(office, {
									queue_id,
									shown_sha256: payload_sha256,
								}),
					),
				),
		);
		expect(codes(said)).toEqual([
			...Array.from({ length: 7 }, () => "invalid_transition"),
			"ok",
		]);
		expect(
			(await w.deps.db.select().from(sendApprovals)).filter(
				(one) => one.queueId === queue_id,
			).length,
		).toBeLessThanOrEqual(1);
	});

	// A revision takes an approved message back, and leaves its yes on record; the other way round never.
	test("nothing of this left a message approved without its yes", async () => {
		const rows = await w.deps.db.select().from(outboundMessages);
		const yes = new Set(
			(await w.deps.db.select().from(outboundApprovals)).map(
				(row) => row.messageId,
			),
		);
		expect(
			rows.filter((row) => row.status === "approved" && !yes.has(row.id)),
		).toEqual([]);
	});
});
