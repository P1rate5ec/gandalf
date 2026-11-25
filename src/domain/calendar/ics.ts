/*
 * An iCalendar file (RFC 5545), built from values and nothing else. Every text value is escaped,
 * control characters are dropped, lines are folded at 75 octets and times are UTC.
 */

export interface CalendarEvent {
	readonly uid: string;
	readonly starts_at: Date;
	readonly ends_at: Date;
	readonly changed_at: Date;
	readonly summary: string;
	readonly description?: string | undefined;
	readonly location?: string | undefined;
}

const CRLF = "\r\n";
const MAX_OCTETS = 75;

/** "20300108T150000Z" */
function utcTime(at: Date): string {
	return `${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

function escaped(value: string): string {
	return (
		value
			.replace(/\r\n?/g, "\n")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed
			.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
			.replace(/[\\;,]/g, (c) => `\\${c}`)
			.replaceAll("\n", "\\n")
	);
}

/** Continuation lines begin with one space, which counts towards their 75 octets. */
export function foldLine(line: string): string {
	const parts: string[] = [];
	let part = "";
	let octets = 0;
	for (const char of line) {
		const size = Buffer.byteLength(char);
		if (octets + size > MAX_OCTETS) {
			parts.push(part);
			part = " ";
			octets = 1;
		}
		part += char;
		octets += size;
	}
	parts.push(part);
	return parts.join(CRLF);
}

function eventLines(event: CalendarEvent): string[] {
	const optional = (name: string, value: string | undefined) =>
		value === undefined || value === "" ? [] : [`${name}:${escaped(value)}`];
	return [
		"BEGIN:VEVENT",
		`UID:${escaped(event.uid)}`,
		`DTSTAMP:${utcTime(event.changed_at)}`,
		`DTSTART:${utcTime(event.starts_at)}`,
		`DTEND:${utcTime(event.ends_at)}`,
		`SUMMARY:${escaped(event.summary)}`,
		...optional("DESCRIPTION", event.description),
		...optional("LOCATION", event.location),
		"END:VEVENT",
	];
}

/** A calendar must hold one component at least; with no visit it is the zone its times are in. */
const UTC_ZONE = [
	"BEGIN:VTIMEZONE",
	"TZID:UTC",
	"BEGIN:STANDARD",
	"DTSTART:19700101T000000",
	"TZOFFSETFROM:+0000",
	"TZOFFSETTO:+0000",
	"END:STANDARD",
	"END:VTIMEZONE",
];

export function calendarText(calendar: {
	readonly name: string | undefined;
	readonly events: readonly CalendarEvent[];
}): string {
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Nick AI OS//Visits//EN",
		"CALSCALE:GREGORIAN",
		"METHOD:PUBLISH",
		...(calendar.name === undefined
			? []
			: [`X-WR-CALNAME:${escaped(calendar.name)}`]),
		"REFRESH-INTERVAL;VALUE=DURATION:PT1H",
		"X-PUBLISHED-TTL:PT1H",
		...(calendar.events.length === 0
			? UTC_ZONE
			: calendar.events.flatMap(eventLines)),
		"END:VCALENDAR",
	];
	return lines.map((line) => foldLine(line) + CRLF).join("");
}
