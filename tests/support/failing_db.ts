import {
	makeSwitchableDatabase,
	type SwitchableDatabase,
} from "../../src/simulator/failing_db.js";
import { createTestDatabase } from "./db.js";

export type { SwitchableDatabase };

/**
 * A fresh migrated test database behind a switch: `goDown()` makes every query
 * throw a connection error, `goUp()` restores it. The simulator uses the same wrapper.
 */
export async function createFailingTestDatabase(): Promise<
	SwitchableDatabase & { close(): Promise<void> }
> {
	const real = await createTestDatabase();
	const switchable = makeSwitchableDatabase(real.db);
	return Object.assign(switchable, { close: () => real.close() });
}
