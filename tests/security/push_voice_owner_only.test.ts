import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { isOwnerPath } from "../../scripts/import_boundaries/rules.js";
import { transitiveImporters } from "../support/import_graph.js";

/*
 * Lane pushvoice (D-158). Push alerts and the phone's voice are the owner's (invariant 1); nothing
 * heard on the phone answers an approval (approvals stay a tap and Face ID); no token, recording or
 * words are logged.
 */

const PUSH = "src/owner/push";
const FILES = [
	...readdirSync(PUSH).map((f) => `${PUSH}/${f}`),
	"src/owner/phone_api/routes_pushvoice.ts",
	"src/owner/phone_api/voice_clip.ts",
	"src/adapters/push/expo.ts",
	"src/cli/phone_pushvoice.ts",
	"src/services/owner/phone_push.ts",
];
const PUBLIC =
	/^src\/(receptionist|tools\/public|http\/(brain|site|phone|carrier)|simulator|voice_loop|evals)\//;

describe("push alerts and phone voice stay on the owner's side", () => {
	test("the push folder is an owner folder", () => {
		expect(isOwnerPath("owner/push/notifier.ts")).toBe(true);
	});

	test("no public code imports them through any chain", () => {
		for (const file of FILES) {
			const reached = [...transitiveImporters("src", file)].filter((path) =>
				PUBLIC.test(path),
			);
			expect(reached, file).toEqual([]);
		}
	}, 240_000);

	test("the phone's voice route never decides: no spoken approval, no spoken answer", () => {
		const text = readFileSync(
			"src/owner/phone_api/routes_pushvoice.ts",
			"utf8",
		);
		for (const call of [
			"surface.voice",
			".heard(",
			".decide(",
			"decidePhoneApproval",
			".submit(",
			"answerQuestion",
		])
			expect(text.includes(call), call).toBe(false);
	});

	test("nothing is written to the console; the access token only as a header", () => {
		for (const file of FILES) {
			const text = readFileSync(file, "utf8");
			expect(/console\.|\.log\(/.test(text), file).toBe(false);
		}
		const expo = readFileSync("src/adapters/push/expo.ts", "utf8");
		expect(expo.match(/accessToken/g)?.length).toBeLessThanOrEqual(4);
		expect(/\$\{BASE\}\$\{path\}/.test(expo)).toBe(true);
	});
});
