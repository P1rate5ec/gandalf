import { defineConfig } from "vitest/config";

// Every integration and e2e test boots its own in-process Postgres (PGlite). On a busy
// machine that start-up is slow, so timeouts are generous and workers are capped to keep
// the suite from starving itself. Measured 2026-11-12: about 2 minutes under load 15+.
export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		testTimeout: 90_000,
		hookTimeout: 90_000,
		maxWorkers: 6,
		// A committed `.only` fails the run instead of quietly skipping the rest of the file.
		allowOnly: false,
	},
});
