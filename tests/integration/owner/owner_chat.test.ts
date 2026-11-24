// The terminal: the exact payload is shown, only a typed yes or no counts, a question is answered.
import { afterEach, expect, test } from "vitest";
import { OwnerChat } from "../../../src/cli/owner_chat.js";
import { appointments, contacts } from "../../../src/db/schema.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { createSurface } from "../../../src/owner/surface.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import { createRunner, delegate, RoleLlm } from "./support.js";

const CONTACT = "00000000-0000-4000-8000-0000000000c1";
let deps: TestDeps;
let runner: OwnerRunner;
afterEach(async () => {
	await runner?.close();
	await deps?.close();
});

test("a task in the terminal: question, then an approval of exactly what was shown", async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	await deps.db
		.insert(contacts)
		.values({ id: CONTACT, fullName: "Pat Example" });
	const args = {
		contact_id: CONTACT,
		starts_at: "2030-01-08T15:00:00Z",
		purpose: "visit",
	};
	runner = createRunner(
		deps,
		new RoleLlm({
			orchestrator: [
				{ calls: [{ name: "ask_owner", args: { question: "Which day?" } }] },
				...delegate("booker", ["book_appointment"]),
				"Booked.",
			],
			booker: [{ calls: [{ name: "book_appointment", args }] }, "ok"],
		}),
	);
	const printed: string[] = [];
	const asked: string[] = [];
	const typed = ["Tuesday", "sure", "yes"];
	const chat = new OwnerChat(
		createSurface({ deps, runner, drivers: [] }),
		(text) => printed.push(text),
		async (prompt) => {
			asked.push(prompt);
			return typed.shift() ?? "no";
		},
		15,
	);
	await chat.run("book Pat");
	expect(asked[0]).toContain("Which day?");
	// "sure" is not a yes: it was asked again.
	expect(asked.slice(1)).toHaveLength(2);
	expect(printed.join("\n")).toContain(args.starts_at);
	expect(printed.at(-1)).toBe("Booked.");
	expect(await deps.db.select().from(appointments)).toHaveLength(1);
});
