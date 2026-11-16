import { describe, expect, it } from "vitest";
import {
	parseOwnerActionPayload,
	SET_LEAD_STATUS_PAIRS,
} from "../../../src/domain/approvals/payloads.js";
import {
	edge,
	OWNER_ONLY,
	type Transition,
} from "../../../src/domain/lead/machine.js";
import { leadMachine } from "../../../src/domain/lead/machines.js";
import {
	LEAD_STATUSES,
	type LeadStatus,
} from "../../../src/domain/shared/enums.js";

/**
 * Round 3, finding N6 (security review of the owner rules).
 *
 * The payload module takes its own frozen copy of the (expected_from, to) pairs that
 * set_lead_status permits when it loads, exported as SET_LEAD_STATUS_PAIRS. Changing the
 * lead machine object afterwards (adding an edge, removing edges, replacing a status's
 * list) changes nothing that parseOwnerActionPayload accepts. Every test restores the
 * lead machine object before it ends, so other tests are unaffected.
 */

const LEAD = "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7b";

/** The pairs the round-1 tests pin (payloads.test.ts). */
const ALLOWED: readonly (readonly [LeadStatus, LeadStatus])[] = [
	["quoted", "won"],
	["new", "lost"],
	["contacted", "lost"],
	["qualified", "lost"],
	["estimate_scheduled", "lost"],
	["quoted", "lost"],
	["lost", "new"],
	["lost", "quoted"],
];
const key = ([from, to]: readonly [string, string]) => `${from}>${to}`;

function acceptedPairs(): string[] {
	const out: string[] = [];
	for (const from of LEAD_STATUSES) {
		for (const to of LEAD_STATUSES) {
			const parsed = parseOwnerActionPayload("set_lead_status", {
				lead_id: LEAD,
				expected_from: from,
				to,
			});
			if (parsed.ok) out.push(`${from}>${to}`);
		}
	}
	return out.sort();
}

type Transitions = Record<string, Transition<LeadStatus>[]>;
const transitions = leadMachine.transitions as unknown as Transitions;

/** Runs a change to the lead machine object (which may refuse it), then restores it. */
function withMachineChanged(change: () => void, check: () => void): void {
	const arrays = { ...transitions };
	const contents = Object.fromEntries(
		Object.entries(transitions).map(([status, list]) => [status, [...list]]),
	);
	try {
		try {
			change();
		} catch {
			// A frozen lead machine refuses the change; then nothing changed, which is fine.
		}
		check();
	} finally {
		for (const status of Object.keys(transitions)) {
			if (!Object.hasOwn(arrays, status)) {
				try {
					delete transitions[status];
				} catch {}
			}
		}
		for (const [status, list] of Object.entries(arrays)) {
			try {
				transitions[status] = list;
			} catch {}
			try {
				list.splice(0, list.length, ...(contents[status] ?? []));
			} catch {}
		}
	}
	expect(Object.keys(transitions).sort()).toEqual(Object.keys(arrays).sort());
	for (const [status, list] of Object.entries(arrays)) {
		expect(transitions[status]).toBe(list);
		expect(list).toEqual(contents[status]);
	}
}

describe("N6: set_lead_status uses its own frozen copy of the permitted pairs", () => {
	it("exports exactly the permitted pairs", () => {
		expect(SET_LEAD_STATUS_PAIRS.map((pair) => key(pair)).sort()).toEqual(
			ALLOWED.map(key).sort(),
		);
		expect(acceptedPairs()).toEqual(ALLOWED.map(key).sort());
	});

	it("the copy is frozen, the list and every pair", () => {
		expect(Object.isFrozen(SET_LEAD_STATUS_PAIRS)).toBe(true);
		for (const pair of SET_LEAD_STATUS_PAIRS)
			expect(Object.isFrozen(pair)).toBe(true);
		const before = JSON.stringify(SET_LEAD_STATUS_PAIRS);
		const list = SET_LEAD_STATUS_PAIRS as unknown as string[][];
		expect(() => list.push(["new", "won"])).toThrow(TypeError);
		expect(() => {
			list[0] = ["new", "won"];
		}).toThrow(TypeError);
		expect(() => {
			const pair = list[0];
			if (pair) pair[1] = "new";
		}).toThrow(TypeError);
		expect(JSON.stringify(SET_LEAD_STATUS_PAIRS)).toBe(before);
		expect(acceptedPairs()).toEqual(ALLOWED.map(key).sort());
	});

	it("adding an edge to the lead machine does not widen it (the review's new to won)", () => {
		withMachineChanged(
			() => {
				transitions.new?.push(edge("won", OWNER_ONLY));
				transitions.lost?.push(edge("won", OWNER_ONLY));
				transitions.won?.push(edge("lost", OWNER_ONLY));
			},
			() => {
				expect(
					parseOwnerActionPayload("set_lead_status", {
						lead_id: LEAD,
						expected_from: "new",
						to: "won",
					}).ok,
				).toBe(false);
				expect(acceptedPairs()).toEqual(ALLOWED.map(key).sort());
			},
		);
	});

	it("removing edges from the lead machine does not narrow it", () => {
		withMachineChanged(
			() => {
				for (const list of Object.values(transitions))
					list.splice(0, list.length);
			},
			() => expect(acceptedPairs()).toEqual(ALLOWED.map(key).sort()),
		);
	});

	it("replacing a status's list in the lead machine changes nothing", () => {
		withMachineChanged(
			() => {
				transitions.new = [edge("won", OWNER_ONLY), edge("quoted", OWNER_ONLY)];
				transitions.quoted = [];
			},
			() => expect(acceptedPairs()).toEqual(ALLOWED.map(key).sort()),
		);
	});

	it("is unchanged after the machine is restored", () => {
		expect(acceptedPairs()).toEqual(ALLOWED.map(key).sort());
	});
});
