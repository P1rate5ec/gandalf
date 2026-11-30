import { test } from "vitest";
import { checkRow, rowsFor } from "./table.js";

/** One text: redactCardNumbers. One test per row that names T1. */
for (const row of rowsFor("T1")) {
	test(
		`RD-${row.id}: ${row.summary}`,
		row.slow ? { timeout: 180_000 } : {},
		() => {
			checkRow(row, "T1");
		},
	);
}
