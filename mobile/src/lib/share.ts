// Structural sharing for answers read again (D-172). A poll or a pull to refresh reads a whole list
// again; when most of it is the same, the parts that did not change keep their old objects, so a
// memoised row sees the same item and does not render again, and an answer that did not change at all
// is the old value itself (React then skips the update). Plain JSON-like data only: arrays, plain
// objects and primitives. Anything else is taken from the new answer.

function isPlain(v: unknown): v is Record<string, unknown> {
	if (v === null || typeof v !== "object") return false;
	const proto = Object.getPrototypeOf(v);
	return proto === Object.prototype || proto === null;
}

/** A list item's own id, when it has one: rows keep their objects when the list moves around them. */
function idOf(v: unknown): string | null {
	if (!isPlain(v)) return null;
	// Keyed by field and type, so `1` and `"1"`, or an id and a contact_id of the same value, never match.
	const [field, id] = v.id !== undefined ? ["id", v.id] : ["contact_id", v.contact_id];
	return typeof id === "string" || typeof id === "number" ? `${field}:${typeof id}:${id}` : null;
}

/** `next`, reusing every part of `prev` that is deeply equal to the part at the same place. */
export function shareEqual<T>(prev: unknown, next: T): T {
	if (Object.is(prev, next)) return next;
	if (Array.isArray(prev) && Array.isArray(next)) {
		let same = prev.length === next.length;
		// Items with ids are matched by id (a new call at the top moves every other row down one).
		const byId = new Map<string, unknown>();
		for (const p of prev) {
			const id = idOf(p);
			if (id !== null) byId.set(id, p);
		}
		const out = next.map((v, i) => {
			const id = idOf(v);
			const old = id !== null && byId.has(id) ? byId.get(id) : prev[i];
			const s = shareEqual(old, v);
			if (s !== prev[i]) same = false;
			return s;
		});
		return (same ? prev : out) as T;
	}
	if (isPlain(prev) && isPlain(next)) {
		const prevKeys = Object.keys(prev);
		const nextKeys = Object.keys(next);
		let same = prevKeys.length === nextKeys.length;
		const out: Record<string, unknown> = {};
		for (const k of nextKeys) {
			const s = shareEqual(prev[k], next[k]);
			if (!Object.hasOwn(prev, k) || s !== prev[k]) same = false;
			out[k] = s;
		}
		return (same ? prev : out) as T;
	}
	return next;
}
