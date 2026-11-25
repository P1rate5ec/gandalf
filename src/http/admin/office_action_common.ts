import { z } from "zod";
import type { ServiceDeps } from "../../services/deps.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import type { LineInput } from "../../services/office/lines.js";

/*
 * The owner's office actions, by name: which fields a form sends, which service answers and
 * which page comes next. A form on these pages is the owner's own word (they signed in). The
 * services validate again and decide; nothing is decided here.
 */

export interface OfficeAction {
	run(
		services: ServiceDeps,
		fields: unknown,
	): Promise<OwnerResult<unknown>> | undefined;
	/** Where to go next: fixed, or made from an id the service gave or the form sent. */
	back(fields: Readonly<Record<string, unknown>>, value: unknown): string;
}

/** undefined: the form's fields are not the action's fields. */
export function officeAction<S extends z.ZodType>(
	schema: S,
	run: (
		services: ServiceDeps,
		input: z.output<S>,
	) => Promise<OwnerResult<unknown>>,
	back: string | OfficeAction["back"],
): OfficeAction {
	return {
		run(services, fields) {
			const parsed = schema.safeParse(fields ?? {});
			return parsed.success ? run(services, parsed.data) : undefined;
		},
		back: typeof back === "string" ? () => back : back,
	};
}

export const text = z.string().trim().min(1).max(600);
export const open = z.string().trim().max(600);
/** A record's page, when the form sent its id. */
export const recordPage =
	(folder: string, field: string): OfficeAction["back"] =>
	(fields) => {
		const id = fields[field];
		return typeof id === "string" && /^[0-9a-f-]{36}$/.test(id)
			? `/${folder}/${id}`
			: `/${folder}`;
	};

/** The whole number a form sends back: what the owner was shown. */
export const shown = z
	.string()
	.regex(/^\d{1,10}$/)
	.transform(Number);

export const newRecord =
	(folder: string, field: string): OfficeAction["back"] =>
	(_fields, value) =>
		recordPage(folder, field)(value as Record<string, unknown>, value);

/** "CODE | quantity | markup" or "what | quantity | unit | price | tax | markup", one a line. */
export const linesText = z
	.string()
	.max(20_000)
	.transform((value, ctx): LineInput[] => {
		const rows = value
			.split(/\r?\n/)
			.map((row) => row.trim())
			.filter((row) => row !== "");
		if (rows.length === 0 || rows.length > 60) {
			ctx.addIssue({ code: "custom", message: "no lines" });
			return z.NEVER;
		}
		return rows.map((row) => {
			const f = row.split("|").map((part) => part.trim());
			const own = f.length > 3;
			return {
				item_code: own ? "" : (f[0] ?? ""),
				description: own ? (f[0] ?? "") : "",
				quantity: f[1] ?? "",
				unit: own ? (f[2] ?? "") : "",
				amount: own ? (f[3] ?? "") : "",
				tax_class: own && f[4] === "exempt" ? "exempt" : "standard",
				markup_percent: (own ? f[5] : f[2]) ?? "",
				owner_words: "",
			};
		});
	});
