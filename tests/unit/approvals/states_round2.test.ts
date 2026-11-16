import { describe, expect, it } from "vitest";
import {
	type ApprovalActor,
	type ApprovalAnswer,
	answerApproval,
	approvalExpiresAt,
	isApprovalExpired,
	isValidApprovalExpiry,
} from "../../../src/domain/approvals/states.js";
import {
	APPROVAL_STATES,
	type ApprovalKind,
	type ApprovalState,
} from "../../../src/domain/approvals/vocabularies.js";

/**
 * Round 2, finding F6 (security review of the owner rules): approval expiry.
 *
 * Time is read with the built-in Date.prototype.getTime applied to the value, so a Date
 * subclass cannot lie about its time; a value that is not a real Date is expired, never
 * an exception. isValidApprovalExpiry(kind, created_at, expires_at) is true only when
 * expires_at is exactly approvalExpiresAt(kind, created_at). answerApproval takes the
 * kind and the creation time and refuses `invalid_expiry` when the expiry is not the one
 * they dictate; the order of refusals is already_answered, invalid_expiry,
 * not_permitted, expired.
 */

const HOUR = 3_600_000;
const CREATED = new Date("2026-11-16T09:30:00.000Z");
const EXPIRES = new Date(CREATED.getTime() + 72 * HOUR);
const BEFORE = new Date(EXPIRES.getTime() - 1);
const AFTER = new Date(EXPIRES.getTime() + 1);
const MAX_DATE = 8.64e15;

/** A Date whose own getTime claims it never expires. */
class NeverDate extends Date {
	override getTime(): number {
		return Number.POSITIVE_INFINITY;
	}
}
/** A Date whose own getTime claims the epoch. */
class EpochDate extends Date {
	override getTime(): number {
		return 0;
	}
}
/** A Date whose own valueOf and Symbol.toPrimitive lie too. */
class LyingDate extends Date {
	override getTime(): number {
		return MAX_DATE;
	}
	override valueOf(): number {
		return MAX_DATE;
	}
	override toISOString(): string {
		return "2999-01-01T00:00:00.000Z";
	}
}

const NOT_DATES: readonly (readonly [string, unknown])[] = [
	["a string", "2999-01-01T00:00:00.000Z"],
	["a number", 9e15],
	["null", null],
	["undefined", undefined],
	["a plain object", { getTime: () => MAX_DATE }],
	["an object on Date.prototype", Object.create(Date.prototype)],
	["a proxy of a Date", new Proxy(new Date(MAX_DATE), {})],
	["an array", [MAX_DATE]],
];

function answer(over: Partial<Parameters<typeof answerApproval>[0]>) {
	return answerApproval({
		state: "open",
		kind: "owner_action",
		created_at: CREATED,
		expires_at: EXPIRES,
		answer: "approve",
		actor: "owner_console",
		now: BEFORE,
		...over,
	});
}
function codeOf(
	outcome: ReturnType<typeof answerApproval>,
): string | undefined {
	return outcome.ok ? undefined : outcome.error.code;
}

describe("isApprovalExpired reads time with the built-in getTime", () => {
	it("is not fooled by a subclass that claims never to expire", () => {
		expect(isApprovalExpired(new NeverDate(0), new Date(1))).toBe(true);
		expect(isApprovalExpired(new LyingDate(0), new Date(1))).toBe(true);
	});

	it("is not fooled by a clock subclass that claims the epoch", () => {
		expect(isApprovalExpired(EXPIRES, new EpochDate(AFTER.getTime()))).toBe(
			true,
		);
		expect(isApprovalExpired(EXPIRES, new EpochDate(BEFORE.getTime()))).toBe(
			false,
		);
	});

	for (const [label, value] of NOT_DATES) {
		it(`treats ${label} as expired, as the expiry or as the clock, without throwing`, () => {
			expect(() =>
				isApprovalExpired(value as unknown as Date, BEFORE),
			).not.toThrow();
			expect(isApprovalExpired(value as unknown as Date, BEFORE)).toBe(true);
			expect(isApprovalExpired(EXPIRES, value as unknown as Date)).toBe(true);
		});
	}

	it("still lets a real Date expire on time", () => {
		expect(isApprovalExpired(EXPIRES, BEFORE)).toBe(false);
		expect(isApprovalExpired(EXPIRES, EXPIRES)).toBe(true);
	});
});

