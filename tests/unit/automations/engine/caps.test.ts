import { describe, expect, it } from "vitest";
import {
	checkCaps,
	DEFAULT_CROSS_FUNCTION_CAP,
	effectiveCaps,
} from "../../../../src/domain/automations/engine/caps.js";
import {
	addMs,
	CONTACT_ID,
	historyRecord,
	hours,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	OWNER_PHONE,
	owned,
	PHONE_A,
	PHONE_B,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * caps.ts (spec E-08, E-13; registry `caps`):
 *   DEFAULT_CROSS_FUNCTION_CAP = 1 (spec proposed default, question 4)
 *   effectiveCaps(trigger_id: unknown, settings: unknown): null (unknown trigger) | {
 *     max_sends_per_trigger: number | null; per_contact_per_day: number | "exempt" | null;
 *     per_trigger_per_day: number | "exempt" | null; cross_function: number | "exempt" | null }
 *     null means NOT SET: nothing is sent. For each of the first three: the registry
 *     value and settings.caps[trigger_id][name] (a positive integer, an own property),
 *     the smaller of those present; an invalid setting makes it null. Exception:
 *     new_lead_not_reached's max_sends_per_trigger is settings.lead_follow_up_max_sends
 *     (function 4's owner setting) when present, the registry default (1) when absent,
 *     null when invalid. cross_function: "exempt" for a trigger whose function sends
 *     only to the owner (owner_internal, E-13); otherwise
 *     settings.cross_function_per_contact_per_day, DEFAULT_CROSS_FUNCTION_CAP when
 *     absent, null when invalid.
 *     THE OWNER ALERT (function 10's owner_alert, the only outbound trigger whose
 *     function's basis is owner_internal; coordinator's ruling 1, invariant 7): no daily
 *     cap applies and no setting is read, whatever the settings say:
 *     { max_sends_per_trigger: <registry value, 3>, per_contact_per_day: "exempt",
 *       per_trigger_per_day: "exempt", cross_function: "exempt" }.
 *     Its only bound is the attempt limit: one alert plus two retries per alert, counted
 *     as this trigger's rows for the same subject (the urgent call), whatever the
 *     contact or address (an escalation to the next owner number is the same alert).
 *   checkCaps({ trigger_id, contact_id, subject_id, address, history, settings, now }):
 *     { ok: true } | { ok: false; reason: "cap_not_set" | "max_sends_reached" |
 *     "attempt_limit_reached" | "cap_reached"; cap: "max_sends_per_trigger" | "per_contact_per_day" |
 *     "per_trigger_per_day" | "cross_function" }
 *     Order: any cap not set (in the order just listed), then max sends, per contact,
 *     per trigger, cross function. A history row counts unless its status is
 *     "cancelled". Max sends: rows of this trigger and subject, any time. The daily
 *     caps: rows with `at` in the 24 hours before now, (now - 24h, now], and any later
 *     (queued) row: a rolling window, so the recipient's midnight resets nothing. "To
 *     this contact" means the same contact_id OR the same address. Cross function: rows
 *     of any trigger to this contact, except rows whose trigger_id is conversation_reply,
 *     keyword_answer or owner_alert (by trusted trigger id only; the free-text purpose is
 *     never read: ruling S5). Statuses skipped (never counted) and dead (counted) are
 *     valid (ruling A1; caps_round2.test.ts). Malformed history: not ok. The owner alert: only
 *     { ok: false, reason: "attempt_limit_reached", cap: "max_sends_per_trigger" } when
 *     the limit is reached, otherwise { ok: true }.
 */

const caps = (perTrigger = 50): Obj => ({
	caps: { missed_call: { per_trigger_per_day: perTrigger } },
});

function check(overrides: Record<string, unknown> = {}) {
	return checkCaps({
		trigger_id: "missed_call",
		contact_id: CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: PHONE_A,
		history: [],
		settings: caps(),
		now: NOW,
		...overrides,
	});
}

describe("caps: what is set (E-08)", () => {
	it("E-13: the cross-function default is one message per contact per day", () => {
		expect(DEFAULT_CROSS_FUNCTION_CAP).toBe(1);
	});

	it("E-08: reads the registry's caps; a cap the registry leaves unset stays unset without the owner's setting", () => {
		const registry = owned("missed_call").trigger.caps;
		expect(effectiveCaps("missed_call", {})).toEqual({
			max_sends_per_trigger: registry.max_sends_per_trigger,
			per_contact_per_day: registry.per_contact_per_day,
			per_trigger_per_day: null,
			cross_function: 1,
		});
		expect(effectiveCaps("missed_call", caps(20))?.per_trigger_per_day).toBe(
			20,
		);
	});

	it("E-08: an owner setting can lower a registry cap, never raise it", () => {
		const raised = {
			caps: {
				missed_call: {
					per_contact_per_day: 3,
					max_sends_per_trigger: 9,
					per_trigger_per_day: 5,
				},
			},
		};
		expect(effectiveCaps("missed_call", raised)).toMatchObject({
			per_contact_per_day: 1,
			max_sends_per_trigger: 1,
			per_trigger_per_day: 5,
		});
		const lowered = {
			caps: { estimate_day_2_5_10: { max_sends_per_trigger: 2 } },
		};
		expect(
			effectiveCaps("estimate_day_2_5_10", lowered)?.max_sends_per_trigger,
		).toBe(2);
	});

	it("E-08: an unreadable setting is not set (fail closed): no guess, no default", () => {
		for (const value of [
			0,
			-1,
			1.5,
			"20",
			Number.NaN,
			Number.POSITIVE_INFINITY,
			true,
			{},
		])
			expect(
				effectiveCaps("missed_call", {
					caps: { missed_call: { per_trigger_per_day: value } },
				})?.per_trigger_per_day,
				String(value),
			).toBeNull();
		expect(
			effectiveCaps("missed_call", {
				caps: { missed_call: { per_contact_per_day: "1" } },
			})?.per_contact_per_day,
		).toBeNull();
	});

	it("E-08: inherited or prototype-named settings are not settings", () => {
		const inheritedCaps = {
			caps: Object.create({
				missed_call: { per_trigger_per_day: 5 },
			}) as object,
		};
		expect(
			effectiveCaps("missed_call", inheritedCaps)?.per_trigger_per_day,
		).toBeNull();
		const inheritedValue = {
			caps: {
				missed_call: Object.create({ per_trigger_per_day: 5 }) as object,
			},
		};
		expect(
			effectiveCaps("missed_call", inheritedValue)?.per_trigger_per_day,
		).toBeNull();
		const polluted = JSON.parse(
			'{"caps": {"__proto__": {"per_trigger_per_day": 5}}}',
		) as unknown;
		expect(
			effectiveCaps("missed_call", polluted)?.per_trigger_per_day,
		).toBeNull();
		for (const id of ["__proto__", "constructor", "toString", "nope"])
			expect(
				effectiveCaps(id, { caps: { [id]: { per_trigger_per_day: 5 } } }),
				id,
			).toBeNull();
	});

	it("E-08: function 4's number of sends is its owner setting, default 1", () => {
		expect(
			owned("new_lead_not_reached").trigger.caps.max_sends_per_trigger,
		).toBe(1);
		expect(
			effectiveCaps("new_lead_not_reached", {})?.max_sends_per_trigger,
		).toBe(1);
		expect(
			effectiveCaps("new_lead_not_reached", { lead_follow_up_max_sends: 3 })
				?.max_sends_per_trigger,
		).toBe(3);
		for (const value of [0, -2, 2.5, "2", null])
			expect(
				effectiveCaps("new_lead_not_reached", {
					lead_follow_up_max_sends: value,
				})?.max_sends_per_trigger,
				String(value),
			).toBeNull();
		expect(
			effectiveCaps("missed_call", { lead_follow_up_max_sends: 5 })
				?.max_sends_per_trigger,
		).toBe(1);
	});

	it("E-13: the cross-function cap is the owner's setting, default 1, unreadable means not set; owner alerts are exempt", () => {
		expect(
			effectiveCaps("missed_call", { cross_function_per_contact_per_day: 2 })
				?.cross_function,
		).toBe(2);
		for (const value of [0, "1", -1, 0.5, null])
			expect(
				effectiveCaps("missed_call", {
					cross_function_per_contact_per_day: value,
				})?.cross_function,
				String(value),
			).toBeNull();
		expect(effectiveCaps("owner_alert", {})?.cross_function).toBe("exempt");
		expect(
			effectiveCaps("owner_alert", { cross_function_per_contact_per_day: 1 })
				?.cross_function,
		).toBe("exempt");
	});
});

describe("caps: not set means nothing is sent (E-08)", () => {
	it("E-08: refuses when a cap is not set, naming the first unset cap", () => {
		expect(check({ settings: {} })).toEqual({
			ok: false,
			reason: "cap_not_set",
			cap: "per_trigger_per_day",
		});
		expect(
			check({ settings: { ...caps(), cross_function_per_contact_per_day: 0 } }),
		).toEqual({
			ok: false,
			reason: "cap_not_set",
			cap: "cross_function",
		});
		expect(
			check({
				trigger_id: "new_lead_not_reached",
				settings: {
					caps: { new_lead_not_reached: { per_trigger_per_day: 5 } },
					lead_follow_up_max_sends: "x",
				},
			}),
		).toEqual({
			ok: false,
			reason: "cap_not_set",
			cap: "max_sends_per_trigger",
		});
	});

	it("E-08: with every cap set and nothing sent, the caps allow it", () => {
		expect(check()).toEqual({ ok: true });
	});
});

describe("caps: per trigger and per contact (E-08)", () => {
	it("E-08: one text per number per day from the missed-call trigger", () => {
		expect(
			check({ history: [historyRecord({ at: addMs(NOW, -hours(2)) })] }),
		).toEqual({
			ok: false,
			reason: "cap_reached",
			cap: "per_contact_per_day",
		});
	});

	it("E-08: the window is the 24 hours before now: a send exactly 24 hours ago no longer counts, one a millisecond later does", () => {
		expect(
			check({ history: [historyRecord({ at: addMs(NOW, -hours(24)) })] }),
		).toEqual({ ok: true });
		expect(
			check({ history: [historyRecord({ at: addMs(NOW, -hours(24) + 1) })] })
				.ok,
		).toBe(false);
	});

	it("E-08: the recipient's midnight does not reset a daily cap (rolling 24 hours, in any zone)", () => {
		const torontoMidnight = {
			now: "2026-11-17T05:30:00.000Z",
			history: [historyRecord({ at: "2026-11-17T04:30:00.000Z" })],
		};
		expect(check(torontoMidnight)).toEqual({
			ok: false,
			reason: "cap_reached",
			cap: "per_contact_per_day",
		});
		const utcMidnight = {
			now: "2026-11-17T00:30:00.000Z",
			history: [historyRecord({ at: "2026-11-16T23:30:00.000Z" })],
		};
		expect(check(utcMidnight)).toEqual({
			ok: false,
			reason: "cap_reached",
			cap: "per_contact_per_day",
		});
	});

	it("E-08: a queued send due later counts; a cancelled one does not; a failed one still counts", () => {
		expect(
			check({
				history: [
					historyRecord({ at: addMs(NOW, hours(3)), status: "queued" }),
				],
			}).ok,
		).toBe(false);
		expect(
			check({ history: [historyRecord({ status: "cancelled" })] }),
		).toEqual({ ok: true });
		expect(check({ history: [historyRecord({ status: "failed" })] }).ok).toBe(
			false,
		);
		for (const status of ["pending_approval", "approved", "sent"])
			expect(check({ history: [historyRecord({ status })] }).ok, status).toBe(
				false,
			);
	});

	it("E-08: a contact with two numbers: a send to either number, or to this number under another contact, counts", () => {
		expect(check({ history: [historyRecord({ address: PHONE_B })] }).ok).toBe(
			false,
		);
		expect(
			check({ history: [historyRecord({ contact_id: OTHER_CONTACT_ID })] }).ok,
		).toBe(false);
		expect(
			check({
				history: [
					historyRecord({ contact_id: OTHER_CONTACT_ID, address: PHONE_B }),
				],
				settings: { ...caps(), cross_function_per_contact_per_day: 5 },
			}),
		).toEqual({ ok: true });
	});

	it("E-08: the per-trigger daily cap counts every contact", () => {
		const others = [
			historyRecord({ contact_id: OTHER_CONTACT_ID, address: PHONE_B }),
			historyRecord({ contact_id: "c3", address: "+15555550177" }),
		];
		expect(check({ history: others, settings: caps(2) })).toEqual({
			ok: false,
			reason: "cap_reached",
			cap: "per_trigger_per_day",
		});
		expect(check({ history: others, settings: caps(3) })).toEqual({ ok: true });
	});

	it("E-08: a shared trigger has one cap: a send by 1 counts against 26 (same trigger id)", () => {
		expect(owned("missed_call").owners.map((f) => f.number)).toEqual([1, 26]);
		expect(
			check({ history: [historyRecord({ trigger_id: "missed_call" })] }).ok,
		).toBe(false);
	});
});

describe("caps: max sends per trigger instance (E-08)", () => {
	const estimate = (history: unknown[], settings: Obj = {}) =>
		checkCaps({
			trigger_id: "estimate_day_2_5_10",
			contact_id: CONTACT_ID,
			subject_id: SUBJECT_ID,
			address: PHONE_A,
			history,
			settings: {
				caps: { estimate_day_2_5_10: { per_trigger_per_day: 50 } },
				...settings,
			},
			now: NOW,
		});
	const mark = (days: number, extra: Obj = {}) =>
		historyRecord({
			trigger_id: "estimate_day_2_5_10",
			subject_id: SUBJECT_ID,
			at: addMs(NOW, -hours(24 * days)),
			...extra,
		});

	it("E-08: three messages at most for an estimate (days 2, 5, 10), counted over all time", () => {
		expect(estimate([mark(8), mark(5)])).toEqual({ ok: true });
		expect(estimate([mark(8), mark(5), mark(2)])).toEqual({
			ok: false,
			reason: "max_sends_reached",
			cap: "max_sends_per_trigger",
		});
		expect(estimate([mark(80), mark(50), mark(20)]).ok).toBe(false);
	});

	it("E-08: only this trigger's sends about this subject count, and cancelled ones do not", () => {
		expect(
			estimate([mark(8), mark(5), mark(2, { subject_id: OTHER_SUBJECT_ID })]),
		).toEqual({ ok: true });
		expect(
			estimate([mark(8), mark(5), mark(2, { trigger_id: "missed_call" })]),
		).toEqual({ ok: true });
		expect(
			estimate([mark(8), mark(5), mark(2, { status: "cancelled" })]),
		).toEqual({ ok: true });
	});

	it("E-08: max sends is checked before the daily caps", () => {
		expect(estimate([mark(8), mark(5), mark(0.1)])).toMatchObject({
			reason: "max_sends_reached",
		});
	});

	it("E-08: function 4 sends one follow-up by default, more only by the owner's setting", () => {
		const lead = (history: unknown[], settings: Obj) =>
			checkCaps({
				trigger_id: "new_lead_not_reached",
				contact_id: CONTACT_ID,
				subject_id: SUBJECT_ID,
				address: PHONE_A,
				history,
				settings: {
					caps: { new_lead_not_reached: { per_trigger_per_day: 50 } },
					...settings,
				},
				now: NOW,
			});
		const earlier = [
			historyRecord({
				trigger_id: "new_lead_not_reached",
				subject_id: SUBJECT_ID,
				at: addMs(NOW, -hours(72)),
			}),
		];
		expect(lead(earlier, {})).toMatchObject({
			ok: false,
			reason: "max_sends_reached",
		});
		expect(lead(earlier, { lead_follow_up_max_sends: 2 })).toEqual({
			ok: true,
		});
	});
});

describe("caps: across all functions (E-13)", () => {
	it("E-13: one message per contact per day across every function, before the per-function caps allow more", () => {
		const review = historyRecord({
			trigger_id: "review_after_completion",
			subject_id: OTHER_SUBJECT_ID,
		});
		expect(check({ history: [review] })).toEqual({
			ok: false,
			reason: "cap_reached",
			cap: "cross_function",
		});
		expect(
			check({
				history: [review],
				settings: { ...caps(), cross_function_per_contact_per_day: 2 },
			}),
		).toEqual({
			ok: true,
		});
	});

	it("E-13: replies inside a conversation the person started, STOP and HELP answers and owner alerts are not counted, by their trusted trigger id only; anything else is, whatever its purpose label says (ruling S5)", () => {
		for (const trigger_id of [
			"conversation_reply",
			"keyword_answer",
			"owner_alert",
		])
			for (const purpose of ["automation", trigger_id, null])
				expect(
					check({ history: [historyRecord({ trigger_id, purpose })] }),
					`${trigger_id} ${purpose}`,
				).toEqual({ ok: true });
		for (const purpose of [
			"conversation_reply",
			"keyword_answer",
			"owner_alert",
			"automation",
			"campaign",
			"",
			null,
			5,
			"__proto__",
		])
			expect(
				check({
					history: [
						historyRecord({ trigger_id: "reminder_before_visit", purpose }),
					],
				}).ok,
				String(purpose),
			).toBe(false);
		const missing = historyRecord({ trigger_id: "reminder_before_visit" });
		delete missing.purpose;
		expect(check({ history: [missing] }).ok).toBe(false);
	});

	it("E-13: the owner's own alerts are not held back by the customer frequency cap", () => {
		const others = Array.from({ length: 4 }, (_, i) =>
			historyRecord({
				trigger_id: "reminder_before_visit",
				contact_id: OWNER_CONTACT_ID,
				address: OWNER_PHONE,
				subject_id: `s${i}`,
			}),
		);
		expect(
			checkCaps({
				trigger_id: "owner_alert",
				contact_id: OWNER_CONTACT_ID,
				subject_id: SUBJECT_ID,
				address: OWNER_PHONE,
				history: others,
				settings: {
					caps: {
						owner_alert: { per_contact_per_day: 5, per_trigger_per_day: 5 },
					},
				},
				now: NOW,
			}),
		).toEqual({ ok: true });
	});

	it("E-13: unreadable history refuses (fail closed) and never throws", () => {
		for (const history of [
			null,
			"x",
			{},
			[null],
			[historyRecord({ at: "nope" })],
			[historyRecord({ status: "delivered" })],
			[historyRecord({ trigger_id: 3 })],
		]) {
			expect(() => check({ history })).not.toThrow();
			expect(check({ history }).ok, JSON.stringify(history)).toBe(false);
		}
		expect(check({ now: "garbage" }).ok).toBe(false);
	});
});

describe("caps: the owner alert is bounded by its attempt limit, never by a daily cap (ruling 1, invariant 7)", () => {
	const ALERT_SETTINGS: unknown[] = [
		undefined,
		{},
		{
			caps: { owner_alert: { per_contact_per_day: 1, per_trigger_per_day: 1 } },
		},
		{
			caps: {
				owner_alert: { per_trigger_per_day: 0, max_sends_per_trigger: 1 },
			},
		},
		{ caps: { owner_alert: { per_contact_per_day: "x" } } },
		{ cross_function_per_contact_per_day: 0 },
		{ cross_function_per_contact_per_day: "x", caps: "garbage" },
	];
	const alert = (history: unknown[], settings: unknown = {}) =>
		checkCaps({
			trigger_id: "owner_alert",
			contact_id: OWNER_CONTACT_ID,
			subject_id: SUBJECT_ID,
			address: OWNER_PHONE,
			history,
			settings,
			now: NOW,
		});
	const attempt = (n: number, extra: Obj = {}) =>
		historyRecord({
			trigger_id: "owner_alert",
			contact_id: OWNER_CONTACT_ID,
			address: OWNER_PHONE,
			subject_id: SUBJECT_ID,
			at: addMs(NOW, -hours(0.1 * n)),
			purpose: "owner_alert",
			...extra,
		});

	it("ruling 1: the registry gives one alert plus two retries", () => {
		expect(owned("owner_alert").trigger.caps.max_sends_per_trigger).toBe(3);
		expect(owned("owner_alert").trigger.caps.per_contact_per_day).toBeNull();
		expect(owned("owner_alert").trigger.caps.per_trigger_per_day).toBeNull();
	});

	it("ruling 1: exempt from every daily cap whatever the settings, its attempt limit always the registry's", () => {
		for (const settings of ALERT_SETTINGS)
			expect(
				effectiveCaps("owner_alert", settings),
				JSON.stringify(settings),
			).toEqual({
				max_sends_per_trigger: 3,
				per_contact_per_day: "exempt",
				per_trigger_per_day: "exempt",
				cross_function: "exempt",
			});
	});

	it("ruling 1: the first attempt and each retry up to the limit pass with no cap configured at all", () => {
		for (const settings of ALERT_SETTINGS) {
			expect(alert([], settings), JSON.stringify(settings)).toEqual({
				ok: true,
			});
			expect(alert([attempt(1)], settings)).toEqual({ ok: true });
			expect(alert([attempt(1), attempt(2)], settings)).toEqual({ ok: true });
		}
	});

	it("ruling 1: an attempt beyond the limit is refused with its own reason", () => {
		for (const settings of ALERT_SETTINGS)
			expect(
				alert([attempt(1), attempt(2), attempt(3)], settings),
				JSON.stringify(settings),
			).toEqual({
				ok: false,
				reason: "attempt_limit_reached",
				cap: "max_sends_per_trigger",
			});
	});

	it("ruling 1: the limit is per alert: another emergency's attempts, cancelled attempts and other messages do not count; an escalation to the next owner number does", () => {
		const others = [
			attempt(1, { subject_id: OTHER_SUBJECT_ID }),
			attempt(2, { subject_id: OTHER_SUBJECT_ID }),
			attempt(3, { subject_id: OTHER_SUBJECT_ID }),
			attempt(4, { status: "cancelled" }),
			attempt(5, { status: "cancelled" }),
			attempt(6, { status: "cancelled" }),
			historyRecord({
				trigger_id: "reminder_before_visit",
				contact_id: OWNER_CONTACT_ID,
				address: OWNER_PHONE,
			}),
			historyRecord({
				trigger_id: "missed_call",
				contact_id: OWNER_CONTACT_ID,
				address: OWNER_PHONE,
			}),
		];
		expect(alert(others)).toEqual({ ok: true });
		expect(alert([attempt(1), attempt(2)].concat(others))).toEqual({
			ok: true,
		});
		const escalated = [
			attempt(1),
			attempt(2),
			attempt(3, { address: "+15555550111", contact_id: "owner-second" }),
		];
		expect(alert(escalated)).toMatchObject({
			ok: false,
			reason: "attempt_limit_reached",
		});
	});
});
