// Every gated owner tool is read out in words a person can decide on.
import { describe, expect, test } from "vitest";
import { speakRequest } from "../../../src/domain/owner_agent/spoken.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";

type Schema = {
	type?: string;
	const?: unknown;
	enum?: unknown[];
	anyOf?: Schema[];
	properties?: Record<string, Schema>;
	items?: Schema;
	pattern?: string;
	minimum?: number;
	exclusiveMinimum?: number;
	maximum?: number;
	minItems?: number;
	minLength?: number;
	maxLength?: number;
};
const ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const TEXTS = [
	ID,
	"a".repeat(64),
	"2030-01-08T15:00:00Z",
	"2030-01-08",
	"09:30",
	"CAD",
	"12.50",
	"office-helper",
	"cedar_deck",
	"github.com",
	"Cedar deck",
	"",
];
/** Named where a field's shape is checked past its schema. */
const NAMED: Record<string, unknown> = {
	rules_json: '{"max_discount_bps":500,"floor_cents":54805}',
	value_json: '{"open":"08:00","close":"17:00"}',
	url: "https://example.com/doors",
	body: "Hello Dana.",
	hold_until: "2030-01-08T15:00:00Z",
	sold_at: "2030-01-08T15:00:00Z",
	function_name: "Missed call text-back",
	path: "topics.financing",
	total_minor: 54805,
	unit_price_minor: 54805,
};

function variants(key: string, schema: Schema): unknown[] {
	if (key in NAMED) return [NAMED[key]];
	if (schema.const !== undefined) return [schema.const];
	if (schema.enum !== undefined) return schema.enum;
	if (schema.anyOf !== undefined)
		return schema.anyOf.flatMap((one) => variants(key, one));
	switch (schema.type) {
		case "null":
			return [null];
		case "boolean":
			return [true, false];
		case "integer":
		case "number": {
			const low = schema.minimum ?? (schema.exclusiveMinimum ?? 0) + 1;
			const wanted = key.endsWith("_minor") ? 54805 : Math.max(low, 1);
			return [Math.min(wanted, schema.maximum ?? wanted)];
		}
		case "array": {
			const items = variants(key, schema.items ?? {});
			return [items.slice(0, Math.max(schema.minItems ?? 1, 1))];
		}
		case "object":
			return samples(schema);
		default: {
			const fits = TEXTS.filter(
				(text) =>
					(schema.pattern === undefined ||
						new RegExp(schema.pattern).test(text)) &&
					text.length >= (schema.minLength ?? 0) &&
					text.length <= (schema.maxLength ?? 1e6),
			);
			return schema.pattern === undefined
				? ["Cedar deck".slice(0, schema.maxLength ?? 99)]
				: fits.slice(0, 1);
		}
	}
}

/** A first sample, and one more for each other value of each field. */
function samples(schema: Schema): Record<string, unknown>[] {
	const fields = Object.entries(schema.properties ?? {}).map(
		([key, one]) => [key, variants(key, one)] as const,
	);
	const first = Object.fromEntries(
		fields.map(([key, values]) => [key, values[0]]),
	);
	return [
		first,
		...fields.flatMap(([key, values]) =>
			values.slice(1).map((value) => ({ ...first, [key]: value })),
		),
	];
}

const FREE = ["ask_owner", "propose_fact"];
const registry = createOwnerRegistry();
const names = registry.names();
const gated = registry.specs(names).flatMap((spec) =>
	samples(spec.input_schema as Schema).flatMap((args) => {
		const prepared = registry.prepare(names, spec.name, args);
		return prepared.ok && prepared.call.gate === "approve"
			? [{ call: prepared.call, args }]
			: [];
	}),
);

describe("every gated tool is spoken in words", () => {
	test("the registry has them, and each is reached", () => {
		const unreached = registry
			.specs(names)
			.filter(
				(spec) =>
					!samples(spec.input_schema as Schema).some(
						(args) => registry.prepare(names, spec.name, args).ok,
					),
			)
			.map((spec) => spec.name);
		// Neither is gated: a question, and a proposal nobody acts on yet.
		expect(unreached.filter((name) => !FREE.includes(name))).toEqual([]);
		const reached = new Set(gated.map(({ call }) => call.name));
		expect(reached.size).toBeGreaterThan(55);
		for (const name of [
			"estimate_send",
			"change_order_send",
			"invoice_issue",
			"purchase_request_send",
			"request_step",
			"sale_record",
			"release_message",
			"book_appointment",
			"switch_function",
			"use_negotiation_policy",
			"computer_act",
		])
			expect(reached).toContain(name);
	});
	test.each(gated.map((one) => [one.call.name, JSON.stringify(one.args), one]))(
		"%s %s",
		(_name, _args, { call }) => {
			for (const records of [
				new Map<string, { words: string }>(),
				new Map([[ID, { words: "the record of Dana Fischer" }]]),
			]) {
				const said = speakRequest(
					"office",
					{ action: call.name, ...call },
					{ timezone: "America/Toronto", currency: "CAD", records },
				);
				expect(said).not.toMatch(
					/[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{40}|[{}[\]]|":|\bminor\b|54805|\d{4}-\d{2}-\d{2}|[a-z]_[a-z]/,
				);
				if (call.payload_text.includes(ID))
					expect(said).toContain(
						records.size === 0 ? "on your page" : "Dana Fischer",
					);
				if (call.payload_text.includes("54805"))
					expect(said).toMatch(/548\.05 Canadian dollars/);
				expect(said.length).toBeLessThan(1500);
			}
		},
	);
});
