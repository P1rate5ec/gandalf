import { useSession } from "../session/SessionContext";

/** The business's timezone from /me; UTC until /me has loaded (times stay correct, just in UTC). */
export function useBusinessTz(): string {
	const { me } = useSession();
	const tz = me?.business.timezone;
	if (!tz) return "UTC";
	try {
		new Intl.DateTimeFormat("en", { timeZone: tz });
		return tz;
	} catch {
		return "UTC";
	}
}
