import { type Logger, pino } from "pino";

export const REDACT_CENSOR = "[redacted]";

const SECRET_NAMES = [
	"authorization",
	"cookie",
	"api_key",
	"apiKey",
	"x-api-key",
	"token",
	"access_token",
	"refresh_token",
	"password",
	"secret",
];

// Top level, one level deep, and the common `headers` bag.
const REDACT_PATHS = [
	...SECRET_NAMES.map((n) => (n.includes("-") ? `["${n}"]` : n)),
	...SECRET_NAMES.map((n) => `*.${n.includes("-") ? `["${n}"]` : n}`),
	...SECRET_NAMES.map((n) => `headers.${n.includes("-") ? `["${n}"]` : n}`),
	...SECRET_NAMES.map((n) => `req.headers.${n.includes("-") ? `["${n}"]` : n}`),
];

export interface LoggerOptions {
	level: string;
}

/**
 * Structured JSON logger. Convention for fields: call_id and event. Secrets are
 * censored by key name; never log prompts or card data (domain/safety redacts those).
 */
export function createLogger(
	options: LoggerOptions,
	destination?: NodeJS.WritableStream,
): Logger {
	return pino(
		{
			level: options.level,
			base: null,
			timestamp: () => `,"time":"${new Date().toISOString()}"`,
			formatters: { level: (label) => ({ level: label }) },
			redact: { paths: REDACT_PATHS, censor: REDACT_CENSOR },
		},
		destination ?? process.stdout,
	);
}
