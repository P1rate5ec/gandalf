import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { isOwnerPath } from "../../scripts/import_boundaries/rules.js";
import {
	readOnlyTables,
	runtimeRoleStatements,
} from "../../src/db/runtime_role.js";
import { transitiveImporters } from "../support/import_graph.js";

/*
 * Lane livecalls (D-165). The owner's take-over is an owner-world act that crosses into a live call
 * only as a row the brain reads (invariant 1): the live feed and its routes are the owner's, no
 * public code reaches them, the brain's side imports nothing of the owner's, and the public
 * database role can read a request but never make one.
 */

const OWNER_FILES = [
	"src/services/office/live_feed.ts",
	"src/services/owner/text_back.ts",
	"src/owner/phone_api/routes_livecalls.ts",
];
const BRAIN_FILES = [
	"src/receptionist/owner_requests.ts",
	"src/services/live_requests.ts",
	"src/domain/safety/owner_line.ts",
];
const PUBLIC =
	/^src\/(receptionist|tools\/public|http\/(brain|site|phone|carrier)|simulator|voice_loop|evals)\//;

describe("the owner's word into a live call stays narrow", () => {
	test("the feed, text-back and their routes are in owner folders", () => {
		for (const file of OWNER_FILES)
			expect(isOwnerPath(file.replace(/^src\//, "")), file).toBe(true);
		for (const file of BRAIN_FILES)
			expect(isOwnerPath(file.replace(/^src\//, "")), file).toBe(false);
	});

	test("no public code imports the owner's side through any chain", () => {
		for (const file of OWNER_FILES) {
			const reached = [...transitiveImporters("src", file)].filter((path) =>
				PUBLIC.test(path),
			);
			expect(reached, file).toEqual([]);
		}
	}, 240_000);

	test("the brain's side names no owner module", () => {
		for (const file of BRAIN_FILES) {
			const text = readFileSync(file, "utf8");
			expect(
				/from "[^"]*\/(owner|tools\/owner|services\/owner)\//.test(text),
				file,
			).toBe(false);
		}
	});

	test("the public role reads requests and writes only outcomes", () => {
		const readOnly = readOnlyTables("public");
		expect(readOnly).toContain("live_call_requests");
		expect(readOnly).not.toContain("live_call_request_outcomes");
		const statements = runtimeRoleStatements({
			runtime_role: "gandalf_app",
			owner_role: "gandalf_owner",
		});
		const revoke = statements.find((s) =>
			s.startsWith("REVOKE INSERT, UPDATE"),
		);
		expect(revoke).toContain('public."live_call_requests"');
	});

	test("a request's words never reach a log or an audit row", () => {
		const feed = readFileSync("src/services/office/live_feed.ts", "utf8");
		const audit = feed.slice(feed.indexOf("await recordAudit("));
		expect(audit.slice(0, audit.indexOf("});"))).not.toContain("text");
		for (const file of [...OWNER_FILES, ...BRAIN_FILES])
			expect(/console\./.test(readFileSync(file, "utf8")), file).toBe(false);
	});
});
