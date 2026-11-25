import type { CallView } from "../../services/inspection.js";

export type Turn = CallView["turns"][number];

/** Who says the words of a call; any other turn is in Details. */
export const SPEAKERS: Readonly<
	Record<string, readonly [cls: string, name: string]>
> = {
	caller: ["turn-caller", "Caller"],
	assistant: ["turn-assistant", "Receptionist"],
};

/** A turn somebody said out loud: what the page shows as words. */
export const isWords = (t: Turn): boolean =>
	t.kind === "speech" && Object.hasOwn(SPEAKERS, t.role);
