import {
	type ShownDeliveryState,
	shownDeliveryWords,
} from "../../domain/delivery/shown_words.js";
import { type Deliveries, stateOf } from "../../services/delivery/shown.js";
import { pill } from "./components.js";
import type { SafeHtml } from "./html.js";
import type { Tone } from "./tone.js";

/** What became of one message, in its own record's words (FL-119); colour only repeats them. */

const TONE: Readonly<Record<ShownDeliveryState, Tone>> = {
	sending: "neutral",
	retry: "copper",
	sent: "mint",
	delivered: "mint",
	undelivered: "danger",
	failed: "danger",
	unknown: "copper",
	blocked: "copper",
};

export const deliveryWords = (deliveries: Deliveries, key: string): string =>
	shownDeliveryWords(stateOf(deliveries, key));

export function deliveryPill(deliveries: Deliveries, key: string): SafeHtml {
	const state = stateOf(deliveries, key);
	return pill(
		shownDeliveryWords(state),
		state === undefined ? "flag" : TONE[state],
	);
}
