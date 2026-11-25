/**
 * Which text about an unacknowledged emergency goes next. The first person is told up to
 * `max_per_person` times, `chase_ms` apart; then the second, when there is one, the same way.
 * A number that certainly could not be reached is not chased: the next person is told at once.
 */

export interface AlertStep {
	readonly person: 1 | 2;
	readonly time: number;
}

export interface AlertSent {
	readonly person: number;
	readonly time: number;
	readonly at: number;
	/** Certainly never arrives: refused by the provider, or blocked here. */
	readonly dead: boolean;
	/** Certainly not sent yet, and tried again under its own step. */
	readonly waiting: boolean;
}

export interface AlertPlan {
	readonly now: number;
	readonly has_second: boolean;
	readonly chase_ms: number;
	readonly max_per_person: number;
	readonly sent: readonly AlertSent[];
}

/** The step due now, or undefined: nothing is due yet, or everyone has been told enough. */
export function nextAlertStep(plan: AlertPlan): AlertStep | undefined {
	const last = [...plan.sent].sort(
		(a, b) => b.person - a.person || b.time - a.time,
	)[0];
	if (last === undefined) return { person: 1, time: 1 };
	if (!last.dead && plan.now < last.at + plan.chase_ms) return undefined;
	const again = !last.dead && !last.waiting && last.time < plan.max_per_person;
	if (again) return { person: last.person === 2 ? 2 : 1, time: last.time + 1 };
	return last.person === 1 && plan.has_second
		? { person: 2, time: 1 }
		: undefined;
}
