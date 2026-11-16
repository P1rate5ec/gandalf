import { describe, expect, it } from "vitest";
import {
	type ApprovalActor,
	type ApprovalAnswer,
	answerApproval,
	isValidApprovalExpiry,
} from "../../../src/domain/approvals/states.js";
import {
	APPROVAL_STATES,
	type ApprovalKind,
	type ApprovalState,
} from "../../../src/domain/approvals/vocabularies.js";

/**
 * Round 3, findings N4 and N5 (security review of the owner rules).
 *
 * N4: an approval created in the future would never expire. answerApproval refuses an
 * approve with `invalid_expiry` when created_at is later than now by more than five
 * minutes (clock skew); exactly five minutes is accepted. isValidApprovalExpiry stays a
 * pure comparison of the kind, the creation time and the expiry.
 * N5: the expiry checks apply only to `approve`. A permitted `decline` or `supersede` of
 * an open approval succeeds whatever its expiry fields hold (kind, created_at,
 * expires_at, an invalid clock, a passed expiry): declining is always safe. The order for
 * `approve` stays already_answered, invalid_expiry, not_permitted, expired; for decline
 * and supersede it is already_answered, then not_permitted, then success.
 */

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SKEW = 5 * MINUTE;
const MAX_DATE = 8.64e15;
const NOW = new Date("2026-11-16T12:00:00.000Z");
const CREATED = new Date(NOW.getTime() - HOUR);
const EXPIRES = new Date(CREATED.getTime() + 72 * HOUR);

/** A Date whose own getTime claims the epoch (so a future time looks past). */
class EpochDate extends Date {
	override getTime(): number {
		return 0;
	}
	override valueOf(): number {
		return 0;
	}
}

const createdIn = (ms: number) => new Date(NOW.getTime() + ms);
const expiryFor = (created: Date) => new Date(created.getTime() + 72 * HOUR);

function answer(over: Partial<Parameters<typeof answerApproval>[0]>) {
	return answerApproval({
		state: "open",
		kind: "owner_action",
		created_at: CREATED,
		expires_at: EXPIRES,
		answer: "approve",
		actor: "owner_console",
		now: NOW,
		...over,
	});
}
function codeOf(
	outcome: ReturnType<typeof answerApproval>,
): string | undefined {
	return outcome.ok ? undefined : outcome.error.code;
}

const APPROVED = { ok: true, value: { to: "approved", result: "approved" } };
const DECLINED = { ok: true, value: { to: "declined", result: "declined" } };
const SUPERSEDED = {
	ok: true,
	value: { to: "declined", result: "superseded" },
};

describe("N4: a creation time in the future", () => {
	it("refuses the review's case: created in 2999 with a matching expiry", () => {
		const created = new Date("2999-01-01T00:00:00.000Z");
		expect(
			codeOf(answer({ created_at: created, expires_at: expiryFor(created) })),
		).toBe("invalid_expiry");
	});

	it("accepts up to five minutes of clock skew, and not one millisecond more", () => {
		for (const [ms, expected] of [
			[0, undefined],
			[SKEW - 1, undefined],
			[SKEW, undefined],
			[SKEW + 1, "invalid_expiry"],
			[HOUR, "invalid_expiry"],
		] as const) {
			const created = createdIn(ms);
			const outcome = answer({
				created_at: created,
				expires_at: expiryFor(created),
			});
			expect(codeOf(outcome), `created ${ms} ms after now`).toBe(expected);
			if (expected === undefined) expect(outcome).toEqual(APPROVED);
		}
	});

	it("accepts a creation time in the past", () => {
		const created = createdIn(-71 * HOUR);
		expect(
			answer({ created_at: created, expires_at: expiryFor(created) }),
		).toEqual(APPROVED);
	});

	it("applies to a tier-4 approval too", () => {
		const created = createdIn(SKEW + 1);
		expect(
			codeOf(
				answer({
					kind: "tier4_send",
					created_at: created,
					expires_at: new Date(created.getTime() + 24 * HOUR),
				}),
			),
		).toBe("invalid_expiry");
	});

	it("reads the creation time and the clock with the built-in getTime", () => {
		const created = new EpochDate(createdIn(HOUR).getTime());
		expect(
			codeOf(
				answer({ created_at: created, expires_at: expiryFor(createdIn(HOUR)) }),
			),
		).toBe("invalid_expiry");
		const lateClock = new EpochDate(NOW.getTime());
		const near = createdIn(SKEW);
		expect(
			answer({ created_at: near, expires_at: expiryFor(near), now: lateClock }),
		).toEqual(APPROVED);
	});

	it("comes after already_answered and before not_permitted", () => {
		const created = createdIn(HOUR);
		const future = { created_at: created, expires_at: expiryFor(created) };
		expect(codeOf(answer({ ...future, state: "approved" }))).toBe(
			"already_answered",
		);
		expect(codeOf(answer({ ...future, actor: "agent" }))).toBe(
			"invalid_expiry",
		);
		expect(codeOf(answer({ ...future, actor: "system" }))).toBe(
			"invalid_expiry",
		);
	});

	it("never accepts a future creation time with an invalid clock", () => {
		const created = createdIn(HOUR);
		for (const [label, now] of [
			["an invalid Date", new Date(Number.NaN)],
			["null", null],
			["a string", "2026-11-16"],
			["an object on Date.prototype", Object.create(Date.prototype)],
		] as const) {
			expect(
				answer({
					created_at: created,
					expires_at: expiryFor(created),
					now: now as unknown as Date,
				}).ok,
				label,
			).toBe(false);
		}
	});

	it("leaves isValidApprovalExpiry a pure comparison", () => {
		const created = new Date("2999-01-01T00:00:00.000Z");
		expect(
			isValidApprovalExpiry("owner_action", created, expiryFor(created)),
		).toBe(true);
		expect(
			isValidApprovalExpiry(
				"owner_action",
				createdIn(HOUR),
				expiryFor(createdIn(HOUR)),
			),
		).toBe(true);
	});
});

