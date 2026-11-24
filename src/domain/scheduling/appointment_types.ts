/**
 * The kinds of appointment a business may configure (`scheduling.types`). A closed list, so
 * the words said about each are written here and never by the model or the configuration.
 */
export const APPOINTMENT_TYPES = [
	"estimate_visit",
	"owner_call",
	"pickup_slot",
	"delivery_slot",
] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];

/** `act`: the receptionist books it. `draft`: it asks the team for it and books nothing. */
export const APPOINTMENT_MODES = ["act", "draft"] as const;
export type AppointmentMode = (typeof APPOINTMENT_MODES)[number];

export interface AppointmentTypeRule {
	minutes: number;
	mode: AppointmentMode;
}
export type AppointmentTypeRules = Partial<
	Record<AppointmentType, AppointmentTypeRule>
>;

/** How a type is said to the caller, with its article. */
export const SPOKEN_APPOINTMENT: Readonly<Record<AppointmentType, string>> = {
	estimate_visit: "an estimate visit",
	owner_call: "a call with the owner",
	pickup_slot: "a pickup slot",
	delivery_slot: "a delivery slot",
};

/** How a type is written for the owner. */
export const OWNER_APPOINTMENT: Readonly<Record<AppointmentType, string>> = {
	estimate_visit: "Estimate visit",
	owner_call: "Call with the owner",
	pickup_slot: "Pickup slot",
	delivery_slot: "Delivery slot",
};

/** The configured types, in the closed list's order. */
export function configuredTypes(
	rules: AppointmentTypeRules,
): AppointmentType[] {
	return APPOINTMENT_TYPES.filter((type) => rules[type] !== undefined);
}
