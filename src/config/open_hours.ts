import { weekdayOf, zonedAt } from "../domain/scheduling/index.js";
import type { BusinessConfig } from "./business.js";

/** Whether the business is open at an instant; `unknown` when its hours are not configured. */
export type OpenState = "open" | "closed" | "unknown";

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * Computed by code from `hours` in `locale.timezone` (invariant 11), never by the model. The
 * wall clock of the business decides, so a clock change moves the instants, not the hours: a
 * local time that happens twice gets the same answer both times, one that never happens is
 * never asked about. `open` is inclusive and `close` exclusive. A closed date beats its
 * weekday. Without a timezone, or without any weekly window, the answer is unknown (a date
 * listed as closed is still known to be closed).
 */
export function businessOpenState(
	config: BusinessConfig,
	now: Date,
): OpenState {
	const timezone = config.locale.timezone;
	const hours = config.hours;
	if (timezone === undefined || hours === undefined) return "unknown";
	const local = zonedAt(now, timezone);
	const date = local.toPlainDate();
	if (hours.closed_dates.includes(date.toString())) return "closed";
	if (hours.weekly.length === 0) return "unknown";
	const day = weekdayOf(date);
	const time = `${two(local.hour)}:${two(local.minute)}`;
	return hours.weekly.some(
		(window) =>
			window.day === day && window.open <= time && time < window.close,
	)
		? "open"
		: "closed";
}
