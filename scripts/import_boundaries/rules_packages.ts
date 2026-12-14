/**
 * The package tables of the import-boundary rules: the Node built-ins that load code, the
 * packages each folder may import, and the vendor and database package patterns (split out of
 * rules.ts on 2026-11-21 to keep it under 400 lines; no change of behaviour). See rules.ts,
 * which re-exports every name here.
 */

export const CODE_LOADING_BUILTINS = new Set([
	"vm",
	"worker_threads",
	"child_process",
	"module",
	"cluster",
	"inspector",
	"repl",
	"wasi",
	// node:test's mock.module() replaces a module by name (reviewer fixture C6).
	"test",
]);
/**
 * The packages each folder under src/ may import (review BR-3). Derived on 2026-11-16 from what
 * the real tree imported (type-only imports included); a folder may import a package when the
 * row of the folder or of one of its parents names it. A new package needs a deliberate edit
 * of this table. Vendor SDKs appear only under adapters/; the database driver and ORM only
 * where they are used today. A type-only import of an @types package needs no row.
 */
export const PACKAGE_ALLOW_LIST: Readonly<Record<string, readonly string[]>> = {
	// Added 2026-11-24 (lane carrier): the carrier's socket messages are checked with zod.
	"adapters/carrier": ["zod"],
	"adapters/eval_models": ["@anthropic-ai/sdk", "zod"],
	"adapters/llm": ["@anthropic-ai/sdk"],
	"adapters/logging": ["pino"],
	"adapters/reply_judge": ["@anthropic-ai/sdk"],
	"adapters/spool": ["zod"],
	// Added 2026-11-24 with the folder (lane resale).
	"adapters/stock_describer": ["@anthropic-ai/sdk"],
	// Lane quotes (D-166): "Draft it for me", owner only.
	"adapters/estimate_drafter": ["@anthropic-ai/sdk"],
	// uqr added 2026-12-12 (the phone API): the pairing QR code, printed by pnpm phone:pair.
	cli: ["uqr", "yaml"],
	config: ["yaml", "zod"],
	db: ["@electric-sql/pglite", "drizzle-orm", "pg"],
	domain: ["libphonenumber-js", "yaml", "zod"],
	evals: ["yaml", "zod"],
	"http/admin": ["fastify", "pino", "zod"],
	"http/brain": ["fastify", "pino", "zod"],
	// Added 2026-11-24: the owner's own server (src/owner/http).
	"owner/http": ["fastify", "zod"],
	// Added 2026-12-12: the owner's phone API (src/owner/phone_api).
	"owner/phone_api": ["fastify", "zod"],
	"http/phone": ["fastify", "zod"],
	// Added 2026-11-24 (lane carrier): the carrier server.
	"http/carrier": ["fastify", "pino", "zod"],
	// Added 2026-11-24: the public website.
	"http/site": ["fastify", "pino", "zod"],
	services: ["drizzle-orm", "libphonenumber-js", "zod"],
	simulator: ["yaml", "zod"],
	tools: ["zod"],
	// Added 2026-11-21 with the folder (the voice lane): zod checks every line the brain sends.
	voice_loop: ["zod"],
};
export const DOMAIN_ALLOWED_PACKAGES = new Set(PACKAGE_ALLOW_LIST.domain);
export const VENDOR_PATTERNS: readonly RegExp[] = [
	/^@anthropic-ai\//,
	/^openai(\/|$)/,
	/^twilio(\/|$)/,
	/^telnyx(\/|$)/,
	/^livekit[^/]*(\/|$)/,
	/^@livekit\//,
	/^@deepgram\//,
	/^elevenlabs(\/|$)/,
	/^@elevenlabs\//,
	/^@cartesia\//,
	/^stripe(\/|$)/,
	/^@google\//,
	/^googleapis(\/|$)/,
];
export const DB_PACKAGE_PATTERNS: readonly RegExp[] = [
	/^pg(\/|$)/,
	/^@electric-sql\/pglite(\/|$)/,
	/^drizzle-orm[^/]*(\/|$)/,
];
