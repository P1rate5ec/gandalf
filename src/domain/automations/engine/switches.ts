import { AUTOMATION_FUNCTIONS, EXTRA_ITEMS } from "../registry.js";
import type { AutomationFunction, Trigger } from "../schema.js";
import { field, isRecord, readList } from "./read.js";

/*
 * Which functions own a trigger and whether its switch is on (spec E-01 and "Triggers
 * and switches in a shared build"). Everything is read from the registry: a trigger runs
 * when the switch of any function that lists it is on, and the switch named is that of
 * the lowest-numbered such function. Only a trigger with `runs_without_switch` (the
 * emergency screen) runs with no switch, naming its safety path. Anything unreadable is
 * off.
 */

type Basis = AutomationFunction["consent"]["basis"];

/** Whose switch a trigger runs on: one of the 30, or an extra item (it has no number). */
export type TriggerOwner = Pick<
	AutomationFunction,
	"consent" | "channels" | "switch" | "triggers"
> & { readonly number: number | null };

/** One distinct trigger, with its owners sorted by number. */
export interface TriggerInfo {
	readonly id: string;
	readonly trigger: Trigger;
	readonly owners: readonly TriggerOwner[];
	/** Of the 30 only: empty for an extra item. */
	readonly owner_numbers: readonly number[];
	/** The basis the trigger is held to (consentBasisOf of its owners' bases). */
	readonly basis: Basis;
}

/** Customer bases, strictest first: a shared trigger is held to the strictest. */
const CUSTOMER_BASES: readonly Basis[] = Object.freeze([
	"marketing",
	"service_message",
	"transactional_reply",
	"inbound_call",
]);
const OWNER_BASIS: Basis = "owner_internal";
const KNOWN_BASES: ReadonlySet<string> = new Set<Basis>([
	OWNER_BASIS,
	...CUSTOMER_BASES,
]);

/**
 * The basis a trigger is held to, from its owners' consent bases: null when the list is
 * not a non-empty list of known bases, or when the owner's internal basis is mixed with
 * a customer one (ruling S7); otherwise the owner's basis or the strictest customer one.
 */
export function consentBasisOf(bases: unknown): Basis | null {
	let items: unknown[] | undefined;
	try {
		items = readList(bases);
	} catch {
		return null;
	}
	if (items === undefined || items.length === 0) return null;
	if (!items.every((b) => typeof b === "string" && KNOWN_BASES.has(b)))
		return null;
	const owner = items.filter((b) => b === OWNER_BASIS).length;
	if (owner === items.length) return OWNER_BASIS;
	if (owner > 0) return null;
	return CUSTOMER_BASES.find((basis) => items.includes(basis)) ?? null;
}

function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
		for (const item of Object.values(value)) deepFreeze(item);
		Object.freeze(value);
	}
	return value;
}

/**
 * A frozen copy of the registry taken at load: nothing that changes the registry's
 * (unfrozen) objects later can change what the engine decides.
 */
const FUNCTIONS: readonly TriggerOwner[] = deepFreeze([
	...[...structuredClone(AUTOMATION_FUNCTIONS)].sort(
		(a, b) => a.number - b.number,
	),
	/* Outside the 30: a trigger of its own, behind its own switch. */
	...structuredClone(EXTRA_ITEMS).map((item) => ({ ...item, number: null })),
]);

function buildIndex(): Readonly<Record<string, TriggerInfo>> {
	const grouped = new Map<
		string,
		{ trigger: Trigger; owners: TriggerOwner[] }
	>();
	for (const fn of FUNCTIONS)
		for (const trigger of fn.triggers) {
			const entry = grouped.get(trigger.id);
			if (entry === undefined)
				grouped.set(trigger.id, { trigger, owners: [fn] });
			else entry.owners.push(fn);
		}
	const index: Record<string, TriggerInfo> = Object.create(null);
	for (const [id, { trigger, owners }] of grouped) {
		const basis = consentBasisOf(owners.map((f) => f.consent.basis));
		/* Ruling S7: a trigger mixing the owner's basis with a customer's never loads. */
		if (basis === null)
			throw new Error(`switches: trigger ${id} has no single consent basis`);
		index[id] = Object.freeze({
			id,
			trigger,
			owners: Object.freeze(owners),
			owner_numbers: Object.freeze(
				owners.flatMap((f) => (f.number === null ? [] : [f.number])),
			),
			basis,
		});
	}
	return Object.freeze(index);
}

const INDEX = buildIndex();

/** The one trigger that sends only to the owner: function 10's emergency alert. */
const OWNER_ALERT_ID = "owner_alert";
{
	const alert = INDEX[OWNER_ALERT_ID];
	if (
		alert === undefined ||
		alert.basis !== OWNER_BASIS ||
		alert.trigger.owner_approval === "inbound_tool_tiers_apply"
	)
		throw new Error("switches: the registry has no outbound owner alert");
}

/** True only for the registry's owner alert: its id and the owner's internal basis. */
export function isOwnerAlert(triggerId: unknown): boolean {
	return (
		triggerId === OWNER_ALERT_ID &&
		triggerInfo(OWNER_ALERT_ID)?.basis === OWNER_BASIS
	);
}
const NONE: readonly number[] = Object.freeze([]);

/** The registry entry of a trigger, or undefined (own lookup only). */
export function triggerInfo(triggerId: unknown): TriggerInfo | undefined {
	return typeof triggerId === "string" && Object.hasOwn(INDEX, triggerId)
		? INDEX[triggerId]
		: undefined;
}

/** Inbound triggers keep the tier of the call's tool; the engine never sends for them. */
export function isOutbound(trigger: Trigger): boolean {
	return trigger.owner_approval !== "inbound_tool_tiers_apply";
}

/** The numbers of the functions that list the trigger, ascending; [] if unknown. */
export function owningFunctions(triggerId: unknown): readonly number[] {
	return triggerInfo(triggerId)?.owner_numbers ?? NONE;
}

/** True only when `key` is an own data property of a plain object, exactly `true`. */
export function isSwitchOn(switches: unknown, key: unknown): boolean {
	if (typeof key !== "string" || !isRecord(switches)) return false;
	try {
		return field(switches, key) === true;
	} catch {
		return false;
	}
}

export interface TriggerRun {
	runs: boolean;
	function_number: number | null;
	switch_key: string | null;
	safety_path: string | null;
}

const OFF: TriggerRun = Object.freeze({
	runs: false,
	function_number: null,
	switch_key: null,
	safety_path: null,
});

/** Whether the trigger runs under these switches, and on whose switch or which safety path. */
export function triggerRuns(triggerId: unknown, switches: unknown): TriggerRun {
	const info = triggerInfo(triggerId);
	if (info === undefined) return { ...OFF };
	const safety = info.trigger.runs_without_switch;
	if (safety !== undefined)
		return {
			runs: true,
			function_number: info.owner_numbers[0] ?? null,
			switch_key: null,
			safety_path: safety.reason,
		};
	const on = info.owners.find((fn) => isSwitchOn(switches, fn.switch.key));
	return on === undefined
		? { ...OFF }
		: {
				runs: true,
				function_number: on.number,
				switch_key: on.switch.key,
				safety_path: null,
			};
}
