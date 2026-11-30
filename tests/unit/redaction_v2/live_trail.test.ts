import { test } from "vitest";
import { checkRow, type Row, rowsFor } from "./table.js";

/**
 * The live trail. One test per row. CardScreen (TR) and the provider guard (G)
 * both run when the row names them. A keypad entry is a CardScreen keypad push,
 * and for the guard the line `[keypad: caller pressed <keys>]`.
 */
const trail = new Set(rowsFor("TR").map((row) => row.id));
const guard = new Set(rowsFor("G").map((row) => row.id));
const rows = new Map<string, Row>();
for (const row of [...rowsFor("TR"), ...rowsFor("G")]) rows.set(row.id, row);

for (const row of rows.values()) {
	test(
		`RD-${row.id}: ${row.summary}`,
		row.slow ? { timeout: 180_000 } : {},
		() => {
			if (trail.has(row.id)) checkRow(row, "TR");
			if (guard.has(row.id)) checkRow(row, "G");
		},
	);
}
