import { inspect } from "node:util";

/**
 * DR-1 (D-031): where a planted value could hide in a thrown object. Returns the names of
 * the places that still carry it: the message and stack of every error in the cause
 * chain, every field (own, enumerable or not, nested), `util.inspect` with hidden fields,
 * JSON and String(). An empty list means the value is nowhere in the object.
 */
export function placesCarrying(thrown: unknown, planted: string): string[] {
	const places: string[] = [];
	const seen = new Set<unknown>();
	const visit = (value: unknown, path: string, depth: number): void => {
		if (depth > 8) return;
		if (typeof value === "string") {
			if (value.includes(planted)) places.push(path);
			return;
		}
		if (typeof value !== "object" || value === null) {
			if (String(value).includes(planted)) places.push(path);
			return;
		}
		if (seen.has(value)) return;
		seen.add(value);
		for (const key of Reflect.ownKeys(value)) {
			let field: unknown;
			try {
				field = (value as Record<PropertyKey, unknown>)[key];
			} catch {
				continue;
			}
			visit(field, `${path}.${String(key)}`, depth + 1);
		}
	};
	visit(thrown, "error", 0);
	let current: unknown = thrown;
	for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
		if (current.message.includes(planted)) places.push(`message[${depth}]`);
		if (current.stack?.includes(planted)) places.push(`stack[${depth}]`);
		current = current.cause;
	}
	if (inspect(thrown, { depth: 10, showHidden: true }).includes(planted))
		places.push("inspect");
	let json = "";
	try {
		json = JSON.stringify(thrown) ?? "";
	} catch {
		json = "";
	}
	if (json.includes(planted)) places.push("json");
	if (String(thrown).includes(planted)) places.push("string");
	return [...new Set(places)];
}
