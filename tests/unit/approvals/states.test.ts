import { describe, expect, it } from "vitest";
import {
	APPROVAL_ACTORS,
	type ApprovalActor,
	type ApprovalAnswer,
	answerApproval,
	approvalExpiresAt,
	canTransitionApproval,
	isApprovalExpired,
} from "../../../src/domain/approvals/states.js";
import {
	APPROVAL_KINDS,
	APPROVAL_STATES,
	type ApprovalState,
} from "../../../src/domain/approvals/vocabularies.js";

/**
 * The approval state machine (owner tool server specification, sections 1, 3 and 4).
 * `open`, then exactly one of approved, declined, expired, failed; every one of those is
 * final. Only the owner's console approves; an agent (the tool server, MCP) can only
 * decline; expiry is checked when answering (now >= expires_at is expired, as in
 * src/domain/confirmation/can_confirm.ts) and by the system's sweep; `failed` is an
 * approval whose action lost, recorded by the console; the owner's own act on a target
 * supersedes an open approval (declined, result `superseded`).
 */

const ACTORS: readonly ApprovalActor[] = ["agent", "owner_console", "system"];
const ANSWERS: readonly ApprovalAnswer[] = ["approve", "decline", "supersede"];
const HOUR = 3_600_000;

/** Every permitted state change, written out independently of the implementation. */
const TRANSITIONS: readonly (readonly [
	ApprovalState,
	ApprovalState,
	readonly ApprovalActor[],
])[] = [
	["open", "approved", ["owner_console"]],
	["open", "declined", ["owner_console", "agent"]],
	["open", "expired", ["owner_console", "system"]],
	["open", "failed", ["owner_console"]],
];

/** Who may give each answer. */
const ANSWER_ACTORS: Readonly<
	Record<ApprovalAnswer, readonly ApprovalActor[]>
> = {
	approve: ["owner_console"],
	decline: ["owner_console", "agent"],
	supersede: ["owner_console"],
};

const OK_OUTCOME: Readonly<
	Record<ApprovalAnswer, { to: ApprovalState; result: string }>
> = {
	approve: { to: "approved", result: "approved" },
	decline: { to: "declined", result: "declined" },
	supersede: { to: "declined", result: "superseded" },
};

/** Deterministic pseudo-random source (mulberry32), so every run sees the same cases. */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}
function pick<T>(random: () => number, items: readonly T[]): T {
	const item = items[Math.floor(random() * items.length)];
	if (item === undefined) throw new Error("empty list");
	return item;
}

describe("vocabularies of the approval", () => {
	it("has exactly the five states of the specification", () => {
		expect([...APPROVAL_STATES].sort()).toEqual(
			["approved", "declined", "expired", "failed", "open"].sort(),
		);
	});

	it("has exactly the two kinds", () => {
		expect([...APPROVAL_KINDS].sort()).toEqual(["owner_action", "tier4_send"]);
	});

	it("has exactly three actors", () => {
		expect([...APPROVAL_ACTORS].sort()).toEqual([
			"agent",
			"owner_console",
			"system",
		]);
	});
});

