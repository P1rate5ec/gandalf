/*
 * The mark of the test drive's made-up consent (test_drive_consent.ts). It is for one visit, so
 * the record says which, in `recorded_by`: there is no column for it and real consents need none.
 */

export const FICTIONAL_WORDING = "test-drive-fictional-1";

export const recordedForVisit = (visitId: string): string =>
	`test_drive:${visitId}`;

interface Consent {
	readonly wordingVersion: string;
	readonly recordedBy: string;
}

/**
 * A real consent is about anything. A made-up one is about its visit and nothing else; one with
 * no visit on it (written before the visit was kept) is about nothing.
 */
export const isAbout = (
	consent: Consent,
	source_id: string | undefined,
): boolean =>
	consent.wordingVersion !== FICTIONAL_WORDING ||
	(source_id !== undefined &&
		consent.recordedBy === recordedForVisit(source_id));
