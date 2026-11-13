/** The question after a read-back the caller answers by voice. */
export function wrapReadBack(readBack: string): string {
	return `${readBack} Is that right?`;
}

/** The keypad prompt after a read-back: 1 goes ahead, 2 changes it. */
export function keypadPrompt(readBack: string): string {
	return `${readBack} To go ahead, press 1. To change it, press 2.`;
}
