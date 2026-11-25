import { z } from "zod";
import { formatMoneyForSpeech } from "../../domain/pricing/index.js";
import type { ResaleDeps } from "../../services/resale/common.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
	UntrustedText,
} from "./types.js";

/*
 * Shared by the resale tools. No argument is optional and none is a union: the provider counts
 * both over all of a specialist's tools. What is not known is left out of `facts`, or "".
 */

export const deskOf = (ctx: OwnerToolContext): ResaleDeps => ({
	...ctx.deps,
	...(ctx.resale ?? {}),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const id = z.string().regex(UUID, "an id from resale_find");
export const idOrNone = z
	.string()
	.regex(new RegExp(`^$|${UUID.source}`), 'an id from resale_find, or ""');
export const textOrNone = (max: number) => z.string().max(max);
export const currency = z.string().regex(/^[A-Z]{3}$/, "a code such as CAD");
export const amount = z
	.int()
	.min(0)
	.max(2_147_483_647)
	.describe("in minor units, such as cents; only as the owner said it");
export const count = z.int().min(1).max(100_000);
export const orNull = (text: string): string | null =>
	text === "" ? null : text;

/** Facts by name, so one that is not known is left out. */
export const factList = <const N extends readonly [string, ...string[]]>(
	names: N,
) =>
	z
		.array(z.strictObject({ name: z.enum(names), value: z.string().max(2000) }))
		.max(names.length)
		.describe("only what the owner said; an amount is in minor units");

type Fact = { readonly name: string; readonly value: string };

const WHOLE = /^\d{1,10}$/;

export function factProblem(facts: readonly Fact[]): string | undefined {
	const names = facts.map((fact) => fact.name);
	if (new Set(names).size !== names.length) return "duplicate_fact";
	return facts.some(
		(fact) =>
			(fact.name.endsWith("_minor") || fact.name === "quantity") &&
			!WHOLE.test(fact.value),
	)
		? "not_a_whole_number"
		: undefined;
}

/** Undefined when not given; "" clears a text. */
export const textFact = (
	facts: readonly Fact[],
	name: string,
): string | null | undefined => {
	const found = facts.find((fact) => fact.name === name)?.value;
	return found === undefined ? undefined : orNull(found);
};
export const numberFact = (
	facts: readonly Fact[],
	name: string,
): number | undefined => {
	const found = facts.find((fact) => fact.name === name)?.value;
	return found === undefined ? undefined : Number(found);
};

export function money(minor: number, code: string): string {
	const text = formatMoneyForSpeech(minor, code);
	return text.endsWith(code) ? text : `${text} ${code}`;
}

type Outcome =
	| { ok: true; value: object }
	| { ok: false; error: { code: string; message?: string } };

/** The service's answer; its messages are code's own sentences. */
export async function answer(
	work: Promise<Outcome>,
	untrusted: (value: never) => UntrustedText[] = () => [],
	data: (value: never) => Record<string, unknown> = (value) =>
		JSON.parse(JSON.stringify(value)) as Record<string, unknown>,
): Promise<OwnerToolResult> {
	const result = await work;
	if (!result.ok) {
		const { code, message } = result.error;
		return {
			status: "refused",
			code,
			...(message === undefined ? {} : { data: { message } }),
		};
	}
	return {
		status: "ok",
		data: data(result.value as never),
		untrusted: untrusted(result.value as never),
	};
}
