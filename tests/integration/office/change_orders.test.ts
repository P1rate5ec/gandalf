import { afterEach, beforeEach, expect, test } from "vitest";
import { changeOrders, outboundMessages } from "../../../src/db/schema.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import {
	changeOrdersOf,
	draftChangeOrder,
	getChangeOrder,
	sendChangeOrder,
	stepChangeOrder,
} from "../../../src/services/office/change_orders.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	bookLine,
	CONFIG,
	callTool,
	customer,
	gateOf,
	ownerLine,
	releaseAll,
	stockPriceBook,
	taskSaying,
} from "./support.js";

let deps: TestDeps;
let job_id: string;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	const who = await customer(deps);
	await stockPriceBook(deps);
	job_id = (await must(createJob(deps, who))).job_id;
});
afterEach(async () => {
	await deps.close();
});

const draft = (lines = [bookLine()]) =>
	must(
		draftChangeOrder(
			deps,
			{ job_id, title: "Wider stairs", lines },
			OWNER_PAGE,
		),
	);

test("drafted, approved, sent to the outbox, accepted by the owner's act only", async () => {
	const made = await draft();
	const seen = {
		change_order_id: made.change_order_id,
		total_minor: made.total_minor,
	};
	expect(
		await stepChangeOrder(deps, { ...seen, to: "accepted" }),
	).toMatchObject({ ok: false, error: { code: "invalid_transition" } });
	await must(stepChangeOrder(deps, { ...seen, to: "approved" }));
	expect(
		await sendChangeOrder(deps, { ...seen, total_minor: 1, channel: "sms" }),
	).toMatchObject({ ok: false, error: { code: "not_allowed" } });
	await must(sendChangeOrder(deps, { ...seen, channel: "sms" }));
	const [message] = await deps.db.select().from(outboundMessages);
	expect(message).toMatchObject({
		status: "pending_approval",
		template: "change_order",
	});
	expect(message?.body).toContain("Nothing changes until");
	expect(await getChangeOrder(deps, seen.change_order_id)).toMatchObject({
		state: "awaiting_release",
	});
	await releaseAll(deps);
	expect(await getChangeOrder(deps, seen.change_order_id)).toMatchObject({
		state: "sent",
		accepted_at: null,
	});
	await must(stepChangeOrder(deps, { ...seen, to: "accepted" }));
	const [row] = await deps.db.select().from(changeOrders);
	expect(row).toMatchObject({ state: "accepted", acceptedBy: "owner" });
	expect(row?.acceptedAt).not.toBeNull();
	expect(await changeOrdersOf(deps, job_id)).toHaveLength(1);
});

test("the database itself refuses an acceptance without the owner's record", async () => {
	const made = await draft();
	await expect(
		deps.db.update(changeOrders).set({ state: "accepted" }),
	).rejects.toThrow();
	expect(await getChangeOrder(deps, made.change_order_id)).toMatchObject({
		state: "draft",
	});
});

test("a price the model made up is refused; every deciding act waits for a yes", async () => {
	const task = await taskSaying(deps, "add a change order for wider stairs");
	expect(
		await callTool(deps, task, "change_order_draft", {
			job_id,
			title: "Wider stairs",
			lines: [ownerLine({ owner_words: "wider stairs" })],
		}),
	).toMatchObject({ status: "refused", code: "not_allowed" });
	expect(await deps.db.select().from(changeOrders)).toEqual([]);
	const made = await callTool(deps, task, "change_order_draft", {
		job_id,
		title: "Wider stairs",
		lines: [bookLine()],
	});
	expect(made).toMatchObject({ status: "ok", data: { total_minor: 3125 } });
	const seen = {
		change_order_id: made.data?.change_order_id,
		number: made.data?.number,
		total_minor: 3125,
	};
	expect(gateOf("change_order_step", { ...seen, to: "accepted" })).toBe(
		"approve",
	);
	expect(gateOf("change_order_send", { ...seen, channel: "sms" })).toBe(
		"approve",
	);
	expect(
		await callTool(deps, task, "change_order_step", {
			...seen,
			number: 999,
			to: "approved",
		}),
	).toMatchObject({ status: "refused" });
	expect(
		await callTool(deps, task, "change_order_step", {
			...seen,
			to: "approved",
		}),
	).toMatchObject({ status: "ok" });
	expect(
		(await callTool(deps, task, "job_get", { job_id })).data,
	).toMatchObject({ change_orders: [{ state: "approved" }] });
	expect((await callTool(deps, task, "jobs_list", {})).data).toMatchObject({
		jobs: [{ job_id }],
	});
});
