// R-21 extended (T-15): append-only tables store no caller free text. After a full
// conversation, audit_events.data holds ids, codes, counts and field names only.
import { afterEach, expect, it } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import {
	collect,
	type Harness,
	openSession,
	played,
	tools,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const DETAILS = {
	full_name: "Zebulon Quartermaine",
	phone: "416 555 0101",
	email: "zq@example.org",
	address: "77 Wysteria Lane, Toronto",
};

it("audit_events.data never holds the caller's name, phone digits, email or address", async () => {
	h = await openSession({
		config: { locale: { default_country: "CA" } },
		steps: [
			tools({ id: "s1", name: "save_caller_details", args: DETAILS }),
			// Task 10: the caller's "yes" below commits through the reply check, then the
			// model's turn runs these tools.
			tools(
				{
					id: "l1",
					name: "create_lead",
					args: {
						kind: "general",
						details: "Zebulon Quartermaine, 77 Wysteria Lane, zq@example.org",
					},
				},
				{
					id: "r1",
					name: "request_callback",
					args: { reason: "call Zebulon at 416 555 0101" },
				},
				{ id: "x1", name: "Zebulon Quartermaine", args: {} },
				// Task 9: this proposal ends the turn (no model round after it).
				{
					id: "s2",
					name: "save_caller_details",
					args: { full_name: "Zebulon Q", email: "zq2@example.org" },
				},
			),
		],
	});
	await collect(h.session.greet());
	await played(
		h,
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "I'm Zebulon Quartermaine, 416 555 0101, zq@example.org, 77 Wysteria Lane",
			}),
		),
	);
	await collect(
		h.session.handleInput({ kind: "speech", text: "yes that's right" }),
	);
	await h.session.end("caller_hangup");
	const rows = await h.db.select().from(auditEvents);
	expect(rows.length).toBeGreaterThan(10);
	const data = JSON.stringify(rows.map((r) => r.data));
	for (const needle of [
		"Zebulon",
		"Quartermaine",
		"4165550101",
		"416 555 0101",
		"5550101",
		"zq@example",
		"zq2@example",
		"Wysteria",
	])
		expect(data, needle).not.toContain(needle);
	expect(rows.map((r) => r.action)).toContain("contact_details_confirmed");
	expect(rows.map((r) => r.action)).toContain("reply_checked");
});
