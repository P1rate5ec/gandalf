// Hostile tool names for sweep A (SA-1 in the registry, SA-5 in the dialogue loop): values that
// are not strings, whose getters, conversions and Proxy traps record themselves in `touched` and
// throw. A fix that never runs any of them leaves `touched` empty.

/** Every getter, conversion or trap of a hostile value that ran, by name. Must stay empty. */
export const touched: string[] = [];

/** Empties `touched` before a run. */
export function resetTouched(): void {
	touched.length = 0;
}

/** Caller-like text a hostile value carries; it must reach no audit row and no history entry. */
export const CARRIED = "ana_lima_4165550123";

const CONVERSIONS: (string | symbol)[] = [
	"toString",
	"valueOf",
	"toJSON",
	"length",
	"name",
	"description",
	"constructor",
	Symbol.toPrimitive,
	Symbol.toStringTag,
];

/**
 * Each conversion becomes a getter that records itself and throws (an own property that cannot
 * be redefined, such as an array's `length`, is left as it is).
 */
export function poison<T extends object>(target: T): T {
	for (const key of CONVERSIONS) {
		if (Object.getOwnPropertyDescriptor(target, key)?.configurable === false)
			continue;
		Object.defineProperty(target, key, {
			configurable: true,
			enumerable: false,
			get() {
				touched.push(`getter ${String(key)}`);
				throw new Error(`getter ${String(key)} ran`);
			},
		});
	}
	return target;
}

/** A Proxy every one of whose traps records itself and throws (the handler is a Proxy too). */
export function trapped<T extends object>(target: T): T {
	const handler = new Proxy(
		{},
		{
			get(_handler, trap) {
				return () => {
					touched.push(`trap ${String(trap)}`);
					throw new Error(`trap ${String(trap)} ran`);
				};
			},
		},
	);
	return new Proxy(target, handler as ProxyHandler<T>);
}

export interface Hostile {
	label: string;
	make: () => unknown;
	/** `typeof` of the value: the only thing about it an audit row may name. */
	name_type: string;
}

export const HOSTILE: Hostile[] = [
	{
		label: "an object whose conversions all throw",
		make: () => poison({ note: CARRIED }),
		name_type: "object",
	},
	{
		label: "a Proxy whose every trap throws",
		make: () => trapped({ note: CARRIED }),
		name_type: "object",
	},
	{
		label: "a Proxy of a function whose every trap throws",
		make: () => trapped(() => CARRIED),
		name_type: "function",
	},
	{
		label: "a function whose conversions all throw",
		make: () => poison(() => CARRIED),
		name_type: "function",
	},
	{
		label: "an array naming a real tool, conversions poisoned",
		make: () => poison(["get_business_info"]),
		name_type: "object",
	},
	{
		label: "a String object naming a real tool",
		make: () => poison(new String("get_business_info")),
		name_type: "object",
	},
	{
		label: "a symbol carrying caller text",
		make: () => Symbol(CARRIED),
		name_type: "symbol",
	},
	{ label: "a number", make: () => 4165550123, name_type: "number" },
	{ label: "a bigint", make: () => 4165550123n, name_type: "bigint" },
	{ label: "a boolean", make: () => true, name_type: "boolean" },
	{ label: "undefined", make: () => undefined, name_type: "undefined" },
	{
		label: "null (typeof gives object)",
		make: () => null,
		name_type: "object",
	},
];

/** The cases with these labels, in this order; throws if a label is missing (guard). */
export function hostileCases(labels: readonly string[]): Hostile[] {
	return labels.map((label) => {
		const found = HOSTILE.find((c) => c.label === label);
		if (found === undefined) throw new Error(`no hostile case ${label}`);
		return found;
	});
}
