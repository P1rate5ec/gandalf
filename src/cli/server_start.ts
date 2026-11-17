/** Anything a server's start-up opens: the HTTP app, the database handle. */
export interface Closable {
	close(): Promise<unknown>;
}

/**
 * DR2-1 (D-031, fix round 2): when a server's start-up fails after its database was opened
 * (the app cannot be built, `listen` throws), close what was opened, in the order given
 * (the app before its database), so nothing keeps the failed process alive. A close that
 * fails is ignored: the start-up error is the one reported. `undefined` (never opened) is
 * skipped.
 */
export async function closeAfterFailedStart(
	...opened: (Closable | undefined)[]
): Promise<void> {
	for (const item of opened) {
		if (item === undefined) continue;
		try {
			await item.close();
		} catch {
			// The start-up error is the one that matters.
		}
	}
}
