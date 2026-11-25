/**
 * The only way dynamic text reaches the website's HTML: `html` escapes every interpolation that
 * is not SafeHtml. The inspection UI has its own copy (src/http/admin/html.ts), which public code
 * may not import.
 */
export class SafeHtml {
	constructor(readonly value: string) {}
	toString(): string {
		return this.value;
	}
}

const ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/** Marks a constant fragment written in this folder as already safe. */
export function raw(fragment: string): SafeHtml {
	return new SafeHtml(fragment);
}

function render(value: unknown): string {
	if (value instanceof SafeHtml) return value.value;
	if (Array.isArray(value)) return value.map(render).join("");
	if (value === null || value === undefined || value === false) return "";
	return escapeHtml(String(value));
}

export function html(
	strings: TemplateStringsArray,
	...values: unknown[]
): SafeHtml {
	let out = strings[0] ?? "";
	for (let i = 0; i < values.length; i++)
		out += render(values[i]) + (strings[i + 1] ?? "");
	return new SafeHtml(out);
}
