/**
 * The provider accepts at most 20 strict tools and 24 optional parameters in one request. The
 * two counts are read from what the registry really sends (specs()), nested objects included,
 * so a new tool or a new optional parameter that breaks the limit fails here, not on a call.
 */
import { describe, expect, test } from "vitest";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";

const MAX_STRICT_TOOLS = 20;
const MAX_OPTIONAL_PARAMETERS = 24;

/** Properties of every object in the schema that its `required` list does not name. */
function optionalParameters(node: unknown, path: string): string[] {
	if (Array.isArray(node))
		return node.flatMap((child, i) =>
			optionalParameters(child, `${path}[${i}]`),
		);
	if (node === null || typeof node !== "object") return [];
	const schema = node as Record<string, unknown>;
	const properties = (schema.properties ?? {}) as Record<string, unknown>;
	const required = new Set((schema.required ?? []) as string[]);
	const own =
		schema.type === "object"
			? Object.keys(properties)
					.filter((name) => !required.has(name))
					.map((name) => `${path}.${name}`)
			: [];
	const nested = Object.entries(schema).flatMap(([key, child]) =>
		key === "properties"
			? Object.entries(properties).flatMap(([name, property]) =>
					optionalParameters(property, `${path}.${name}`),
				)
			: optionalParameters(child, path),
	);
	return [...own, ...nested];
}

describe("the provider's strict tool limits", () => {
	test("the public registry stays within both", () => {
		const specs = createPublicToolRegistry().specs();
		const optional = specs.flatMap((spec) =>
			optionalParameters(spec.input_schema, spec.name),
		);
		// The counter really counts: these are optional today.
		expect(optional).toContain("evaluate_offer.bundle_skus");
		expect(optional).toContain("create_lead.budget_text");
		expect(specs.length).toBeLessThanOrEqual(MAX_STRICT_TOOLS);
		expect(optional.length).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMETERS);
	});

	test("record_request adds no optional parameter", () => {
		const spec = createPublicToolRegistry()
			.specs()
			.find((s) => s.name === "record_request");
		expect(spec).toBeDefined();
		expect(optionalParameters(spec?.input_schema, "record_request")).toEqual(
			[],
		);
	});
});