const BAD_EXPIRY_FIELDS: readonly (readonly [
	string,
	Record<string, unknown>,
])[] = [
	[
		"the last representable date as the expiry",
		{ expires_at: new Date(MAX_DATE) },
	],
	[
		"an expiry one millisecond too long",
		{ expires_at: new Date(EXPIRES.getTime() + 1) },
	],
	["an invalid expiry", { expires_at: new Date(Number.NaN) }],
	["a string expiry", { expires_at: "2999-01-01T00:00:00.000Z" }],
	["a null expiry", { expires_at: null }],
	[
		"an object on Date.prototype as the expiry",
		{ expires_at: Object.create(Date.prototype) },
	],
	["an invalid creation time", { created_at: new Date(Number.NaN) }],
	["a creation time that is not a Date", { created_at: { getTime: () => 0 } }],
	[
		"a creation time in the future",
		{ created_at: createdIn(HOUR), expires_at: expiryFor(createdIn(HOUR)) },
	],
	["a tier-4 kind with 72 hours", { kind: "tier4_send" }],
	["an unknown kind", { kind: "campaign" }],
	["a prototype-named kind", { kind: "__proto__" }],
	["a passed expiry", { now: new Date(EXPIRES.getTime() + HOUR) }],
	["the exact moment of expiry", { now: new Date(EXPIRES.getTime()) }],
	["an invalid clock", { now: new Date(Number.NaN) }],
	["a clock that is not a Date", { now: "2026-11-16" }],
];

describe("N5: declining is always safe", () => {
	for (const [label, fields] of BAD_EXPIRY_FIELDS) {
		it(`the owner declines an open approval with ${label}`, () => {
			expect(answer({ ...fields, answer: "decline" })).toEqual(DECLINED);
		});
		it(`an agent declines an open approval with ${label}`, () => {
			expect(answer({ ...fields, answer: "decline", actor: "agent" })).toEqual(
				DECLINED,
			);
		});
		it(`the owner's own act supersedes an open approval with ${label}`, () => {
			expect(answer({ ...fields, answer: "supersede" })).toEqual(SUPERSEDED);
		});
		it(`approve with ${label} is still refused`, () => {
			expect(answer(fields).ok).toBe(false);
		});
	}

	it("still refuses what is not permitted, and what is already answered, first", () => {
		const bad = { expires_at: new Date(MAX_DATE) };
		expect(codeOf(answer({ ...bad, answer: "decline", actor: "system" }))).toBe(
			"not_permitted",
		);
		expect(
			codeOf(answer({ ...bad, answer: "supersede", actor: "agent" })),
		).toBe("not_permitted");
		expect(
			codeOf(answer({ ...bad, answer: "supersede", actor: "system" })),
		).toBe("not_permitted");
		for (const state of [
			"approved",
			"declined",
			"expired",
			"failed",
		] as const) {
			expect(codeOf(answer({ ...bad, state, answer: "decline" })), state).toBe(
				"already_answered",
			);
		}
		expect(
			codeOf(
				answer({ ...bad, answer: "approve_all" as unknown as ApprovalAnswer }),
			),
		).toBe("not_permitted");
	});
});

describe("N4, N5: the order of refusals over every case", () => {
	const ACTORS: readonly ApprovalActor[] = ["agent", "owner_console", "system"];
	const ANSWERS: readonly ApprovalAnswer[] = [
		"approve",
		"decline",
		"supersede",
	];
	const WHO: Readonly<Record<ApprovalAnswer, readonly ApprovalActor[]>> = {
		approve: ["owner_console"],
		decline: ["owner_console", "agent"],
		supersede: ["owner_console"],
	};
	const OK: Readonly<Record<ApprovalAnswer, unknown>> = {
		approve: APPROVED,
		decline: DECLINED,
		supersede: SUPERSEDED,
	};
	// In the future at both moments checked (now, and just after the 72 hours).
	const future = createdIn(100 * 24 * HOUR);
	const EXPIRY_CASES = [
		["valid", {}],
		["never-ending expiry", { expires_at: new Date(MAX_DATE) }],
		["future creation", { created_at: future, expires_at: expiryFor(future) }],
		["wrong kind", { kind: "tier4_send" as ApprovalKind }],
	] as const;

	it("approve: already_answered, invalid_expiry, not_permitted, expired; decline and supersede: already_answered, not_permitted", () => {
		let checked = 0;
		for (const state of APPROVAL_STATES) {
			for (const [expiryLabel, fields] of EXPIRY_CASES) {
				for (const ans of ANSWERS) {
					for (const actor of ACTORS) {
						for (const now of [NOW, new Date(EXPIRES.getTime() + 1)]) {
							const outcome = answer({
								...fields,
								state: state as ApprovalState,
								answer: ans,
								actor,
								now,
							});
							let expected: string | undefined;
							if (state !== "open") expected = "already_answered";
							else if (ans === "approve" && expiryLabel !== "valid")
								expected = "invalid_expiry";
							else if (!WHO[ans].includes(actor)) expected = "not_permitted";
							else if (ans === "approve" && now !== NOW) expected = "expired";
							const label = `${state} ${expiryLabel} ${ans} ${actor} ${now.toISOString()}`;
							expect(codeOf(outcome), label).toBe(expected);
							if (expected === undefined)
								expect(outcome, label).toEqual(OK[ans]);
							checked++;
						}
					}
				}
			}
		}
		expect(checked).toBe(5 * 4 * 3 * 3 * 2);
	});
});
