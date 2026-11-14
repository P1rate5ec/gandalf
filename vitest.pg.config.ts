import { defineConfig } from "vitest/config";

// Real-PostgreSQL proofs. Run only through `pnpm test:pg` (src/cli/run_pg_tests.ts),
// which checks the server first. `pnpm check` never picks these files up. One worker:
// every file shares the one server. Timeouts as in vitest.config.ts.
export default defineConfig({
	test: {
		include: ["tests/postgres/**/*.pgtest.ts"],
		testTimeout: 90_000,
		hookTimeout: 90_000,
		maxWorkers: 1,
		// A committed `.only` fails the run instead of quietly skipping the rest of the file.
		allowOnly: false,
	},
});
