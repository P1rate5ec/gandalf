import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { deleteContactData } from "../../../src/services/retention.js";
import {
	type AdminFixture,
	createAdminFixture,
	GOOD_AUTH,
	XSS_SCRIPT,
} from "./support.js";

let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture({
		locale: { timezone: "America/Toronto", currency: "CAD" },
	});
});
afterAll(async () => {
	await fx.close();
});

const get = (url: string, authenticated = true) =>
	fx.app.inject({
		method: "GET",
		url,
		headers: authenticated ? { authorization: GOOD_AUTH } : {},
	});

const ESCAPED_SCRIPT = "&lt;script&gt;alert(1)&lt;/script&gt;";

describe("GET /contacts", () => {
	test("401 without credentials, 200 with", async () => {
		expect((await get("/contacts", false)).statusCode).toBe(401);
		expect((await get(`/contacts/${fx.contactId}`, false)).statusCode).toBe(
			401,
		);
		expect((await get("/contacts")).statusCode).toBe(200);
	});

	test("lists the contact id in a monospace copyable cell, masks phone and email, escapes names (markup relaxed 2026-11-17)", async () => {
		const res = await get("/contacts");
		// Relaxed by the coordinator's ruling UR-8: the same cell (mono, copyable, the id
		// alone) may carry its table role and phone-card label like every other cell.
		expect(res.body).toMatch(
			new RegExp(
				`<td (?:role="cell" data-label="Contact id" )?class="(?:c-id )?mono copy">${fx.contactId}</td>`,
			),
		);
		expect(res.body).toContain("****0123");
		expect(res.body).not.toContain("+15550100123");
		expect(res.body).not.toContain("15550100123");
		expect(res.body).not.toContain("pat@example.test");
		expect(res.body).toContain("@example.test");
		expect(res.body).toContain(`Pat ${ESCAPED_SCRIPT}`);
		expect(res.body).not.toContain(XSS_SCRIPT);
		expect(res.body).toContain("Example data");
		expect(res.body).toContain(`<a href="/contacts/${fx.contactId}"`);
	});

	test("the Inbox has a Contacts tab", async () => {
		const res = await get("/calls");
		expect(res.body).toContain('<a href="/contacts"');
	});
});

describe("GET /contacts/:id", () => {
	test("shows details, job sites and links to calls, with hostile text escaped", async () => {
		const res = await get(`/contacts/${fx.contactId}`);
		expect(res.statusCode).toBe(200);
		expect(res.body).toContain(`Pat ${ESCAPED_SCRIPT}`);
		expect(res.body).not.toContain(XSS_SCRIPT);
		expect(res.body).toContain("+15550100123");
		expect(res.body).toContain("1 Test Street");
		expect(res.body).toContain(fx.contactId);
		expect(res.body).toContain(`href="/calls/${fx.callId}"`);
		expect(res.body).toContain("Leads");
		expect(res.body).toContain("Appointments");
		expect(res.body).toContain("Tasks");
	});

	test("invalid uuid and unknown id are 404", async () => {
		expect((await get("/contacts/not-a-uuid")).statusCode).toBe(404);
		expect(
			(await get("/contacts/00000000-0000-4000-8000-000000000000")).statusCode,
		).toBe(404);
	});

	test("a deleted contact is labelled as a tombstone and shows no personal data", async () => {
		const [row] = await fx.deps.db
			.insert(contacts)
			.values({
				fullName: "Gone Person",
				phoneE164: "+15550100555",
			})
			.returning();
		const id = row?.id ?? "";
		await deleteContactData(fx.deps, id, "admin");
		const list = await get("/contacts");
		expect(list.body).toContain(id);
		expect(list.body).toContain("deleted");
		expect(list.body).not.toContain("Gone Person");
		const detail = await get(`/contacts/${id}`);
		expect(detail.statusCode).toBe(200);
		expect(detail.body).toContain("deleted");
		expect(detail.body).not.toContain("Gone Person");
		expect(detail.body).not.toContain("0555");
	});
});

describe("call detail", () => {
	test("shows the linked contact id and a link to the contact", async () => {
		const res = await get(`/calls/${fx.callId}`);
		expect(res.body).toContain(`<dd class="mono copy">${fx.contactId}</dd>`);
		expect(res.body).toContain(`href="/contacts/${fx.contactId}"`);
	});
});