describe("canTransitionApproval: the full cross product", () => {
	it("permits exactly the declared changes and nothing else", () => {
		let checked = 0;
		for (const from of APPROVAL_STATES) {
			for (const to of APPROVAL_STATES) {
				for (const actor of ACTORS) {
					const permitted = TRANSITIONS.some(
						([f, t, actors]) =>
							f === from && t === to && actors.includes(actor),
					);
					expect(
						canTransitionApproval(from, to, actor),
						`${from} -> ${to} as ${actor}`,
					).toBe(permitted);
					checked++;
				}
			}
		}
		expect(checked).toBe(5 * 5 * 3);
	});

	it("never lets an agent or the system reach approved, from any state", () => {
		for (const from of APPROVAL_STATES) {
			expect(canTransitionApproval(from, "approved", "agent")).toBe(false);
			expect(canTransitionApproval(from, "approved", "system")).toBe(false);
		}
	});

	it("gives the agent exactly one move: open to declined", () => {
		for (const from of APPROVAL_STATES) {
			for (const to of APPROVAL_STATES) {
				expect(canTransitionApproval(from, to, "agent"), `${from}->${to}`).toBe(
					from === "open" && to === "declined",
				);
			}
		}
	});

	it("treats every answered state as final, for every actor", () => {
		for (const from of APPROVAL_STATES.filter((s) => s !== "open")) {
			for (const to of APPROVAL_STATES) {
				for (const actor of ACTORS) {
					expect(canTransitionApproval(from, to, actor)).toBe(false);
				}
			}
		}
	});

	it("fails closed on strings that are not states or actors", () => {
		const as = <T>(value: string) => value as unknown as T;
		for (const bogus of ["constructor", "__proto__", "Open", "", "approved "]) {
			expect(
				canTransitionApproval(
					as<ApprovalState>(bogus),
					"approved",
					"owner_console",
				),
			).toBe(false);
			expect(
				canTransitionApproval(
					"open",
					as<ApprovalState>(bogus),
					"owner_console",
				),
			).toBe(false);
		}
		for (const bogus of ["owner", "Owner_console", "mcp", "", "constructor"]) {
			expect(
				canTransitionApproval("open", "approved", as<ApprovalActor>(bogus)),
			).toBe(false);
			expect(
				canTransitionApproval("open", "declined", as<ApprovalActor>(bogus)),
			).toBe(false);
		}
	});
});

