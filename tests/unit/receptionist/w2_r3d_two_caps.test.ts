// D-030 sweep, CAP-16 (CR3-2, N9): one call over two caps raises one alert per cap, in turn, in a
// single tracked job. When the process abandons that job between the two caps (close() began
// after the first cap's alert was written), the second cap's alert is not even attempted: the
// job checks the abandonment between caps.
//
// The writer is wrapped (a pass-through spy) so the test can see which caps were attempted and
// abandon the job exactly between them; an attempt that writes nothing is otherwise invisible.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	createOwnerAlerts,
	type OwnerAlerts,
} from "../../../src/receptionist/owner_alerts.js";
import type * as SpendCapAlertsModule from "../../../src/services/spend_cap_alerts.js";
import {
	raiseSpendCapAlert,
	SPEND_CAP_ALERT_TITLES,
} from "../../../src/services/spend_cap_alerts.js";
import {
	type CapHarness,
	identified,
	openCapHarness,
} from "./w2_r3_caps_support.js";

vi.mock("../../../src/services/spend_cap_alerts.js", async (importActual) => {
	const actual = await importActual<typeof SpendCapAlertsModule>();
	return { ...actual, raiseSpendCapAlert: vi.fn(actual.raiseSpendCapAlert) };
});

let h: CapHarness | undefined;
afterEach(async () => {
	vi.mocked(raiseSpendCapAlert).mockClear();
	await h?.close();
	h = undefined;
});

/** Over both the per-number and the shared cap from the second call of one number. */
const TWO_CAPS = {
	limits: { max_calls_per_number_per_day: 1, max_calls_per_day: 1 },
};

/** A real tracker whose jobs can be awaited one by one (the tracker forgets abandoned ones). */
function trackedAlerts(): { alerts: OwnerAlerts; jobs: Promise<void>[] } {
	const real = createOwnerAlerts({ wait: async () => {} });
	const jobs: Promise<void>[] = [];
	const alerts: OwnerAlerts = {
		get in_flight() {
			return real.in_flight;
		},
		drain: () => real.drain(),
		close: () => real.close(),
		start(job) {
			let settle: () => void = () => {};
			const settled = new Promise<void>((resolve) => {
				settle = resolve;
			});
			const started = real.start(async (signal) => {
				try {
					await job(signal);
				} finally {
					settle();
				}
			});
			if (started) jobs.push(settled);
			return started;
		},
	};
	return { alerts, jobs };
}

function attempted(): string[] {
	return vi.mocked(raiseSpendCapAlert).mock.calls.map(([, input]) => input.cap);
}

describe("CAP-16 (CR3-2) the check between two caps of one call (N9)", () => {
	test("CAP-16 control: a call over two caps attempts and writes one alert for each cap, in one job", async () => {
		const { alerts, jobs } = trackedAlerts();
		h = await openCapHarness({ config: TWO_CAPS, owner_alerts: alerts });
		expect(await h.greetAndHangUp(identified(1))).toBe("model");
		expect(await h.greetAndHangUp(identified(1))).toBe("capped");
		expect(jobs).toHaveLength(1);
		await Promise.all(jobs);
		expect(attempted()).toEqual(["per_number", "per_day"]);
		const titles = (await h.tasks()).map((t) => t.title).sort();
		expect(titles).toContain(SPEND_CAP_ALERT_TITLES.per_number);
		expect(titles).toContain(SPEND_CAP_ALERT_TITLES.per_day);
	});

	test("CAP-16 abandoned between the two caps (close began once the first cap's alert returned): the second cap's alert is not attempted", async () => {
		const { alerts, jobs } = trackedAlerts();
		h = await openCapHarness({ config: TWO_CAPS, owner_alerts: alerts });
		expect(await h.greetAndHangUp(identified(1))).toBe("model");
		const actual = await vi.importActual<typeof SpendCapAlertsModule>(
			"../../../src/services/spend_cap_alerts.js",
		);
		let closedAfter: string | undefined;
		vi.mocked(raiseSpendCapAlert).mockImplementation(
			async (deps, input, signal) => {
				const result = await actual.raiseSpendCapAlert(deps, input, signal);
				if (closedAfter === undefined) {
					closedAfter = input.cap;
					await alerts.close(); // the bound passes at once: abandoned here
				}
				return result;
			},
		);
		expect(await h.greetAndHangUp(identified(1))).toBe("capped");
		expect(jobs).toHaveLength(1);
		await Promise.all(jobs);
		expect(closedAfter).toBe("per_number");
		expect(
			attempted(),
			"an alert was attempted after its job was abandoned",
		).toEqual(["per_number"]);
		const titles = (await h.tasks()).map((t) => t.title);
		expect(titles).not.toContain(SPEND_CAP_ALERT_TITLES.per_day);
	});
});
