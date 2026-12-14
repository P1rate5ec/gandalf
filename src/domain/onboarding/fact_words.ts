/*
 * A business fact's value in plain words, as the owner's review shows it beside the exact value
 * (D-164). Pure. A value of a shape it does not know is shown as its JSON, never hidden.
 */

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function hoursWords(value: unknown): string | undefined {
	if (!Array.isArray(value)) return undefined;
	const parts: string[] = [];
	for (const entry of value) {
		if (entry === null || typeof entry !== "object") return undefined;
		const { day, open, close } = entry as Record<string, unknown>;
		if (
			typeof day !== "number" ||
			typeof open !== "string" ||
			typeof close !== "string"
		)
			return undefined;
		parts.push(`${DAY_NAMES[day] ?? "?"} ${open} to ${close}`);
	}
	const closed = DAY_NAMES.filter(
		(_, day) => !value.some((e) => (e as { day: number }).day === day),
	);
	return `${parts.join("; ")}${closed.length > 0 ? `; closed ${closed.join(", ")}` : ""}`;
}

export function factWords(path: string, value: unknown): string {
	if (value === null || value === undefined) return "Not known";
	if (path === "hours.weekly")
		return hoursWords(value) ?? JSON.stringify(value);
	if (typeof value === "string") return value;
	if (typeof value === "object" && !Array.isArray(value)) {
		const answer = (value as Record<string, unknown>).answer;
		if (typeof answer === "string") return answer;
	}
	if (Array.isArray(value) && value.every((v) => typeof v === "string"))
		return value.join(", ");
	return JSON.stringify(value);
}
