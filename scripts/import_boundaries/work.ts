/**
 * A deterministic count of the check's work (review RB-11), read by tests only: the files read,
 * the imports resolved, and the steps of every walk over the graph (a node taken from a queue, an
 * import outcome followed, a link of a chain built). A test compares the counts for two project
 * sizes to show the work grows linearly with the number of files, which a wall-clock bound
 * cannot show reliably on a busy machine. Each count costs one addition; the check resets them
 * when it starts.
 */
export interface Work {
	reads: number;
	resolutions: number;
	steps: number;
}

const work: Work = { reads: 0, resolutions: 0, steps: 0 };

export function resetWork(): void {
	work.reads = 0;
	work.resolutions = 0;
	work.steps = 0;
}

export function countWork(kind: keyof Work, n = 1): void {
	work[kind] += n;
}

/** The counts of the last check run in this process. */
export function workDone(): Readonly<Work> {
	return { ...work };
}
