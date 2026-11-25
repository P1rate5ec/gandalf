/**
 * The providers under which a form of the website is a `calls` row (2026-11-24). No model runs on
 * one, so none of them counts toward the spend caps of calls that do.
 */
export const WEB_FORM_PROVIDERS = [
	"web_form",
	"web_booking",
	"web_visit",
] as const;
export type WebFormProvider = (typeof WEB_FORM_PROVIDERS)[number];
