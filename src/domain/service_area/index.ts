import { postalCodeIn } from "../lead_email/index.js";

/*
 * Is a place inside the area the business serves (lane leadintake, D-187)? Pure, and decided from
 * configuration alone (`service_area` in config/business): postal-code prefixes and town names,
 * grouped in zones. Nothing is geocoded and no distance is measured: a configured radius is kept
 * for the day something can measure it, and decides nothing here.
 *
 *   inside   the postal code begins with a zone's prefix, or the town is one of a zone's towns.
 *   outside  only when the owner said the list is the whole area (`outside_when_unlisted`), a
 *            postal code or town was given, the zones list that kind of thing, and none matched.
 *   unknown  everything else: no area configured, nothing usable given, or a place not listed
 *            while the list is not said to be complete. Someone follows up.
 */

export interface ServiceZone {
	readonly id: string;
	readonly label?: string | undefined;
	readonly postal_prefixes: readonly string[];
	readonly towns: readonly string[];
	/** Shown through src/domain/pricing only (tripFeeFor). */
	readonly trip_fee?:
		| { readonly amount_cents: number; readonly currency: string }
		| undefined;
}

export interface ServiceArea {
	readonly zones: readonly ServiceZone[];
	readonly outside_when_unlisted: boolean;
}

export interface PlaceGiven {
	readonly postal_code?: string | undefined;
	readonly town?: string | undefined;
	/** Free text: a postal code written in it, or a configured town named in it, is used. */
	readonly address?: string | undefined;
}

export type AreaCheck =
	| {
			readonly status: "inside";
			readonly zone: ServiceZone;
			readonly matched: "postal_code" | "town";
	  }
	| { readonly status: "outside" }
	| {
			readonly status: "unknown";
			readonly reason: "not_configured" | "no_place_given" | "not_listed";
	  };

/** Letters and digits only, upper case: "l4n 2b7" and "L4N-2B7" are the same code. */
export const postalKey = (text: string): string =>
	text.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Lower case, accents kept, every run of other signs one space: "St. Paul's" -> "st pauls". */
export const townKey = (text: string): string =>
	text
		.normalize("NFC")
		.toLowerCase()
		.replace(/['’`]/g, "")
		.replace(/[^\p{L}\p{M}0-9]+/gu, " ")
		.trim();

export function checkServiceArea(
	area: ServiceArea | undefined,
	place: PlaceGiven,
): AreaCheck {
	if (area === undefined || area.zones.length === 0)
		return { status: "unknown", reason: "not_configured" };
	const fromAddress =
		place.address === undefined ? null : postalCodeIn(place.address);
	const postal = postalKey(place.postal_code ?? fromAddress ?? "");
	const town = townKey(place.town ?? "");
	const addressWords =
		place.address === undefined ? "" : ` ${townKey(place.address)} `;

	if (postal.length >= 3)
		for (const zone of area.zones)
			if (
				zone.postal_prefixes.some((prefix) => {
					const key = postalKey(prefix);
					return key !== "" && postal.startsWith(key);
				})
			)
				return { status: "inside", zone, matched: "postal_code" };
	for (const zone of area.zones)
		for (const name of zone.towns) {
			const key = townKey(name);
			if (key === "") continue;
			if (key === town || addressWords.includes(` ${key} `))
				return { status: "inside", zone, matched: "town" };
		}

	const gavePostal = postal.length >= 3;
	const gaveTown = town !== "";
	if (!gavePostal && !gaveTown)
		return { status: "unknown", reason: "no_place_given" };
	const listsPostal = area.zones.some((z) => z.postal_prefixes.length > 0);
	const listsTowns = area.zones.some((z) => z.towns.length > 0);
	const decided = (gavePostal && listsPostal) || (gaveTown && listsTowns);
	return area.outside_when_unlisted && decided
		? { status: "outside" }
		: { status: "unknown", reason: "not_listed" };
}
