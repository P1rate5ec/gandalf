import { test } from "vitest";
import { checkRow, rowsFor } from "./table.js";

/**
 * Inbound texts, one message at a time, through inboundText (the body it
 * returns today). Two messages are two calls, not one joined text.
 */
for (const row of rowsFor("IN")) {
	test(
		`RD-${row.id}: ${row.summary}`,
		row.slow ? { timeout: 180_000 } : {},
		() => {
			checkRow(row, "IN");
		},
	);
}
