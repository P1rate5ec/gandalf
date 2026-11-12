import { expect, test } from "vitest";
import { WORKSPACE_READY } from "../../src/index.js";

test("toolchain runs TypeScript tests", () => {
	expect(WORKSPACE_READY).toBe(true);
	expect(typeof Temporal).toBe("object");
});