describe("answerApproval: every state, answer, actor and moment", () => {
	const expiresAt = new Date("2026-11-19T14:00:00.000Z");
	// Round 2 (F6): answerApproval also takes the kind and the creation time; the
	// expiry must be the one they dictate (72 hours for an owner action).
	const createdAt = new Date(expiresAt.getTime() - 72 * HOUR);
	const ISSUED = { kind: "owner_action", created_at: createdAt } as const;
	const before = new Date(expiresAt.getTime() - 1);
	const atExpiry = new Date(expiresAt.getTime());
	const after = new Date(expiresAt.getTime() + HOUR);

	it("matches the oracle: answered first, then permission, then expiry (approve only, round 3)", () => {
		let checked = 0;
		for (const state of APPROVAL_STATES) {
			for (const answer of ANSWERS) {
				for (const actor of ACTORS) {
					for (const now of [before, atExpiry, after]) {
						const label = `${state} ${answer} by ${actor} at ${now.toISOString()}`;
						const outcome = answerApproval({
							state,
							...ISSUED,
							expires_at: expiresAt,
							answer,
							actor,
							now,
						});
						let expectedCode: string | undefined;
						if (state !== "open") expectedCode = "already_answered";
						else if (!ANSWER_ACTORS[answer].includes(actor))
							expectedCode = "not_permitted";
						// Round 3 (N5): declining is always safe; only approve checks expiry.
						else if (
							answer === "approve" &&
							now.getTime() >= expiresAt.getTime()
						)
							expectedCode = "expired";
						if (expectedCode === undefined) {
							expect(outcome, label).toEqual({
								ok: true,
								value: OK_OUTCOME[answer],
							});
						} else {
							expect(outcome.ok, label).toBe(false);
							if (!outcome.ok)
								expect(outcome.error.code, label).toBe(expectedCode);
						}
						checked++;
					}
				}
			}
		}
		expect(checked).toBe(5 * 3 * 3 * 3);
	});

	it("lets the console approve an open, unexpired approval", () => {
		expect(
			answerApproval({
				state: "open",
				...ISSUED,
				expires_at: expiresAt,
				answer: "approve",
				actor: "owner_console",
				now: before,
			}),
		).toEqual({ ok: true, value: { to: "approved", result: "approved" } });
	});

	it("refuses an agent's approve as not permitted, never as a success", () => {
		const outcome = answerApproval({
			state: "open",
			...ISSUED,
			expires_at: expiresAt,
			answer: "approve",
			actor: "agent",
			now: before,
		});
		expect(outcome.ok).toBe(false);
		if (!outcome.ok) expect(outcome.error.code).toBe("not_permitted");
	});

	it("lets an agent decline an open approval", () => {
		expect(
			answerApproval({
				state: "open",
				...ISSUED,
				expires_at: expiresAt,
				answer: "decline",
				actor: "agent",
				now: before,
			}),
		).toEqual({ ok: true, value: { to: "declined", result: "declined" } });
	});

	it("supersedes an agent's open approval by the owner's own act", () => {
		expect(
			answerApproval({
				state: "open",
				...ISSUED,
				expires_at: expiresAt,
				answer: "supersede",
				actor: "owner_console",
				now: before,
			}),
		).toEqual({ ok: true, value: { to: "declined", result: "superseded" } });
	});

	it("never lets an agent or the system supersede", () => {
		for (const actor of ["agent", "system"] as const) {
			const outcome = answerApproval({
				state: "open",
				...ISSUED,
				expires_at: expiresAt,
				answer: "supersede",
				actor,
				now: before,
			});
			expect(outcome.ok).toBe(false);
			if (!outcome.ok) expect(outcome.error.code).toBe("not_permitted");
		}
	});

	it("refuses an approve at the exact moment of expiry", () => {
		const outcome = answerApproval({
			state: "open",
			...ISSUED,
			expires_at: expiresAt,
			answer: "approve",
			actor: "owner_console",
			now: atExpiry,
		});
		expect(outcome.ok).toBe(false);
		if (!outcome.ok) expect(outcome.error.code).toBe("expired");
	});

	it("refuses a second answer to an answered approval, whatever it is", () => {
		const first = answerApproval({
			state: "open",
			...ISSUED,
			expires_at: expiresAt,
			answer: "decline",
			actor: "agent",
			now: before,
		});
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		for (const answer of ANSWERS) {
			for (const actor of ACTORS) {
				const second = answerApproval({
					state: first.value.to,
					...ISSUED,
					expires_at: expiresAt,
					answer,
					actor,
					now: before,
				});
				expect(second.ok, `${answer} by ${actor}`).toBe(false);
				if (!second.ok) expect(second.error.code).toBe("already_answered");
			}
		}
	});

	it("fails closed on an invalid expiry (invalid_expiry, round 2) or an invalid clock (expired)", () => {
		for (const [expires, now, code] of [
			[new Date(Number.NaN), before, "invalid_expiry"],
			[expiresAt, new Date(Number.NaN), "expired"],
		] as const) {
			const outcome = answerApproval({
				state: "open",
				...ISSUED,
				expires_at: expires,
				answer: "approve",
				actor: "owner_console",
				now,
			});
			expect(outcome.ok).toBe(false);
			if (!outcome.ok) expect(outcome.error.code).toBe(code);
		}
	});

	it("refuses an unknown answer or an unknown actor", () => {
		const unknownAnswer = answerApproval({
			state: "open",
			...ISSUED,
			expires_at: expiresAt,
			answer: "approve_all" as unknown as ApprovalAnswer,
			actor: "owner_console",
			now: before,
		});
		expect(unknownAnswer.ok).toBe(false);
		const unknownActor = answerApproval({
			state: "open",
			...ISSUED,
			expires_at: expiresAt,
			answer: "approve",
			actor: "owner" as unknown as ApprovalActor,
			now: before,
		});
		expect(unknownActor.ok).toBe(false);
		if (!unknownActor.ok) expect(unknownActor.error.code).toBe("not_permitted");
	});

	it("refuses an unknown or prototype-named state as already answered", () => {
		for (const bogus of ["constructor", "__proto__", "Open", ""]) {
			const outcome = answerApproval({
				state: bogus as unknown as ApprovalState,
				...ISSUED,
				expires_at: expiresAt,
				answer: "approve",
				actor: "owner_console",
				now: before,
			});
			expect(outcome.ok, bogus).toBe(false);
			if (!outcome.ok) expect(outcome.error.code).toBe("already_answered");
		}
	});
});

