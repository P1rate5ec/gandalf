import { test } from "vitest";
import { checkRow, rowsFor } from "./table.js";

/** Two spoken turns: redact each, then detectCrossTurnCard. */
for (const row of rowsFor("T2")) {
	test(
		`RD-${row.id}: ${row.summary}`,
		row.slow ? { timeout: 180_000 } : {},
		() => {
			checkRow(row, "T2");
		},
	);
}
