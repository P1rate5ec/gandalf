import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { CONFIG, customer } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";

// The new-estimate and new-invoice forms: the customer, lead and job are chosen by name, not
// typed as ids; a contact page opens them with that customer chosen. The values sent are the
// same ids as before, so the services' own checks are unchanged (admin_office.test.ts).

let deps: TestDeps;
let app: FastifyInstance;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
});
afterEach(async () => {
	await app.close();
	await deps.close();
});

const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });

const selected = (body: string, name: string): string | undefined =>
	new RegExp(
		`<select name="${name}">(?:(?!</select>)[\\s\\S])*?<option value="([^"]*)" selected>`,
	).exec(body)?.[1];

test("the new estimate offers customers and leads by name, and no id box", async () => {
	const who = await customer(deps, { fullName: "Pat <Example>" });
	const { body, statusCode } = await get("/estimates/new");
	expect(statusCode).toBe(200);
	expect(body).not.toContain('type="text" name="contact_id"');
	expect(body).not.toContain('type="text" name="lead_id"');
	expect(body).toContain(
		`<option value="${who.contact_id}">Pat &lt;Example&gt;, ends 0123</option>`,
	);
	expect(body).toContain(
		`<option value="${who.lead_id}">Pat &lt;Example&gt;: Deck</option>`,
	);
	// No customer is chosen for the owner; the lead and request start at "None".
	expect(body).toContain('<option value="">Choose</option>');
	expect(selected(body, "lead_id")).toBe("");
	expect(selected(body, "product_request_id")).toBe("");
});

test("from a contact page the form starts with that customer; an unknown one is ignored", async () => {
	const who = await customer(deps);
	const contact = await get(`/contacts/${who.contact_id}`);
	expect(contact.body).toContain(
		`href="/estimates/new?contact=${who.contact_id}"`,
	);
	expect(contact.body).toContain(
		`href="/invoices/new?contact=${who.contact_id}"`,
	);
	for (const form of ["/estimates/new", "/invoices/new"]) {
		const chosen = await get(`${form}?contact=${who.contact_id}`);
		expect(selected(chosen.body, "contact_id"), form).toBe(who.contact_id);
		const other = await get(
			`${form}?contact=00000000-0000-4000-8000-000000000000`,
		);
		expect(selected(other.body, "contact_id"), form).toBeUndefined();
		const odd = await get(`${form}?contact=%22%3E%3Cb%3E`);
		expect(odd.statusCode, form).toBe(200);
		expect(odd.body, form).not.toContain('"><b>');
	}
});

test("a deleted contact is not offered, and the leads list links each person", async () => {
	const kept = await customer(deps, { fullName: "Kept Person" });
	await customer(deps, {
		fullName: "Gone Person",
		phoneE164: "+14165550124",
		deletedAt: new Date(),
	});
	const { body } = await get("/invoices/new");
	expect(body).toContain("Kept Person");
	expect(body).not.toContain("Gone Person");
	const leads = await get("/leads");
	expect(leads.body).toContain(
		`<a href="/contacts/${kept.contact_id}">Kept Person</a>`,
	);
});
