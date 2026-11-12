import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { err, ok, type Result } from "../shared/result.js";
import { normalizeForMatching } from "./emergency_screen.js";

const phraseSchema = z
	.string()
	.refine((value) => normalizeForMatching(value).length > 0, {
		message: "phrase has no letters or digits",
	});

/** Layer-3 reference data: see references/emergency_lexicon.yaml. */
export const emergencyLexiconSchema = z.strictObject({
	version: z.int().optional(),
	phrases: z.array(phraseSchema).min(1),
	exclusions: z.array(phraseSchema).default([]),
});

export type EmergencyLexicon = {
	phrases: string[];
	exclusions: string[];
};

export type EmergencyLexiconError = {
	code: "invalid_yaml" | "invalid_lexicon";
	message: string;
};

export function parseEmergencyLexicon(
	yamlText: string,
): Result<EmergencyLexicon, EmergencyLexiconError> {
	let raw: unknown;
	try {
		raw = parseYaml(yamlText);
	} catch (cause) {
		const detail = cause instanceof Error ? cause.message : String(cause);
		return err({ code: "invalid_yaml", message: detail });
	}
	const parsed = emergencyLexiconSchema.safeParse(raw);
	if (!parsed.success) {
		return err({
			code: "invalid_lexicon",
			message: parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
				.join("; "),
		});
	}
	return ok({
		phrases: parsed.data.phrases,
		exclusions: parsed.data.exclusions,
	});
}
