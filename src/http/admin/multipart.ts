/*
 * One small form with one file (multipart/form-data, RFC 7578), read whole and checked
 * strictly: anything unexpected is no form. A file's name and stated type are never used.
 */

export interface MultipartForm {
	readonly fields: Readonly<Record<string, string>>;
	readonly file: Uint8Array;
}

const MAX_PARTS = 8;
const CRLF2 = Buffer.from("\r\n\r\n");

export function readMultipart(
	contentType: string | undefined,
	body: Buffer,
): MultipartForm | undefined {
	const boundary =
		/^multipart\/form-data;\s*boundary=(?:"([^"\r\n]{1,70})"|([^\s;"]{1,70}))\s*$/i.exec(
			contentType ?? "",
		);
	const mark = boundary?.[1] ?? boundary?.[2];
	if (mark === undefined) return undefined;
	const first = Buffer.from(`--${mark}\r\n`);
	const next = Buffer.from(`\r\n--${mark}`);
	if (body.indexOf(first) !== 0) return undefined;
	const fields: Record<string, string> = Object.create(null);
	let file: Uint8Array | undefined;
	let at = first.length;
	for (let parts = 0; parts < MAX_PARTS; parts++) {
		const head = body.indexOf(CRLF2, at);
		const end = body.indexOf(next, at);
		if (head < 0 || end < 0 || head > end || head - at > 1000) return undefined;
		const disposition =
			/^content-disposition:\s*form-data;\s*name="([a-z_]{1,40})"(;\s*filename="[^"\r\n]*")?\s*$/im.exec(
				body.toString("utf8", at, head),
			);
		const name = disposition?.[1];
		if (name === undefined || Object.hasOwn(fields, name)) return undefined;
		const value = body.subarray(head + CRLF2.length, end);
		if (disposition?.[2] !== undefined) {
			if (file !== undefined) return undefined;
			file = new Uint8Array(value);
		} else {
			if (value.length > 2000) return undefined;
			fields[name] = value.toString("utf8");
		}
		const after = body.toString(
			"latin1",
			end + next.length,
			end + next.length + 2,
		);
		if (after === "--")
			return file === undefined ? undefined : { fields, file };
		if (after !== "\r\n") return undefined;
		at = end + next.length + 2;
	}
	return undefined;
}
