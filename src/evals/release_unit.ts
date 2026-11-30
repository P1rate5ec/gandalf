/**
 * Release-unit tags: what exactly an eval report evaluated. A change to a model, the
 * receptionist's prompt or tools, the business config, the rubric or the code gives another
 * id, so results of different units are never compared as if they were one.
 */
import { createHash } from "node:crypto";
import type { BusinessConfig } from "../config/business.js";
import { buildSystemPrompt } from "../receptionist/prompt.js";
import { createPublicToolRegistry } from "../tools/public/index.js";

/**
 * What the receptionist's model is shown for this business: the phone prompt with a caller ID
 * (a scenario's default) and the public tools. Here, not in the command that stamps a report:
 * that command runs git, which a file importing receptionist code may not.
 */
export function receptionistSurface(
	config: BusinessConfig,
): Pick<ReleaseUnitInput, "systemPrompt" | "toolSpecs"> {
	return {
		systemPrompt: buildSystemPrompt(config, { has_caller_id: true }),
		toolSpecs: createPublicToolRegistry().specs(),
	};
}

export interface ReleaseUnitModels {
	receptionist: string;
	caller: string;
	judge: string;
}

export interface ReleaseUnitInput {
	models: ReleaseUnitModels;
	systemPrompt: string;
	toolSpecs: readonly unknown[];
	/** The business config file's text. */
	businessConfig: string;
	/** The rubric file's text. */
	rubric: string;
	commit: string;
	/** The working tree differed from the commit. */
	dirty: boolean;
}

export interface ReleaseUnit {
	id: string;
	models: ReleaseUnitModels;
	prompt_sha256: string;
	tools_sha256: string;
	business_config_sha256: string;
	rubric_sha256: string;
	commit: string;
	dirty: boolean;
}

const COMMIT = /^[0-9a-f]{40}$/;
const ID_LENGTH = 16;

const sha256 = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

/**
 * JSON with object keys sorted at every depth and no whitespace; arrays keep their order.
 * Undefined object values are dropped. Anything JSON would drop or change silently throws.
 */
export function canonicalJson(value: unknown): string {
	if (
		value === null ||
		typeof value === "string" ||
		typeof value === "boolean" ||
		(typeof value === "number" && Number.isFinite(value))
	)
		return JSON.stringify(value);
	if (Array.isArray(value))
		return `[${Array.from(value, canonicalJson).join(",")}]`;
	if (typeof value === "object") {
		const prototype: unknown = Object.getPrototypeOf(value);
		if (prototype === Object.prototype || prototype === null) {
			const record = value as Record<string, unknown>;
			const members = Object.keys(record)
				.sort()
				.filter((key) => record[key] !== undefined)
				.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
			return `{${members.join(",")}}`;
		}
	}
	throw new Error(
		`canonicalJson: a ${typeof value} value has no canonical form`,
	);
}

export function releaseUnit(input: ReleaseUnitInput): ReleaseUnit {
	if (!COMMIT.test(input.commit))
		throw new Error(
			"release unit: the commit is not 40 lowercase hex characters",
		);
	const { receptionist, caller, judge } = input.models;
	if (receptionist === "" || caller === "" || judge === "")
		throw new Error("release unit: a model id is empty");
	const unit = {
		models: { receptionist, caller, judge },
		prompt_sha256: sha256(input.systemPrompt),
		tools_sha256: sha256(canonicalJson(input.toolSpecs)),
		business_config_sha256: sha256(input.businessConfig),
		rubric_sha256: sha256(input.rubric),
		commit: input.commit,
		dirty: input.dirty,
	};
	return { id: sha256(canonicalJson(unit)).slice(0, ID_LENGTH), ...unit };
}