describe("properties over seeded random histories", () => {
	it("an agent never produces approved, whatever it sends and whenever (2,000 runs)", () => {
		const random = seeded(20261116);
		for (let run = 0; run < 2_000; run++) {
			const expires = new Date(1_800_000_000_000 + Math.floor(random() * HOUR));
			const now = new Date(
				expires.getTime() + Math.floor((random() - 0.5) * 2 * HOUR),
			);
			const outcome = answerApproval({
				state: pick(random, APPROVAL_STATES),
				kind: "owner_action",
				created_at: new Date(expires.getTime() - 72 * HOUR),
				expires_at: expires,
				answer: pick(random, ANSWERS),
				actor: "agent",
				now,
			});
			if (outcome.ok) {
				expect(outcome.value.to).toBe("declined");
				expect(outcome.value.result).toBe("declined");
			}
		}
	});

	it("once an approval leaves open it never changes again (1,000 histories)", () => {
		const random = seeded(7);
		for (let run = 0; run < 1_000; run++) {
			const expires = new Date(1_800_000_000_000);
			let state: ApprovalState = "open";
			let settledAt = -1;
			for (let step = 0; step < 12; step++) {
				const now = new Date(
					expires.getTime() + Math.floor((random() - 0.7) * 4 * HOUR),
				);
				const outcome = answerApproval({
					state,
					kind: "owner_action",
					created_at: new Date(expires.getTime() - 72 * HOUR),
					expires_at: expires,
					answer: pick(random, ANSWERS),
					actor: pick(random, ACTORS),
					now,
				});
				if (settledAt >= 0) {
					expect(outcome.ok, `run ${run} step ${step}`).toBe(false);
					if (!outcome.ok) expect(outcome.error.code).toBe("already_answered");
				} else if (outcome.ok) {
					state = outcome.value.to;
					settledAt = step;
					expect(canTransitionApproval("open", state, "owner_console")).toBe(
						true,
					);
				}
			}
		}
	});
});

describe("isApprovalExpired", () => {
	const expiresAt = new Date("2026-11-19T14:00:00.000Z");

	it("is false before expiry and true at and after it", () => {
		expect(
			isApprovalExpired(expiresAt, new Date(expiresAt.getTime() - 1)),
		).toBe(false);
		expect(isApprovalExpired(expiresAt, new Date(expiresAt.getTime()))).toBe(
			true,
		);
		expect(
			isApprovalExpired(expiresAt, new Date(expiresAt.getTime() + 1)),
		).toBe(true);
	});

	it("treats an invalid expiry or clock as expired", () => {
		expect(isApprovalExpired(new Date(Number.NaN), expiresAt)).toBe(true);
		expect(isApprovalExpired(expiresAt, new Date(Number.NaN))).toBe(true);
	});
});

describe("approvalExpiresAt: the defaults of section 11.3", () => {
	const created = new Date("2026-11-16T09:30:00.000Z");

	it("gives an owner action 72 hours", () => {
		expect(approvalExpiresAt("owner_action", created).toISOString()).toBe(
			"2026-11-19T09:30:00.000Z",
		);
	});

	it("gives a tier-4 send 24 hours", () => {
		expect(approvalExpiresAt("tier4_send", created).toISOString()).toBe(
			"2026-11-17T09:30:00.000Z",
		);
	});

	it("does not change the creation time it was given", () => {
		approvalExpiresAt("owner_action", created);
		expect(created.toISOString()).toBe("2026-11-16T09:30:00.000Z");
	});

	it("throws on an invalid creation time or an unknown kind", () => {
		expect(() =>
			approvalExpiresAt("owner_action", new Date(Number.NaN)),
		).toThrow();
		expect(() =>
			approvalExpiresAt("campaign" as unknown as "owner_action", created),
		).toThrow();
	});
});