describe("approvalExpiresAt reads the creation time with the built-in getTime", () => {
	it("uses the real time of a subclass, not its own getTime", () => {
		expect(
			approvalExpiresAt("owner_action", new LyingDate(0)).toISOString(),
		).toBe("1970-01-04T00:00:00.000Z");
		expect(
			approvalExpiresAt("tier4_send", new NeverDate(0)).toISOString(),
		).toBe("1970-01-02T00:00:00.000Z");
	});

	it("returns a plain Date", () => {
		const result = approvalExpiresAt("owner_action", new LyingDate(0));
		expect(Object.getPrototypeOf(result)).toBe(Date.prototype);
	});

	it("throws on a creation time that is not a real Date", () => {
		for (const [label, value] of NOT_DATES) {
			expect(
				() => approvalExpiresAt("owner_action", value as unknown as Date),
				label,
			).toThrow();
		}
	});

	it("throws when the expiry would fall past the last representable date", () => {
		expect(() =>
			approvalExpiresAt("owner_action", new Date(MAX_DATE)),
		).toThrow();
		expect(() =>
			approvalExpiresAt("tier4_send", new Date(MAX_DATE - 23 * HOUR)),
		).toThrow();
	});
});

describe("isValidApprovalExpiry", () => {
	it("is true only for the expiry the kind and creation time dictate", () => {
		expect(isValidApprovalExpiry("owner_action", CREATED, EXPIRES)).toBe(true);
		expect(
			isValidApprovalExpiry(
				"tier4_send",
				CREATED,
				new Date(CREATED.getTime() + 24 * HOUR),
			),
		).toBe(true);
	});

	it("is false for any other expiry, one millisecond either way included", () => {
		for (const expires of [
			new Date(EXPIRES.getTime() + 1),
			new Date(EXPIRES.getTime() - 1),
			new Date(CREATED.getTime() + 24 * HOUR),
			new Date(MAX_DATE),
			new Date(Number.NaN),
			CREATED,
		]) {
			expect(
				isValidApprovalExpiry("owner_action", CREATED, expires),
				String(expires.getTime()),
			).toBe(false);
		}
		expect(isValidApprovalExpiry("tier4_send", CREATED, EXPIRES)).toBe(false);
	});

	it("reads both dates with the built-in getTime", () => {
		expect(
			isValidApprovalExpiry(
				"owner_action",
				new LyingDate(CREATED.getTime()),
				new NeverDate(EXPIRES.getTime()),
			),
		).toBe(true);
		expect(
			isValidApprovalExpiry("owner_action", CREATED, new EpochDate(MAX_DATE)),
		).toBe(false);
	});

	it("is false, never an exception, for anything that is not a real Date or kind", () => {
		for (const [label, value] of NOT_DATES) {
			expect(
				isValidApprovalExpiry("owner_action", value as Date, EXPIRES),
				label,
			).toBe(false);
			expect(
				isValidApprovalExpiry("owner_action", CREATED, value as Date),
				label,
			).toBe(false);
		}
		for (const kind of ["campaign", "__proto__", "constructor", "", 1, null]) {
			expect(
				isValidApprovalExpiry(
					kind as unknown as ApprovalKind,
					CREATED,
					EXPIRES,
				),
				String(kind),
			).toBe(false);
		}
	});
});

