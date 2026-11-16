import { describe, expect, it } from "vitest";
import {
	isOptedOut,
	isOptOutUncertain,
} from "../../../../src/domain/automations/engine/stops.js";
import { addMs, event, hours, NOW, PHONE_A } from "./fixtures.js";

/*
 * stops.ts, third round (coordinator's ruling N5 of 2026-11-16, after the second
 * security pass; stops.test.ts and stops_round2.test.ts state the rest):
 *   Events gain an optional `id`. An inbound event can be cleared by the owner only when
 *   it carries an id matching /^[A-Za-z0-9_-]{1,64}$/. An owner_cleared_opt_out clears an
 *   uncertain STOP only when its `clears_event_id` names that message's id (and, as in
 *   round 2, it is for the message's address, later than the message and recorded by
 *   now). A clearing with no id, an unknown id, an unsafe id, or the id of a REAL stop
 *   clears nothing; one clearing clears only the message it names. A later opt_in still
 *   clears an uncertain STOP by time (round 2, unchanged).
 */

const T1 = addMs(NOW, -hours(6));
const T2 = addMs(NOW, -hours(5));
const T3 = addMs(NOW, -hours(4));
const LATER = addMs(NOW, -hours(1));

const uncertainAt = (at: string, id?: unknown) =>
	event("reply", at, {
		address: PHONE_A,
		text: "please stop",
		...(id === undefined ? {} : { id: id as string }),
	});
const clearing = (clears?: unknown, at = LATER) =>
	event("owner_cleared_opt_out", at, {
		address: PHONE_A,
		...(clears === undefined ? {} : { clears_event_id: clears as string }),
	});
const held = (events: unknown[]) =>
	isOptOutUncertain({ events, now: NOW } as never);

describe("stops, round 3: an owner clearing names the message it clears (ruling N5)", () => {
	it("N5: a clearing clears only the message it names: one that arrived after the owner looked, before the clearing was recorded, still holds", () => {
		const first = uncertainAt(T1, "msg-1");
		const second = uncertainAt(T2, "msg-2");
		expect(held([first, second, clearing("msg-1", T3)])).toBe(true);
		expect(held([first, second, clearing("msg-2", T3)])).toBe(true);
		expect(
			held([first, second, clearing("msg-1", T3), clearing("msg-2", T3)]),
		).toBe(false);
		expect(held([first, clearing("msg-1", T3)])).toBe(false);
	});

	it("N5: a clearing with no id, a null, unknown or unsafe id, or naming an event that is not this message clears nothing", () => {
		const message = uncertainAt(T1, "msg-1");
		for (const clear of [
			clearing(),
			clearing(null),
			clearing(""),
			clearing("msg-9"),
			clearing("MSG-1"),
			clearing(5),
			clearing(["msg-1"]),
			clearing(" msg-1"),
		])
			expect(held([message, clear]), JSON.stringify(clear)).toBe(true);
		const thanks = event("reply", T2, {
			address: PHONE_A,
			text: "thanks",
			id: "msg-2",
		});
		expect(held([message, thanks, clearing("msg-2")])).toBe(true);
	});

	it("N5: an uncertain message without a safe id can never be cleared by the owner (an opt-in still clears it)", () => {
		for (const id of [
			undefined,
			null,
			"",
			"msg 1",
			"msg-1!",
			"x".repeat(65),
			7,
		])
			for (const clear of [clearing(), clearing(null), clearing(id)]) {
				const events = [uncertainAt(T1, id), clear];
				expect(held(events), `${String(id)} ${JSON.stringify(clear)}`).toBe(
					true,
				);
			}
		expect(
			held([uncertainAt(T1), event("opt_in", LATER, { address: PHONE_A })]),
		).toBe(false);
	});

	it("N5: the id of a REAL stop clears nothing: not the stop, and not an uncertain message beside it, even one sharing that id", () => {
		const stop = event("reply", T1, {
			address: PHONE_A,
			text: "STOP",
			id: "stop-1",
		});
		const message = uncertainAt(T2, "msg-1");
		const events = [stop, message, clearing("stop-1")];
		expect(isOptedOut({ events, now: NOW } as never)).toBe(true);
		expect(held(events)).toBe(true);
		const sharing = [
			event("stop_keyword", T1, { address: PHONE_A, id: "msg-1" }),
			uncertainAt(T2, "msg-1"),
			clearing("msg-1"),
		];
		expect(held(sharing)).toBe(true);
		expect(isOptedOut({ events: sharing, now: NOW } as never)).toBe(true);
	});
});
