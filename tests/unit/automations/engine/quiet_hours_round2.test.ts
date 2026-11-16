import { describe, expect, it } from "vitest";
import { isDirectReply } from "../../../../src/domain/automations/engine/quiet_hours.js";
import { addMs, minutes, NOW } from "./fixtures.js";

/*
 * quiet_hours.ts, second round (coordinator's ruling S6 of 2026-11-16, after the
 * security review; quiet_hours.test.ts states the rest):
 *   isDirectReply: a window_minutes above 60 is treated as not set (false), so a huge
 *   value can never let function 16 answer an old inquiry during quiet hours.
 */

const reply = (window_minutes: unknown, messageAgo: number) =>
	isDirectReply({
		message_at: addMs(NOW, -messageAgo),
		now: NOW,
		window_minutes,
	});

describe("quiet hours, round 2: the direct-reply window is at most an hour (ruling S6)", () => {
	it("S6: a window above 60 minutes is not set, however recent the message; 60 is the largest allowed", () => {
		for (const window of [61, 90, 1_440, 1_000_000, Number.MAX_SAFE_INTEGER])
			for (const ago of [0, minutes(1), minutes(60)])
				expect(reply(window, ago), `${window} ${ago}`).toBe(false);
		expect(reply(60, minutes(60))).toBe(true);
		expect(reply(60, minutes(60) + 1)).toBe(false);
		expect(reply(1, minutes(1))).toBe(true);
	});
});