describe("answerApproval refuses an expiry the kind and creation time do not dictate", () => {
	it("refuses the last representable date as the expiry (it would never expire)", () => {
		expect(codeOf(answer({ expires_at: new Date(MAX_DATE) }))).toBe(
			"invalid_expiry",
		);
	});

	it("refuses an expiry one millisecond longer than the kind allows", () => {
		expect(
			codeOf(answer({ expires_at: new Date(EXPIRES.getTime() + 1) })),
		).toBe("invalid_expiry");
	});

	it("refuses a tier-4 approval carrying an owner action's 72 hours", () => {
		expect(codeOf(answer({ kind: "tier4_send" }))).toBe("invalid_expiry");
		expect(
			answer({
				kind: "tier4_send",
				expires_at: new Date(CREATED.getTime() + 24 * HOUR),
				now: new Date(CREATED.getTime() + HOUR),
			}),
		).toEqual({ ok: true, value: { to: "approved", result: "approved" } });
	});

	it("refuses an unknown kind, an invalid creation time and non-Date values", () => {
		expect(
			codeOf(answer({ kind: "campaign" as unknown as ApprovalKind })),
		).toBe("invalid_expiry");
		expect(codeOf(answer({ created_at: new Date(Number.NaN) }))).toBe(
			"invalid_expiry",
		);
		for (const [label, value] of NOT_DATES) {
			expect(codeOf(answer({ expires_at: value as Date })), label).toBe(
				"invalid_expiry",
			);
			expect(codeOf(answer({ created_at: value as Date })), label).toBe(
				"invalid_expiry",
			);
		}
	});

	it("refuses a clock that is not a real Date as expired, without throwing", () => {
		for (const [label, value] of NOT_DATES) {
			expect(codeOf(answer({ now: value as Date })), label).toBe("expired");
		}
	});

	it("ignores a subclass's lies about the expiry and the clock", () => {
		expect(
			codeOf(
				answer({
					expires_at: new NeverDate(EXPIRES.getTime()),
					now: new Date(AFTER.getTime()),
				}),
			),
		).toBe("expired");
		expect(codeOf(answer({ now: new EpochDate(AFTER.getTime()) }))).toBe(
			"expired",
		);
		expect(answer({ expires_at: new NeverDate(EXPIRES.getTime()) })).toEqual({
			ok: true,
			value: { to: "approved", result: "approved" },
		});
	});
});

describe("answerApproval: the order of refusals", () => {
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

	it("already_answered, then invalid_expiry, then not_permitted, then expired (expiry for approve only, round 3)", () => {
		let checked = 0;
		for (const state of APPROVAL_STATES) {
			for (const validExpiry of [true, false]) {
				for (const ans of ANSWERS) {
					for (const actor of ACTORS) {
						for (const now of [BEFORE, AFTER]) {
							const outcome = answer({
								state: state as ApprovalState,
								expires_at: validExpiry ? EXPIRES : new Date(MAX_DATE),
								answer: ans,
								actor,
								now,
							});
							let expected: string | undefined;
							// Round 3 (N5): the expiry checks apply to approve only.
							if (state !== "open") expected = "already_answered";
							else if (ans === "approve" && !validExpiry)
								expected = "invalid_expiry";
							else if (!WHO[ans].includes(actor)) expected = "not_permitted";
							else if (ans === "approve" && now === AFTER) expected = "expired";
							const label = `${state} valid=${validExpiry} ${ans} ${actor} ${now.toISOString()}`;
							expect(codeOf(outcome), label).toBe(expected);
							checked++;
						}
					}
				}
			}
		}
		expect(checked).toBe(5 * 2 * 3 * 3 * 2);
	});
});

describe("answerApproval never throws on hostile dates (seeded, 1,000 runs)", () => {
	it("returns a refusal or a permitted outcome, never an exception", () => {
		let state = 20261116 >>> 0;
		const random = () => {
			state = (state + 0x6d2b79f5) >>> 0;
			let t = state;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
		};
		const pool: unknown[] = [
			CREATED,
			EXPIRES,
			BEFORE,
			AFTER,
			new Date(MAX_DATE),
			new Date(Number.NaN),
			new NeverDate(EXPIRES.getTime()),
			new EpochDate(AFTER.getTime()),
			new LyingDate(0),
			...NOT_DATES.map(([, value]) => value),
		];
		const pick = () => pool[Math.floor(random() * pool.length)];
		for (let run = 0; run < 1_000; run++) {
			const created = pick();
			const expires = pick();
			const now = pick();
			let outcome: ReturnType<typeof answerApproval> | undefined;
			expect(() => {
				outcome = answer({
					created_at: created as Date,
					expires_at: expires as Date,
					now: now as Date,
				});
			}, `run ${run}`).not.toThrow();
			if (outcome?.ok) {
				expect(
					isValidApprovalExpiry(
						"owner_action",
						created as Date,
						expires as Date,
					),
				).toBe(true);
				expect(isApprovalExpired(expires as Date, now as Date)).toBe(false);
			}
		}
	});
});
