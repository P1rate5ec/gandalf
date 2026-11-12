import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadFixture } from "../../src/simulator/fixture_schema.js";
import { runFixture } from "../../src/simulator/runner.js";

const DIR = fileURLToPath(new URL("./fixtures/", import.meta.url));
const files = readdirSync(DIR)
	.filter((f) => f.endsWith(".yaml"))
	.sort();

describe("conversation fixtures", () => {
	it("discovers at least one fixture", () => {
		expect(files.length).toBeGreaterThan(0);
	});

	for (const file of files) {
		it(file.replace(/\.yaml$/, ""), async () => {
			const fixture = loadFixture(`${DIR}${file}`);
			expect(`${DIR}${file}`.endsWith(`${fixture.name}.yaml`)).toBe(true);
			const run = await runFixture(fixture);
			expect(run.failures).toEqual([]);
		});
	}
});
