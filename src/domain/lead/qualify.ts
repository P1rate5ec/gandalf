import { z } from "zod";
import { err, ok, type Result } from "../shared/result.js";

const MAX_JOB_TYPE_LENGTH = 120;
const MAX_FIELD_LENGTH = 300;
const MAX_DETAILS_LENGTH = 2000;

/** Trims; a blank optional string is treated as not provided. */
const optionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.transform((value) => (value.length === 0 ? undefined : value))
		.optional();

const inquirySchema = z.object({
	job_type: z.string().trim().min(1).max(MAX_JOB_TYPE_LENGTH),
	location_text: optionalText(MAX_FIELD_LENGTH),
	timing_text: optionalText(MAX_FIELD_LENGTH),
	budget_text: optionalText(MAX_FIELD_LENGTH),
	details: optionalText(MAX_DETAILS_LENGTH),
});

export interface QualifiedConstructionLead {
	job_type: string;
	location_text?: string;
	timing_text?: string;
	budget_text?: string;
	details?: string;
}

export type MissingLeadField = "location" | "timing";

export interface QualifiedLeadResult {
	record: QualifiedConstructionLead;
	/** Recommended but absent; the dialogue should ask. Budget is never listed: it is volunteered only. */
	missing: MissingLeadField[];
}

export interface InquiryError {
	code: "invalid_inquiry";
	message: string;
	issues: string[];
}

/** Validates a construction inquiry payload. Never invents values; unknown keys are dropped. */
export function qualifyConstructionLead(
	input: unknown,
): Result<QualifiedLeadResult, InquiryError> {
	const parsed = inquirySchema.safeParse(input);
	if (!parsed.success) {
		const issues = parsed.error.issues.map(
			(issue) => `${issue.path.join(".") || "(input)"}: ${issue.message}`,
		);
		return err({
			code: "invalid_inquiry",
			message: "The inquiry details are not valid.",
			issues,
		});
	}
	const data = parsed.data;
	const record: QualifiedConstructionLead = { job_type: data.job_type };
	if (data.location_text !== undefined)
		record.location_text = data.location_text;
	if (data.timing_text !== undefined) record.timing_text = data.timing_text;
	if (data.budget_text !== undefined) record.budget_text = data.budget_text;
	if (data.details !== undefined) record.details = data.details;
	const missing: MissingLeadField[] = [];
	if (record.location_text === undefined) missing.push("location");
	if (record.timing_text === undefined) missing.push("timing");
	return ok({ record, missing });
}
