/**
 * Every call the business gets that is not a lead, a visit or a product question: one tool,
 * one typed owner task, one fixed spoken line. Nothing is promised, resolved, priced or shown.
 */
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { calls } from "../../../src/db/schema.js";
import { REQUEST_KINDS } from "../../../src/services/caller_requests.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

const args = (over: Record<string, unknown> = {}) => ({
	kind: "supplier",
	urgency: "normal",
	reference: "PO 4471, Example Lumber",
	summary: "The trusses are on backorder until the 19th.",
	...over,
});

describe("record_request", () => {
	test("is a tier 1 tool with a closed, required kind", () => {
		const registry = createPublicToolRegistry();
		expect(registry.namesAtTier(1)).toContain("record_request");
		const spec = registry.specs().find((s) => s.name === "record_request");
		expect(spec?.input_schema.required).toEqual(
			expect.arrayContaining(["kind", "urgency", "reference", "summary"]),
		);
		const properties = (spec?.input_schema.properties ?? {}) as Record<
			string,
			{ enum?: string[] }
		>;
		expect(properties.kind?.enum).toEqual([...REQUEST_KINDS]);
		expect([...REQUEST_KINDS].sort()).toEqual([
			"complaint",
			"defect_or_warranty",
			"delivery_change",
			"goods_offered",
			"invoice_question",
			"job_applicant",
			"job_status_question",
			"other_message",
			"subcontractor",
			"supplier",
		]);
	});

	test.each([
		["supplier", "Supplier call", 0],
		["subcontractor", "Subcontractor or trade call", 0],
		["job_status_question", "Customer asking about their job", 0],
		["defect_or_warranty", "Defect or warranty report", 0],
		["complaint", "Complaint", 2],
		["delivery_change", "Delivery change", 2],
		["invoice_question", "Invoice or account question", 0],
		["job_applicant", "Job applicant", 0],
		["goods_offered", "Goods offered to the business", 0],
		["other_message", "Message for the team", 0],
	])("%s makes one open task titled %s", async (kind, title, priority) => {
		h = await CallHarness.open();
		const result = await h.tool("record_request", args({ kind }));
		expect(result.status).toBe("ok");
		expect(result.code).toBe("request_recorded");
		expect(result.speak).toMatch(/^I've /);
		const rows = await h.tasks();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: "follow_up",
			title,
			priority,
			status: "open",
			callId: h.callId,
		});
		expect(rows[0]?.body).toContain("PO 4471, Example Lumber");
		expect(rows[0]?.body).toContain("The trusses are on backorder");
		expect(rows[0]?.body).toContain("caller's words, not verified");
		expect(await h.auditActions()).toContain("caller_request_recorded");
	});

	test("nothing said promises an outcome, agrees terms or discloses a record", async () => {
		h = await CallHarness.open();
		for (const kind of REQUEST_KINDS) {
			const result = await h.tool("record_request", args({ kind }));
			expect(result.speak).not.toMatch(
				/agree|accept|approved|refund|fix(ed)?|resolved|sorry|our fault|today|tomorrow|\d/i,
			);
			expect(Object.keys(result.data ?? {}).sort()).toEqual([
				"contact_confirmed",
				"guidance",
			]);
		}
	});

	test("a kind outside the list and an extra argument are refused", async () => {
		h = await CallHarness.open();
		for (const bad of [
			args({ kind: "resolved" }),
			args({ status: "done" }),
			args({ urgency: "none" }),
			{ kind: "supplier" },
		])
			expect(await h.tool("record_request", bad)).toMatchObject({
				status: "needs_correction",
				code: "invalid_arguments",
			});
		expect(await h.tasks()).toEqual([]);
	});

	test("a second request of the same kind never overwrites the first", async () => {
		h = await CallHarness.open();
		await h.tool("record_request", args());
		await h.tool("record_request", args()); // the same words again: no duplicate
		await h.tool(
			"record_request",
			args({ reference: "PO 9", summary: "Hinges substituted." }),
		);
		const rows = await h.tasks();
		expect(rows).toHaveLength(1);
		expect(rows[0]?.body).toContain("backorder");
		expect(rows[0]?.body).toContain("Hinges substituted.");
		expect(rows[0]?.body?.match(/backorder/g)).toHaveLength(1);
	});

	test("a body that would not fit goes to a second task; no words are lost", async () => {
		h = await CallHarness.open();
		for (let i = 0; i < 5; i++)
			await h.tool(
				"record_request",
				args({ summary: `${i} ${"x".repeat(490)}`, reference: `R${i}` }),
			);
		const bodies = (await h.tasks()).map((t) => t.body ?? "");
		expect(bodies.length).toBeGreaterThan(1);
		for (let i = 0; i < 5; i++)
			expect(bodies.some((b) => b.includes(`R${i}`))).toBe(true);
		for (const body of bodies) expect(body.length).toBeLessThanOrEqual(2000);
	});

	test("soon raises the priority, and a later normal report never lowers it", async () => {
		h = await CallHarness.open();
		await h.tool("record_request", args({ urgency: "soon" }));
		await h.tool("record_request", args({ summary: "One more thing." }));
		expect((await h.tasks()).map((t) => t.priority)).toEqual([2]);
	});

	test("danger takes the existing emergency path as well", async () => {
		h = await CallHarness.open();
		const result = await h.tool(
			"record_request",
			args({
				kind: "defect_or_warranty",
				urgency: "danger",
				summary: "The new deck railing came away and it is a long drop.",
			}),
		);
		expect(result.code).toBe("request_recorded_urgent");
		expect(result.speak).toContain(h.deps.config.emergency.script_text);
		expect(result.effects).toEqual([{ type: "mark_urgent" }]);
		const rows = await h.tasks();
		expect(rows.map((t) => `${t.kind}:${t.priority}`).sort()).toEqual([
			"follow_up:2",
			"urgent:2",
		]);
		const urgent = async () => {
			const [call] = await (h as CallHarness).deps.db
				.select()
				.from(calls)
				.where(eq(calls.id, (h as CallHarness).callId));
			return call?.urgent;
		};
		expect(await urgent()).toBe(true);
		// Never downgraded by a later, calmer report in the same call.
		await h.tool(
			"record_request",
			args({ kind: "defect_or_warranty", summary: "It is fine now." }),
		);
		expect((await h.tasks()).map((t) => t.priority)).toEqual([2, 2]);
		expect(await urgent()).toBe(true);
	});

	test("a request recorded on a call already urgent is high priority", async () => {
		h = await CallHarness.open();
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		await h.tool("record_request", args({ kind: "defect_or_warranty" }));
		const rows = await h.tasks();
		expect(rows.find((t) => t.kind === "follow_up")?.priority).toBe(2);
	});

	test("the result says whether the caller can be reached, never who they are", async () => {
		h = await CallHarness.open();
		expect((await h.tool("record_request", args())).data).toMatchObject({
			contact_confirmed: false,
		});
		await h.saveContact();
		const after = await h.tool(
			"record_request",
			args({ kind: "complaint", summary: "Mess left on site." }),
		);
		expect(after.data).toMatchObject({ contact_confirmed: true });
		expect(JSON.stringify(after)).not.toContain("Ana");
	});

	test("a card number in the words never reaches the task", async () => {
		h = await CallHarness.open();
		await h.tool(
			"record_request",
			args({ summary: "Charge 4111 1111 1111 1111 for the invoice." }),
		);
		expect(JSON.stringify(await h.tasks())).not.toContain("4111 1111");
	});
});
