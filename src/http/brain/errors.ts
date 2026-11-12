import { isDatabaseUnavailable } from "../../receptionist/dependency_error.js";

/** A failure with a stable machine-readable code. Never carries caller text, SQL or stack traces. */
export class BrainHttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly extra?: Record<string, unknown>,
	) {
		super(code);
		this.name = "BrainHttpError";
	}
}

export interface ErrorBody {
	status: number;
	body: Record<string, unknown>;
	/** Set for the cases worth a log line (5xx). */
	log_class?: string;
}

const FASTIFY_CODES: Readonly<Record<string, [number, string]>> = {
	FST_ERR_CTP_BODY_TOO_LARGE: [413, "payload_too_large"],
	FST_ERR_CTP_INVALID_MEDIA_TYPE: [415, "unsupported_media_type"],
	FST_ERR_CTP_INVALID_JSON_BODY: [400, "invalid_json"],
	FST_ERR_CTP_EMPTY_JSON_BODY: [400, "invalid_json"],
	FST_ERR_CTP_INVALID_CONTENT_LENGTH: [400, "invalid_request"],
	FST_ERR_CTP_INVALID_HANDLER: [400, "invalid_request"],
};

/** The single mapping from any thrown value to a response. Bodies hold a code (and zod paths), nothing else. */
export function describeError(error: unknown): ErrorBody {
	if (error instanceof BrainHttpError) {
		return { status: error.status, body: { code: error.code, ...error.extra } };
	}
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code === "string") {
		const known = FASTIFY_CODES[code];
		if (known !== undefined)
			return { status: known[0], body: { code: known[1] } };
	}
	if (isDatabaseUnavailable(error)) {
		return {
			status: 503,
			body: { code: "database_unavailable" },
			log_class: errorClass(error),
		};
	}
	return {
		status: 500,
		body: { code: "internal_error" },
		log_class: errorClass(error),
	};
}

function errorClass(error: unknown): string {
	return error instanceof Error ? error.constructor.name : typeof error;
}
