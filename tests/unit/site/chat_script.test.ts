import { Script } from "node:vm";
import { expect, test } from "vitest";
import { CHAT_JS } from "../../../src/http/site/chat_script.js";

test("the chat's script is valid, writes no markup and names no other host", () => {
	expect(() => new Script(CHAT_JS)).not.toThrow();
	expect(CHAT_JS).not.toMatch(
		/innerHTML|outerHTML|insertAdjacent|document\.write|eval\(|https?:/,
	);
});
