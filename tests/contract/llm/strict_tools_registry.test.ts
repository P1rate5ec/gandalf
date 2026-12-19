/**
 * ME-6: every tool of the real public registry is sent to a supported model as a strict tool
 * with a closed schema the provider's strict mode supports (shared/tool-use-concepts.md, JSON
 * Schema Limitations). Server-side validation is unchanged: the registry's own zod schemas still
 * refuse what they refused before (the constraints moved out of the sent schema are enforced
 * there, as the SDK's own transform assumes).
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AnthropicLlmClient } from "../../../src/adapters/llm/anthropic.js";
import {
	createPublicToolRegistry,
	PUBLIC_TOOL_DEFINITIONS,
} from "../../../src/tools/public/index.js";
import {
	FakeProvider,
	messageEnd,
	messageStart,
	sseReply,
} from "./fake_provider.js";

const SUPPORTED_KEYS = new Set([
	"type",
	"properties",
	"required",
	"additionalProperties",
	"enum",
	"const",
	"anyOf",
	"allOf",
	"$ref",
	"$defs",
	"items",
	"description",
	"title",
	"format",
	"minItems",
]);
const SUPPORTED_FORMATS = new Set([
	"date-time",
	"time",
	"date",
	"duration",
	"email",
	"hostname",
	"uri",
	"ipv4",
	"ipv6",
	"uuid",
]);

let provider: FakeProvider;
beforeEach(async () => {
	provider = new FakeProvider();
	await provider.start();
});
afterEach(async () => {
	await provider.stop();
});

/** Every problem with a schema node under strict mode, as paths. */
function problems(node: unknown, path: string, out: string[]): string[] {
	if (node === null || typeof node !== "object" || Array.isArray(node)) {
		out.push(`${path}: not a schema object`);
		return out;
	}
	const schema = node as Record<string, unknown>;
	for (const key of Object.keys(schema))
		if (!SUPPORTED_KEYS.has(key))
			out.push(`${path}: unsupported keyword ${key}`);
	if (
		schema.format !== undefined &&
		!SUPPORTED_FORMATS.has(String(schema.format))
	)
		out.push(`${path}: unsupported format ${String(schema.format)}`);
	if (
		schema.minItems !== undefined &&
		schema.minItems !== 0 &&
		schema.minItems !== 1
	)
		out.push(`${path}: minItems ${String(schema.minItems)}`);
	if (schema.type === "object") {
		if (schema.additionalProperties !== false)
			out.push(`${path}: object not closed`);
		const properties = (schema.properties ?? {}) as Record<string, unknown>;
		for (const [name, child] of Object.entries(properties))
			problems(child, `${path}.${name}`, out);
		for (const name of (schema.required ?? []) as string[])
			if (!Object.hasOwn(properties, name))
				out.push(`${path}: required ${name} is not a property`);
	}
	if (schema.items !== undefined) problems(schema.items, `${path}[]`, out);
	for (const key of ["anyOf", "allOf"] as const)
		if (Array.isArray(schema[key]))
			(schema[key] as unknown[]).forEach((v, i) => {
				problems(v, `${path}.${key}[${i}]`, out);
			});
	return out;
}

describe("ME-6 the real public registry, as sent", () => {
	test.each(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])(
		"%s: every public tool is strict, closed, and uses only supported keywords",
		async (model) => {
			provider.on(sseReply([messageStart(), ...messageEnd("end_turn")]));
			const registry = createPublicToolRegistry();
			const specs = registry.specs();
			const before = structuredClone(specs);
			const client = new AnthropicLlmClient({
				apiKey: "sk-test-registry", // gitleaks:allow (fake key)
				model,
				timeoutMs: 5000,
				baseURL: provider.baseURL,
				logger: { warn: () => undefined },
			});
			for await (const _ of client.stream(
				{
					system: "s",
					messages: [{ role: "user", text: "Hi" }],
					tools: specs,
					max_output_tokens: 400,
				},
				new AbortController().signal,
			)) {
				// drain
			}
			const sent = provider.seen[0]?.body.tools as Record<string, unknown>[];
			expect(sent.map((t) => t.name)).toEqual(registry.names());
			expect(sent.length).toBe(19);
			const all: string[] = [];
			for (const tool of sent) {
				expect(tool.strict, String(tool.name)).toBe(true);
				expect(Object.hasOwn(tool, "eager_input_streaming")).toBe(false);
				problems(tool.input_schema, String(tool.name), all);
			}
			expect(all).toEqual([]);
			// The registry's own specs are untouched: server-side validation is unchanged.
			expect(specs).toEqual(before);
			expect(registry.specs()).toEqual(before);
		},
	);

	test("server-side validation still refuses what the sent schema only describes (pattern, maxLength)", () => {
		const byName = new Map(PUBLIC_TOOL_DEFINITIONS.map((d) => [d.name, d]));
		const info = byName.get("get_business_info");
		const details = byName.get("save_caller_details");
		expect(info?.args.safeParse({ topic: "hours" }).success).toBe(true);
		expect(info?.args.safeParse({ topic: "Not A Topic!" }).success).toBe(false);
		expect(
			details?.args.safeParse({ full_name: "x".repeat(201) }).success,
		).toBe(false);
		expect(
			details?.args.safeParse({ full_name: "Sam", extra: 1 }).success,
		).toBe(false);
	});
});
