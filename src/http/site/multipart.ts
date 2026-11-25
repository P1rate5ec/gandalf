/*
 * multipart/form-data, read from a whole body already bounded in size. Strict: anything that is
 * not exactly what a browser sends is refused. A file's name and stated type are not even kept;
 * what it is comes from its bytes (domain/images).
 */

const MAX_PARTS = 40;
const MAX_HEADER_BYTES = 2_048;
const MAX_FIELD_BYTES = 16_384;

export interface Multipart {
	readonly fields: ReadonlyMap<string, string>;
	/** Only files that hold something: a browser sends an empty one for an unused input. */
	readonly files: readonly { readonly field: string; readonly data: Buffer }[];
}

export function boundaryOf(contentType: string): string | null {
	const m =
		/^multipart\/form-data;\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))\s*$/i.exec(
			contentType,
		);
	return m?.[1] ?? m?.[2] ?? null;
}

const DISPOSITION =
	/^content-disposition:\s*form-data;\s*name="([^"\r\n]{1,64})"(;\s*filename(?:\*)?=[^\r\n]*)?\s*$/i;

export function parseMultipart(
	body: Buffer,
	boundary: string,
): Multipart | null {
	const mark = Buffer.from(`--${boundary}`);
	const next = Buffer.from(`\r\n--${boundary}`);
	const fields = new Map<string, string>();
	const files: { field: string; data: Buffer }[] = [];
	if (!body.subarray(0, mark.length).equals(mark)) return null;
	let at = mark.length;
	for (let parts = 0; parts <= MAX_PARTS; parts++) {
		const after = body.toString("latin1", at, at + 2);
		if (after === "--") return { fields, files };
		if (after !== "\r\n" || parts === MAX_PARTS) return null;
		const headStart = at + 2;
		const headEnd = body.indexOf("\r\n\r\n", headStart, "latin1");
		if (headEnd < 0 || headEnd - headStart > MAX_HEADER_BYTES) return null;
		const lines = body.toString("utf8", headStart, headEnd).split("\r\n");
		const found = lines.map((line) => DISPOSITION.exec(line)).find((m) => m);
		const name = found?.[1];
		if (name === undefined) return null;
		const start = headEnd + 4;
		const end = body.indexOf(next, start);
		if (end < 0) return null;
		const data = body.subarray(start, end);
		if (found?.[2] !== undefined) {
			if (data.length > 0) files.push({ field: name, data });
		} else {
			if (data.length > MAX_FIELD_BYTES || fields.has(name)) return null;
			fields.set(name, data.toString("utf8"));
		}
		at = end + next.length;
	}
	return null;
}
